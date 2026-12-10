import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { createLruCache, createTransport, httpGet, parseRetryAfter } from '../lib/transport.mjs';
import { networkStub } from './fixtures.mjs';

const crossref = 'https://api.crossref.org/works';
const arxiv = 'https://export.arxiv.org/api/query';
const decode = ({ body }) => JSON.parse(body);
const noDelay = { Crossref: { minIntervalMs: 0, maxConcurrency: 1 } };

test('transport rejects non-HTTPS, foreign origins, credentials, and nonstandard ports before I/O', async (t) => {
	const calls = networkStub(t, () => ({ body: '{}' }));
	for (const endpoint of [
		'http://api.crossref.org/works',
		'https://example.invalid/lookup',
		'https://user:placeholder@api.crossref.org/works',
		'https://api.crossref.org:8443/works',
	]) {
		await assert.rejects(httpGet(endpoint), { code: /BLOCKED/ });
	}
	assert.equal(calls.length, 0);
});

test('a blocked redirect ends the original response without opening a new request', async (t) => {
	const calls = networkStub(t, () => ({
		status: 302,
		headers: { location: 'https://api.openalex.org/works' },
		keepOpen: true,
	}));
	await assert.rejects(httpGet(crossref), { code: 'REDIRECT_BLOCKED' });
	assert.equal(calls.length, 1);
	assert.equal(calls[0].response.destroyed, true);
});

test('same-origin redirects are permitted and loops are bounded', async (t) => {
	const calls = networkStub(t, (address) =>
		address.pathname === '/works' ? { status: 302, headers: { location: '/target' } } : { body: 'ok' });
	assert.equal(await httpGet(crossref), 'ok');
	assert.deepEqual(calls.map(({ address }) => address.pathname), ['/works', '/target']);
	await assert.rejects(httpGet(crossref, { maxRedirects: 0 }), { code: 'REDIRECT_BLOCKED' });
	assert.equal(calls.length, 3);
});

test('abort terminates the active request and response; a pre-aborted signal opens no request', async (t) => {
	const calls = networkStub(t, () => ({ keepOpen: true }));
	const signal = new AbortController();
	const rejected = assert.rejects(httpGet(crossref, { signal: signal.signal }), { code: 'ABORTED' });
	await turn();
	assert.equal(calls.length, 1);
	signal.abort();
	await rejected;
	assert.equal(calls[0].destroyed, true);
	assert.equal(calls[0].response.destroyed, true);
	await assert.rejects(httpGet(crossref, { signal: signal.signal }), { code: 'ABORTED' });
	assert.equal(calls.length, 1);
});

test('a timed-out request is destroyed and an oversized body is not accepted', async (t) => {
	const calls = networkStub(t, (address) => address.searchParams.has('stall')
		? { keepOpen: true } : { body: '123456789' });
	await assert.rejects(httpGet(crossref + '?stall=1', { timeoutMs: 30 }), { code: 'TIMEOUT' });
	await assert.rejects(httpGet(crossref, { maxBytes: 8 }), { code: 'TOO_LARGE' });
	assert.ok(calls.every(({ destroyed, response }) => destroyed && response.destroyed));
});

test('Retry-After accepts seconds, HTTP dates, and rejects invalid values', () => {
	const now = Date.UTC(2026, 0, 2, 12);
	assert.equal(parseRetryAfter('3', now), 3000);
	assert.equal(parseRetryAfter(new Date(now + 6000).toUTCString(), now), 6000);
	assert.equal(parseRetryAfter(new Date(now - 2000).toUTCString(), now), 0);
	assert.equal(parseRetryAfter('not-a-date', now), null);
});

test('Retry-After beyond the current deadline does not send an early retry', async (t) => {
	let now = 0;
	const calls = networkStub(t, () => ({ status: 429, headers: { 'retry-after': '60' } }));
	const transport = createTransport({
		now: () => now,
		sleep: async (ms) => { now += ms; },
		random: () => 0,
	});
	await assert.rejects(transport.fetchParsed({ bucket: 'Crossref', url: crossref, parse: decode, totalDeadlineMs: 30_000 }));
	assert.equal(calls.length, 1);
});

