/**
 * Zero-dependency client bundle builder for dsh-reference-checker.
 *
 * Inlines `lib/client-core.mjs` into `src/client-src.js` at the
 * `/*__REFCHECK_CLIENT_CORE__*\/` placeholder, writing the self-contained
 * classic-script bundle `lib/client.js` served by DSH Web / Desktop.
 *
 * Usage:
 *   node scripts/build-client.mjs          # write lib/client.js
 *   node scripts/build-client.mjs --check  # CI: fail if bundle is out of sync
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const srcPath = join(root, 'src', 'client-src.js');
const corePath = join(root, 'lib', 'client-core.mjs');
const targetPath = join(root, 'lib', 'client.js');

const normalizeLf = (text) => text.replace(/\r\n/g, '\n');

const src = normalizeLf(readFileSync(srcPath, 'utf8'));
const core = normalizeLf(readFileSync(corePath, 'utf8'))
	.replace(/^export (?=async function |function |const |let |var )/gm, '')
	.trim();

const PLACEHOLDER = '/*__REFCHECK_CLIENT_CORE__*/';
if (!src.includes(PLACEHOLDER)) {
	console.error(`build-client: placeholder ${PLACEHOLDER} missing from src/client-src.js`);
	process.exit(1);
}

const indentedCore = core
	.split('\n')
	.map((line) => (line ? `\t\t${line}` : ''))
	.join('\n');

const out = src.replace(PLACEHOLDER, () => indentedCore);

if (process.argv.includes('--check')) {
	let current = '';
	try {
		current = normalizeLf(readFileSync(targetPath, 'utf8'));
	} catch {
		console.error('build-client --check: lib/client.js is missing. Run `npm run build`.');
		process.exit(1);
	}
	if (current !== out) {
		console.error('build-client --check: lib/client.js is out of sync with src/client-src.js + lib/client-core.mjs. Run `npm run build`.');
		process.exit(1);
	}
	console.log('build-client: lib/client.js is in sync.');
} else {
	writeFileSync(targetPath, out, 'utf8');
	console.log(`build-client: wrote ${targetPath} (${out.length} bytes)`);
}
