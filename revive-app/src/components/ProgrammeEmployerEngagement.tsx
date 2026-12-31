import { StarField } from './StarField';
import '@/styles/rev-sky.css';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { supabaseClient } from '@/data/supabaseClient';
import {
  defaultEmployerDiscoveryExclusions,
  defaultEmployerDiscoveryLocation,
  defaultEmployerDiscoverySectors,
  employerDiscoverySectors,
  employerEngagementStages,
  type EmployerDiscoveryAttempt,
  type EmployerDiscoveryFilters,
  type EmployerDiscoveryResult,
  type EmployerEngagementData,
  type EmployerEngagementSaveAttempt,
  type EmployerOutreachAttempt,
} from '@/domain/programmeEmployerEngagement';
import type {
  ProgrammeHubAdviser,
  ProgrammeHubEmployer,
  ProgrammeHubEmployerContact,
  ProgrammeHubVacancy,
  ProgrammeHubMember,
  ProgrammeHubProgramme,
} from '@/domain/programmeHub';
import {
  EmployerEngagementSaveRejected,
  checkEmployerDiscoveryAvailability,
  checkEmployerOutreachAvailability,
  clearEmployerAttempt,
  loadEmployerEngagementData,
  rememberEmployerAttempt,
  restoreEmployerAttempt,
  submitEmployerDiscovery,
  submitEmployerEngagementSave,
  submitEmployerOutreachDraft,
  type EmployerEngagementInvokeGateway,
} from '@/services/programmeEmployerEngagementService';

const emptyEngagementData: EmployerEngagementData = { searches: [], employerSources: [], settings: null, engagements: [], events: [], drafts: [] };
const fieldClass = 'w-full rounded-md border border-neutral-300 px-3 py-2';
const normalized = (value: string) => value.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
const split = (value: string) => [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))];

async function invoke(name: string, body: Record<string, unknown>) {
  if (!supabaseClient) throw new Error('Programme Hub is unavailable.');
  const { data, error } = await supabaseClient.functions.invoke(name, { body });
  if (!error) return { status: 200, data };
  const context = (error as { context?: unknown }).context;
  if (context instanceof Response) return { status: context.status, data: await context.clone().json().catch(() => null) };
  throw new Error('REV could not reach its server, so nothing here can be confirmed. Check your internet, then refresh the page.');
}

