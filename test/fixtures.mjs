import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { deflateRawSync } from 'node:zlib';

export function makePdf(lines) {
	const instructions = lines.map((line, i) => {
		const literal = line.replace(/([\\()])/g, '\\$1');
		return `1 0 0 1 72 ${740 - i * 18} Tm (${literal}) Tj`;
	});
	const text = ['BT /F1 11 Tf', ...instructions, 'ET'].join('\n');
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
		`<< /Length ${Buffer.byteLength(text, 'latin1')} >>\nstream\n${text}\nendstream`,
		'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
	];
	let pdf = '%PDF-1.4\n';
	const rows = ['0000000000 65535 f '];
	for (const [i, object] of objects.entries()) {
		rows.push(`${String(pdf.length).padStart(10, '0')} 00000 n `);
		pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
	}
	const xref = pdf.length;
	pdf += `xref\n0 ${rows.length}\n${rows.join('\n')}\ntrailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(pdf, 'latin1');
}

function crc32(bytes) {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit += 1) {
			if (crc & 1) crc = (crc >>> 1) ^ 0xedb88320;
			else crc >>>= 1;
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

export function makeZip(entries) {
	const parts = [];
	const directory = [];
	let offset = 0;
	let directorySize = 0;
	for (const { name, text, method = 8, corruptCrc = false, flags = 0x800 } of entries) {
		const nameBytes = Buffer.from(name);
		const data = Buffer.from(text);
		const payload = method === 8 ? deflateRawSync(data) : data;
		const crc = crc32(data) ^ Number(corruptCrc);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(flags, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(crc >>> 0, 14);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50);
		central.writeUInt16LE(20, 4);
		local.copy(central, 6, 4, 30);
		central.writeUInt32LE(offset, 42);
		parts.push(local, nameBytes, payload);
		directory.push(central, nameBytes);
		offset += local.length + nameBytes.length + payload.length;
		directorySize += central.length + nameBytes.length;
	}
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(directorySize, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, ...directory, end]);
}

export function testDirectory(t) {
	const path = mkdtempSync(join(tmpdir(), 'refcheck-test-'));
	const files = [];
	t.after(() => {
		for (const file of files) unlinkSync(file);
		rmdirSync(path);
	});
	return {
		path,
		write(name, content) {
			const file = join(path, name);
			writeFileSync(file, content, { flag: 'wx' });
			files.push(file);
			return file;
		},
	};
}

export function registerTool(apply) {
	const registered = [];
	apply({ tools: { register: (definition) => registered.push(definition) } });
	assert.equal(registered.length, 1);
	return registered[0];
}

export function networkStub(t, respond) {
	const requests = [];
	t.mock.method(https, 'request', (url, options, callback) => {
		const address = new URL(url);
		const response = new PassThrough();
		const request = new EventEmitter();
		const observed = { address, options, request, response, destroyed: false };
		request.destroy = () => {
			observed.destroyed = true;
			response.destroy();
			return request;
		};
		request.end = () => queueMicrotask(() => {
			if (observed.destroyed) return;
			const fixture = respond(address, observed);
			if (!fixture) return;
			response.statusCode = fixture.status ?? 200;
			response.headers = fixture.headers ?? {};
			callback(response);
			if (!fixture.keepOpen) {
				const body = fixture.body ?? '';
				response.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
			}
		});
		requests.push(observed);
		return request;
	});
	return requests;
}

export function crossrefList(...items) {
	return { status: 'ok', 'message-type': 'work-list', message: { items } };
}

export function noSearchResults(address) {
	switch (address.hostname) {
		case 'api.crossref.org': return { body: crossrefList() };
		case 'api.openalex.org': return { body: { results: [], meta: { count: 0 } } };
		case 'export.arxiv.org': return { body: '<feed xmlns="http://www.w3.org/2005/Atom"><title>arXiv Query Results</title></feed>' };
		default: return { status: 404 };
	}
}