test('arXiv retains a single active connection even after the spacing interval has passed', async (t) => {
	let now = 0;
	const calls = networkStub(t, () => ({ keepOpen: true }));
	const transport = createTransport({ now: () => now, sleep: async (ms) => { now += ms; } });
	const controller = new AbortController();
	t.after(() => controller.abort());
	const first = transport.fetchParsed({ bucket: 'arXiv', url: arxiv + '?id_list=one', parse: decode, signal: controller.signal });
	first.catch(() => {});
	await turn();
	assert.equal(calls.length, 1);
	now += 4000;
	const second = transport.fetchParsed({ bucket: 'arXiv', url: arxiv + '?id_list=two', parse: decode, signal: controller.signal });
	second.catch(() => {});
	await turn();
	assert.equal(calls.length, 1);
	calls[0].response.end('{}');
	await first;
	await turn();
	assert.equal(calls.length, 2);
	calls[1].response.end('{}');
	await second;
});

test('cancelling one shared waiter never cancels the remaining waiter', async (t) => {
	const calls = networkStub(t, () => ({ keepOpen: true }));
	const transport = createTransport({ sourcePolicies: noDelay });
	const args = { bucket: 'Crossref', url: crossref, cacheKey: 'shared-key', parse: decode };
	const controller = new AbortController();
	const first = assert.rejects(transport.fetchParsed({ ...args, signal: controller.signal }), { code: 'ABORTED' });
	const second = transport.fetchParsed(args);
	await turn();
	controller.abort();
	await first;
	assert.equal(calls.length, 1);
	assert.equal(calls[0].destroyed, false);
	calls[0].response.end('{"ok":true}');
	assert.deepEqual(await second, { ok: true });
	assert.deepEqual(await transport.fetchParsed(args), { ok: true });
	assert.equal(calls.length, 1);
});

test('cancelling the last waiter destroys the I/O and leaves the request retryable', async (t) => {
	const calls = networkStub(t, (_, call) => calls.indexOf(call) === 0
		? { keepOpen: true } : { body: { retried: true } });
	const transport = createTransport({ sourcePolicies: noDelay });
	const args = { bucket: 'Crossref', url: crossref, cacheKey: 'last-waiter', parse: decode };
	const controller = new AbortController();
	const finished = assert.rejects(transport.fetchParsed({ ...args, signal: controller.signal }), { code: 'ABORTED' });
	await turn();
	controller.abort();
	await finished;
	assert.equal(calls[0].destroyed, true);
	assert.deepEqual(await transport.fetchParsed(args), { retried: true });
	assert.equal(calls.length, 2);
});

test('protocol failures do not poison the cache; valid empty results have the shorter TTL', async (t) => {
	let now = 0;
	const calls = networkStub(t, (_, call) => calls.indexOf(call) === 0
		? { body: '<html>Not JSON</html>' } : { body: [] });
	const transport = createTransport({
		now: () => now,
		sleep: async (ms) => { now += ms; },
		sourcePolicies: noDelay,
	});
	const args = {
		bucket: 'Crossref', url: crossref, cacheKey: 'parse-before-cache', parse: decode,
		isEmptyResult: (value) => value.length === 0, ttlMs: 3000, emptyTtlMs: 100,
	};
	await assert.rejects(transport.fetchParsed(args), SyntaxError);
	assert.deepEqual(await transport.fetchParsed(args), []);
	now = 99;
	assert.deepEqual(await transport.fetchParsed(args), []);
	assert.equal(calls.length, 2);
	now = 100;
	assert.deepEqual(await transport.fetchParsed(args), []);
	assert.equal(calls.length, 3);
});

test('cache evicts the least recently accessed record and expires at the TTL boundary', () => {
	let now = 0;
	const cache = createLruCache({ maxEntries: 2, now: () => now });
	cache.set('a', 1, 10);
	cache.set('b', 2, 20);
	assert.equal(cache.get('a'), 1);
	cache.set('c', 3, 30);
	assert.equal(cache.get('b'), undefined);
	assert.equal(cache.size, 2);
	now = 10;
	assert.equal(cache.get('a'), undefined);
	assert.equal(cache.get('c'), 3);
});
