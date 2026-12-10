import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as host from '../lib/host.mjs';
import { crossrefList, networkStub, noSearchResults, registerTool } from './fixtures.mjs';

function article({ title, doi, author = 'Smith', ...fields }) {
	return {
		title: [title], DOI: doi, type: 'journal-article',
		author: Array.isArray(author) ? author : [{ family: author, given: 'Jane' }],
		issued: { 'date-parts': [[2020]] },
		...fields,
	};
}

function bibliography(title, fields = '') {
	return `@article{fixture, title={${title}}, author={Smith, Jane}, year={2020}${fields}}`;
}

function crossrefWork(work) {
	return { status: 'ok', 'message-type': 'work', message: work };
}

function signalContext() {
	return { signal: new AbortController().signal };
}

const allowedSchemaKeys = new Set([
	'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
	'title', 'description', 'default', 'examples',
]);

function assertDshSchema(schema, path = '$') {
	assert.equal(typeof schema, 'object', path);
	for (const [key, value] of Object.entries(schema)) {
		assert.ok(allowedSchemaKeys.has(key), `${path}.${key} is outside the DSH schema subset`);
		if (key === 'properties') {
			for (const [name, property] of Object.entries(value)) assertDshSchema(property, `${path}.${name}`);
		}
		if (key === 'items') assertDshSchema(value, `${path}[]`);
		if (key === 'oneOf') value.forEach((alternative) => assertDshSchema(alternative, path));
		if (key === 'additionalProperties' && typeof value === 'object') assertDshSchema(value, path);
	}
}

function validationErrors(value, schema, path = '$') {
	if (schema.oneOf) {
		const matches = schema.oneOf.filter((alternative) => validationErrors(value, alternative, path).length === 0);
		return matches.length === 1 ? [] : [`${path} matches ${matches.length} oneOf branches`];
	}
	const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
	if (schema.type && schema.type !== type && !(schema.type === 'integer' && Number.isInteger(value))) {
		return [`${path} must be ${schema.type}, got ${type}`];
	}
	if (schema.enum && !schema.enum.includes(value)) return [`${path} is not in the enum`];
	if ('const' in schema && !Object.is(schema.const, value)) return [`${path} does not match its constant`];
	if (type === 'array' && schema.items) {
		return value.flatMap((item, i) => validationErrors(item, schema.items, `${path}[${i}]`));
	}
	if (type !== 'object') return [];
	const errors = (schema.required ?? []).filter((key) => !(key in value)).map((key) => `${path}.${key} is missing`);
	for (const [name, item] of Object.entries(value)) {
		const property = schema.properties?.[name];
		if (property) errors.push(...validationErrors(item, property, `${path}.${name}`));
		else if (schema.additionalProperties === false) errors.push(`${path}.${name} is undeclared`);
	}
	return errors;
}

test('old tool input contract and output schema match the DSH subset', () => {
	const tool = registerTool(host.apply);
	assert.equal(tool.name, 'reference_checker');
	assert.equal(host.name, 'reference-checker');
	assert.deepEqual(host.inject, ['tools']);
	assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['maxRefs', 'path', 'references']);
	assertDshSchema(tool.parameters);
	assertDshSchema(tool.output.schema);
	assert.equal(typeof tool.output.presentationMeta, 'function');
});

test('BibTeX helpers preserve comma-style last names, nested substrings, accents, and macros', () => {
	const bib = String.raw`@string{series = "Bridge Monitoring"}
@article{fixture,
  title = series # { with {{{Stochastic}}} Models},
  author = {Garc{\'i}a, Mar\'ia and Jones, Ada},
  year = {2020},
  custom-field = {x},
}`;
	const [parsed] = host.parseBibtex(bib);
	assert.equal(parsed.key, 'fixture');
	assert.equal(parsed.fields['custom-field'], 'x');
	const [ref] = host.extractReferences(bib, 'bibtex').refs;
	assert.equal(ref.title, 'Bridge Monitoring with Stochastic Models');
	assert.equal(ref.firstAuthor, 'García');
});

test('the cited publication year takes precedence over a date in the title', () => {
	const [ref] = host.extractReferences(
		'Smith AB. The 2018 bridge earthquake and resulting loads. Journal. 2021;10:23-24.',
		'text',
	).refs;
	assert.equal(ref.year, 2021);
});

test('Chinese titles tolerate a localized edit and distinguish an unrelated record', () => {
	const original = '高层框架结构抗震性能的试验研究';
	const nearby = '高层框架结构抗震性能的实验研究';
	const unrelated = '基于遥感数据的海岸线长期变化';
	assert.equal(host.titleSimilarity(original, original, true), 1);
	assert.ok(host.titleSimilarity(original, nearby, true) > 0.55);
	assert.ok(host.titleSimilarity(original, unrelated, true) < 0.35);
});

