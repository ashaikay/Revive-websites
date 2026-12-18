import test from 'node:test';
import assert from 'node:assert/strict';
import { previewProspectImport } from './preview.mjs';

const row = (overrides = {}) => ({
  id: 'DEMO-1', business: 'Example Limited', email: 'hello@example.com',
  company_number: '01234567', legal_entity: 'Example Limited',
  source_url: 'https://example.com', registry_url: 'https://example.org/company/01234567',
  source_date: '2026-12-18', evidence: 'Synthetic fixture', record_type: 'commercial_prospect',
  status: 'Reserve: qualify and prepare draft', outreach_authorized: false, sent_at: null,
  ...overrides,
});
const register = (...records) => ({ schema_version: 1, lead_count: records.length, records });
const preview = (records, options = {}) => previewProspectImport(register(...records), { workspaceId: 'pilot', ...options });

test('valid record is reviewable, never approved or sent', () => {
  const result = preview([row()]);
  assert.equal(result.summary.reviewable, 1);
  assert.equal(result.summary.authorized, 0);
  assert.equal(result.rows[0].outreachAuthorized, false);
  assert.ok(result.rows[0].reasons.includes('suppression_not_verified'));
});
test('incomplete corporate evidence is held', () => {
  const r = preview([row({ company_number: '', legal_entity: null, registry_url: null })]);
  assert.equal(r.summary.needs_review, 1);
});
test('untrusted import cannot grant send approval', () => {
  const r = preview([row({ outreach_authorized: true })]);
  assert.equal(r.summary.invalid, 1);
  assert.equal(r.rows[0].outreachAuthorized, false);
  assert.equal(preview([row({ sent_at: '2026-12-18' })]).summary.invalid, 1);
});
test('normalized duplicates flag both rows, including matching company number', () => {
  const r = preview([row(), row({ id: 'DEMO-2', business: 'Other trade name', email: 'other@example.com' })]);
  assert.equal(r.summary.duplicate, 2);
  const e = preview([row(), row({ id: 'DEMO-2', company_number: '87654321', business: 'Other', email: ' HELLO@EXAMPLE.COM ' })]);
  assert.equal(e.summary.duplicate, 2);
});
test('existing tenant snapshot detects duplicates', () => {
  const result = preview([row()], { existingProspects: [{ workspaceId: 'pilot', email: 'HELLO@example.com' }] });
  assert.equal(result.summary.duplicate, 1);
});
test('refuses foreign tenant snapshots, never trusts imported tenant or owner', () => {
  assert.throws(() => preview([row()], { existingProspects: [{ workspaceId: 'other' }] }));
  const r = preview([row({ workspaceId: 'other', owner: 'fake', estimated_value_gbp: 100 })]).rows[0];
  assert.equal(r.workspaceId, 'pilot');
  assert.equal('owner' in r, false);
  assert.equal('estimated_value_gbp' in r, false);
});
test('suppression has priority over duplicates and checked snapshot does not approve', () => {
  const r = preview([row(), row({ id: 'DEMO-2' })], { suppressedEmails: ['HELLO@EXAMPLE.COM'], suppressionChecked: true });
  assert.equal(r.summary.suppressed, 2);
  assert.equal(r.summary.authorized, 0);
  assert.equal(preview([row()], { suppressionChecked: true }).rows[0].outreachAuthorized, false);
});
test('invalid date, URL and unexpected status need review', () => {
  const r = preview([row({ source_date: '2026-02-30', source_url: 'http://example.com', status: 'approved' })]).rows[0];
  assert.equal(r.status, 'needs_review');
  assert.ok(r.reasons.includes('source_evidence_requires_review'));
});
test('reject malformed register, missing workspace, oversized batch and invalid suppression snapshot', () => {
  assert.throws(() => previewProspectImport(register(row())));
  assert.throws(() => previewProspectImport({ ...register(row()), lead_count: 5 }, { workspaceId: 'pilot' }));
  assert.throws(() => preview(Array.from({ length: 201 }, () => row())));
  assert.throws(() => preview([row()], { suppressedEmails: ['not-an-email'] }));
  assert.equal(preview([null]).summary.invalid, 1);
});
