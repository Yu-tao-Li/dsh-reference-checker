/**
 * Bounded document loading, PDF/DOCX/BibTeX/TeX/plain extraction,
 * section location, entry splitting, and bibliographic field parsing.
 */

import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { detectLineFormat, splitName, VANCOUVER_AUTHOR_LEAD_RE } from './format.mjs';

export const LIMITS = Object.freeze({
	MAX_FILE_BYTES: 30 * 1024 * 1024,
	MAX_TEXT_CHARS: 500_000,
	MAX_ENTRY_CHARS: 2000,
	MAX_PDF_PAGES: 300,
	MAX_DOCX_XML_BYTES: 20 * 1024 * 1024,
	MAX_DOCX_TOTAL_UNCOMPRESSED: 40 * 1024 * 1024,
	MAX_DOCX_COMPRESSION_RATIO: 100,
	MAX_DOCX_ENTRIES: 2000,
	MAX_BIB_DEPTH: 32,
	MAX_TEX_BIB_FILES: 16,
});

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

// ── safe path validation & bounded file reads ───────────────────────────────

/**
 * Reject null bytes, Windows Alternate Data Streams (`file:stream`), and
 * Windows device namespaces (`\\.\`, `\\?\`).
 */
export function assertSafePathSyntax(rawPath, label = 'path') {
	const p = String(rawPath || '').trim();
	if (!p) throw new Error(`${label} is empty`);
	if (p.includes('\0')) throw new Error(`Invalid ${label}: contains null byte`);
	if (/^(?:\\\\|\/\/)[.?][\\/]/.test(p)) {
		throw new Error(`Invalid ${label}: device namespace paths are not allowed`);
	}
	// Allow a single Windows drive letter prefix ONLY when followed by a separator (`C:\` or `C:/`).
	// Reject drive-relative paths like `C:foo` and Alternate Data Streams (`file.txt:stream`).
	const colonIndex = p.indexOf(':');
	if (colonIndex !== -1) {
		const isDriveAbs = colonIndex === 1 && /^[A-Za-z]:[\\/]/.test(p) && p.indexOf(':', 2) === -1;
		if (!isDriveAbs) {
			throw new Error(`Invalid ${label}: drive-relative, alternate data stream, or unsupported colon syntax`);
		}
	}
	return p;
}

export function resolveInputPath(p, exec) {
	const clean = assertSafePathSyntax(p, 'path');
	const candidates = [];
	if (isAbsolute(clean)) {
		candidates.push(clean);
	} else {
		const cwd = execCwd(exec);
		if (cwd) candidates.push(resolve(cwd, clean));
		candidates.push(resolve(process.cwd(), clean));
	}
	const tried = [];
	for (const c of candidates) {
		try {
			const st = statSync(c);
			if (st.isFile()) return c;
			tried.push(`${c} (not a regular file)`);
		} catch {
			tried.push(c);
		}
	}
	throw new Error('file not found: ' + p + ' (tried: ' + [...new Set(tried)].join(' ; ') + ')');
}

function execCwd(exec) {
	try {
		const a = exec && exec.agent;
		if (!a) return undefined;
		const s = a.session || a._session;
		const meta = s && (s.meta || s.header);
		if (meta && typeof meta.cwd === 'string' && meta.cwd) return meta.cwd;
	} catch {
		// best effort only
	}
	return undefined;
}

/**
 * Single-handle bounded file reader: opens once, checks `fstatSync` on the
 * open descriptor (regular file + size cap), and enforces the byte budget
 * while reading chunks.
 */
export function readFileBounded(absPath, maxBytes = LIMITS.MAX_FILE_BYTES) {
	assertSafePathSyntax(absPath, 'file path');
	const fd = openSync(absPath, 'r');
	try {
		const st = fstatSync(fd);
		if (!st.isFile()) {
			throw new Error(`Input path is not a regular file: ${absPath}`);
		}
		if (st.size > maxBytes) {
			throw new Error(`File exceeds size limit (${st.size} > ${maxBytes} bytes): ${basename(absPath)}`);
		}
		const chunks = [];
		let total = 0;
		const chunkSize = 64 * 1024;
		while (true) {
			const buf = Buffer.allocUnsafe(chunkSize);
			const n = readSync(fd, buf, 0, chunkSize, null);
			if (n === 0) break;
			total += n;
			if (total > maxBytes) {
				throw new Error(`File grew beyond size limit (${maxBytes} bytes): ${basename(absPath)}`);
			}
			chunks.push(n === chunkSize ? buf : buf.subarray(0, n));
		}
		return Buffer.concat(chunks, total);
	} finally {
		closeSync(fd);
	}
}

/**
 * Decode text with BOM priority (UTF-8 / UTF-16LE / UTF-16BE), then strict
 * fatal UTF-8 (so valid UTF-8 containing literal U+FFFD is never misdecoded),
 * falling back to GBK only when UTF-8 validation actually fails.
 */
export function decodeTextSmart(buf) {
	const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
	if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return new TextDecoder('utf-8').decode(bytes.subarray(3));
	}
	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
		return new TextDecoder('utf-16le').decode(bytes.subarray(2));
	}
	if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
		const payload = bytes.subarray(2);
		const swapped = Buffer.allocUnsafe(payload.length - (payload.length % 2));
		for (let i = 0; i + 1 < payload.length; i += 2) {
			swapped[i] = payload[i + 1];
			swapped[i + 1] = payload[i];
		}
		return new TextDecoder('utf-16le').decode(swapped);
	}
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		try {
			return new TextDecoder('gbk').decode(bytes);
		} catch {
			return new TextDecoder('utf-8').decode(bytes);
		}
	}
}

export function readTextSmart(absPath) {
	const text = decodeTextSmart(readFileBounded(absPath));
	if (text.length > LIMITS.MAX_TEXT_CHARS) {
		throw new Error(`Text file exceeds character limit (${text.length} > ${LIMITS.MAX_TEXT_CHARS}): ${basename(absPath)}`);
	}
	return text;
}

export function loadDocument(absPath) {
	const ext = extname(absPath).toLowerCase();
	const buf = readFileBounded(absPath);
	if (ext === '.pdf') return { kind: 'pdf', buf };
	if (ext === '.docx') return { kind: 'docx', buf };
	const text = decodeTextSmart(buf);
	if (text.length > LIMITS.MAX_TEXT_CHARS) {
		throw new Error(`Text file exceeds character limit (${text.length} > ${LIMITS.MAX_TEXT_CHARS}): ${basename(absPath)}`);
	}
	if (ext === '.bib') return { kind: 'bibtex', text };
	if (ext === '.tex') return { kind: 'tex', text, dir: dirname(absPath) };
	return { kind: 'text', text };
}

// ── PDF extraction (lazy pdf-parse, abort-safe, page-capped) ────────────────

function waitForAbort(signal) {
	let onAbort;
	const promise = new Promise((_, reject) => {
		onAbort = () => reject(new Error('aborted'));
		if (signal.aborted) onAbort();
		else signal.addEventListener('abort', onAbort, { once: true });
	});
	return {
		promise,
		dispose: () => {
			if (signal) signal.removeEventListener('abort', onAbort);
		},
	};
}

/**
 * Lazy-import `pdf-parse`, check page budget via `getInfo()` before reading
 * full text, respect `signal` across both `getInfo()` and `getText()`, and
 * guarantee cleanup never masks a primary error or throws ReferenceError.
 */
export async function extractPdf(buf, signal, opts = {}) {
	if (signal && signal.aborted) throw new Error('aborted');
	const maxPages = Number.isInteger(opts.maxPages) && opts.maxPages > 0
		? opts.maxPages
		: LIMITS.MAX_PDF_PAGES;
	const pdfModule = opts.pdfModule || await import('pdf-parse');
	const { PDFParse } = pdfModule;
	const parser = new PDFParse({ data: new Uint8Array(buf) });
	let aborted = null;
	try {
		aborted = signal ? waitForAbort(signal) : null;
		const race = (p) => (aborted ? Promise.race([p, aborted.promise]) : p);

		let docTitle;
		let totalPages;
		try {
			const info = await race(parser.getInfo());
			if (signal && signal.aborted) throw new Error('aborted');
			if (info && Number.isInteger(info.total)) totalPages = info.total;
			const meta = (info && (info.metadata || info.info)) || {};
			const t = meta.Title || meta.title;
			if (typeof t === 'string' && t.trim()) docTitle = t.trim();
		} catch (err) {
			if (signal && signal.aborted || (err && err.message === 'aborted')) throw new Error('aborted');
			// Metadata is optional; proceed to text extraction unless cancelled.
		}

		if (typeof totalPages === 'number' && totalPages > maxPages) {
			throw new Error(`PDF 页数 (${totalPages}) 超过上限 (${maxPages})。请拆分参考文献页面或直接粘贴参考文献列表。`);
		}

		const result = await race(parser.getText());
		if (signal && signal.aborted) throw new Error('aborted');
		if (result && Number.isInteger(result.total) && result.total > maxPages) {
			throw new Error(`PDF 页数 (${result.total}) 超过上限 (${maxPages})。请拆分参考文献页面或直接粘贴参考文献列表。`);
		}
		const text = String((result && result.text) || '');
		return { text, docTitle, pages: totalPages ?? (result && result.total) };
	} finally {
		if (aborted) {
			try {
				aborted.dispose();
			} catch {
				// never mask primary error
			}
		}
		try {
			await parser.destroy();
		} catch {
			// never mask primary error
		}
	}
}