test('an exact article venue and pages are preserved in structured output and presentation', async (t) => {
	const title = 'Static fatigue of full scale railway sill panels';
	const full = article({
		title, doi: '10.9999/schema-fixture',
		'container-title': ['Journal of Structural Testing'], volume: '42', issue: '2', page: '123-140',
	});
	networkStub(t, (address) => address.hostname === 'api.crossref.org' ? { body: crossrefList(full) } : noSearchResults(address));
	const tool = registerTool(host.apply);
	const result = await tool.execute({ references: bibliography(title, ', journal={Journal of Structural Testing}, volume={42}, number={2}, pages={123--140}') }, signalContext());
	assert.deepEqual(validationErrors(result, tool.output.schema), []);
	assert.deepEqual(result.summary, { found: 1, partial: 0, not_found: 0, error: 0 });
	const [entry] = result.results;
	assert.equal(entry.best.venue, 'Journal of Structural Testing');
	assert.equal(entry.best.volume, '42');
	assert.equal(entry.best.issue, '2');
	assert.equal(entry.best.pages, '123-140');
	const metadata = tool.output.presentationMeta({}, result);
	assert.ok(metadata && typeof metadata === 'object');
	assert.doesNotThrow(() => JSON.stringify(metadata));
});

test('a same-title record with a conflicting first author does not displace an eligible record', async (t) => {
	const title = 'Steel bridge failure';
	networkStub(t, (address) => address.hostname === 'api.crossref.org' ? {
		body: crossrefList(
			article({ title, doi: '10.9999/different-work', author: 'Jones' }),
			article({ title: 'Steel bridge failure after earthquake', doi: '10.9999/eligible-work' }),
		),
	} : noSearchResults(address));
	const result = await registerTool(host.apply).execute({ references: bibliography(title) }, signalContext());
	const [entry] = result.results;
	assert.notEqual(entry.best?.doi, '10.9999/different-work');
	if (entry.corrected) assert.doesNotMatch(entry.corrected, /Jones/);
});

test('identical titles with stale first-author metadata cannot be cleared by a matching coauthor', async (t) => {
	const title = 'Monitoring of laminated bridge decks during fatigue cycling';
	const record = article({
		title, doi: '10.9999/author-order-fixture',
		author: [{ family: 'Jones', given: 'Ada' }, { family: 'Smith', given: 'Jane' }],
	});
	networkStub(t, (address) => address.hostname === 'api.crossref.org' ? { body: crossrefList(record) } : noSearchResults(address));
	const { results: [result] } = await registerTool(host.apply).execute({ references: bibliography(title) }, signalContext());
	assert.notEqual(result.status, 'found');
	assert.equal(result.corrected, undefined);
});

test('the DOI is looked up directly but a mismatched DOI never replaces the citation', async (t) => {
	const title = 'Wave attenuation in laminated structural roof panels';
	const supplied = '10.9999/doi-mismatch-fixture';
	const different = article({ title: 'Thermal gradients in ceramic heat exchangers', doi: supplied, author: 'Jones' });
	const actual = article({ title, doi: '10.9999/related-by-title' });
	const requests = networkStub(t, (address) => {
		if (address.hostname !== 'api.crossref.org') return { status: 404 };
		if (decodeURIComponent(address.pathname).endsWith('/' + supplied)) return { body: crossrefWork(different) };
		return { body: crossrefList(actual) };
	});
	const tool = registerTool(host.apply);
	const result = await tool.execute({ references: bibliography(title, `, doi={https://doi.org/${supplied}}`) }, signalContext());
	const [entry] = result.results;
	assert.ok(requests.some(({ address }) => decodeURIComponent(address.pathname).endsWith('/' + supplied)));
	assert.equal(entry.status, 'partial');
	assert.equal(entry.best?.doi, '10.9999/related-by-title');
	assert.ok(entry.warnings?.some(({ code }) => code === 'doi_mismatch'));
	assert.equal(entry.corrected, undefined);
	assert.deepEqual(validationErrors(result, tool.output.schema), []);
});

test('an identifier-only BibTeX citation can be identified by its exact returned DOI', async (t) => {
	const title = 'Thermal deformation of coated bridge deck plates';
	const doi = '10.9999/identifier-only-fixture';
	networkStub(t, (address) => {
		if (address.hostname === 'api.crossref.org' && decodeURIComponent(address.pathname).endsWith('/' + doi)) {
			return { body: crossrefWork(article({ title, doi })) };
		}
		if (address.hostname === 'api.crossref.org') return { body: crossrefList() };
		return { status: 404 };
	});
	const { results: [entry] } = await registerTool(host.apply).execute({
		references: `@misc{exact-doi, doi={${doi}}}`,
	}, signalContext());
	assert.equal(entry.best?.doi, doi);
	assert.ok(['found', 'partial'].includes(entry.status));
});