export function ProgrammeEmployerEngagement({
  workspaceId,
  userId,
  programme,
  employers,
  contacts,
  advisers,
  members,
  isManager,
  canMaintain,
  onEmployersChanged,
  onNavigationLockChange,
  vacancies = [],
  onEditEmployer,
  onAddContact,
  onAddJob,
}: {
  workspaceId: string;
  userId: string;
  programme: ProgrammeHubProgramme;
  employers: ProgrammeHubEmployer[];
  contacts: ProgrammeHubEmployerContact[];
  advisers: ProgrammeHubAdviser[];
  members: ProgrammeHubMember[];
  isManager: boolean;
  canMaintain: boolean;
  onEmployersChanged(): Promise<void>;
  onNavigationLockChange?: (locked: boolean) => void;
  vacancies?: ProgrammeHubVacancy[];
  onEditEmployer?: (employerId: string) => void;
  onAddContact?: (employerId: string) => void;
  onAddJob?: (employerId: string) => void;
}) {
  const contextKey = `${workspaceId}:${programme.id}`;
  const contextRef = useRef(contextKey);
  contextRef.current = contextKey;
  const [data, setData] = useState<EmployerEngagementData>(emptyEngagementData);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [discoveryAvailability, setDiscoveryAvailability] = useState<{ available: boolean; provider: 'Companies House' } | null>(null);
  const [outreachAvailability, setOutreachAvailability] = useState<{ available: boolean; model: string | null } | null>(null);
  const [filters, setFilters] = useState<EmployerDiscoveryFilters>({
    location: defaultEmployerDiscoveryLocation,
    sectors: [...defaultEmployerDiscoverySectors],
    excludeTerms: [...defaultEmployerDiscoveryExclusions],
  });
  const [excludeTermsInput, setExcludeTermsInput] = useState(defaultEmployerDiscoveryExclusions.join(', '));
  const [results, setResults] = useState<EmployerDiscoveryResult[]>([]);
  const [pendingSearch, setPendingSearch] = useState<EmployerDiscoveryAttempt | null>(null);
  const [pendingSave, setPendingSave] = useState<EmployerEngagementSaveAttempt | null>(null);
  const [pendingDraft, setPendingDraft] = useState<EmployerOutreachAttempt | null>(null);
  useEffect(() => { onNavigationLockChange?.(busy || !!pendingSearch || !!pendingSave || !!pendingDraft); }, [busy, pendingSearch, pendingSave, pendingDraft, onNavigationLockChange]);
  useEffect(() => () => onNavigationLockChange?.(false), [onNavigationLockChange]);
  const [selectedEmployerId, setSelectedEmployerId] = useState('');
  const [employerOpen, setEmployerOpen] = useState(false);
  const [offerSummary, setOfferSummary] = useState('');
  const [feedbackTarget, setFeedbackTarget] = useState('');
  const [engagementDraft, setEngagementDraft] = useState({ stage: 'to_review', responsibleAdviserUserId: '', nextAction: '', followUpDate: '' });
  const [historyDraft, setHistoryDraft] = useState({ contactId: '', eventType: 'manual_contact', channel: 'email', summary: '' });
  const [draftContactId, setDraftContactId] = useState('');
  const [copied, setCopied] = useState(false);
  const [draftEdit, setDraftEdit] = useState({ draftId: '', revision: 0, subject: '', body: '' });

  const gateway = useMemo<EmployerEngagementInvokeGateway>(() => ({ invoke }), []);
  const load = async (captured = contextKey) => {
    const client = supabaseClient;
    if (!client) throw new Error('Programme Hub is unavailable.');
    const loaded = await loadEmployerEngagementData(workspaceId, programme.id, {
      read: async (table, columns, ws, programmeId) => {
        let query = client.from(table).select(columns).eq('workspace_id', ws).eq('programme_id', programmeId);
        if (table === 'programme_hub_employer_outreach_drafts') query = query.eq('current', true);
        const { data: rows, error: readError } = await query.order('created_at', { ascending: false });
        if (readError) throw new Error('Employer engagement workspace could not be loaded.');
        return rows;
      },
    });
    if (contextRef.current !== captured) return;
    setData(loaded);
    setOfferSummary(loaded.settings?.offerSummary ?? '');
    const currentEmployerId = employers.some((employer) => employer.id === selectedEmployerId) ? selectedEmployerId : employers[0]?.id ?? '';
    setSelectedEmployerId(currentEmployerId);
    const search = loaded.searches.find((item) => item.status === 'succeeded' && item.results);
    setResults(search?.results ?? []);
    setReady(true);
  };

  useEffect(() => {
    let active = true;
    const captured = contextKey;
    setFeedbackTarget('');
    setReady(false);
    setError('');
    setMessage('');
    setData(emptyEngagementData);
    setResults([]);
    setSelectedEmployerId('');
    setEmployerOpen(false);
    setDiscoveryAvailability(null);
    setOutreachAvailability(null);
    try {
      setPendingSearch(restoreEmployerAttempt<EmployerDiscoveryAttempt>(window.sessionStorage, 'search', workspaceId, userId, programme.id));
      setPendingSave(restoreEmployerAttempt<EmployerEngagementSaveAttempt>(window.sessionStorage, 'save', workspaceId, userId, programme.id));
      setPendingDraft(restoreEmployerAttempt<EmployerOutreachAttempt>(window.sessionStorage, 'draft', workspaceId, userId, programme.id));
    } catch {
      setError('A retained employer engagement request could not be read. Contact support before making another change.');
    }
    void Promise.all([
      load(captured),
      checkEmployerDiscoveryAvailability(workspaceId, programme.id, gateway).then((value) => {
        if (active && contextRef.current === captured) setDiscoveryAvailability(value);
      }),
      checkEmployerOutreachAvailability(workspaceId, programme.id, gateway).then((value) => {
        if (active && contextRef.current === captured) setOutreachAvailability(value);
      }),
    ]).catch((loadError: unknown) => {
      if (active && contextRef.current === captured) {
        setReady(true);
        setError(loadError instanceof Error ? loadError.message : 'Employer engagement workspace could not be loaded.');
      }
    });
    return () => { active = false; };
  }, [contextKey, gateway, programme.id, userId, workspaceId]);

  useEffect(() => {
    if (!selectedEmployerId) return;
    const engagement = data.engagements.find((item) => item.employerId === selectedEmployerId);
    setEngagementDraft({
      stage: engagement?.stage ?? 'to_review',
      responsibleAdviserUserId: engagement?.responsibleAdviserUserId ?? '',
      nextAction: engagement?.nextAction ?? '',
      followUpDate: engagement?.followUpDate ?? '',
    });
    setHistoryDraft({ contactId: '', eventType: 'manual_contact', channel: 'email', summary: '' });
    setDraftContactId(contacts.find((item) => item.employerId === selectedEmployerId && item.active && !item.suppressed && item.businessEmail)?.id ?? '');
    setCopied(false);
    const draft = data.drafts.find((item) => item.employerId === selectedEmployerId);
    setDraftEdit(draft ? { draftId: draft.draftId, revision: draft.revision, subject: draft.subject, body: draft.body } : { draftId: '', revision: 0, subject: '', body: '' });
  }, [data.drafts, data.engagements, selectedEmployerId, contacts]);

  useEffect(() => {
    setSelectedEmployerId((current) => employers.some((employer) => employer.id === current) ? current : employers[0]?.id ?? '');
  }, [employers]);

  const retainAndSave = async (attempt: EmployerEngagementSaveAttempt, success: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const captured = contextKey;
    setBusy(true);
    setError('');
    setMessage('');
    setFeedbackTarget(attempt.operation === 'discovery_employer' ? `discovery_employer:${attempt.payload.sourceIdentity}` : attempt.operation);
    if (typeof attempt.payload.employerId === 'string') setSelectedEmployerId(attempt.payload.employerId);
    setPendingSave(attempt);
    try {
      rememberEmployerAttempt(window.sessionStorage, 'save', workspaceId, userId, programme.id, attempt);
      const saved = await submitEmployerEngagementSave(attempt, gateway);
      clearEmployerAttempt(window.sessionStorage, 'save', workspaceId, userId, programme.id);
      setPendingSave(null);
      if (contextRef.current !== captured) return;
      const confirmedMessage = saved.duplicate ? 'This Companies House employer is already saved. The existing record was left unchanged.' : success;
      setMessage(confirmedMessage);
      try {
        if (attempt.operation === 'discovery_employer') await onEmployersChanged();
        await load(captured);
      } catch {
        if (contextRef.current === captured) setMessage(`${confirmedMessage} The record list could not refresh. Refresh the page before editing again.`);
      }
    } catch (saveError) {
      if (saveError instanceof EmployerEngagementSaveRejected) {
        try {
          clearEmployerAttempt(window.sessionStorage, 'save', workspaceId, userId, programme.id);
          if (contextRef.current === captured) setPendingSave(null);
        } catch {
          if (contextRef.current === captured) {
            setError('The change was rejected, but its retained request could not be cleared. Keep this page open and contact support.');
          }
          return;
        }
      }
      if (contextRef.current === captured) setError(saveError instanceof Error ? saveError.message : 'Employer engagement save not confirmed.');
    } finally {
      busyRef.current = false;
      if (contextRef.current === captured) setBusy(false);
    }
  };

  const runSearch = async (attempt: EmployerDiscoveryAttempt) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const captured = contextKey;
    setBusy(true);
    setFeedbackTarget('search');
    setError('');
    setMessage('');
    setPendingSearch(attempt);
    rememberEmployerAttempt(window.sessionStorage, 'search', workspaceId, userId, programme.id, attempt);
    try {
      const outcome = await submitEmployerDiscovery(attempt, gateway);
      clearEmployerAttempt(window.sessionStorage, 'search', workspaceId, userId, programme.id);
      if (contextRef.current !== captured) return;
      setPendingSearch(null);
      setResults(outcome.results ?? []);
      await load();
      setMessage(`Companies House returned ${outcome.results?.length ?? 0} registry result${outcome.results?.length === 1 ? '' : 's'} for review.`);
    } catch (searchError) {
      if (contextRef.current === captured) setError(searchError instanceof Error ? searchError.message : 'Employer discovery outcome is unconfirmed.');
    } finally {
      busyRef.current = false;
      if (contextRef.current === captured) setBusy(false);
    }
  };

  const runDraft = async (attempt: EmployerOutreachAttempt) => {
    if (busyRef.current) return;
    busyRef.current = true;
    const captured = contextKey;
    setBusy(true);
    setFeedbackTarget('draft');
    setError('');
    setMessage('');
    setPendingDraft(attempt);
    rememberEmployerAttempt(window.sessionStorage, 'draft', workspaceId, userId, programme.id, attempt);
    try {
      const outcome = await submitEmployerOutreachDraft(attempt, gateway);
      if (!outcome.draft) throw new Error('Outreach draft outcome is unconfirmed.');
      clearEmployerAttempt(window.sessionStorage, 'draft', workspaceId, userId, programme.id);
      if (contextRef.current !== captured) return;
      setPendingDraft(null);
      await load();
      setMessage('Employer outreach draft prepared for specialist review. Nothing was sent.');
    } catch (draftError) {
      if (contextRef.current === captured) setError(draftError instanceof Error ? draftError.message : 'Outreach draft outcome is unconfirmed.');
    } finally {
      busyRef.current = false;
      if (contextRef.current === captured) setBusy(false);
    }
  };

  const enrichedEmployers = employers.map((employer) => {
    const source = data.employerSources.find((item) => item.employerId === employer.id);
    return source ? { ...employer, ...source, id: employer.id } : employer;
  });
  const selectedEmployer = enrichedEmployers.find((item) => item.id === selectedEmployerId) ?? null;
  const selectedEngagement = data.engagements.find((item) => item.employerId === selectedEmployerId) ?? null;
  const selectedContacts = contacts.filter((item) => item.employerId === selectedEmployerId);
  const selectedEvents = data.events.filter((item) => item.employerId === selectedEmployerId);
  const activeAdvisers = advisers.filter((item) => item.active).map((item) => ({
    ...item,
    label: item.userId === userId
      ? 'You'
      : `${members.find((member) => member.userId === item.userId)?.role === 'owner' ? 'Owner' : members.find((member) => member.userId === item.userId)?.role === 'admin' ? 'Administrator' : 'Employment Specialist'} ending ${item.userId.slice(-6)}`,
  }));
  const duplicateFor = (candidate: EmployerDiscoveryResult) => {
    const reliable = enrichedEmployers.find((employer) => employer.sourceProvider === 'companies_house' && employer.sourceIdentity === candidate.sourceIdentity);
    if (reliable) return { reliable: true, label: `Already saved as ${reliable.displayName}.` };
    const uncertain = enrichedEmployers.find((employer) => normalized(employer.displayName) === normalized(candidate.name) ||
      Boolean(employer.sourceAddress && candidate.address && normalized(employer.sourceAddress) === normalized(candidate.address)));
    return uncertain ? { reliable: false, label: `Possible match with ${uncertain.displayName}; review before saving. No records will be merged.` } : null;
  };

  // An employer opens as its own page. Anything still saving or just saved for one keeps it open.
  const workOpen = employerOpen || ['engagement', 'engagement_event', 'outreach_settings', 'draft_revision', 'draft'].includes(feedbackTarget) || !!pendingDraft || (!!pendingSave && pendingSave.operation !== 'discovery_employer');
  const employerLine = (employerId: string) => {
    const plan = data.engagements.find((item) => item.employerId === employerId);
    const date = plan?.followUpDate ? new Date(`${plan.followUpDate}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
    if (plan?.nextAction) return `${plan.nextAction}${date ? `, ${date}` : ''}`;
    if (date) return `Follow up ${date}`;
    if (data.drafts.some((item) => item.employerId === employerId)) return 'Email ready to check';
    return plan ? employerEngagementStages.find(([key]) => key === plan.stage)?.[1] ?? 'No next step yet' : 'No next step yet';
  };

  const paused = busy || !!pendingSearch || !!pendingSave || !!pendingDraft;
  const openEmployer = (employerId: string) => { setSelectedEmployerId(employerId); setFeedbackTarget(''); setError(''); setMessage(''); setEmployerOpen(true); };
  const unwritten = ready ? employers.filter((employer) => employer.active && !data.drafts.some((item) => item.employerId === employer.id)) : [];
  const nextToWrite = unwritten.find((employer) => contacts.some((contact) => contact.employerId === employer.id && contact.active && !contact.suppressed && contact.businessEmail)) ?? unwritten[0];
  const missing = [
    !data.settings && 'what you offer employers (below)',
    (!programme.brandingName || !programme.senderDisplayName || !programme.senderReplyTo) && 'your programme name, sender name and reply email (in Settings)',
  ].filter(Boolean) as string[];
  const draftContact = selectedContacts.find((contact) => contact.id === draftContactId && !contact.suppressed) ?? null;
  const mailLink = `mailto:${encodeURIComponent(draftContact?.businessEmail ?? '')}?subject=${encodeURIComponent(draftEdit.subject)}&body=${encodeURIComponent(draftEdit.body.replace(/\r?\n/g, '\r\n'))}`;
  const sentRecorded = selectedEvents.some((event) => event.summary === `Emailed: ${draftEdit.subject}`);
  const employerJobs = vacancies.filter((vacancy) => vacancy.employerId === selectedEmployerId);

  if (!canMaintain) return <p className="text-sm text-neutral-600">Employer discovery and engagement are available only to authorised Employment Specialists and programme managers.</p>;

  const invalid = (message: string) => {
    setMessage('');
    setError(message);
  };
  const unavailableReason = pendingSearch || pendingSave || pendingDraft
    ? 'Controls are paused until the exact retained request is retried.'
    : busy ? 'The current request is still being confirmed.' : '';

  const renderFeedback = (target: string) => feedbackTarget === target ? <div className="col-span-full mt-2" aria-live="polite" aria-atomic="true">
      {error && <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">{error}</div>}
      {message && <div role="status" className="rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900">{message}</div>}
      {busy && <div role="status" className="rounded border border-blue-300 bg-blue-50 p-3 text-sm text-blue-900">Confirming this employer engagement request. Please wait.</div>}
      {!busy && (pendingSearch || pendingSave || pendingDraft) && <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">
      <p>An earlier request is not confirmed. Other changes are paused until the exact retained request is retried.</p>
        {pendingSearch && <button className="btn-secondary mt-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy} onClick={() => void runSearch(pendingSearch)}>Retry exact employer search</button>}
        {pendingSave && <button className="btn-secondary mt-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy} onClick={() => void retainAndSave(pendingSave, 'The retained employer engagement change was confirmed.')}>Retry exact saved change</button>}
        {pendingDraft && <button className="btn-secondary mt-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy} onClick={() => void runDraft(pendingDraft)}>Retry exact draft request</button>}
    </div>}
    </div> : null;

  return <div className="space-y-5" aria-label="Employer discovery and engagement">
    {renderFeedback('')}

    {nextToWrite && <section className={`rev-ai${workOpen ? ' rev-closed' : ''}`} aria-label="REV AI">
      <StarField />
      <h2>REV AI</h2>
      <p>{unwritten.length === 1 ? '1 employer has no email yet.' : `${unwritten.length} employers have no email yet.`} AI writes it, you check it and send it.</p>
      <button type="button" disabled={paused} onClick={() => openEmployer(nextToWrite.id)}>Write to {nextToWrite.displayName}</button>
    </section>}

    <div className={`card rev-outcomes-find${workOpen ? ' rev-closed' : ''}`}>
      <h2>Find local employers</h2>
      <p>REV looks them up on Companies House. Save the good ones and AI can write to them.</p>
    <details className="rev-outcomes-add" onToggle={(event) => { if (!event.currentTarget.open && (pendingSearch || pendingSave?.operation === 'discovery_employer' || (busy && (feedbackTarget === 'search' || feedbackTarget.startsWith('discovery_employer:'))))) event.currentTarget.open = true; }} open={feedbackTarget === 'search' || feedbackTarget.startsWith('discovery_employer:') || !!pendingSearch || pendingSave?.operation === 'discovery_employer'}><summary>Find employers</summary><section className="mt-3" aria-labelledby="find-employers-heading">
      <h3 id="find-employers-heading" className="sr-only">Find employers</h3>
      <p className="mt-1 text-sm text-neutral-600">Searches Companies House, the official list of UK companies.</p>
      <p className="mt-1 text-sm text-neutral-600">A registered address doesn’t prove they have a local workplace or a job going.</p>
      {discoveryAvailability && !discoveryAvailability.available && <div role="status" className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm">
        Employer search is not enabled. You can still add employers manually.
        {isManager && <details className="mt-2"><summary className="cursor-pointer">Manager setup details</summary><p className="mt-2">Configure a server-side <code>COMPANIES_HOUSE_API_KEY</code> and set <code>REV_PROGRAMME_EMPLOYER_DISCOVERY_ENABLED=true</code>.</p></details>}
      </div>}
      <form className="mt-3 space-y-3" noValidate onSubmit={(event) => {
        event.preventDefault();
        setFeedbackTarget('search');
        const location = filters.location.trim();
        const excludeTerms = split(excludeTermsInput);
        if (location.length < 2 || location.length > 120) {
          invalid('Enter a search geography between 2 and 120 characters.');
          return;
        }
        if (filters.sectors.length === 0) {
          invalid('Choose at least one employer sector before searching.');
          return;
        }
        void runSearch({ workspaceId, programmeId: programme.id, requestId: crypto.randomUUID(), filters: { ...filters, location, excludeTerms } });
      }}>
        <label className="block text-sm font-medium">Search geography
          <input required minLength={2} maxLength={120} className={fieldClass} value={filters.location} onChange={(event) => setFilters({ ...filters, location: event.target.value })} disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} />
        </label>
        <fieldset className="grid gap-2 md:grid-cols-2"><legend className="text-sm font-medium">Employer sectors</legend>
          {employerDiscoverySectors.map(([key, label]) => <label key={key} className="flex gap-2 text-sm">
            <input type="checkbox" checked={filters.sectors.includes(key)} disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft}
              onChange={(event) => setFilters({ ...filters, sectors: event.target.checked ? [...filters.sectors, key] : filters.sectors.filter((item) => item !== key) })} />
            {label}
          </label>)}
        </fieldset>
        <label className="block text-sm font-medium">Exclude employer-name terms
          <input className={fieldClass} value={excludeTermsInput} onChange={(event) => setExcludeTermsInput(event.target.value)} disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} />
          <span className="block text-xs text-neutral-600">Editable pilot default: barbering.</span>
        </label>
        <button className="btn-primary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || !discoveryAvailability?.available || filters.sectors.length === 0 || !!pendingSearch || !!pendingSave || !!pendingDraft}>{busy && feedbackTarget === 'search' ? 'Searching...' : 'SEARCH COMPANIES HOUSE'}</button>{renderFeedback('search')}
        {unavailableReason && <p className="text-sm text-amber-800">{unavailableReason}</p>}
      </form>
      {!ready && <p className="mt-3 text-sm">Loading employer discovery…</p>}
      {ready && results.length === 0 && <p className="mt-3 text-sm text-neutral-600">No discovery results are ready for review. Manual employer entry remains available.</p>}
      <div className="mt-4 space-y-3">{results.map((candidate) => {
        const duplicate = duplicateFor(candidate);
        return <article key={candidate.sourceIdentity} className="rounded border p-3">
          <h4 className="font-semibold">{candidate.name}</h4>
          <p className="text-sm">{candidate.sector || 'Sector unknown'} · {candidate.location || 'Location unknown'}</p>
          <p className="text-sm text-neutral-600">{candidate.address || 'Registered-office address unknown'}</p>
          <p className="text-xs text-neutral-600">Retrieved {new Date(candidate.retrievedAt).toLocaleString()} · <a className="underline" href={candidate.sourceUrl} target="_blank" rel="noreferrer">Open Companies House source</a></p>
          <ul className="mt-2 space-y-1 text-sm">{candidate.evidence.map((item) => <li key={`${item.kind}:${item.label}`}>
            <strong>{item.kind === 'verified_fact' ? 'Verified fact' : item.kind === 'unknown' ? 'Unknown' : 'AI suggestion'} — {item.label}:</strong> {item.value}
          </li>)}</ul>
          {duplicate && <p className={`mt-2 text-sm ${duplicate.reliable ? 'text-green-800' : 'text-amber-800'}`}>{duplicate.label}</p>}
          <button className="btn-secondary mt-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || duplicate?.reliable || !!pendingSearch || !!pendingSave || !!pendingDraft}
            onClick={() => {
              setFeedbackTarget(`discovery_employer:${candidate.sourceIdentity}`);
              const searchId = data.searches.find((search) => search.results?.some((item) => item.sourceIdentity === candidate.sourceIdentity))?.searchId;
              if (!searchId) {
                invalid('This discovery result is no longer linked to a confirmed search. Run the search again before saving.');
                return;
              }
              void retainAndSave({
              operation: 'discovery_employer', workspaceId, programmeId: programme.id, recordId: null,
              requestId: crypto.randomUUID(), expectedVersion: 0,
              payload: { searchId, sourceIdentity: candidate.sourceIdentity },
            }, `${candidate.name} was saved to ${programme.name} for review.`);
            }}>{busy && feedbackTarget === `discovery_employer:${candidate.sourceIdentity}` ? 'Saving...' : 'Save employer'}</button>{renderFeedback(`discovery_employer:${candidate.sourceIdentity}`)}
        </article>;
      })}</div>
      <p className="mt-3 text-xs text-neutral-600">Contains public sector information licensed under the Open Government Licence v3.0.</p>
    </section></details>
    </div>

    <section className={`card${workOpen ? ' rev-closed' : ''}`} aria-label="Your employers">
      <h2 className="rev-outcomes-title">Your employers</h2>
      {employers.length === 0 ? <p className="mt-3 text-neutral-600">None yet. Find some above, or add one you already know below.</p>
        : <ul className="rev-outcomes-people">{employers.map((employer) => <li key={employer.id}><div><p className="font-semibold">{employer.displayName}{!employer.active ? ' - Inactive' : ''}</p><p className="text-sm text-neutral-600">{employerLine(employer.id)}</p></div>
          <button type="button" className="rev-outcomes-open" aria-label={`Open ${employer.displayName}`} disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} onClick={() => openEmployer(employer.id)}>Open</button></li>)}</ul>}
    </section>

    <div className={`rev-outcomes-employer space-y-4${workOpen ? '' : ' rev-closed'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="rev-outcomes-title">{selectedEmployer?.displayName ?? 'Employer'}</h2>
        <button type="button" className="rev-outcomes-back" disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} onClick={() => { setEmployerOpen(false); setFeedbackTarget(''); setError(''); setMessage(''); }}>Back to your employers</button></div>
    <section className="card space-y-4" aria-labelledby="prepare-outreach-heading">
      <div className="rev-ai">
        <StarField />
        <h3 id="prepare-outreach-heading">Write an email with AI</h3>
        <p>{draftEdit.draftId ? 'The email is ready below. Check it, then send it from your own email.' : 'A short, friendly email from what you offer and what you know about them. It never mentions the people you support.'}</p>
        {selectedEmployer && <button type="button" disabled={paused || !outreachAvailability?.available || missing.length > 0}
          onClick={() => {
            const contact = selectedContacts.find((item) => item.id === draftContactId) ?? null;
            void runDraft({
              workspaceId, programmeId: programme.id, employerId: selectedEmployer.id,
              contactId: contact?.id ?? null, requestId: crypto.randomUUID(),
              employerVersion: selectedEmployer.version, settingsVersion: data.settings?.version ?? 0,
              contactVersion: contact?.version ?? null,
            });
          }}>{busy && feedbackTarget === 'draft' ? 'Writing...' : draftEdit.draftId ? 'Write it again' : 'Write the email'}</button>}
      </div>
      {outreachAvailability && !outreachAvailability.available && <div role="status" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">
        REV AI is switched off for employer emails. You can still save what you offer.
        {isManager && <details className="mt-2"><summary className="cursor-pointer">Manager setup details</summary><p className="mt-2">Ask REV support to switch on <code>REV_PROGRAMME_EMPLOYER_OUTREACH_AI_ENABLED</code> with an <code>OPENAI_API_KEY</code>.</p></details>}
      </div>}
      {missing.length > 0 && <p className="text-sm text-amber-800">AI needs {missing.join(' and ')} first.{isManager ? '' : ' Ask your manager to add it.'}</p>}
      {renderFeedback('draft')}
      {selectedContacts.length > 0 && <label className="block text-sm font-medium">Send it to<select disabled={paused} className={fieldClass} value={draftContactId} onChange={(event) => setDraftContactId(event.target.value)}><option value="">No named contact</option>{selectedContacts.map((contact) => <option key={contact.id} value={contact.id} disabled={contact.suppressed}>{contact.preferredName}{contact.businessEmail ? `, ${contact.businessEmail}` : ''}{contact.suppressed ? ' (do not contact)' : ''}</option>)}</select></label>}
        {draftEdit.draftId ? <form className="space-y-2" noValidate onSubmit={(event) => {
          event.preventDefault();
            setFeedbackTarget('draft_revision');
          if (!draftEdit.subject.trim() || draftEdit.body.trim().length < 20) {
            invalid('Enter a subject and an email body of at least 20 characters before saving the reviewed draft.');
            return;
          }
          void retainAndSave({
            operation: 'draft_revision', workspaceId, programmeId: programme.id,
            recordId: draftEdit.draftId, requestId: crypto.randomUUID(), expectedVersion: draftEdit.revision,
            payload: { subject: draftEdit.subject, body: draftEdit.body },
          }, 'Outreach draft revision saved. Nothing was sent.');
        }}>
          <p className="text-sm text-neutral-600">Change anything you like. REV doesn’t send it.</p>
          <label className="block text-sm font-medium">Subject<input disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} required maxLength={200} className={fieldClass} value={draftEdit.subject} onChange={(event) => setDraftEdit({ ...draftEdit, subject: event.target.value })} /></label>
          <label className="block text-sm font-medium">Email body<textarea disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} required minLength={20} maxLength={5000} className={fieldClass} rows={9} value={draftEdit.body} onChange={(event) => setDraftEdit({ ...draftEdit, body: event.target.value })} /></label>
          <button className="btn-secondary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft}>{busy && feedbackTarget === 'draft_revision' ? 'Saving...' : 'Save email'}</button>
            {renderFeedback('draft_revision')}
        </form> : null}
      {draftEdit.draftId && <div className="flex flex-wrap gap-3">
        <a className="btn-primary" href={mailLink}>Open in my email</a>
        <button type="button" className="btn-secondary" onClick={() => { void navigator.clipboard?.writeText(`${draftEdit.subject}\n\n${draftEdit.body}`).then(() => setCopied(true)).catch(() => setCopied(false)); }}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="btn-secondary" disabled={paused || sentRecorded} onClick={() => void retainAndSave({
          operation: 'engagement_event', workspaceId, programmeId: programme.id, recordId: null, requestId: crypto.randomUUID(), expectedVersion: 0,
          payload: { employerId: selectedEmployerId, contactId: draftContactId, eventType: 'manual_contact', channel: 'email', summary: `Emailed: ${draftEdit.subject}` },
        }, 'Recorded in the history. Now set a follow-up date.')}>{sentRecorded ? 'Recorded as sent' : 'I’ve sent it'}</button>
      </div>}
      {isManager && <details className="rev-outcomes-row" onToggle={(event) => { if (!event.currentTarget.open && (pendingSave?.operation === 'outreach_settings' || (busy && feedbackTarget === 'outreach_settings'))) event.currentTarget.open = true; }} open={!data.settings || feedbackTarget === 'outreach_settings' || pendingSave?.operation === 'outreach_settings' || undefined}><summary>What we offer employers</summary>
      <form className="mt-3 space-y-2" noValidate onSubmit={(event) => {
        event.preventDefault();
        setFeedbackTarget('outreach_settings');
        if (offerSummary.trim().length < 20) {
          invalid('Enter a programme offer of at least 20 characters before saving.');
          return;
        }
        void retainAndSave({
          operation: 'outreach_settings', workspaceId, programmeId: programme.id,
          recordId: data.settings?.id ?? null, requestId: crypto.randomUUID(),
          expectedVersion: data.settings?.version ?? 0, payload: { offerSummary: offerSummary.trim() },
        }, 'Programme offer summary saved.');
      }}>
        <label className="block text-sm font-medium">What we offer employers<textarea disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} className={fieldClass} minLength={20} maxLength={2000} required value={offerSummary} onChange={(event) => setOfferSummary(event.target.value)} /></label>
        <p className="text-sm text-neutral-600">Enter 20 to 2,000 characters describing your programme's offer to employers.</p>
        <button className="btn-secondary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft}>{busy && feedbackTarget === 'outreach_settings' ? 'Saving...' : 'Save offer'}</button>
        {renderFeedback('outreach_settings')}
      </form>
      </details>}
    </section>

    <section className="card" aria-label="Jobs with this employer">
      <h3 className="text-lg font-semibold">Jobs</h3>
      {employerJobs.length ? <ul className="mt-2 space-y-1">{employerJobs.map((job) => <li key={job.id}>{job.title}{job.workGeographyKey ? `, ${job.workGeographyKey}` : ''}</li>)}</ul> : <p className="mt-2 text-neutral-600">No jobs from them yet.</p>}
      {onAddJob && <button type="button" className="btn-secondary mt-3" disabled={paused} onClick={() => onAddJob(selectedEmployerId)}>Add a job</button>}
    </section>


    <section className="card" aria-labelledby="engagement-workspace-heading">
      <h3 id="engagement-workspace-heading" className="text-lg font-semibold">Calls, meetings and next step</h3>
      <p className="mt-1 text-sm text-neutral-600">Keep a note of your calls, emails and meetings here. REV doesn’t send anything itself.</p>
      {employers.length === 0 ? <p className="mt-3 text-sm text-neutral-600">Find or add an employer to start.</p> : <>
        {selectedEmployer && <div className="mt-4 space-y-4">
          <div>
            <p className="text-sm">{selectedEmployer.sectorKey ?? 'Sector unknown'} · {selectedEmployer.primaryGeographyKey ?? 'Location unknown'}</p>
            <h5 className="mt-2 font-medium">Employer contacts</h5>
            {selectedContacts.length ? <ul className="text-sm">{selectedContacts.map((contact) => <li key={contact.id}>{contact.preferredName}{contact.roleTitle ? ` — ${contact.roleTitle}` : ''}{contact.suppressed ? ' — Suppressed' : ''}</li>)}</ul> : <p className="text-sm text-neutral-600">No employer contacts recorded.</p>}
            <div className="mt-3 flex flex-wrap gap-3">{onEditEmployer && <button type="button" className="btn-secondary" disabled={paused} onClick={() => onEditEmployer(selectedEmployer.id)}>Edit employer</button>}{onAddContact && <button type="button" className="btn-secondary" disabled={paused} onClick={() => onAddContact(selectedEmployer.id)}>Add a contact</button>}</div>
          </div>
          <form className="grid gap-3 md:grid-cols-2" noValidate onSubmit={(event: FormEvent) => {
            event.preventDefault();
            setFeedbackTarget('engagement');
            void retainAndSave({
              operation: 'engagement', workspaceId, programmeId: programme.id,
              recordId: selectedEngagement?.id ?? null, requestId: crypto.randomUUID(),
              expectedVersion: selectedEngagement?.version ?? 0,
              payload: { employerId: selectedEmployer.id, ...engagementDraft },
            }, 'Employer engagement plan saved.');
          }}>
            <label className="text-sm font-medium">Engagement stage<select disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} className={fieldClass} value={engagementDraft.stage} onChange={(event) => setEngagementDraft({ ...engagementDraft, stage: event.target.value })}>{employerEngagementStages.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            <label className="text-sm font-medium">Responsible Employment Specialist<select disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} className={fieldClass} value={engagementDraft.responsibleAdviserUserId} onChange={(event) => setEngagementDraft({ ...engagementDraft, responsibleAdviserUserId: event.target.value })}><option value="">Not assigned</option>{activeAdvisers.map((adviser) => <option key={adviser.id} value={adviser.userId}>{adviser.label}</option>)}</select></label>
            <label className="text-sm font-medium">Next action<input disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} className={fieldClass} value={engagementDraft.nextAction} onChange={(event) => setEngagementDraft({ ...engagementDraft, nextAction: event.target.value })} /></label>
            <label className="text-sm font-medium">Follow-up date<input disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} type="date" className={fieldClass} value={engagementDraft.followUpDate} onChange={(event) => setEngagementDraft({ ...engagementDraft, followUpDate: event.target.value })} /></label>
            <button className="btn-primary md:col-span-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft}>{busy && feedbackTarget === 'engagement' ? 'Saving...' : 'Save next step'}</button>
            {renderFeedback('engagement')}
          </form>
          <details className="rev-outcomes-add" open={feedbackTarget === 'engagement_event' || pendingSave?.operation === 'engagement_event' || undefined}><summary>Record a call or meeting</summary>
          <form className="grid gap-3 md:grid-cols-2" noValidate onSubmit={(event) => {
            event.preventDefault();
            setFeedbackTarget('engagement_event');
            if (!historyDraft.summary.trim()) {
              invalid('Describe what happened before adding engagement history.');
              return;
            }
            void retainAndSave({
              operation: 'engagement_event', workspaceId, programmeId: programme.id, recordId: null,
              requestId: crypto.randomUUID(), expectedVersion: 0,
              payload: { employerId: selectedEmployer.id, ...historyDraft },
            }, 'Engagement history added as a manual record. Nothing was sent by REV.');
          }}>
            <label className="text-sm font-medium">Record type<select disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} className={fieldClass} value={historyDraft.eventType} onChange={(event) => setHistoryDraft({ ...historyDraft, eventType: event.target.value })}><option value="manual_contact">Manually recorded contact</option><option value="note">Engagement note</option></select></label>
            <label className="text-sm font-medium">Contact<select disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} className={fieldClass} value={historyDraft.contactId} onChange={(event) => setHistoryDraft({ ...historyDraft, contactId: event.target.value })}><option value="">No named contact</option>{selectedContacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.preferredName}{contact.suppressed ? ' — suppressed' : ''}</option>)}</select></label>
            <label className="text-sm font-medium">Channel<select disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} className={fieldClass} value={historyDraft.channel} onChange={(event) => setHistoryDraft({ ...historyDraft, channel: event.target.value })}><option value="email">Email</option><option value="phone">Phone</option><option value="meeting">Meeting</option><option value="in_person">In person</option><option value="other">Other</option></select></label>
            <label className="text-sm font-medium">What happened<textarea disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft} required className={fieldClass} value={historyDraft.summary} onChange={(event) => setHistoryDraft({ ...historyDraft, summary: event.target.value })} /></label>
            <button className="btn-secondary md:col-span-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || !!pendingSearch || !!pendingSave || !!pendingDraft}>{busy && feedbackTarget === 'engagement_event' ? 'Saving...' : 'Save record'}</button>
            {renderFeedback('engagement_event')}
          </form>
          </details>
          <div><h5 className="font-medium">Engagement history</h5>{selectedEvents.length ? <ol className="mt-2 space-y-2">{selectedEvents.map((item) => <li key={item.id} className="rounded bg-neutral-50 p-2 text-sm"><strong>{item.origin === 'manual' ? 'Manually recorded' : 'Prepared by REV — not sent'}</strong> · {new Date(item.createdAt).toLocaleString()}<br />{item.summary}</li>)}</ol> : <p className="text-sm text-neutral-600">No engagement history recorded.</p>}</div>
        </div>}
      </>}
    </section>

    </div>

  </div>;
}