// ── zero-dependency hardened DOCX (OOXML ZIP) extraction ────────────────────

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function validateZipEntryName(name) {
	if (!name || name.includes('\0') || name.startsWith('/') || name.startsWith('\\')) {
		throw new Error(`Invalid DOCX ZIP entry path: ${name}`);
	}
	if (/^[A-Za-z]:/.test(name)) {
		throw new Error(`Invalid DOCX ZIP entry drive path: ${name}`);
	}
	const parts = name.replace(/\\/g, '/').split('/');
	if (parts.some((seg) => seg === '..')) {
		throw new Error(`Invalid DOCX ZIP entry traversal: ${name}`);
	}
	return parts.join('/');
}

/**
 * Parse a ZIP central directory strictly in memory and extract only requested
 * OOXML parts, checking offsets, compression method, encryption, ZIP64,
 * duplicate names, CRC32, uncompressed caps, and compression ratios.
 */
function readZipSelectedParts(buf, wantedParts) {
	const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
	if (bytes.length < 22) throw new Error('Invalid DOCX: file too small to be a ZIP archive');

	// Locate End of Central Directory (0x06054b50) from the end within 65557 bytes.
	const minPos = Math.max(0, bytes.length - 65557);
	let eocdPos = -1;
	for (let i = bytes.length - 22; i >= minPos; i--) {
		if (bytes.readUInt32LE(i) === 0x06054b50) {
			const commentLen = bytes.readUInt16LE(i + 20);
			if (i + 22 + commentLen === bytes.length) {
				eocdPos = i;
				break;
			}
		}
	}
	if (eocdPos < 0) throw new Error('Invalid DOCX: ZIP central directory terminator not found');

	const diskNo = bytes.readUInt16LE(eocdPos + 4);
	const cdDisk = bytes.readUInt16LE(eocdPos + 6);
	const entryCountDisk = bytes.readUInt16LE(eocdPos + 8);
	const entryCountTotal = bytes.readUInt16LE(eocdPos + 10);
	const cdSize = bytes.readUInt32LE(eocdPos + 12);
	const cdOffset = bytes.readUInt32LE(eocdPos + 16);

	if (
		diskNo === 0xffff || cdDisk === 0xffff ||
		entryCountDisk === 0xffff || entryCountTotal === 0xffff ||
		cdSize === 0xffffffff || cdOffset === 0xffffffff
	) {
		throw new Error('Unsupported DOCX: ZIP64 archives are not supported');
	}
	if (diskNo !== 0 || cdDisk !== 0 || entryCountDisk !== entryCountTotal) {
		throw new Error('Unsupported DOCX: multi-disk ZIP archives are not supported');
	}
	if (entryCountTotal > LIMITS.MAX_DOCX_ENTRIES) {
		throw new Error(`Invalid DOCX: too many ZIP entries (${entryCountTotal} > ${LIMITS.MAX_DOCX_ENTRIES})`);
	}
	if (cdOffset + cdSize > eocdPos) {
		throw new Error('Invalid DOCX: ZIP central directory out of bounds');
	}

	const entries = new Map();
	let pos = cdOffset;
	const cdEnd = cdOffset + cdSize;
	for (let idx = 0; idx < entryCountTotal; idx++) {
		if (pos + 46 > cdEnd || bytes.readUInt32LE(pos) !== 0x02014b50) {
			throw new Error('Invalid DOCX: malformed ZIP central directory entry');
		}
		const flags = bytes.readUInt16LE(pos + 8);
		const method = bytes.readUInt16LE(pos + 10);
		const expectedCrc = bytes.readUInt32LE(pos + 16);
		const compressedSize = bytes.readUInt32LE(pos + 20);
		const uncompressedSize = bytes.readUInt32LE(pos + 24);
		const nameLen = bytes.readUInt16LE(pos + 28);
		const extraLen = bytes.readUInt16LE(pos + 30);
		const commentLen = bytes.readUInt16LE(pos + 32);
		const localOffset = bytes.readUInt32LE(pos + 42);

		const nameStart = pos + 46;
		const nextPos = nameStart + nameLen + extraLen + commentLen;
		if (nextPos > cdEnd) throw new Error('Invalid DOCX: ZIP central directory entry truncated');
		if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
			throw new Error('Unsupported DOCX: ZIP64 entry is not supported');
		}
		const rawName = bytes.subarray(nameStart, nameStart + nameLen).toString('utf8');
		const normName = validateZipEntryName(rawName);
		if (entries.has(normName)) {
			throw new Error(`Invalid DOCX: duplicate ZIP entry "${normName}"`);
		}
		entries.set(normName, {
			name: normName,
			flags,
			method,
			expectedCrc,
			compressedSize,
			uncompressedSize,
			localOffset,
		});
		pos = nextPos;
	}

	const extracted = new Map();
	let totalUncompressed = 0;

	for (const partName of wantedParts) {
		const meta = entries.get(partName);
		if (!meta) continue;
		if ((meta.flags & 0x01) !== 0) {
			throw new Error(`Unsupported DOCX: encrypted entry "${partName}"`);
		}
		if (meta.method !== 0 && meta.method !== 8) {
			throw new Error(`Unsupported DOCX: unsupported compression method ${meta.method} for "${partName}"`);
		}
		if (meta.uncompressedSize > LIMITS.MAX_DOCX_XML_BYTES) {
			throw new Error(`Invalid DOCX: part "${partName}" exceeds uncompressed size limit`);
		}
		if (meta.uncompressedSize > 4096 && meta.compressedSize > 0 &&
			meta.uncompressedSize / meta.compressedSize > LIMITS.MAX_DOCX_COMPRESSION_RATIO) {
			throw new Error(`Invalid DOCX: suspicious compression ratio in "${partName}"`);
		}
		const lh = meta.localOffset;
		if (lh + 30 > bytes.length || bytes.readUInt32LE(lh) !== 0x04034b50) {
			throw new Error(`Invalid DOCX: malformed local header for "${partName}"`);
		}
		const lhFlags = bytes.readUInt16LE(lh + 6);
		const lhMethod = bytes.readUInt16LE(lh + 8);
		const lhCrc = bytes.readUInt32LE(lh + 14);
		const lhCompSize = bytes.readUInt32LE(lh + 18);
		const lhUncompSize = bytes.readUInt32LE(lh + 22);
		const lhNameLen = bytes.readUInt16LE(lh + 26);
		const lhExtraLen = bytes.readUInt16LE(lh + 28);
		if (lh + 30 + lhNameLen + lhExtraLen > bytes.length) {
			throw new Error(`Invalid DOCX: local header extends out of bounds for "${partName}"`);
		}
		const lhName = validateZipEntryName(bytes.subarray(lh + 30, lh + 30 + lhNameLen).toString('utf8'));
		if (lhName !== meta.name) {
			throw new Error(`Invalid DOCX: local header name mismatch for "${partName}"`);
		}
		if (lhMethod !== meta.method || (lhFlags & 0x01) !== (meta.flags & 0x01)) {
			throw new Error(`Invalid DOCX: local header flags/method mismatch for "${partName}"`);
		}
		const usesDataDescriptor = (lhFlags & 0x08) !== 0;
		if (!usesDataDescriptor && (
			lhCrc !== meta.expectedCrc ||
			lhCompSize !== meta.compressedSize ||
			lhUncompSize !== meta.uncompressedSize
		)) {
			throw new Error(`Invalid DOCX: local header size/CRC mismatch for "${partName}"`);
		}
		const dataStart = lh + 30 + lhNameLen + lhExtraLen;
		const dataEnd = dataStart + meta.compressedSize;
		if (dataEnd > bytes.length || dataEnd > cdOffset) {
			throw new Error(`Invalid DOCX: entry payload out of bounds for "${partName}"`);
		}
		const comp = bytes.subarray(dataStart, dataEnd);
		let out;
		if (meta.method === 0) {
			out = comp;
		} else {
			out = inflateRawSync(comp, { maxOutputLength: LIMITS.MAX_DOCX_XML_BYTES });
		}
		if (out.length !== meta.uncompressedSize) {
			throw new Error(`Invalid DOCX: uncompressed size mismatch for "${partName}"`);
		}
		if (out.length > 4096 && meta.compressedSize > 0 &&
			out.length / meta.compressedSize > LIMITS.MAX_DOCX_COMPRESSION_RATIO) {
			throw new Error(`Invalid DOCX: inflated size ratio exceeded limit for "${partName}"`);
		}
		if (crc32(out) !== meta.expectedCrc) {
			throw new Error(`Invalid DOCX: CRC32 mismatch for "${partName}"`);
		}
		totalUncompressed += out.length;
		if (totalUncompressed > LIMITS.MAX_DOCX_TOTAL_UNCOMPRESSED) {
			throw new Error('Invalid DOCX: total uncompressed XML exceeds limit');
		}
		extracted.set(partName, out.toString('utf8'));
	}

	return { extracted, entryCount: entries.size };
}

function decodeXmlEntities(s) {
	return String(s || '')
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
			const cp = parseInt(hex, 16);
			return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
		})
		.replace(/&#(\d+);/g, (_, dec) => {
			const cp = parseInt(dec, 10);
			return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
		})
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'");
}

