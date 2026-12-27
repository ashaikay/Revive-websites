import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLeadImport } from './importHandler.mjs';
import { ImportError, leadsFromCsv, leadsFromText } from '../_shared/leadImport.mjs';

const KEY = 'k'.repeat(40);
const calls = [];
const deps = (over = {}) => ({ importKey: KEY, importLeads: async (x) => { calls.push(x); return { data: { batchId: x.batchId, preview: x.preview, added: 0 }, error: null }; }, ...over });
const post = (body, headers = {}, query = '') => new Request(`https://x.example/rev-lead-import${query}`, { method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const ask = async (request, d = deps()) => { calls.length = 0; const r = await handleLeadImport(request, d); return { status: r.status, body: await r.json(), headers: r.headers }; };
const good = { batchId: 'atlas-2026-12-28', leads: [{ businessName: 'Alpha', website: 'alpha.example' }] };

test('only the right key gets in, and nothing runs without it', async () => {
  for (const authorization of ['', 'Bearer ', 'Bearer wrong', `Basic ${KEY}`, `Bearer ${KEY}x`]) {
    const r = await ask(post(good, { authorization })); assert.equal(r.status, 401); assert.equal(calls.length, 0);
  }
  for (const importKey of ['', 'short', undefined]) assert.equal((await ask(post(good, { authorization: `Bearer ${importKey}` }), deps({ importKey }))).status, 503);
  assert.equal((await ask(new Request('https://x.example', { headers: { authorization: `Bearer ${KEY}` } }))).status, 405);
  const ok = await ask(post(good)); assert.equal(ok.status, 200); assert.equal(ok.headers.get('access-control-allow-origin'), null); assert.equal(ok.headers.get('cache-control'), 'no-store');
});
test('adds nothing unless told to', async () => {
  await ask(post(good)); assert.equal(calls[0].preview, true);
  await ask(post({ ...good, preview: false })); assert.equal(calls[0].preview, false);
  assert.equal((await ask(post({ ...good, preview: 'false' }))).status, 400); assert.equal(calls.length, 0);
});
test('bad requests are named and never reach the database', async () => {
  for (const [request, status, code] of [
    [post('{oops'), 400, 'invalid_file'], [post({ batchId: 'abc' }), 400, 'invalid_file'], [post({ ...good, leads: [] }), 400, 'invalid_file'],
    [post({ ...good, leads: Array.from({ length: 101 }, () => ({})) }), 400, 'invalid_file'], [post({ leads: good.leads }), 400, 'invalid_batch_id'], [post({ ...good, batchId: 'a b' }), 400, 'invalid_batch_id'],
    [post(good, { 'content-type': 'text/html' }), 415, 'unsupported_type'], [post('x'.repeat(200_001)), 413, 'too_large'],
  ]) { const r = await ask(request); assert.equal(r.status, status); assert.equal(r.body.error.code, code); assert.equal(calls.length, 0); }
});
test('database refusals are clear, and unknown ones leak nothing', async () => {
  const with_ = (message) => deps({ importLeads: async () => ({ data: null, error: { message } }) });
  assert.equal((await ask(post(good), with_('Batch already used'))).status, 409);
  assert.equal((await ask(post(good), with_('Too many imports'))).status, 429);
  assert.equal((await ask(post(good), with_('Import is off'))).status, 503);
  const r = await ask(post(good), with_('relation "secret_table" missing')); assert.equal(r.status, 500); assert.ok(!JSON.stringify(r.body).includes('secret_table'));
  assert.equal((await ask(post(good), deps({ importLeads: async () => { throw new Error('boom'); } }))).status, 500);
});
test('CSV: quotes, line breaks, friendly headings', async () => {
  const csv = '\uFEFFBusiness Name,Telephone number,observation\r\n"Alpha, Bros ""Best""",0113 496 0001,"line one\nline two"\r\n\r\nBravo,,\n';
  const r = await ask(post(csv, { 'content-type': 'text/csv; charset=utf-8' }, '?batchId=csv-1&preview=false'));
  assert.equal(r.status, 200); assert.equal(calls[0].preview, false);
  assert.deepEqual(calls[0].leads, [{ businessName: 'Alpha, Bros "Best"', phone: '0113 496 0001', observation: 'line one\nline two' }, { businessName: 'Bravo', phone: null, observation: null }]);
  for (const bad of ['phone\n1', 'businessName\nA,B', 'businessName\n"A', 'name,company\nA,B', '']) assert.throws(() => leadsFromCsv(bad), ImportError);
});
test('pasted ChatGPT answers', () => {
  assert.equal(leadsFromText('```json\n{"leads":[{"businessName":"A"}]}\n```')[0].businessName, 'A');
  assert.equal(leadsFromText('```csv\nbusinessName\nA\n```')[0].businessName, 'A');
  assert.equal(leadsFromText('[{"businessName":"A"}]').length, 1);
});
test('the published schema lists exactly the fields REV reads', async () => {
  const { readFile } = await import('node:fs/promises'); const { LEAD_FIELDS } = await import('../_shared/leadImport.mjs');
  const spec = JSON.parse(await readFile(new URL('./openapi.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(spec.components.schemas.Lead.properties).sort(), [...LEAD_FIELDS].sort());
  assert.ok(spec.paths['/rev-lead-import'].post.description.length <= 300);
});