test('a singleton payload with a different DOI is not treated as confirmation of the supplied DOI', async (t) => {
	const title = 'Impulse response measurements from steel frames';
	const supplied = '10.9999/wrong-returned-doi-fixture';
	const different = '10.9999/different-singleton-id';
	networkStub(t, (address) => {
		if (address.hostname === 'api.crossref.org' && decodeURIComponent(address.pathname).endsWith('/' + supplied)) {
			return { body: crossrefWork(article({ title, doi: different })) };
		}
		if (address.hostname === 'api.crossref.org') return { body: crossrefList() };
		return noSearchResults(address);
	});
	const { results: [entry] } = await registerTool(host.apply).execute({
		references: bibliography(title, `, doi={${supplied}}`),
	}, signalContext());
	assert.notEqual(entry.status, 'found');
	assert.equal(entry.corrected, undefined);
});

test('structured fields flag a changed coauthor, year, venue, and locator metadata', async (t) => {
	const title = 'A time series investigation of structural vibration';
	const trueRecord = article({
		title, doi: '10.9999/field-differences-fixture',
		author: [{ family: 'Smith', given: 'Jane' }, { family: 'Nguyen', given: 'Kim' }],
		issued: { 'date-parts': [[2018]] },
		'container-title': ['Journal of Experimental Dynamics'], volume: '25', issue: '3', page: '101-110',
	});
	networkStub(t, (address) => address.hostname === 'api.crossref.org' ? { body: crossrefList(trueRecord) } : noSearchResults(address));
	const tool = registerTool(host.apply);
	const result = await tool.execute({
		references: `@article{fixture, title={${title}}, author={Smith, Jane and Doe, Alex},
year={2022}, journal={A Different Journal}, volume={88}, number={9}, pages={991--999}}`,
	}, signalContext());
	const [entry] = result.results;
	assert.equal(entry.status, 'partial');
	assert.equal(entry.best?.doi, '10.9999/field-differences-fixture');
	assert.deepEqual((entry.mismatches ?? []).map(({ field }) => field).sort(), [
		'authors', 'issue', 'pages', 'venue', 'volume', 'year',
	]);
	assert.deepEqual(validationErrors(result, tool.output.schema), []);
});

test('a retracted work remains identifiable but receives no replacement citation', async (t) => {
	const title = 'Laboratory calibration of bridge motion tracking cameras';
	const doi = '10.9999/retracted-fixture';
	const work = article({
		title, doi,
		'updated-by': [{ DOI: '10.9999/retracted-notice', type: 'retraction' }],
	});
	networkStub(t, (address) => address.hostname === 'api.crossref.org'
		? { body: crossrefList(work) } : noSearchResults(address));
	const tool = registerTool(host.apply);
	const result = await tool.execute({ references: bibliography(title) }, signalContext());
	const [entry] = result.results;
	assert.equal(entry.status, 'partial');
	assert.equal(entry.best?.doi, doi);
	assert.ok(entry.warnings?.some(({ code }) => code === 'retracted'));
	assert.equal(entry.corrected, undefined);
	assert.deepEqual(validationErrors(result, tool.output.schema), []);
});

test('cross-century abbreviated page end matches the complete inclusive range', () => {
	const title = 'Experimental fatigue of structural members under cyclic loading';
	const ref = { title, pages: '5998-08' };
	const record = { title, pages: '5998-6008', source: 'Crossref' };
	const audit = host.compareFields(record, ref, host.scoreCandidate(record, ref));
	assert.ok(audit.mismatches.every(({ field }) => field !== 'pages'));
});

test('similarly named journals are compared by their distinguishing terms', () => {
	const title = 'Experimental fatigue of structural members under cyclic loading';
	const ref = { title, venue: 'Journal of Structural Engineering' };
	const record = { title, venue: 'Journal of Structural Dynamics', source: 'Crossref' };
	const audit = host.compareFields(record, ref, host.scoreCandidate(record, ref));
	assert.ok(audit.mismatches.some(({ field }) => field === 'venue'));
});

test('upstream HTML and malformed JSON are errors, not empty successful searches', async (t) => {
	const title = '试验监测框架结构的动力响应';
	networkStub(t, (address) => address.hostname === 'api.crossref.org'
		? { body: '<html>Unexpected upstream response</html>' }
		: { body: { error: 'invalid search response' } });
	const { results: [result] } = await registerTool(host.apply).execute({ references: bibliography(title) }, signalContext());
	assert.equal(result.status, 'error');
	assert.ok(result.sources.length > 0 && result.sources.every(({ ok }) => !ok));
});