const WORD_NS_URIS = new Set([
	'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
	'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

/**
 * Resolve WordprocessingML tag prefix(es) from actual `xmlns` declarations
 * (supporting standard `w:`, custom prefixes like `x:`, or default namespace).
 */
function detectWordPrefixes(xml) {
	const prefixes = new Set();
	let hasDefaultWordNs = false;
	const nsRe = /\bxmlns(?::([A-Za-z_][\w.-]*))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let m;
	while ((m = nsRe.exec(xml)) !== null) {
		const uri = m[2] !== undefined ? m[2] : m[3];
		if (!WORD_NS_URIS.has(uri)) continue;
		if (m[1]) prefixes.add(m[1]);
		else hasDefaultWordNs = true;
	}
	if (prefixes.size === 0 && !hasDefaultWordNs) prefixes.add('w');
	return { prefixes, hasDefaultWordNs };
}

function isWordTag(rawTagName, localName, nsInfo) {
	const colon = rawTagName.indexOf(':');
	if (colon < 0) return nsInfo.hasDefaultWordNs && rawTagName === localName;
	const prefix = rawTagName.slice(0, colon);
	const local = rawTagName.slice(colon + 1);
	return local === localName && nsInfo.prefixes.has(prefix);
}

/**
 * Bounded, comment-aware, namespace-aware scanner for WordprocessingML XML.
 * Rejects DOCTYPE/ENTITY, ignores XML comments & processing instructions,
 * skips tracked deletions (`del`) and field instructions (`instrText`), and
 * extracts paragraph text cleanly.
 */
function parseWordprocessingXmlParagraphs(xml) {
	if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
		throw new Error('Unsafe DOCX XML: DOCTYPE / ENTITY declarations are rejected');
	}
	const nsInfo = detectWordPrefixes(xml);
	const paragraphs = [];
	let inParagraph = false;
	let inText = false;
	let skipDepth = 0;
	let curLine = '';

	const flushParagraph = () => {
		for (const sub of curLine.split('\n')) {
			const trimmed = sub.replace(/\s+/g, ' ').trim();
			if (trimmed) paragraphs.push(trimmed);
		}
		curLine = '';
	};

	let i = 0;
	const n = xml.length;
	while (i < n) {
		const lt = xml.indexOf('<', i);
		if (lt < 0) {
			if (inParagraph && inText && skipDepth === 0) curLine += decodeXmlEntities(xml.slice(i));
			break;
		}
		if (lt > i && inParagraph && inText && skipDepth === 0) {
			curLine += decodeXmlEntities(xml.slice(i, lt));
		}

		// XML comment `<!-- ... -->`
		if (xml.startsWith('<!--', lt)) {
			const end = xml.indexOf('-->', lt + 4);
			if (end < 0) throw new Error('Malformed DOCX XML: unterminated comment');
			i = end + 3;
			continue;
		}
		// CDATA `<![CDATA[ ... ]]>`
		if (xml.startsWith('<![CDATA[', lt)) {
			const end = xml.indexOf(']]>', lt + 9);
			if (end < 0) throw new Error('Malformed DOCX XML: unterminated CDATA');
			if (inParagraph && inText && skipDepth === 0) curLine += xml.slice(lt + 9, end);
			i = end + 3;
			continue;
		}
		// Processing instruction `<? ... ?>`
		if (xml.startsWith('<?', lt)) {
			const end = xml.indexOf('?>', lt + 2);
			if (end < 0) throw new Error('Malformed DOCX XML: unterminated processing instruction');
			i = end + 2;
			continue;
		}

		// Find matching `>` outside quotes
		let gt = lt + 1;
		let quote = '';
		while (gt < n) {
			const ch = xml[gt];
			if (quote) {
				if (ch === quote) quote = '';
			} else if (ch === '"' || ch === "'") {
				quote = ch;
			} else if (ch === '>') {
				break;
			}
			gt += 1;
		}
		if (gt >= n) throw new Error('Malformed DOCX XML: unterminated tag');

		const tagInner = xml.slice(lt + 1, gt).trim();
		i = gt + 1;
		if (!tagInner) continue;

		const isClosing = tagInner.startsWith('/');
		const isSelfClosing = !isClosing && tagInner.endsWith('/');
		const cleanInner = isClosing
			? tagInner.slice(1).trim()
			: isSelfClosing
				? tagInner.slice(0, -1).trim()
				: tagInner;
		const nameEnd = cleanInner.search(/[\s/]/);
		const tagName = nameEnd < 0 ? cleanInner : cleanInner.slice(0, nameEnd);

		if (isWordTag(tagName, 'del', nsInfo) || isWordTag(tagName, 'instrText', nsInfo)) {
			if (!isSelfClosing) {
				if (isClosing) skipDepth = Math.max(0, skipDepth - 1);
				else skipDepth += 1;
			}
			continue;
		}
		if (skipDepth > 0) continue;

		if (isWordTag(tagName, 'p', nsInfo)) {
			if (isClosing) {
				if (inParagraph) flushParagraph();
				inParagraph = false;
				inText = false;
			} else if (!isSelfClosing) {
				if (inParagraph) flushParagraph();
				inParagraph = true;
				inText = false;
				curLine = '';
			}
			continue;
		}

		if (!inParagraph) continue;

		if (isWordTag(tagName, 't', nsInfo)) {
			if (isClosing) inText = false;
			else if (!isSelfClosing) inText = true;
		} else if (isWordTag(tagName, 'tab', nsInfo)) {
			curLine += ' ';
		} else if (isWordTag(tagName, 'br', nsInfo) || isWordTag(tagName, 'cr', nsInfo)) {
			curLine += '\n';
		}
	}

	if (inParagraph) flushParagraph();
	return paragraphs;
}

/**
 * Extract readable text paragraphs from a `.docx` buffer without external
 * dependencies. Keeps body (`word/document.xml`) separate from endnotes so
 * regular footnotes are never silently merged into a paper's bibliography.
 */
export function extractDocx(buf) {
	const { extracted } = readZipSelectedParts(buf, [
		'word/document.xml',
		'word/endnotes.xml',
		'docProps/core.xml',
	]);
	const docXml = extracted.get('word/document.xml');
	if (!docXml) {
		throw new Error('Invalid DOCX: missing word/document.xml');
	}
	const bodyParagraphs = parseWordprocessingXmlParagraphs(docXml);
	const endnotesXml = extracted.get('word/endnotes.xml');
	const endnotesParagraphs = endnotesXml ? parseWordprocessingXmlParagraphs(endnotesXml) : [];

	let docTitle;
	const coreXml = extracted.get('docProps/core.xml');
	if (coreXml && !/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(coreXml)) {
		const tm = coreXml.match(/<dc:title(?:\s[^>]*)?>([\s\S]*?)<\/dc:title>/);
		if (tm && tm[1].trim()) docTitle = decodeXmlEntities(tm[1]).trim();
	}

	return {
		text: bodyParagraphs.join('\n'),
		endnotesText: endnotesParagraphs.join('\n'),
		docTitle,
	};
}

// ── References section location & entry splitting ───────────────────────────

const SECTION_HEAD_RE = /^\s*(?:#{1,6}\s+)?(?:(?:[0-9]{1,2}(?:\.[0-9]{1,2})?|[IVX]{1,5})[.\s、]+|第\s*[0-9一二三四五六七八九十]+\s*[章节部分]\s*)?(references|bibliography|works cited|cited references|literature cited|参考文献|参考资料|引用文献)\s*[:：]?\s*$/i;

const NEXT_SECTION_EN_RE = /^\s*(?:#{1,6}\s+)?(?:(?:[0-9]{1,2}(?:\.[0-9]{1,2})?|[IVX]{1,5}|[A-Z])[.\s]+)?(?:appendix(?:\s+[A-Z0-9]+)?|appendices|acknowledg(?:e)?ments?|supplementary(?:\s+materials?|\s+information)?|supporting\s+information|author\s+contributions?|data\s+availability|conflicts?\s+of\s+interest|competing\s+interests?|declaration\s+of\s+competing\s+interests?|funding|disclosure|ethics\s+statement)(?:\s*[:.\-–—]\s*.*|\s*)$/i;

const NEXT_SECTION_ZH_RE = /^\s*(?:#{1,6}\s+)?(?:(?:[0-9]{1,2}(?:\.[0-9]{1,2})?|[一二三四五六七八九十]+)[.\s、]+)?(?:致谢|鸣谢|附录|补充材料|作者简介)(?:[\s:：A-Za-z0-9一二三四五六七八九十].*)?$/;

function isNextSectionHeading(line) {
	const s = String(line || '').trim();
	if (!s || s.length > 100) return false;
	// Avoid matching hyphenated prose like "Appendix-only analysis..."
	if (/^(?:#{1,6}\s+)?appendix-/i.test(s)) return false;
	return NEXT_SECTION_EN_RE.test(s) || NEXT_SECTION_ZH_RE.test(s);
}

/** Page-separator lines injected by PDF text extractors (e.g. `-- 2 of 5 --`). */
export const PAGE_SEP_RE = /^\s*(?:-{2,}\s*\d+\s+of\s+\d+\s*-{2,}|(?:page|p\.)\s*\d+(?:\s*(?:of|\/)\s*\d+)?|-+\s*\d+\s*-+)\s*$/i;

const LONE_PAGE_NUMBER_RE = /^\s*\d{1,4}\s*$/;

/**
 * Locate the References section in a document. Scans from the end over the
 * full document (supporting long appendices > 400 lines) and skips empty/TOC
 * hits that have no bibliographic entries following them.
 */
export function findReferencesSection(raw) {
	const lines = String(raw || '').split(/\r?\n/);
	for (let i = lines.length - 1; i >= 0; i--) {
		if (!SECTION_HEAD_RE.test(lines[i])) continue;
		const collected = [];
		for (let j = i + 1; j < lines.length; j++) {
			if (isNextSectionHeading(lines[j])) break;
			collected.push(lines[j]);
		}
		const nonNoise = collected.filter((l) => {
			const t = l.trim();
			return t.length >= 10 && !PAGE_SEP_RE.test(t) && !LONE_PAGE_NUMBER_RE.test(t);
		});
		if (nonNoise.length > 0) return { lines: collected, headingLine: i };
	}
	return null;
}

const COMPOUND_HYPHEN_PREFIXES = new Set([
	'self', 'non', 'co', 'pre', 'post', 're', 'sub', 'multi', 'cross', 'high',
	'low', 'real', 'well', 'two', 'three', 'four', 'end', 'one', 'semi', 'anti',
	'inter', 'intra', 'over', 'under', 'long', 'short', 'large', 'small', 'open',
	'deep', 'fine', 'zero', 'few', 'state', 'time', 'data', 'model', 'physics',
]);

function joinWrappedLine(cur, next) {
	if (!cur) return next;
	// Soft hyphen always rejoins cleanly.
	if (cur.endsWith('\u00ad')) {
		return cur.slice(0, -1) + next;
	}
	// PDF end-of-line word-break hyphenation (`recogni-` + `tion`) when the
	// prefix is not a standard hyphenated compound prefix.
	const hm = cur.match(/([A-Za-z]{2,})-$/);
	if (hm && /^[a-z]/.test(next) && !COMPOUND_HYPHEN_PREFIXES.has(hm[1].toLowerCase())) {
		return cur.slice(0, -1) + next;
	}
	return `${cur} ${next}`;
}

function isEntryStart(l, cur) {
	if (/^\[\d{1,4}\]/.test(l) || /^\(\d{1,4}\)/.test(l) || /^\d{1,4}[.)]\s/.test(l)) return true;
	// Unnumbered Vancouver entries: boundary only after preceding entry has a year.
	if (VANCOUVER_AUTHOR_LEAD_RE.test(l)) return /(?:18|19|20)\d{2}/.test(cur);
	if (detectLineFormat(l) !== 'plain') return true;
	// Chinese GB/plain unnumbered author start: e.g. "何恺明, 张祥雨..." after a complete entry
	if (/^[\u4e00-\u9fff]{2,4}\s*[,，、]\s*[\u4e00-\u9fff]{2,4}/.test(l) && /(?:18|19|20)\d{2}/.test(cur)) return true;
	if (/^[\u4e00-\u9fff]{2,4}\s+等\s*[.。]/.test(l) && /(?:18|19|20)\d{2}/.test(cur)) return true;
	if (/^\p{Lu}[\p{L}'’.-]+,?\s+(?:et al\.?|\p{Lu}\.?\s)/u.test(l) && /(?:18|19|20)\d{2}/.test(cur)) return true;
	if (/^\p{Lu}[\p{L}'’.-]+,?\s+\((?:18|19|20)\d{2}[a-z]?\)/u.test(l)) return true;
	return false;
}

function stripLeadingMarker(l) {
	const m = l.match(/^\s*(?:\[(\d{1,4})\]|\((\d{1,4})\)|(\d{1,4})[.)])\s+/);
	if (!m) return { line: l, origNumber: undefined };
	const num = Number(m[1] || m[2] || m[3]);
	return { line: l.slice(m[0].length), origNumber: Number.isInteger(num) ? num : undefined };
}

/**
 * Detailed entry splitter preserving original raw line (for IEEE/style detection)
 * and collapsing PDF page-break boundaries (blank lines surrounding page
 * separators or lone page numbers) BEFORE joining wrapped lines.
 */
export function splitEntriesDetailed(input) {
	const rawLines = Array.isArray(input) ? input : String(input || '').split(/\r?\n/);
	const normLines = rawLines.map((l) => String(l).replace(/\s+/g, ' ').trim());

	// Remove page-separator / lone-page-number bands together with adjacent blank
	// lines that PDF extractors (e.g. pdf-parse) inject around `-- N of M --`.
	const cleanedLines = [];
	let i = 0;
	while (i < normLines.length) {
		if (!normLines[i]) {
			// Look ahead past consecutive blanks to see if they only frame a page separator.
			let j = i;
			while (j < normLines.length && !normLines[j]) j += 1;
			if (j < normLines.length && (PAGE_SEP_RE.test(normLines[j]) || LONE_PAGE_NUMBER_RE.test(normLines[j]))) {
				while (j < normLines.length && (!normLines[j] || PAGE_SEP_RE.test(normLines[j]) || LONE_PAGE_NUMBER_RE.test(normLines[j]))) {
					j += 1;
				}
				i = j;
				continue;
			}
			cleanedLines.push('');
			i = j;
			continue;
		}
		if (PAGE_SEP_RE.test(normLines[i]) || LONE_PAGE_NUMBER_RE.test(normLines[i])) {
			i += 1;
			while (i < normLines.length && (!normLines[i] || PAGE_SEP_RE.test(normLines[i]) || LONE_PAGE_NUMBER_RE.test(normLines[i]))) {
				i += 1;
			}
			continue;
		}
		cleanedLines.push(normLines[i]);
		i += 1;
	}

	const entries = [];
	let cur = '';
	const push = () => {
		const rawLine = cur.replace(/\s+/g, ' ').trim().slice(0, LIMITS.MAX_ENTRY_CHARS);
		cur = '';
		if (rawLine.length < 10 || PAGE_SEP_RE.test(rawLine) || LONE_PAGE_NUMBER_RE.test(rawLine)) return;
		const { line, origNumber } = stripLeadingMarker(rawLine);
		if (line.length >= 8) entries.push({ line, rawLine, origNumber });
	};
	for (const l of cleanedLines) {
		if (!l) {
			push();
			continue;
		}
		if (cur.length > 0 && isEntryStart(l, cur)) push();
		cur = joinWrappedLine(cur, l);
	}
	push();
	return entries;
}

/** Backward-compatible entry splitter returning cleaned citation strings. */
export function splitEntries(input) {
	return splitEntriesDetailed(input).map((e) => e.line);
}

// ── Identifier, year, author & title extraction ─────────────────────────────

export function normalizeDoi(raw) {
	if (typeof raw !== 'string') return undefined;
	let s = raw.trim();
	s = s.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
	s = s.replace(/^doi\s*:\s*/i, '');
	s = s.trim();
	// Strip unbalanced trailing punctuation often glued to DOIs in prose.
	while (/[.,;:!?'"\u3002\uff0c\uff1b]$/.test(s)) s = s.slice(0, -1);
	while ((s.endsWith(')') && (s.match(/\(/g) || []).length < (s.match(/\)/g) || []).length) ||
		(s.endsWith(']') && (s.match(/\[/g) || []).length < (s.match(/\]/g) || []).length)) {
		s = s.slice(0, -1);
	}
	return /^10\.\d{4,9}\/\S+$/.test(s) ? s : undefined;
}

export function normalizeArxivId(raw) {
	if (typeof raw !== 'string') return undefined;
	const s = raw.trim().replace(/^https?:\/\/arxiv\.org\/(?:abs|pdf)\//i, '').replace(/\.pdf$/i, '').replace(/^arXiv\s*:\s*/i, '');
	const mNew = s.match(/^(\d{4}\.\d{4,5})(v\d+)?$/i);
	if (mNew) return { full: `${mNew[1]}${mNew[2] ? mNew[2].toLowerCase() : ''}`, base: mNew[1] };
	const mOld = s.match(/^([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?$/i);
	if (mOld) return { full: `${mOld[1]}${mOld[2] ? mOld[2].toLowerCase() : ''}`, base: mOld[1] };
	return undefined;
}

export function extractIdentifiers(text) {
	const s = String(text || '');
	const out = {};

	const doiMatch =
		s.match(/https?:\/\/(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[^\s"'<>]+)/i) ||
		s.match(/\bdoi\s*[:\s]\s*(10\.\d{4,9}\/[^\s"'<>]+)/i) ||
		s.match(/\b(10\.\d{4,9}\/[^\s"'<>]+)/);
	if (doiMatch) {
		const d = normalizeDoi(doiMatch[1]);
		if (d) out.doi = d;
	}

	const arxivMatch =
		s.match(/https?:\/\/arxiv\.org\/(?:abs|pdf)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)/i) ||
		s.match(/\barXiv\s*[:\s]\s*((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)/i) ||
		s.match(/10\.48550\/arXiv\.(\d{4}\.\d{4,5}(?:v\d+)?)/i);
	if (arxivMatch) {
		const norm = normalizeArxivId(arxivMatch[1]);
		if (norm) {
			out.arxivId = norm.full;
			out.arxivBaseId = norm.base;
		}
	}

	const pmidMatch =
		s.match(/\bPMID\s*[:#]?\s*(\d{5,9})\b/i) ||
		s.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{5,9})\b/i);
	if (pmidMatch) out.pmid = pmidMatch[1];

	return out;
}

/**
 * Extract the publication year with position/context priority so a year inside
 * the title (e.g., "Survey of 2018 methods... 2021") does not shadow the real
 * publication year.
 */
export function extractPublicationYear(line) {
	const s = String(line || '')
		.replace(/https?:\/\/\S+/gi, ' ')
		.replace(/\b10\.\d{4,9}\/\S+/g, ' ')
		.replace(/\barXiv\s*:\s*\S+/gi, ' ')
		.replace(/\bPMID\s*[:#]?\s*\d+/gi, ' ');

	// 1. Parenthetical year: "(2017)" or "(2017a)"
	const paren = s.match(/\(((?:18|19|20)\d{2})[a-z]?\)/);
	if (paren) return Number(paren[1]);

	// 2. Year immediately preceding volume/issue/pages (Vancouver/GB/ACS/IEEE): "2017;30:" or "2017, 30(4):"
	const volYear = s.match(/[.,;]\s*((?:18|19|20)\d{2})\s*[;,]\s*\d{1,5}(?:\s*\(\d+\)|\s*:\s*\d+)?/);
	if (volYear) return Number(volYear[1]);

	// 3. Year near the end of the citation: ", 2017." or ". 2017."
	const tailYear = s.match(/[.,;:\s]((?:18|19|20)\d{2})\s*[.,;]?\s*$/);
	if (tailYear) return Number(tailYear[1]);

	// 4. Fallback: prefer the LAST standalone 4-digit year in the line (usually publication year).
	const all = [...s.matchAll(/\b((?:18|19|20)\d{2})\b/g)];
	if (all.length > 0) return Number(all[all.length - 1][1]);
	return undefined;
}

const SURNAME_PARTICLES = new Set([
	'van', 'von', 'der', 'den', 'de', 'del', 'della', 'di', 'du', 'la', 'le',
	'da', 'dos', 'das', 'do', 'st', 'st.', 'san', 'santa', 'al', 'el', 'bin', 'ibn',
]);

/**
 * Extract the first author's surname from a BibTeX `author` field.
 * Handles `Family, Given`, `von Family, Jr., Given`, `Given [Middle] Family`,
 * CJK names, and institutional brace-wrapped names.
 */
export function firstAuthorFrom(authors) {
	const raw = String(authors || '').trim();
	if (!raw) return undefined;
	const first = raw.split(/\s+and\s+/i)[0].trim();
	if (!first) return undefined;
	// Institutional / corporate author wrapped in braces: `{World Health Organization}`
	if (/^\{[^{}]+\}$/.test(first) && /\s/.test(first)) return undefined;
	const cleaned = cleanLatex(first);
	if (!cleaned) return undefined;
	if (CJK_RE.test(cleaned) && !/\s/.test(cleaned)) return cleaned;
	if (cleaned.includes(',')) {
		const family = cleaned.slice(0, cleaned.indexOf(',')).trim();
		return family || undefined;
	}
	const [family] = splitName({ name: cleaned });
	return family || undefined;
}

/**
 * Extract leading first-author surname from a plain citation line.
 * Supports Chinese names, IEEE (`A. Vaswani,`), APA (`Vaswani, A.`),
 * Vancouver (`Vaswani A,`), GB (`VASWANI A,`), and accented Unicode surnames.
 */
export function leadingAuthor(line) {
	const s = String(line || '').trim();
	if (!s) return undefined;

	// CJK first author: "何恺明, 张祥雨..." / "何恺明 等." / "何恺明."
	const cjk = s.match(/^([\u4e00-\u9fff]{2,4})(?:\s*[,，、.。]|\s+等)/);
	if (cjk) return cjk[1];

	// IEEE initials-first: "A. Vaswani," / "A. N. Gomez," / "K. He et al.,"
	const ieee = s.match(/^(?:\p{Lu}\.(?:\s*\p{Lu}\.)*)\s+((?:(?:van|von|de|del|della|di|du|la|le|da|dos|das|der|den)\s+)*\p{Lu}[\p{L}'’-]+)\s*(?:,|and\b|et al\.?)/iu);
	if (ieee) return ieee[1].trim();

	// Standard surname-first ("Last, F." / "Last F." / "VASWANI A," / "van der Waals, J.")
	const m = s.match(/^((?:(?:van|von|de|del|della|di|du|la|le|da|dos|das|der|den)\s+)*\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}\.?)?(?:\s+\p{Lu}[\p{L}'’.-]+){0,2})\s*[,;(]/u);
	if (!m) return undefined;
	const words = m[1].split(/\s+/).filter(Boolean);
	// Drop trailing 1-3 uppercase initials: "VASWANI A" / "García AB" → surname
	while (words.length > 1 && /^(?:\p{Lu}\.?|\p{Lu}{1,3})$/u.test(words[words.length - 1])) {
		words.pop();
	}
	if (words.length === 0) return undefined;
	// Preserve multi-word particles before the surname
	let start = words.length - 1;
	while (start > 0 && SURNAME_PARTICLES.has(words[start - 1].toLowerCase())) start -= 1;
	return words.slice(start).join(' ');
}

function extractListedSurnames(rawAuthors, isBib) {
	const s = String(rawAuthors || '').trim();
	if (!s) return { surnames: [], hasEtAl: false };
	const hasEtAl = /\b(?:et\s+al\.?|and\s+others)\b|等/i.test(s);
	const parts = isBib ? s.split(/\s+and\s+/i) : s.split(/\s*(?:;|,(?=\s*(?:\p{Lu}|[\u4e00-\u9fff]))|、|，|\band\b|&)\s*/u);
	const surnames = [];
	for (const part of parts) {
		const p = part.trim();
		if (!p || /^(?:et\s+al\.?|others|等)$/i.test(p)) continue;
		if (isBib) {
			const fa = firstAuthorFrom(p);
			if (fa) surnames.push(fa);
		} else {
			if (CJK_RE.test(p) && /^[\u4e00-\u9fff]{2,4}$/.test(p)) {
				surnames.push(p);
			} else if (/^\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}{1,3})?$/u.test(p)) {
				surnames.push(p.split(/\s+/)[0]);
			}
		}
		if (surnames.length >= 8) break;
	}
	return { surnames, hasEtAl };
}

function extractPlainBiblioHints(line) {
	const out = {};
	const clean = String(line || '')
		.replace(/https?:\/\/\S+/gi, ' ')
		.replace(/\b10\.\d{4,9}\/\S+/g, ' ');
	// Vancouver / GB: "2017;30(4):5998-6008" or "2016, 39(4): 771-785"
	const m = clean.match(/(?:18|19|20)\d{2}\s*[;,]\s*(\d{1,5})(?:\s*\((\d{1,4})\))?\s*:\s*([A-Za-z]?\d+(?:\s*[-–—]\s*[A-Za-z]?\d+)?)/);
	if (m) {
		out.volume = m[1];
		if (m[2]) out.issue = m[2];
		out.pages = m[3].replace(/\s*[–—]\s*/g, '-').replace(/\s+/g, '');
		return out;
	}
	// IEEE: "vol. 30, no. 4, pp. 5998-6008"
	const volM = clean.match(/\bvol\.?\s*(\d{1,5})\b/i);
	if (volM) out.volume = volM[1];
	const issM = clean.match(/\bno\.?\s*(\d{1,4})\b/i);
	if (issM) out.issue = issM[1];
	const ppM = clean.match(/\bpp?\.?\s*([A-Za-z]?\d+(?:\s*[-–—]\s*[A-Za-z]?\d+)?)\b/i);
	if (ppM) out.pages = ppM[1].replace(/\s*[–—]\s*/g, '-').replace(/\s+/g, '');
	return out;
}

/**
 * Best-effort title extraction from a plain reference line, tuned per style.
 * Strips trailing DOI/URLs first so punctuation inside links does not break
 * sentence detection.
 */
export function guessTitleFromLine(line) {
	const raw0 = String(line || '').trim();
	if (!raw0) return undefined;
	const fmt = detectLineFormat(raw0);
	const t0 = raw0
		.replace(/^\s*(?:\[\d{1,4}\]|\(\d{1,4}\)|\d{1,4}[.)])\s+/, '')
		.replace(/\s*(?:https?:\/\/\S+|doi\s*:\s*\S+|DOI\s*:\s*\S+|arXiv\s*:\s*\S+|PMID\s*[:#]?\s*\d+)\.?\s*$/gi, '')
		.trim();

	// 1) GB/T 7714: title sits between author block and [J]/[M]/[C]/[D]/[EB/OL]...
	if (fmt === 'gb') {
		const m = t0.match(/^[^.\n]{0,200}?\.\s*([^\[\n]{2,240}?)\[(?:J|M|D|C|R|N|P|S|Z|CP|DB|EB|OL)(?:\/[A-Z]+)?\]\s*[.,]?\s*/i);
		if (m) {
			const cand = m[1].trim();
			const minLen = CJK_RE.test(cand) ? 3 : 5;
			if (cand.length >= minLen) return cand;
		}
	}

	// 2) Quoted title (IEEE / MLA / Chicago)
	let m = t0.match(/["“]([^"”]{5,300})["”]/);
	if (m) {
		const q = m[1].trim().replace(/[.,;:]+$/, '');
		if (q.length >= 5) return q;
	}

	// 2b) Harvard single-quoted title
	if (fmt === 'harvard') {
		m = t0.match(/['‘]([^'’]{5,300})['’]/);
		if (m) {
			const q = m[1].trim().replace(/[.,;:]+$/, '');
			if (q.length >= 5) return q;
		}
	}

	let t = t0;

	// 3) Strip Vancouver author leads even if punctuation fell back to plain.
	if (fmt === 'vancouver' || fmt === 'plain') {
		while ((m = t.match(VANCOUVER_AUTHOR_LEAD_RE))) {
			t = t.slice(m[0].length);
			if (m[1] === '.') break;
		}
	}

	// 4) ACS author block: "Last, F. F.; Last, F. F. "
	if (fmt === 'acs') {
		m = t.match(/^\p{Lu}[\p{L}'’.-]+,?\s+\p{Lu}\.+(?:\s+\p{Lu}\.+)*(?:\s*;\s*\p{Lu}[\p{L}'’.-]+,?\s+\p{Lu}\.+(?:\s+\p{Lu}\.+)*)*\s+([\s\S]*)$/u);
		if (m) t = m[1];
	}

	// 4b) Chinese author block without [J] marker: "何恺明, 张祥雨, 等. 标题. 期刊, 2016."
	if (fmt === 'plain' && CJK_RE.test(t)) {
		const cm = t.match(/^(?:[\u4e00-\u9fff]{2,4}(?:\s*[,，、]\s*[\u4e00-\u9fff]{2,4})*(?:\s*[,，、]?\s*等)?)\s*[.。]\s*([\s\S]+)$/);
		if (cm) t = cm[1];
	}

	// Author-block strip can leave a leading "et al." fragment
	if (/^(?:et al\.?|et alia|and others|and co\.?)\b/i.test(t)) {
		t = t.replace(/^(?:et al\.?|et alia|and others|and co\.?)\s+/i, '');
	}

	// 5) Parenthetical "(year)" (APA / Harvard)
	m = t.match(/^[^\n]*?\((?:18|19|20)\d{2}[a-z]?\)\s*\.?\s+([\p{Lu}\u3400-\u9fff][\s\S]*)$/u);
	if (m) {
		t = m[1];
	} else {
		m = t.match(/^\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}\.?)?(?:\s+(?:and|&)\s+[\p{L}'’.-]+(?:\s+\p{Lu}\.?)?)*,?\s+(?:(?:18|19|20)\d{2}[a-z]?)[.,;:]?\s+([\p{Lu}\u3400-\u9fff][\s\S]*)$/u);
		if (m) t = m[1];
	}

	// Trailing venue clause after a sentence end: "...recognition. In CVPR."
	t = t
		.replace(/\.\s*(?:In|At)\s*:\s*[\p{Lu}\u3400-\u9fff][\s\S]*$/iu, '.')
		.replace(/\.\s*(?:In|At)\s+[\p{Lu}\u3400-\u9fff][\s\S]*$/iu, '.')
		.trim();

	// Keep the first sentence, skipping internal abbreviations.
	const stripped = t.replace(/[.。]$/, '');
	t = stripped;
	if (CJK_RE.test(stripped) && /[。.]/.test(stripped)) {
		const idx = stripped.search(/[。.]\s*/);
		if (idx >= 3) t = stripped.slice(0, idx);
	} else {
		for (const boundary of stripped.matchAll(/\.\s+/g)) {
			const prefix = stripped.slice(0, boundary.index + 1);
			if (/(?:\bet al|\be\.g|\bi\.e|\bJr|\bSr|\bFig|\bFigs|\bEq|\bEqs|\bDr|\bProf|\bvs|\bNo|\bSt|\bVol|\bU\.S|\b[A-Z])\.$/i.test(prefix)) {
				continue;
			}
			t = stripped.slice(0, boundary.index);
			break;
		}
	}

	const minLen = CJK_RE.test(t) ? 3 : 10;
	return t.length >= minLen ? t : undefined;
}

function entryToRef(entry) {
	const { line, rawLine, origNumber } = typeof entry === 'string'
		? { line: entry, rawLine: entry, origNumber: undefined }
		: entry;
	const ref = {
		line,
		rawLine,
		isBib: false,
		hasEtAl: /\b(?:et\s+al\.?|and\s+others)\b|等/i.test(line),
	};
	if (origNumber !== undefined) ref.origNumber = origNumber;
	const year = extractPublicationYear(line);
	if (year !== undefined) ref.year = year;
	const fa = leadingAuthor(line);
	if (fa) {
		ref.firstAuthor = fa;
		ref.authorSource = 'heuristic';
	}
	const ids = extractIdentifiers(line);
	if (ids.doi) ref.doi = ids.doi;
	if (ids.arxivId) {
		ref.arxivId = ids.arxivId;
		ref.arxivBaseId = ids.arxivBaseId;
	}
	if (ids.pmid) ref.pmid = ids.pmid;
	const hints = extractPlainBiblioHints(line);
	if (hints.volume) ref.volume = hints.volume;
	if (hints.issue) ref.issue = hints.issue;
	if (hints.pages) ref.pages = hints.pages;
	return ref;
}

// ── TeX & BibTeX parsing ────────────────────────────────────────────────────

function stripTexComments(raw) {
	return String(raw || '')
		.split(/\r?\n/)
		.map((line) => {
			for (let i = 0; i < line.length; i++) {
				if (line[i] === '%') {
					let backslashes = 0;
					for (let k = i - 1; k >= 0 && line[k] === '\\'; k--) backslashes += 1;
					if (backslashes % 2 === 0) return line.slice(0, i);
				}
			}
			return line;
		})
		.join('\n');
}

function texBibliographyBlock(raw) {
	const cleaned = stripTexComments(raw);
	const m = cleaned.match(/\\begin\{thebibliography\}[\s\S]*?\\end\{thebibliography\}/);
	if (!m) return null;
	const items = [];
	const re = /\\bibitem(?:\[[^\]]*\])?\s*\{[^}]*\}([\s\S]*?)(?=\\bibitem|\\end\{thebibliography\})/g;
	let bm;
	while ((bm = re.exec(m[0])) !== null) {
		const body = cleanLatex(bm[1]);
		if (body.trim().length >= 5) items.push(body.trim());
	}
	return items.length ? items : null;
}

function texBibliographyNames(raw) {
	const cleaned = stripTexComments(raw);
	const names = [];
	const seen = new Set();
	const re = /\\(?:bibliography|addbibresource)(?:\[[^\]]*\])?\s*\{([^}]+)\}/g;
	let m;
	while ((m = re.exec(cleaned)) !== null) {
		for (const part of m[1].split(',')) {
			const s = part.trim();
			if (s && !seen.has(s)) {
				seen.add(s);
				names.push(s);
				if (names.length >= LIMITS.MAX_TEX_BIB_FILES) return names;
			}
		}
	}
	return names.length > 0 ? names : null;
}

/**
 * Resolve a TeX-referenced `.bib` name strictly inside the canonical `.tex`
 * project directory root. Rejects absolute paths, drive prefixes, UNC paths,
 * ADS colons, `..` traversal, and symlink/junction escapes outside `rootReal`.
 */
export function resolveTexBibPath(rawName, texDir) {
	const name = String(rawName || '').trim();
	if (!name || name.includes('\0')) return { ok: false, reason: 'invalid name' };
	if (isAbsolute(name) || /^[A-Za-z]:/.test(name) || name.startsWith('\\\\') || name.includes(':')) {
		return { ok: false, reason: 'disallowed path outside TeX directory' };
	}
	let rootReal;
	try {
		rootReal = realpathSync(texDir);
	} catch {
		return { ok: false, reason: 'TeX directory unreadable' };
	}
	const candidates = name.toLowerCase().endsWith('.bib') ? [name] : [`${name}.bib`, name];
	for (const relName of candidates) {
		const joined = resolve(rootReal, relName);
		const relBefore = relative(rootReal, joined);
		if (relBefore.startsWith('..') || isAbsolute(relBefore)) {
			return { ok: false, reason: 'path traversal outside TeX directory' };
		}
		try {
			const realCand = realpathSync(joined);
			const relAfter = relative(rootReal, realCand);
			if (relAfter.startsWith('..') || isAbsolute(relAfter)) {
				return { ok: false, reason: 'symlink escape outside TeX directory' };
			}
			const st = statSync(realCand);
			if (st.isFile()) return { ok: true, path: realCand };
		} catch {
			// try next candidate
		}
	}
	return { ok: false, reason: 'not found' };
}

/**
 * Scan `@type{ ... }` BibTeX entries with bounded brace depth, supporting
 * `@string` macros, `#` concatenation, hyphenated field names, and nested
 * braces/quotes.
 */
export function parseBibtex(text) {
	const s = String(text || '');
	const entries = [];
	const macros = new Map();
	let i = 0;

	while (i < s.length) {
		// Skip whitespace and top-level `%` comments
		while (i < s.length) {
			if (/\s/.test(s[i])) {
				i += 1;
			} else if (s[i] === '%') {
				const nl = s.indexOf('\n', i);
				i = nl < 0 ? s.length : nl + 1;
			} else {
				break;
			}
		}
		const at = s.indexOf('@', i);
		if (at < 0) break;
		const typeMatch = /^([A-Za-z]+)/.exec(s.slice(at + 1, at + 32));
		if (!typeMatch) {
			i = at + 1;
			continue;
		}
		const type = typeMatch[1].toLowerCase();
		let p = at + 1 + typeMatch[1].length;
		while (p < s.length && /\s/.test(s[p])) p += 1;
		const openChar = s[p];
		if (openChar !== '{' && openChar !== '(') {
			i = at + 1;
			continue;
		}
		const closeChar = openChar === '{' ? '}' : ')';

		let depth = 0;
		let j = p;
		let inQuote = false;
		for (; j < s.length; j++) {
			const ch = s[j];
			if (ch === '\\' && j + 1 < s.length) {
				j += 1;
				continue;
			}
			if (ch === '"' && depth === 1) {
				inQuote = !inQuote;
				continue;
			}
			if (!inQuote) {
				if (ch === openChar) {
					depth += 1;
					if (depth > LIMITS.MAX_BIB_DEPTH) break;
				} else if (ch === closeChar) {
					depth -= 1;
					if (depth === 0) break;
				}
			}
		}
		const body = s.slice(p + 1, j);
		i = j < s.length ? j + 1 : s.length;

		if (type === 'comment' || type === 'preamble') continue;
		if (type === 'string') {
			const kv = parseBibFields(body, macros);
			for (const [k, v] of Object.entries(kv)) macros.set(k.toLowerCase(), v);
			continue;
		}
		const comma = body.indexOf(',');
		const key = (comma > 0 ? body.slice(0, comma) : body).trim();
		const fieldText = comma > 0 ? body.slice(comma + 1) : '';
		entries.push({ type, key, fields: parseBibFields(fieldText, macros) });
	}
	return entries;
}

function parseBibValueToken(s, start, macros) {
	let i = start;
	while (i < s.length && /\s/.test(s[i])) i += 1;
	if (i >= s.length) return { value: '', next: i };

	if (s[i] === '{') {
		let depth = 0;
		let j = i;
		for (; j < s.length; j++) {
			if (s[j] === '\\' && j + 1 < s.length) {
				j += 1;
				continue;
			}
			if (s[j] === '{') {
				depth += 1;
				if (depth > LIMITS.MAX_BIB_DEPTH) break;
			} else if (s[j] === '}') {
				depth -= 1;
				if (depth === 0) break;
			}
		}
		return { value: s.slice(i + 1, j), next: j < s.length ? j + 1 : s.length };
	}

	if (s[i] === '"') {
		let depth = 0;
		let j = i + 1;
		for (; j < s.length; j++) {
			if (s[j] === '\\' && j + 1 < s.length) {
				j += 1;
				continue;
			}
			if (s[j] === '{') depth += 1;
			else if (s[j] === '}' && depth > 0) depth -= 1;
			else if (s[j] === '"' && depth === 0) break;
		}
		return { value: s.slice(i + 1, j), next: j < s.length ? j + 1 : s.length };
	}

	let j = i;
	while (j < s.length && !/[\s,#}]/.test(s[j])) j += 1;
	const token = s.slice(i, j).trim();
	const expanded = macros && macros.has(token.toLowerCase()) ? macros.get(token.toLowerCase()) : token;
	return { value: expanded, next: j };
}

function parseBibFields(text, macros) {
	const fields = {};
	const s = String(text || '');
	let i = 0;
	while (i < s.length) {
		while (i < s.length && /[\s,]/.test(s[i])) i += 1;
		if (i >= s.length) break;
		const nameStart = i;
		while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i += 1;
		const fieldName = s.slice(nameStart, i).toLowerCase();
		while (i < s.length && /\s/.test(s[i])) i += 1;
		if (!fieldName || s[i] !== '=') {
			// Advance past unexpected token to guarantee linear progress
			const nextComma = s.indexOf(',', i);
			if (nextComma < 0) break;
			i = nextComma + 1;
			continue;
		}
		i += 1; // skip '='
		let fullVal = '';
		let first = true;
		while (i < s.length) {
			const tok = parseBibValueToken(s, i, macros);
			fullVal += tok.value;
			i = tok.next;
			while (i < s.length && /\s/.test(s[i])) i += 1;
			if (s[i] === '#') {
				i += 1;
				first = false;
				continue;
			}
			if (first && tok.next === i) break;
			break;
		}
		fields[fieldName] = fullVal.trim();
	}
	return fields;
}

function entriesToRefs(entries) {
	return entries.map((e) => {
		const title = cleanLatex(e.fields.title || '');
		const authorsRaw = e.fields.author || '';
		const authors = cleanLatex(authorsRaw);
		const ref = {
			line: title ? `${title} [${e.key}]` : `[${e.key}]`,
			rawLine: title ? `${title} [${e.key}]` : `[${e.key}]`,
			title: title || undefined,
			authors,
			isBib: true,
			key: e.key,
			bibType: e.type,
		};
		const yearMatch = String(e.fields.year || '').match(/(18|19|20)\d{2}/) ||
			String(e.fields.date || '').match(/(18|19|20)\d{2}/);
		if (yearMatch) ref.year = Number(yearMatch[0]);
		const fa = firstAuthorFrom(authorsRaw);
		if (fa) {
			ref.firstAuthor = fa;
			ref.authorSource = 'bibtex';
		}
		const { surnames, hasEtAl } = extractListedSurnames(authorsRaw, true);
		if (surnames.length > 0) ref.authorsListed = surnames;
		ref.hasEtAl = hasEtAl;

		const venue = cleanLatex(e.fields.journal || e.fields.journaltitle || e.fields.booktitle || e.fields.publisher || e.fields.school || '');
		if (venue) ref.venue = venue;
		if (e.fields.volume) ref.volume = cleanLatex(e.fields.volume);
		if (e.fields.number || e.fields.issue) ref.issue = cleanLatex(e.fields.number || e.fields.issue);
		if (e.fields.pages) ref.pages = cleanLatex(e.fields.pages).replace(/\s*--?\s*/g, '-');

		const doi = normalizeDoi(e.fields.doi || '') || extractIdentifiers(e.fields.url || '').doi;
		if (doi) ref.doi = doi;

		const eprint = e.fields.eprint || '';
		const archivePrefix = String(e.fields.archiveprefix || e.fields['archive-prefix'] || '').toLowerCase();
		const arxivFromEprint = archivePrefix === 'arxiv' || /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(eprint.trim())
			? normalizeArxivId(eprint)
			: undefined;
		const arxivIds = arxivFromEprint || extractIdentifiers(`${e.fields.url || ''} ${e.fields.note || ''} ${venue}`);
		if (arxivFromEprint) {
			ref.arxivId = arxivFromEprint.full;
			ref.arxivBaseId = arxivFromEprint.base;
		} else if (arxivIds.arxivId) {
			ref.arxivId = arxivIds.arxivId;
			ref.arxivBaseId = arxivIds.arxivBaseId;
		}

		const pmid = (e.fields.pmid && /^\d{5,9}$/.test(e.fields.pmid.trim()) ? e.fields.pmid.trim() : undefined) ||
			extractIdentifiers(`${e.fields.url || ''} ${e.fields.note || ''}`).pmid;
		if (pmid) ref.pmid = pmid;

		return ref;
	});
}

// ── Guard against feeding full body prose into third-party APIs ─────────────

function looksLikeReferenceLine(line) {
	if (detectLineFormat(line) !== 'plain') return true;
	if (/\b10\.\d{4,9}\/\S+|\barXiv\s*:|\bPMID\s*:/i.test(line)) return true;
	const stripped = String(line || '').replace(/^\s*(?:\[\d{1,4}\]|\(\d{1,4}\)|\d{1,4}[.)])\s+/, '');
	const hasYear = /\b(?:18|19|20)\d{2}[a-z]?\b/.test(stripped);
	const hasAuthorOrPub = Boolean(leadingAuthor(stripped)) ||
		/\bpp?\.?\s*\d+|\bvol\.?\s*\d+|\d+\s*\(\d+\)\s*:|\bet al\.?\b|\bProc\.|\bProceedings\b|\bJournal\b|\bTransactions\b|\bIEEE\b|\bACM\b|学报|期刊/i.test(stripped);
	return hasYear && hasAuthorOrPub;
}

function looksLikeFullPaperWithoutRefsSection(raw, entries) {
	const rawLines = String(raw || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
	if (raw.length < 4000 && rawLines.length < 30) return false;
	if (entries.length === 0) return false;
	let refLike = 0;
	for (const e of entries) {
		if (looksLikeReferenceLine(e.rawLine)) refLike += 1;
	}
	return refLike / entries.length < 0.25;
}

/**
 * Extract individual references from one document or pasted text.
 *
 * @param text - document text (or pasted reference list)
 * @param kind - 'pdf' | 'docx' | 'bibtex' | 'tex' | 'text' | null (auto)
 * @param dir - directory of the source file (for resolving `.bib` names)
 * @param opts - optional `{ endnotesText }` for DOCX fallback
 */
export function extractReferences(text, kind, dir, opts = {}) {
	const raw = String(text || '');
	if (raw.length > LIMITS.MAX_TEXT_CHARS) {
		throw new Error(`Input text exceeds limit (${raw.length} > ${LIMITS.MAX_TEXT_CHARS} chars).`);
	}
	const effectiveKind = kind || (/@[A-Za-z]+\s*[{(]/.test(raw) ? 'bibtex' : 'text');

	if (effectiveKind === 'bibtex') {
		const entries = parseBibtex(raw);
		if (entries.length > 0) return { refs: entriesToRefs(entries), extraction: 'bibtex' };
	}

	if (effectiveKind === 'tex') {
		const block = texBibliographyBlock(raw);
		if (block) return { refs: block.map((line) => entryToRef({ line, rawLine: line })), extraction: 'tex-bibliography' };
		const bibNames = texBibliographyNames(raw);
		if (bibNames && dir) {
			const merged = [];
			const seenKeys = new Set();
			const duplicateKeys = [];
			const loadedFiles = [];
			const missingFiles = [];
			const blockedFiles = [];

			for (const name of bibNames) {
				const resolved = resolveTexBibPath(name, dir);
				if (!resolved.ok) {
					if (resolved.reason.includes('outside') || resolved.reason.includes('traversal') || resolved.reason.includes('symlink')) {
						blockedFiles.push(`${name} (${resolved.reason})`);
					} else {
						missingFiles.push(name);
					}
					continue;
				}
				try {
					const parsed = parseBibtex(readTextSmart(resolved.path));
					loadedFiles.push(basename(resolved.path));
					for (const entry of parsed) {
						if (entry.key && seenKeys.has(entry.key)) {
							duplicateKeys.push(entry.key);
							continue;
						}
						if (entry.key) seenKeys.add(entry.key);
						merged.push(entry);
					}
				} catch {
					missingFiles.push(name);
				}
			}

			const noteParts = [];
			if (loadedFiles.length > 0) noteParts.push(`从 ${loadedFiles.join(', ')} 读取 BibTeX 条目`);
			if (missingFiles.length > 0) noteParts.push(`未找到: ${missingFiles.join(', ')}`);
			if (blockedFiles.length > 0) noteParts.push(`已拒绝越界路径: ${blockedFiles.join(', ')}`);
			if (duplicateKeys.length > 0) noteParts.push(`跳过重复 key: ${duplicateKeys.slice(0, 5).join(', ')}${duplicateKeys.length > 5 ? '…' : ''}`);

			if (merged.length > 0) {
				return {
					refs: entriesToRefs(merged),
					extraction: 'bibtex-via-tex',
					note: noteParts.join('；'),
				};
			}
			return {
				refs: [],
				extraction: 'tex-bibliography',
				note: noteParts.join('；') || `找到 \\bibliography{${bibNames.join(', ')}} 但没有找到对应的 .bib 文件`,
			};
		}
		// fall through to section/plain scan
	}

	const section = findReferencesSection(raw);
	if (section) {
		const detailed = splitEntriesDetailed(section.lines);
		const refs = detailed.map(entryToRef);
		const extraction = effectiveKind === 'docx' ? 'docx-references-section' : 'references-section';
		if (refs.length > 0) return { refs, extraction };
		return { refs: [], extraction, note: '定位到了 References 章节,但没有解析出任何条目' };
	}

	// DOCX fallback: only inspect endnotes if body had no References section and
	// endnotes explicitly look like bibliographic entries.
	if (effectiveKind === 'docx' && opts.endnotesText) {
		const endSec = findReferencesSection(opts.endnotesText);
		const endDetailed = splitEntriesDetailed(endSec ? endSec.lines : opts.endnotesText);
		const refLike = endDetailed.filter((e) => looksLikeReferenceLine(e.rawLine));
		if (endDetailed.length > 0 && refLike.length / endDetailed.length >= 0.5) {
			return {
				refs: endDetailed.map(entryToRef),
				extraction: 'docx-endnotes',
				note: '正文未找到 References 章节，已从 DOCX 尾注 (endnotes) 提取候选文献',
			};
		}
	}

	const detailed = splitEntriesDetailed(raw);
	if (looksLikeFullPaperWithoutRefsSection(raw, detailed)) {
		return {
			refs: [],
			extraction: effectiveKind === 'docx' ? 'docx-plain-lines' : 'plain-lines',
			note: '未在文档中定位到 References / 参考文献 章节，且正文不像纯文献列表；为避免误查正文，请确认参考文献章节标题或直接粘贴文献列表。',
		};
	}

	return {
		refs: detailed.map(entryToRef),
		extraction: effectiveKind === 'docx' ? 'docx-plain-lines' : 'plain-lines',
	};
}

// ── LaTeX cleanup with Unicode accent preservation ──────────────────────────

const LATEX_ACCENTS = {
	"'": { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', y: 'ý', c: 'ć', n: 'ń', s: 'ś', z: 'ź', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú', Y: 'Ý', C: 'Ć', N: 'Ń', S: 'Ś', Z: 'Ź' },
	'`': { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù', A: 'À', E: 'È', I: 'Ì', O: 'Ò', U: 'Ù' },
	'^': { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û', A: 'Â', E: 'Ê', I: 'Î', O: 'Ô', U: 'Û' },
	'"': { a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', y: 'ÿ', A: 'Ä', E: 'Ë', I: 'Ï', O: 'Ö', U: 'Ü' },
	'~': { a: 'ã', n: 'ñ', o: 'õ', A: 'Ã', N: 'Ñ', O: 'Õ' },
	c: { c: 'ç', C: 'Ç', s: 'ş', S: 'Ş' },
	v: { c: 'č', s: 'š', z: 'ž', r: 'ř', C: 'Č', S: 'Š', Z: 'Ž', R: 'Ř' },
	u: { a: 'ă', g: 'ğ', A: 'Ă', G: 'Ğ' },
	'=': { a: 'ā', e: 'ē', i: 'ī', o: 'ō', u: 'ū', A: 'Ā', E: 'Ē', I: 'Ī', O: 'Ō', U: 'Ū' },
	r: { a: 'å', A: 'Å' },
};

export function cleanLatex(s) {
	let out = String(s || '');
	const mapAccent = (cmd, ch) => (LATEX_ACCENTS[cmd] && LATEX_ACCENTS[cmd][ch]) || ch;

	// 1) Outer brace-grouped accents: `{\'i}`, `{\'{i}}`, `{\'\i}`, `{\"o}`, `{\c{c}}`
	out = out.replace(/\{\\(['`^"~]|c|v|u|=|r)\s*(?:\{\\?([A-Za-z])\}|\\?([A-Za-z]))\}/g, (_m, cmd, c1, c2) => mapAccent(cmd, c1 || c2));
	// 2) Command with braced argument: `\'{i}`, `\"{o}`, `\c{c}`, `\'\i`
	out = out.replace(/\\(['`^"~]|c|v|u|=|r)\s*\{\\?([A-Za-z])\}/g, (_m, cmd, ch) => mapAccent(cmd, ch));
	// 3) Bare symbol accent without braces: `\'e`, `\"o`, `\~n`, `\'\i` (never consumes outer `}`)
	out = out.replace(/\\(['`^"~])\s*\\?([A-Za-z])/g, (_m, cmd, ch) => mapAccent(cmd, ch));

	// Special standalone letter commands (brace-grouped first, then bare)
	const specialLetters = [
		[/\{\\l\s*\}/g, 'ł'], [/\\l(?![A-Za-z])/g, 'ł'],
		[/\{\\L\s*\}/g, 'Ł'], [/\\L(?![A-Za-z])/g, 'Ł'],
		[/\{\\o\s*\}/g, 'ø'], [/\\o(?![A-Za-z])/g, 'ø'],
		[/\{\\O\s*\}/g, 'Ø'], [/\\O(?![A-Za-z])/g, 'Ø'],
		[/\{\\aa\s*\}/g, 'å'], [/\\aa(?![A-Za-z])/g, 'å'],
		[/\{\\AA\s*\}/g, 'Å'], [/\\AA(?![A-Za-z])/g, 'Å'],
		[/\{\\ae\s*\}/g, 'æ'], [/\\ae(?![A-Za-z])/g, 'æ'],
		[/\{\\AE\s*\}/g, 'Æ'], [/\\AE(?![A-Za-z])/g, 'Æ'],
		[/\{\\oe\s*\}/g, 'œ'], [/\\oe(?![A-Za-z])/g, 'œ'],
		[/\{\\OE\s*\}/g, 'Œ'], [/\\OE(?![A-Za-z])/g, 'Œ'],
		[/\{\\ss\s*\}/g, 'ß'], [/\\ss(?![A-Za-z])/g, 'ß'],
	];
	for (const [re, rep] of specialLetters) out = out.replace(re, rep);

	out = out
		.replace(/\\([&%_$#])/g, '$1')
		.replace(/---/g, '—')
		.replace(/--/g, '–');

	// Strip math mode and generic commands, then unwrap nested braces cleanly
	out = out
		.replace(/\$[^$]*\$/g, ' ')
		.replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?/g, ' ');
	for (let pass = 0; pass < 6 && /[{}]/.test(out); pass++) {
		out = out.replace(/\{([^{}]*)\}/g, '$1');
	}
	return out
		.replace(/[\\{}]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}
