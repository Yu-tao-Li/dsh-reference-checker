/**
 * Safe HTTPS transport, per-source concurrency + rate limiting, bounded
 * in-memory LRU cache, and shared in-flight request deduplication.
 *
 * Security & concurrency invariants:
 * - API requests are HTTPS-only against an explicit host allowlist.
 * - Redirects must stay on the exact same HTTPS origin (no credentials,
 *   non-standard ports, cross-origin hops, or protocol downgrades), and
 *   every redirected response stream is explicitly destroyed instead of
 *   left draining indefinitely.
 * - Timeouts and aborts destroy active request/response streams immediately.
 * - Per-source limiter enforces BOTH max concurrency (releasable lease) and
 *   minimum start-to-start spacing, re-checking cooldown after every sleep.
 * - Retry-After is parsed in full (up to maxCooldownMs) for shared cooldown;
 *   if wait exceeds the caller's remaining deadline, the caller fails fast
 *   without truncating the shared cooldown window.
 * - Shared in-flight deduplication only cancels the caller's waiter on abort;
 *   underlying I/O is aborted only when the last waiter leaves.
 */

import https from 'node:https';
import { URL } from 'node:url';

export const ALLOWED_HOSTS = new Set([
	'api.crossref.org',
	'api.openalex.org',
	'api.datacite.org',
	'export.arxiv.org',
	'eutils.ncbi.nlm.nih.gov',
]);

export const DEFAULT_LIMITS = Object.freeze({
	timeoutMs: 15_000,
	totalDeadlineMs: 30_000,
	maxBytes: 4 * 1024 * 1024,
	maxRedirects: 3,
	maxRetryWaitMs: 15_000,
	maxCooldownMs: 120_000,
	cacheMaxEntries: 1000,
	cacheHitTtlMs: 15 * 60 * 1000,
	cacheEmptyTtlMs: 2 * 60 * 1000,
	cacheRetractionTtlMs: 5 * 60 * 1000,
});

export const SOURCE_POLICIES = Object.freeze({
	Crossref: { minIntervalMs: 1000, maxConcurrency: 1 },
	'Crossref-DOI': { minIntervalMs: 200, maxConcurrency: 1 },
	OpenAlex: { minIntervalMs: 250, maxConcurrency: 2 },
	DataCite: { minIntervalMs: 350, maxConcurrency: 2 },
	arXiv: { minIntervalMs: 3100, maxConcurrency: 1 },
	PubMed: { minIntervalMs: 350, maxConcurrency: 2 },
});

export function buildUserAgent(version = '1.3.0', env = process.env) {
	const mailto = sanitizeMailto(env && (env.DSH_REFCHECK_MAILTO || env.CROSSREF_MAILTO));
	const base = `dsh-reference-checker/${version} (https://github.com/Yu-tao-Li/dsh-reference-checker`;
	return mailto ? `${base}; mailto:${mailto})` : `${base})`;
}

export function sanitizeMailto(raw) {
	if (typeof raw !== 'string') return '';
	const s = raw.trim();
	if (!s || s.length > 160 || /[\r\n\s()<>[\],;:\\"]/.test(s)) return '';
	return /^[^@]+@[^@]+\.[^@]+$/.test(s) ? s : '';
}

export function createTransportError(message, code, extra = {}) {
	const err = new Error(message);
	err.code = code;
	for (const [k, v] of Object.entries(extra)) {
		if (v !== undefined) err[k] = v;
	}
	return err;
}

/**
 * Validate whether an external URL from upstream metadata is safe to display
 * as a clickable link in Markdown / UI.
 */
export function isSafeExternalUrl(urlStr) {
	if (typeof urlStr !== 'string') return false;
	const trimmed = urlStr.trim();
	if (!trimmed || trimmed.length > 2048) return false;
	if (/[\u0000-\u0020\u007f<>'"`()\\]/.test(trimmed)) return false;
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch {
		return false;
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
	if (parsed.username || parsed.password) return false;
	if (!parsed.hostname) return false;
	return true;
}

/**
 * Validate an outbound bibliographic API URL.
 * Rejects non-HTTPS, credentials, non-443 ports, non-allowlisted hosts, and
 * (on redirect) any origin change.
 */
export function validateApiUrl(urlStr, expectedOrigin = null) {
	let parsed;
	try {
		parsed = new URL(String(urlStr));
	} catch {
		throw createTransportError(`invalid URL: ${String(urlStr).slice(0, 120)}`, 'INVALID_URL');
	}
	if (parsed.protocol !== 'https:') {
		throw createTransportError(`blocked non-HTTPS API URL (${parsed.protocol})`, 'REDIRECT_BLOCKED');
	}
	if (parsed.username || parsed.password) {
		throw createTransportError('blocked URL containing credentials', 'REDIRECT_BLOCKED');
	}
	if (parsed.port && parsed.port !== '443') {
		throw createTransportError(`blocked non-standard HTTPS port (${parsed.port})`, 'REDIRECT_BLOCKED');
	}
	if (!ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
		throw createTransportError(`blocked disallowed API host: ${parsed.hostname}`, 'HOST_BLOCKED');
	}
	if (expectedOrigin && parsed.origin !== expectedOrigin) {
		throw createTransportError(`blocked cross-origin redirect to ${parsed.origin}`, 'REDIRECT_BLOCKED');
	}
	return parsed;
}

/**
 * Parse Retry-After header (delta-seconds or HTTP-date) without prematurely
 * truncating valid shared cooldown windows.
 */
export function parseRetryAfter(headerValue, nowMs = Date.now(), maxCooldownMs = DEFAULT_LIMITS.maxCooldownMs) {
	if (headerValue == null) return null;
	const raw = Array.isArray(headerValue) ? headerValue[0] : String(headerValue);
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const ms = Math.ceil(Number(trimmed) * 1000);
		return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, maxCooldownMs) : null;
	}
	const parsedDate = Date.parse(trimmed);
	if (Number.isFinite(parsedDate)) {
		const delta = parsedDate - nowMs;
		return delta > 0 ? Math.min(delta, maxCooldownMs) : 0;
	}
	return null;
}

export function sleep(ms, signal) {
	if (ms <= 0) {
		if (signal && signal.aborted) return Promise.reject(createTransportError('aborted', 'ABORTED'));
		return Promise.resolve();
	}
	return new Promise((resolve, reject) => {
		if (signal && signal.aborted) {
			reject(createTransportError('aborted', 'ABORTED'));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(createTransportError('aborted', 'ABORTED'));
		};
		const timer = setTimeout(() => {
			if (signal) signal.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		if (signal) signal.addEventListener('abort', onAbort, { once: true });
	});
}

function safeDestroy(stream) {
	try {
		if (stream && typeof stream.destroy === 'function') stream.destroy();
		else if (stream && typeof stream.resume === 'function') stream.resume();
	} catch {
		// ignore stream teardown errors
	}
}

/**
 * Low-level bounded HTTPS GET with strict same-origin redirects and immediate
 * request/response stream destruction on redirect, timeout, abort, or oversize.
 */
export function httpGet(urlStr, signalOrOpts, legacyTimeoutMs) {
	const opts = signalOrOpts && typeof signalOrOpts === 'object' && !('aborted' in signalOrOpts)
		? signalOrOpts
		: { signal: signalOrOpts, timeoutMs: legacyTimeoutMs };

	const signal = opts.signal || null;
	const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
		? opts.timeoutMs
		: DEFAULT_LIMITS.timeoutMs;
	const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
		? opts.maxBytes
		: DEFAULT_LIMITS.maxBytes;
	const maxRedirects = Number.isInteger(opts.maxRedirects) && opts.maxRedirects >= 0
		? opts.maxRedirects
		: DEFAULT_LIMITS.maxRedirects;
	const now = typeof opts.now === 'function' ? opts.now : Date.now;
	const userAgent = opts.userAgent || buildUserAgent();
	const requestFn = typeof opts.request === 'function'
		? opts.request
		: (...args) => https.request(...args);

	if (signal && signal.aborted) {
		return Promise.reject(createTransportError('aborted', 'ABORTED'));
	}

	let initialUrl;
	try {
		initialUrl = validateApiUrl(urlStr);
	} catch (err) {
		return Promise.reject(err);
	}
	const initialOrigin = initialUrl.origin;

	return new Promise((resolve, reject) => {
		let settled = false;
		let activeReq = null;
		let activeRes = null;

		const destroyActive = () => {
			const res = activeRes;
			const req = activeReq;
			activeRes = null;
			activeReq = null;
			safeDestroy(res);
			safeDestroy(req);
		};

		const cleanup = () => {
			clearTimeout(timer);
			if (signal) signal.removeEventListener('abort', onAbort);
		};

		const fail = (err) => {
			if (settled) return;
			settled = true;
			cleanup();
			destroyActive();
			reject(err instanceof Error ? err : new Error(String(err)));
		};

		const ok = (body) => {
			if (settled) return;
			settled = true;
			cleanup();
			activeReq = null;
			activeRes = null;
			resolve(body);
		};

		const onAbort = () => fail(createTransportError('aborted', 'ABORTED'));
		const timer = setTimeout(() => {
			fail(createTransportError(`timeout after ${timeoutMs}ms`, 'TIMEOUT'));
		}, timeoutMs);

		if (signal) {
			if (signal.aborted) {
				fail(createTransportError('aborted', 'ABORTED'));
				return;
			}
			signal.addEventListener('abort', onAbort, { once: true });
		}

		let hops = 0;

		const go = (targetUrl) => {
			if (settled) return;
			if (signal && signal.aborted) {
				fail(createTransportError('aborted', 'ABORTED'));
				return;
			}

			let req;
			try {
				req = requestFn(
					targetUrl,
					{
						method: 'GET',
						headers: {
							'User-Agent': userAgent,
							Accept: 'application/json, application/xml;q=0.9, */*;q=0.8',
							'Accept-Language': 'en',
							...(opts.headers || {}),
						},
					},
					(res) => {
						if (settled) {
							safeDestroy(res);
							return;
						}
						activeRes = res;
						const statusCode = Number(res.statusCode || 0);
						const headers = res.headers || {};

						if (statusCode >= 300 && statusCode < 400 && headers.location) {
							if (hops >= maxRedirects) {
								fail(createTransportError(`too many redirects (max ${maxRedirects})`, 'REDIRECT_BLOCKED', { statusCode }));
								return;
							}
							if (signal && signal.aborted) {
								fail(createTransportError('aborted', 'ABORTED'));
								return;
							}
							let nextUrl;
							try {
								const rawNext = new URL(String(headers.location), targetUrl).toString();
								nextUrl = validateApiUrl(rawNext, initialOrigin);
							} catch (err) {
								fail(err);
								return;
							}
							// Explicitly terminate previous hop's response/request so nothing drains unbounded.
							const oldRes = activeRes;
							const oldReq = activeReq;
							activeRes = null;
							activeReq = null;
							safeDestroy(oldRes);
							safeDestroy(oldReq);
							hops += 1;
							go(nextUrl);
							return;
						}

						const chunks = [];
						let totalBytes = 0;

						res.on('data', (chunk) => {
							if (settled) return;
							const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
							totalBytes += buf.length;
							if (totalBytes > maxBytes) {
								fail(createTransportError(`response exceeded ${maxBytes} bytes`, 'TOO_LARGE', { statusCode }));
								return;
							}
							chunks.push(buf);
						});

						res.on('end', () => {
							if (settled) return;
							const text = Buffer.concat(chunks).toString('utf8');
							if (statusCode < 200 || statusCode >= 300) {
								const retryAfterMs = parseRetryAfter(headers['retry-after'], now());
								fail(createTransportError(`HTTP ${statusCode}`, 'HTTP_ERROR', {
									statusCode,
									retryAfterMs,
									bodyPreview: text.slice(0, 200),
								}));
								return;
							}
							ok(text);
						});

						res.on('error', (err) => {
							if (activeRes !== res) return; // ignore destroyed redirect hop errors
							fail(createTransportError(err && err.message ? err.message : String(err), 'NETWORK_ERROR'));
						});
					}
				);
			} catch (err) {
				fail(err);
				return;
			}

			activeReq = req;
			req.on('error', (err) => {
				if (activeReq !== req) return; // ignore destroyed redirect hop errors
				fail(createTransportError(err && err.message ? err.message : String(err), 'NETWORK_ERROR'));
			});
			req.end();
		};

		go(initialUrl);
	});
}

/**
 * Per-source limiter enforcing BOTH:
 * 1. Bounded active concurrency (`maxConcurrency`, released on I/O finish);
 * 2. Minimum pacing interval & shared cooldown (`penalize`), re-checked in a
 *    loop after every wake-up so concurrent penalties cannot be bypassed.
 */
export function createSourceLimiter({
	minIntervalMs = 250,
	maxConcurrency = 1,
	now = Date.now,
	sleepFn = sleep,
} = {}) {
	let active = 0;
	let nextAllowedAt = 0;
	const slotWaiters = [];
	let paceChain = Promise.resolve();

	function acquireSlot(signal, deadlineMs) {
		if (signal && signal.aborted) return Promise.reject(createTransportError('aborted', 'ABORTED'));
		if (now() >= deadlineMs) return Promise.reject(createTransportError('request deadline exceeded', 'TIMEOUT'));
		if (active < maxConcurrency) {
			active += 1;
			return Promise.resolve();
		}
		return new Promise((resolve, reject) => {
			let settled = false;
			const entry = {
				grant: () => {
					if (settled) return false;
					settled = true;
					cleanup();
					active += 1;
					resolve();
					return true;
				},
				reject: (err) => {
					if (settled) return;
					settled = true;
					cleanup();
					reject(err);
				},
			};
			const removeEntry = () => {
				const idx = slotWaiters.indexOf(entry);
				if (idx >= 0) slotWaiters.splice(idx, 1);
			};
			const onAbort = () => {
				removeEntry();
				entry.reject(createTransportError('aborted', 'ABORTED'));
			};
			const rem = Number.isFinite(deadlineMs) ? Math.max(0, deadlineMs - now()) : Infinity;
			const timer = Number.isFinite(rem)
				? setTimeout(() => {
					removeEntry();
					entry.reject(createTransportError('slot wait exceeds deadline', 'TIMEOUT'));
				}, rem)
				: null;
			const cleanup = () => {
				if (timer !== null) clearTimeout(timer);
				if (signal) signal.removeEventListener('abort', onAbort);
			};
			if (signal) signal.addEventListener('abort', onAbort, { once: true });
			slotWaiters.push(entry);
		});
	}

	function releaseSlot() {
		active = Math.max(0, active - 1);
		while (active < maxConcurrency && slotWaiters.length > 0) {
			const next = slotWaiters.shift();
			if (next && next.grant()) break;
		}
	}

	async function acquirePace(signal, deadlineMs) {
		let releasePace;
		const prev = paceChain;
		const mine = new Promise((resolve) => {
			releasePace = resolve;
		});
		paceChain = prev.then(() => mine, () => mine);

		try {
			await prev;
			while (true) {
				if (signal && signal.aborted) throw createTransportError('aborted', 'ABORTED');
				const cur = now();
				if (cur >= deadlineMs) throw createTransportError('request deadline exceeded', 'TIMEOUT');
				const waitMs = Math.max(0, nextAllowedAt - cur);
				if (waitMs <= 0) {
					nextAllowedAt = cur + minIntervalMs;
					return;
				}
				if (cur + waitMs >= deadlineMs) {
					throw createTransportError('rate-limit cooldown exceeds deadline', 'TIMEOUT');
				}
				await sleepFn(waitMs, signal);
			}
		} finally {
			releasePace();
		}
	}

	return {
		async acquire(signal, deadlineMs = Infinity) {
			await acquireSlot(signal, deadlineMs);
			let released = false;
			const release = () => {
				if (released) return;
				released = true;
				releaseSlot();
			};
			try {
				await acquirePace(signal, deadlineMs);
				return release;
			} catch (err) {
				release();
				throw err;
			}
		},

		penalize(delayMs) {
			if (!Number.isFinite(delayMs) || delayMs <= 0) return;
			const capped = Math.min(delayMs, DEFAULT_LIMITS.maxCooldownMs);
			const target = now() + capped;
			if (target > nextAllowedAt) nextAllowedAt = target;
		},

		getActiveCount() {
			return active;
		},

		getNextAllowedAt() {
			return nextAllowedAt;
		},

		reset() {
			active = 0;
			nextAllowedAt = 0;
			while (slotWaiters.length > 0) {
				const w = slotWaiters.shift();
				w.reject(createTransportError('limiter reset', 'ABORTED'));
			}
			paceChain = Promise.resolve();
		},
	};
}

/**
 * Bounded in-memory LRU cache with per-entry TTL.
 * Never writes to disk and never stores credentials or full document text.
 */
export function createLruCache({
	maxEntries = DEFAULT_LIMITS.cacheMaxEntries,
	now = Date.now,
} = {}) {
	const store = new Map();

	function get(key) {
		const entry = store.get(key);
		if (!entry) return undefined;
		if (entry.expiresAt <= now()) {
			store.delete(key);
			return undefined;
		}
		store.delete(key);
		store.set(key, entry);
		return entry.value;
	}

	function set(key, value, ttlMs) {
		if (!Number.isFinite(ttlMs) || ttlMs <= 0) return;
		if (store.has(key)) store.delete(key);
		store.set(key, { value, expiresAt: now() + ttlMs });
		while (store.size > maxEntries) {
			const oldest = store.keys().next().value;
			store.delete(oldest);
		}
	}

	function clear() {
		store.clear();
	}

	return {
		get,
		set,
		clear,
		get size() {
			return store.size;
		},
	};
}

/**
 * Create a self-contained transport controller combining per-source limiters,
 * bounded LRU caching, waiter-safe in-flight deduplication, retry with jitter,
 * and total deadline enforcement.
 */
export function createTransport(options = {}) {
	const now = typeof options.now === 'function' ? options.now : Date.now;
	const sleepFn = typeof options.sleep === 'function' ? options.sleep : sleep;
	const random = typeof options.random === 'function' ? options.random : Math.random;
	const request = typeof options.request === 'function' ? options.request : undefined;
	const env = options.env || process.env;
	const userAgent = options.userAgent || buildUserAgent('1.3.0', env);
	const policies = { ...SOURCE_POLICIES, ...(options.sourcePolicies || {}) };
	const cache = options.cache || createLruCache({
		maxEntries: options.cacheMaxEntries || DEFAULT_LIMITS.cacheMaxEntries,
		now,
	});
	const limiters = new Map();
	const inFlight = new Map();

	function getLimiter(bucket) {
		let lim = limiters.get(bucket);
		if (!lim) {
			const pol = policies[bucket] || { minIntervalMs: 250, maxConcurrency: 2 };
			lim = createSourceLimiter({
				minIntervalMs: pol.minIntervalMs,
				maxConcurrency: pol.maxConcurrency,
				now,
				sleepFn,
			});
			limiters.set(bucket, lim);
		}
		return lim;
	}

	async function executeWithRetry({ bucket, url, signal, deadlineMs, timeoutMs, maxBytes, headers, allow404 }) {
		const limiter = getLimiter(bucket);
		let attempt = 0;
		const maxAttempts = 2;

		while (attempt < maxAttempts) {
			attempt += 1;
			if (signal && signal.aborted) throw createTransportError('aborted', 'ABORTED');
			if (now() >= deadlineMs) throw createTransportError('request deadline exceeded', 'TIMEOUT');

			const release = await limiter.acquire(signal, deadlineMs);
			let caughtErr = null;
			try {
				const remaining = deadlineMs - now();
				if (remaining <= 0) throw createTransportError('request deadline exceeded', 'TIMEOUT');
				const perAttemptTimeout = Math.max(50, Math.min(timeoutMs, remaining));
				const body = await httpGet(url, {
					signal,
					timeoutMs: perAttemptTimeout,
					maxBytes,
					headers,
					userAgent,
					now,
					request,
				});
				return { status: 200, body };
			} catch (err) {
				if (allow404 && err && err.code === 'HTTP_ERROR' && err.statusCode === 404) {
					return { status: 404, body: '' };
				}
				caughtErr = err;
			} finally {
				release();
			}

			const err = caughtErr;
			const retryable = err && err.code === 'HTTP_ERROR' && (
				err.statusCode === 429 ||
				err.statusCode === 500 ||
				err.statusCode === 502 ||
				err.statusCode === 503 ||
				err.statusCode === 504
			);

			if (err && err.code === 'HTTP_ERROR' && (err.statusCode === 429 || err.statusCode === 503)) {
				const fullCooldown = err.retryAfterMs != null ? err.retryAfterMs : 1500;
				limiter.penalize(fullCooldown);
			}

			if (!retryable || attempt >= maxAttempts) throw err;

			// Respect full Retry-After without truncating it into an early retry.
			const baseWait = err.retryAfterMs != null ? err.retryAfterMs : 1200 * attempt;
			const jitter = Math.floor(random() * 400);
			const waitMs = baseWait + jitter;
			if (waitMs > DEFAULT_LIMITS.maxRetryWaitMs || now() + waitMs + 100 >= deadlineMs) {
				throw err;
			}
			await sleepFn(waitMs, signal);
		}
		throw createTransportError('retry exhausted', 'NETWORK_ERROR');
	}

	async function fetchParsed({
		bucket,
		url,
		cacheKey,
		parse,
		signal = null,
		timeoutMs = DEFAULT_LIMITS.timeoutMs,
		totalDeadlineMs = DEFAULT_LIMITS.totalDeadlineMs,
		maxBytes = DEFAULT_LIMITS.maxBytes,
		headers,
		allow404 = false,
		ttlMs = DEFAULT_LIMITS.cacheHitTtlMs,
		emptyTtlMs = DEFAULT_LIMITS.cacheEmptyTtlMs,
		isEmptyResult,
	}) {
		if (signal && signal.aborted) throw createTransportError('aborted', 'ABORTED');

		if (cacheKey) {
			const hit = cache.get(cacheKey);
			if (hit !== undefined) return hit;
		}

		const key = cacheKey || `${bucket}:${url}`;
		let entry = inFlight.get(key);
		if (!entry) {
			const controller = new AbortController();
			const deadlineMs = now() + totalDeadlineMs;
			entry = {
				controller,
				waiters: new Set(),
				settled: false,
				promise: null,
			};
			entry.promise = (async () => {
				try {
					const res = await executeWithRetry({
						bucket,
						url,
						signal: controller.signal,
						deadlineMs,
						timeoutMs,
						maxBytes,
						headers,
						allow404,
					});
					const parsed = parse(res);
					if (cacheKey) {
						const empty = typeof isEmptyResult === 'function' ? isEmptyResult(parsed) : false;
						cache.set(cacheKey, parsed, empty ? emptyTtlMs : ttlMs);
					}
					return parsed;
				} finally {
					entry.settled = true;
					if (inFlight.get(key) === entry) inFlight.delete(key);
				}
			})();
			entry.promise.catch(() => {});
			inFlight.set(key, entry);
		}

		return new Promise((resolve, reject) => {
			if (signal && signal.aborted) {
				if (entry.waiters.size === 0 && !entry.settled) {
					entry.controller.abort();
					if (inFlight.get(key) === entry) inFlight.delete(key);
				}
				reject(createTransportError('aborted', 'ABORTED'));
				return;
			}

			const waiter = {};
			const detach = () => {
				entry.waiters.delete(waiter);
				if (signal) signal.removeEventListener('abort', onAbort);
			};
			const onAbort = () => {
				detach();
				if (entry.waiters.size === 0 && !entry.settled) {
					entry.controller.abort();
					if (inFlight.get(key) === entry) inFlight.delete(key);
				}
				reject(createTransportError('aborted', 'ABORTED'));
			};

			entry.waiters.add(waiter);
			if (signal) signal.addEventListener('abort', onAbort, { once: true });

			entry.promise.then(
				(val) => {
					if (!entry.waiters.has(waiter)) return;
					detach();
					resolve(val);
				},
				(err) => {
					if (!entry.waiters.has(waiter)) return;
					detach();
					reject(err);
				}
			);
		});
	}

	function reset() {
		cache.clear();
		for (const lim of limiters.values()) lim.reset();
		limiters.clear();
		for (const entry of inFlight.values()) entry.controller.abort();
		inFlight.clear();
	}

	return {
		fetchParsed,
		httpGet,
		cache,
		getLimiter,
		reset,
		get userAgent() {
			return userAgent;
		},
	};
}

export const defaultTransport = createTransport();

export function resetTransportState() {
	defaultTransport.reset();
}
