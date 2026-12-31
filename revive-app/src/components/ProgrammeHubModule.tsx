import { Children, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '@/styles/rev-business-hub.css';
import '@/styles/rev-brand.css';
import '@/styles/rev-outcomes.css';
import { supabaseClient } from '@/data/supabaseClient';
import type {
  ProgrammeHubData,
  ProgrammeHubEmployer,
  ProgrammeHubEmployerContact,
  ProgrammeHubParticipant,
  ProgrammeHubParticipantNote,
  ProgrammeHubProgramme,
  ProgrammeHubSaveAttempt,
  ProgrammeHubVacancy,
} from '@/domain/programmeHub';
import { activeCaseloadConnections, specialistLabel, filterCaseload, readCompleteProgrammeRows, caseloadExportRows, caseloadColumns, downloadCaseloadWorkbook } from '@/services/programmeCaseloadReporting';
import { programmeNeedsReview } from '@/domain/programmeHub';
import { WorkspaceTeamPanel } from '@/components/WorkspaceTeamPanel';
import { loadWorkspaceStaffNames } from '@/services/workspaceTeam';
import { ParticipantContactDetails } from '@/components/ParticipantContactDetails';
import type { ParticipantContactDraft, ParticipantContactRecord } from '@/services/programmeParticipantContacts';
import { ProgrammeEmployerEngagement } from '@/components/ProgrammeEmployerEngagement';
import {
  clearProgrammeHubAttempt,
  loadProgrammeHubData,
  loadProgrammeHubParticipantNotes,
  rememberProgrammeHubAttempt,
  restoreProgrammeHubAttempt,
  ProgrammeHubSaveRejectedError,
  submitProgrammeHubAttempt,
} from '@/services/programmeHubService';

import VocationalProfileBuilder from './VocationalProfileBuilder';
import { ParticipantVocationalAssessment } from './ParticipantVocationalAssessment';
import { ParticipantActionPlan } from './ParticipantActionPlan';
import { ParticipantOpportunityReview } from './ParticipantOpportunityReview';
import { retainedActionPlanParticipant } from '@/services/actionPlanRetainedRequest';
import { VocationalStatusPanel, type VocationalStatus } from './VocationalStatusPanel';
import { ActionPlanLine } from './ActionPlanLine';

type ProgrammeArea = 'team' | 'caseload' | 'employers' | 'jobs' | 'vocational' | 'settings';

const emptyData: ProgrammeHubData = {
  programmes: [], advisers: [], employers: [], contacts: [], vacancies: [],
  participants: [], participantAdvisers: [], participantNotes: [], contracts: [], members: [],
};
const splitKeys = (value: string) => [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))].sort();
const joinKeys = (value: string[]) => value.join(', ');
const inputClass = 'w-full rounded-md border border-neutral-300 px-3 py-2';
const blankProgramme = { name: '', timezone: 'Europe/London', brandingName: '', senderDisplayName: '', senderReplyTo: '', active: true };
const blankEmployer = { employerKey: '', displayName: '', sectorKey: '', primaryGeographyKey: '', active: true };
const blankContact = { employerId: '', contactKey: '', preferredName: '', roleTitle: '', businessEmail: '', businessPhone: '', suppressed: false, suppressionReasonKey: '', active: true };
const blankVacancy = { employerId: '', employerContactId: '', vacancyKey: '', title: '', workGeographyKey: '', requiredSkillKeys: '', desiredSkillKeys: '', active: true };
const blankJobAdvert = { sourceText: '', sourceUrl: '', employerId: '', employerContactId: '', vacancyKey: '', title: '', workGeographyKey: '', publishedPay: '', publishedShifts: '', requiredSkillKeys: '', closingDate: '' };
/** REV gives each new service user the next ID when it saves. */
const AUTO_ID = 'AUTO';
const hasRevId = (key: string) => /^REV-\d{4,}$/.test(key);
const blankParticipant = { participantKey: AUTO_ID, preferredName: '', caseReference: '', desiredRoleKeys: '', skillKeys: '', vacancySearchGeographyKeys: '', residencyEvidenceReference: '', active: true };
const duplicateText = (value: string | null) => (value ?? '').trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const programmeSelectionKey = (workspaceId: string, userId: string) => `rev-programme-hub-selection:${workspaceId}:${userId}`;
const programmeIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function storedProgrammeId(workspaceId: string, userId: string) {
  try {
    const value = window.localStorage.getItem(programmeSelectionKey(workspaceId, userId));
    return value && programmeIdPattern.test(value) ? value : null;
  } catch {
    return null;
  }
}

function storeProgrammeId(workspaceId: string, userId: string, programmeId: string) {
  try {
    window.localStorage.setItem(programmeSelectionKey(workspaceId, userId), programmeId);
  } catch {
    // The authorised programme remains selected for this session when browser preference storage is unavailable.
  }
}

export function ProgrammeHubModule({ workspaceId, userId }: { workspaceId: string; userId: string }) {
  const identityKey = `${workspaceId}:${userId}`;
  const identityRef = useRef(identityKey);
  identityRef.current = identityKey;
  const [area, setArea] = useState<ProgrammeArea | null>(null);
  const [employerLocked, setEmployerLocked] = useState(false);
  const [actionPlanLocked, setActionPlanLocked] = useState(false);
  const [teamLocked, setTeamLocked] = useState(false);
  const [addFor, setAddFor] = useState('');
  const [employerListOpen, setEmployerListOpen] = useState(false);
  const [staffOpen, setStaffOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [profileStatuses, setProfileStatuses] = useState<Record<string, VocationalStatus>>({});
  const noteStatus = useCallback((participantId: string, status: VocationalStatus) => setProfileStatuses((current) => ({ ...current, [participantId]: status })), []);
  useEffect(() => { if (teamLocked) setStaffOpen(true); }, [teamLocked]);
  const areaHeading = useRef<HTMLHeadingElement>(null);
  const [data, setData] = useState<ProgrammeHubData>(emptyData);
  const [selectedProgrammeId, setSelectedProgrammeId] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [feedbackTarget, setFeedbackTarget] = useState('');
  const [pending, setPending] = useState<ProgrammeHubSaveAttempt | null>(null);
  const [programmeEdit, setProgrammeEdit] = useState<ProgrammeHubProgramme | null>(null);
  const [programmeDraft, setProgrammeDraft] = useState(blankProgramme);
  const [employerEdit, setEmployerEdit] = useState<ProgrammeHubEmployer | null>(null);
  const [employerDraft, setEmployerDraft] = useState(blankEmployer);
  const [contactEdit, setContactEdit] = useState<ProgrammeHubEmployerContact | null>(null);
  const [contactDraft, setContactDraft] = useState(blankContact);
  const [vacancyEdit, setVacancyEdit] = useState<ProgrammeHubVacancy | null>(null);
  const [vacancyDraft, setVacancyDraft] = useState(blankVacancy);
  const [jobAdvertDraft, setJobAdvertDraft] = useState(blankJobAdvert);
  const [jobAdvertReview, setJobAdvertReview] = useState(false);
  const [participantEdit, setParticipantEdit] = useState<ProgrammeHubParticipant | null>(null);
  const [participantDraft, setParticipantDraft] = useState(blankParticipant);
  const [adviserUserId, setAdviserUserId] = useState('');
  const [assignmentParticipantId, setAssignmentParticipantId] = useState('');
  const [assignmentAdviserId, setAssignmentAdviserId] = useState('');
  const [unassignId, setUnassignId] = useState<string | null>(null);
  const [adviserStatusId, setAdviserStatusId] = useState<string | null>(null);
  const [participantStatusId, setParticipantStatusId] = useState<string | null>(null);
  useEffect(() => { setUnassignId(null); setAdviserStatusId(null); setParticipantStatusId(null); }, [workspaceId, userId, selectedProgrammeId, assignmentParticipantId]);
  const [caseloadSearch, setCaseloadSearch] = useState('');
  const [caseloadPage, setCaseloadPage] = useState(1);
  const [specialistFilter, setSpecialistFilter] = useState('all');
  const [recordStatusFilter, setRecordStatusFilter] = useState<'all' | 'active' | 'inactive'>('active');
  const [exportPreview, setExportPreview] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const exportContext = useRef({ key: '', generation: 0 });
  const [contactEditing, setContactEditing] = useState(false);
  const [openRecordRequest, setOpenRecordRequest] = useState<{ programmeId: string; participantId: string; sequence: number } | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [notesReady, setNotesReady] = useState(false);
  const [notesError, setNotesError] = useState('');
  const [contactRefreshKeys, setContactRefreshKeys] = useState<Record<string, number>>({});
  const [vocationalRefreshKeys, setVocationalRefreshKeys] = useState<Record<string, number>>({});
  const refreshVocationalStatus = useCallback((participantId: string) => {
    setVocationalRefreshKeys((current) => ({ ...current, [participantId]: (current[participantId] ?? 0) + 1 }));
  }, []);

  const readGateway = useMemo(() => ({
    read: async (table: string, columns: string, ws: string) => {
      if (!supabaseClient) throw new Error('Programme Hub is unavailable.');
      const client = supabaseClient;
      const key = table === 'workspace_members' ? 'user_id' : 'id';
      return readCompleteProgrammeRows(async (from, to) => {
        const { data: rows, error: readError, count } = await client.from(table).select(columns, { count: 'exact' }).eq('workspace_id', ws).order(key).range(from, to);
        return { data: rows, error: readError, count };
      }, key);
    },
  }), []);

  const loadCurrentProgrammeData = async () => {
    const loaded = await loadProgrammeHubData(workspaceId, readGateway);
    const names = await loadWorkspaceStaffNames(workspaceId);
    loaded.members = loaded.members.map((member) => ({ ...member, displayName: names.find((name) => name.userId === member.userId)?.displayName }));
    return loaded;
  };

  const load = async (capturedIdentity = identityKey) => {
    const loaded = await loadCurrentProgrammeData();
    if (identityRef.current !== capturedIdentity) return;
    setData((current) => ({ ...loaded, participantNotes: current.participantNotes }));
    setSelectedProgrammeId((current) => {
      const currentAllowed = loaded.programmes.some((programme) => programme.id === current);
      const restored = storedProgrammeId(workspaceId, userId);
      const restoredAllowed = loaded.programmes.some((programme) => programme.id === restored);
      const selected = currentAllowed
        ? current
        : restoredAllowed
          ? restored as string
          : loaded.programmes.find((programme) => programme.active)?.id ?? loaded.programmes[0]?.id ?? '';
      if (selected) storeProgrammeId(workspaceId, userId, selected);
      else {
        try {
          window.localStorage.removeItem(programmeSelectionKey(workspaceId, userId));
        } catch {
          // No authorised programme remains to restore.
        }
      }
      return selected;
    });
    setReady(true);
  };

  useEffect(() => {
    let active = true;
    const capturedIdentity = identityKey;
    setReady(false);
    setArea(null);
    setEmployerLocked(false);
    setActionPlanLocked(false);
    setTeamLocked(false);
    setStaffOpen(false);
    setAddOpen(false);
    setProfileStatuses({});
    setParticipantEdit(null);
    setParticipantDraft(blankParticipant);
    setData(emptyData);
    setSelectedProgrammeId('');
    setNotesReady(false);
    setNotesError('');
    setNoteDrafts({});
    setContactRefreshKeys({});
    setCaseloadSearch('');
    setCaseloadPage(1);
    setSpecialistFilter('all');
    setRecordStatusFilter('active');
    setExportPreview(false);
    setExportMessage('');
    setContactEditing(false);
    setOpenRecordRequest(null);
    setError('');
    setMessage('');
    setFeedbackTarget('');
    try {
      const retained = restoreProgrammeHubAttempt(window.sessionStorage, workspaceId, userId);
      setPending(retained);
      setFeedbackTarget(retained ? saveTarget(retained) : '');
    } catch {
      setError('A retained Programme Hub save could not be read. Contact support before making another change.');
    }
    void load(capturedIdentity).catch((loadError: unknown) => {
      if (active && identityRef.current === capturedIdentity) {
        setError(loadError instanceof Error ? loadError.message : 'Programme Hub could not be loaded.');
      }
    });
    return () => { active = false; };
  }, [workspaceId, userId]);

  useEffect(() => {
    let active = true;
    setNotesReady(false);
    setNotesError('');
    setData((current) => ({ ...current, participantNotes: [] }));
    if (!selectedProgrammeId) {
      setNotesReady(true);
      return () => { active = false; };
    }
    void loadProgrammeHubParticipantNotes(workspaceId, readGateway)
      .then((notes) => {
        if (!active) return;
        setData((current) => ({
          ...current,
          participantNotes: notes.filter((note) => note.programmeId === selectedProgrammeId),
        }));
        setNotesReady(true);
      })
      .catch(() => {
        if (!active) return;
        setNotesError('Case notes could not be loaded. Your saved notes have not been removed. Refresh the page to try again.');
        setNotesReady(true);
      });
    return () => { active = false; };
  }, [readGateway, selectedProgrammeId, workspaceId]);

  const membership = data.members.find((member) => member.userId === userId && member.status === 'active');
  const isManager = membership?.role === 'owner' || membership?.role === 'admin';
  const selectedProgramme = data.programmes.find((programme) => programme.id === selectedProgrammeId) ?? null;
  const isAdviser = data.advisers.some((adviser) => adviser.programmeId === selectedProgrammeId && adviser.userId === userId && adviser.active);
  const canMaintainEmployerRecords = isManager || isAdviser;
  const programmeEmployers = data.employers.filter((item) => item.programmeId === selectedProgrammeId);
  const programmeContacts = data.contacts.filter((item) => item.programmeId === selectedProgrammeId);
  const programmeVacancies = data.vacancies.filter((item) => item.programmeId === selectedProgrammeId);
  const likelyJobAdvertDuplicates = programmeVacancies.filter((vacancy) => {
    const sameSource = !!jobAdvertDraft.sourceUrl && duplicateText(vacancy.sourceUrl) === duplicateText(jobAdvertDraft.sourceUrl);
    const sameEmployerAndRole = vacancy.employerId === jobAdvertDraft.employerId &&
      duplicateText(vacancy.title) === duplicateText(jobAdvertDraft.title);
    const sameRoleAndLocation = !!jobAdvertDraft.workGeographyKey &&
      duplicateText(vacancy.title) === duplicateText(jobAdvertDraft.title) &&
      duplicateText(vacancy.workGeographyKey) === duplicateText(jobAdvertDraft.workGeographyKey);
    return sameSource || sameEmployerAndRole || sameRoleAndLocation;
  });
  const programmeParticipants = data.participants.filter((item) => item.programmeId === selectedProgrammeId);
  const programmeAdvisers = data.advisers.filter((item) => item.programmeId === selectedProgrammeId);
  const activeProgrammeAdvisers = programmeAdvisers.filter((adviser) => adviser.active && data.members.some((member) => member.userId === adviser.userId && member.status === 'active'));
  const eligibleMembers = data.members.filter((member) => member.status === 'active' && !programmeAdvisers.some((adviser) => adviser.userId === member.userId && adviser.active));
  const effectiveSpecialist = isManager ? specialistFilter : userId;
  const caseloadFilters = { specialist: effectiveSpecialist, status: recordStatusFilter, search: caseloadSearch };
  const visibleCaseload = filterCaseload(programmeParticipants, data, userId, caseloadFilters);
  const exportKey = JSON.stringify([identityKey, selectedProgrammeId, effectiveSpecialist, recordStatusFilter, caseloadSearch, busy, !!pending, area]);
  if (exportContext.current.key !== exportKey) exportContext.current = { key: exportKey, generation: exportContext.current.generation + 1 };
  useEffect(() => () => { exportContext.current.generation++; }, []);
  useEffect(() => { setExportPreview(false); setExportMessage(''); }, [exportKey]);
  const pageCount = Math.max(1, Math.ceil(visibleCaseload.length / 10));
  const currentPage = Math.min(caseloadPage, pageCount);
  const pageParticipants = visibleCaseload.slice((currentPage - 1) * 10, currentPage * 10);
  const pendingParticipantId = pending?.programmeId === selectedProgrammeId &&
    (pending.operation === 'participant_note' || pending.operation === 'participant_contact') ? String(pending.payload.participantId) : null;
  // An unconfirmed action plan save reopens its Service-user record after refresh and locks navigation.
  const retainedActionPlanId = (() => {
    if (!selectedProgrammeId) return null;
    let retainedId: string | null = null;
    try { retainedId = retainedActionPlanParticipant(window.sessionStorage, workspaceId, userId, selectedProgrammeId); } catch { return null; }
    return programmeParticipants.some((participant) => participant.id === retainedId) ? retainedId : null;
  })();
  const recordParticipantId = pendingParticipantId ?? retainedActionPlanId;
  const selectedParticipantId = recordParticipantId ?? (openRecordRequest?.programmeId === selectedProgrammeId ? openRecordRequest.participantId : null);
  const selectedParticipants = programmeParticipants.filter((participant) => participant.id === selectedParticipantId);
  const recordNavigationLocked = busy || !!pending || !!participantEdit || contactEditing || employerLocked || teamLocked || !!unassignId || !!adviserStatusId || !!participantStatusId || actionPlanLocked || !!retainedActionPlanId;
  const pendingArea: ProgrammeArea | null = !pending ? (retainedActionPlanId ? 'caseload' : null) : pending.operation === 'programme' ? 'settings' : pending.operation === 'adviser' || pending.operation === 'participant_adviser' ? 'team' : pending.operation === 'vacancy' || pending.operation === 'job_advert_import' ? 'jobs' : pending.operation === 'employer' || pending.operation === 'contact' ? 'employers' : 'caseload';
  const currentArea: ProgrammeArea = teamLocked ? 'team' : employerLocked ? 'employers' : pendingArea ?? area ?? (isManager ? data.programmes.length ? 'caseload' : 'settings' : 'caseload');
  const changeArea = (next: ProgrammeArea) => {
    if (recordNavigationLocked || ((next === 'settings' || next === 'team' || next === 'vocational') && !isManager)) return;
    setArea(next);
  };
  // Whatever held the screen (a team, employer or unconfirmed save) stays on it once it finishes, so the result can be read.
  const heldArea: ProgrammeArea | null = teamLocked ? 'team' : employerLocked ? 'employers' : pendingArea;
  useEffect(() => { if (heldArea) setArea(heldArea); }, [heldArea]);
  useEffect(() => { areaHeading.current?.focus({ preventScroll: true }); }, [currentArea]);
  useEffect(() => {
    if (!recordParticipantId || !programmeParticipants.some((participant) => participant.id === recordParticipantId)) return;
    setOpenRecordRequest((current) => current?.programmeId === selectedProgrammeId && current.participantId === recordParticipantId ? current : { programmeId: selectedProgrammeId, participantId: recordParticipantId, sequence: (current?.sequence ?? 0) + 1 });
  }, [recordParticipantId, selectedProgrammeId, data.participants]);
  const programmeNotes = data.participantNotes.filter((item) => item.programmeId === selectedProgrammeId);
  const selectedCaseloadAssignment = data.participantAdvisers.find((item) =>
    item.programmeId === selectedProgrammeId &&
    item.participantId === assignmentParticipantId &&
    item.adviserUserId === assignmentAdviserId,
  ) ?? null;

  const assignmentParticipant = programmeParticipants.find((item) => item.id === assignmentParticipantId);
  const currentAssignments = assignmentParticipant ? currentCaseload(assignmentParticipant, data) : [];
  const replacingAssignedSpecialist = currentAssignments.some((item) => item.adviserUserId !== assignmentAdviserId);

  const openParticipantRecord = (participant: ProgrammeHubParticipant) => {
    if (recordNavigationLocked || !selectedProgramme || participant.workspaceId !== workspaceId || participant.programmeId !== selectedProgramme.id || !programmeParticipants.some((item) => item.id === participant.id)) return;
    setOpenRecordRequest((current) => ({ programmeId: selectedProgramme.id, participantId: participant.id, sequence: (current?.sequence ?? 0) + 1 }));
  };

  const saveAttempt = async (attempt: ProgrammeHubSaveAttempt, success: string, target = saveTarget(attempt)): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    const capturedIdentity = identityKey;
    setBusy(true);
    setFeedbackTarget(target);
    setError('');
    setMessage('');
    try {
      rememberProgrammeHubAttempt(window.sessionStorage, userId, attempt);
      setPending(attempt);
      const client = supabaseClient;
      if (!client) throw new Error('Programme Hub is unavailable.');
      await submitProgrammeHubAttempt(attempt, {
        invoke: async (name, body) => {
          const { data: responseData, error: invokeError } = await client.functions.invoke(name, { body });
          if (invokeError) {
            const context = (invokeError as { context?: unknown }).context;
            if (context instanceof Response) {
              return { status: context.status, data: await context.clone().json().catch(() => null) };
            }
            throw new Error('Save outcome is unknown. Keep this page open and retry the same change.');
          }
          return { status: 200, data: responseData };
        },
      });
      clearProgrammeHubAttempt(window.sessionStorage, workspaceId, userId);
      if (identityRef.current !== capturedIdentity) return false;
      setPending(null);
      setMessage(success);
      try {
        await load(capturedIdentity);
      } catch {
        if (identityRef.current === capturedIdentity) setMessage(`${success} The record list could not refresh. Refresh the page before editing again.`);
      }
      return true;
    } catch (saveError) {
      if (identityRef.current !== capturedIdentity) return false;
      if (saveError instanceof ProgrammeHubSaveRejectedError) {
        clearProgrammeHubAttempt(window.sessionStorage, workspaceId, userId);
        setPending(null);
      }
      setError(saveError instanceof Error ? saveError.message : 'Save outcome is unknown. Keep this page open and retry the same change.');
      return false;
    } finally {
      busyRef.current = false;
      if (identityRef.current === capturedIdentity) setBusy(false);
    }
  };

  const validateForm = (form: HTMLFormElement, required: Array<[string, string]>) => {
    setFeedbackTarget(form.dataset.saveTarget ?? '');
    const missing = required.find(([value]) => !value.trim());
    if (missing) {
      setMessage('');
      setError(`Enter ${missing[1]} before saving.`);
      return false;
    }
    if (!form.checkValidity()) {
      setMessage('');
      setError('Check the highlighted fields before saving.');
      form.reportValidity();
      return false;
    }
    return true;
  };

  const attempt = (operation: ProgrammeHubSaveAttempt['operation'], programmeId: string | null, recordId: string | null, expectedVersion: number, payload: Record<string, unknown>): ProgrammeHubSaveAttempt => ({
    operation, workspaceId, programmeId, recordId, requestId: crypto.randomUUID(), expectedVersion, payload,
  });

  const retryPending = () => {
    if (!pending) return;
    const retained = pending;
    void saveAttempt(retained, 'The retained Programme Hub change was confirmed.', feedbackTarget).then(async (confirmed) => {
      if (!confirmed) return;
      if (retained.operation === 'participant_contact' && typeof retained.payload.participantId === 'string') {
        const participantId = retained.payload.participantId;
        setContactRefreshKeys((current) => ({ ...current, [participantId]: (current[participantId] ?? 0) + 1 }));
      }
      if (retained.operation === 'participant' && typeof retained.payload.active === 'boolean') {
        setRecordStatusFilter(retained.payload.active ? 'active' : 'inactive');
        setParticipantStatusId(null);
      }
      if (retained.operation !== 'participant_note') return;
      const participantId = retained.payload.participantId;
      if (typeof participantId === 'string') {
        setNoteDrafts((current) => ({ ...current, [participantId]: '' }));
      }
      try {
        const notes = await loadProgrammeHubParticipantNotes(workspaceId, readGateway);
        setData((current) => ({
          ...current,
          participantNotes: notes.filter((note) => note.programmeId === selectedProgrammeId),
        }));
      } catch {
        setNotesError('The note was confirmed, but the timeline could not be refreshed. Refresh the page before adding another note.');
      }
    });
  };
  const renderSaveFeedback = (target: string) => feedbackTarget === target ? <SaveFeedback
    busy={busy} error={error} message={message} pending={!!pending} retry={retryPending}
  /> : null;
  const resetProgramme = () => { setProgrammeEdit(null); setProgrammeDraft(blankProgramme); };
  const resetEmployer = () => { setAddFor(''); setEmployerEdit(null); setEmployerDraft(blankEmployer); };
  const resetContact = () => { setAddFor(''); setContactEdit(null); setContactDraft({ ...blankContact, employerId: programmeEmployers[0]?.id ?? '' }); };
  const resetVacancy = () => { setAddFor(''); setVacancyEdit(null); setVacancyDraft({ ...blankVacancy, employerId: programmeEmployers[0]?.id ?? '' }); };
  const resetJobAdvert = () => {
    setJobAdvertDraft({ ...blankJobAdvert, employerId: programmeEmployers[0]?.id ?? '' });
    setJobAdvertReview(false);
  };
  const resetParticipant = () => { setParticipantEdit(null); setParticipantDraft(blankParticipant); };
  const selectProgramme = (programmeId: string) => {
    if (recordNavigationLocked) return;
    if (!data.programmes.some((programme) => programme.id === programmeId)) return;
    setArea(null);
    setEmployerLocked(false);
    setTeamLocked(false);
    setStaffOpen(false);
    storeProgrammeId(workspaceId, userId, programmeId);
    setSelectedProgrammeId(programmeId);
    resetEmployer();
    setContactEdit(null);
    setContactDraft(blankContact);
    setVacancyEdit(null);
    setVacancyDraft(blankVacancy);
    setJobAdvertDraft(blankJobAdvert);
    setJobAdvertReview(false);
    resetParticipant();
    setAssignmentParticipantId('');
    setAssignmentAdviserId('');
    setNoteDrafts({});
    setContactRefreshKeys({});
    setCaseloadSearch('');
    setCaseloadPage(1);
    setSpecialistFilter('all');
    setRecordStatusFilter('active');
    setExportPreview(false);
    setExportMessage('');
    setContactEditing(false);
    setOpenRecordRequest(null);
    setMessage('');
    setError('');
    setFeedbackTarget('');
  };

  const saveProgramme = (event: FormEvent) => {
    event.preventDefault();
    if (!validateForm(event.currentTarget as HTMLFormElement, [[programmeDraft.name, 'a programme name'], [programmeDraft.timezone, 'a programme timezone']])) return;
    void saveAttempt(
      attempt('programme', null, programmeEdit?.id ?? null, programmeEdit?.version ?? 0, programmeDraft),
      programmeEdit ? 'Programme configuration updated.' : 'Programme created.',
    ).then((confirmed) => { if (confirmed) resetProgramme(); });
  };
  const saveEmployer = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedProgramme) return;
    if (!validateForm(event.currentTarget as HTMLFormElement, [[employerDraft.employerKey, 'an employer reference'], [employerDraft.displayName, 'an employer name']])) return;
    void saveAttempt(
      attempt('employer', selectedProgramme.id, employerEdit?.id ?? null, employerEdit?.version ?? 0, employerDraft),
      employerEdit ? 'Employer updated.' : 'Employer created.',
    ).then((confirmed) => { if (confirmed) resetEmployer(); });
  };
  const saveContact = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedProgramme) return;
    if (!validateForm(event.currentTarget as HTMLFormElement, [
      [contactDraft.employerId, 'an employer'],
      [contactDraft.contactKey, 'a contact reference'],
      [contactDraft.preferredName, 'a contact name'],
      ...(contactDraft.suppressed ? [[contactDraft.suppressionReasonKey, 'a suppression reason'] as [string, string]] : []),
    ])) return;
    void saveAttempt(
      attempt('contact', selectedProgramme.id, contactEdit?.id ?? null, contactEdit?.version ?? 0, contactDraft),
      contactEdit ? 'Employer contact updated.' : 'Employer contact created.',
    ).then((confirmed) => { if (confirmed) resetContact(); });
  };
  const saveVacancy = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedProgramme) return;
    if (!validateForm(event.currentTarget as HTMLFormElement, [[vacancyDraft.employerId, 'an employer'], [vacancyDraft.vacancyKey, 'a Job opportunity reference'], [vacancyDraft.title, 'a Job opportunity title']])) return;
    const payload = { ...vacancyDraft, requiredSkillKeys: splitKeys(vacancyDraft.requiredSkillKeys), desiredSkillKeys: splitKeys(vacancyDraft.desiredSkillKeys) };
    void saveAttempt(
      attempt('vacancy', selectedProgramme.id, vacancyEdit?.id ?? null, vacancyEdit?.version ?? 0, payload),
      vacancyEdit ? 'Vacancy updated.' : 'Vacancy created.',
    ).then((confirmed) => { if (confirmed) resetVacancy(); });
  };
  const reviewJobAdvert = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedProgramme) return;
    if (!validateForm(event.currentTarget as HTMLFormElement, [
      [jobAdvertDraft.sourceText, 'the pasted job advert'],
      [jobAdvertDraft.employerId, 'an employer'],
      [jobAdvertDraft.vacancyKey, 'a Job opportunity reference'],
      [jobAdvertDraft.title, 'a role title'],
    ])) return;
    setError('');
    setMessage('');
    setFeedbackTarget('job_advert_import');
    setJobAdvertReview(true);
  };
  const confirmJobAdvert = () => {
    if (!selectedProgramme || !jobAdvertReview) return;
    const payload = {
      ...jobAdvertDraft,
      requiredSkillKeys: splitKeys(jobAdvertDraft.requiredSkillKeys),
    };
    void saveAttempt(
      attempt('job_advert_import', selectedProgramme.id, null, 0, payload),
      'Reviewed job advert saved. It is now available in opportunity review.',
      'job_advert_import',
    ).then((confirmed) => { if (confirmed) resetJobAdvert(); });
  };
  const saveParticipant = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedProgramme) return;
    if (!validateForm(event.currentTarget as HTMLFormElement, [[participantDraft.participantKey, 'a Service user ID'], [participantDraft.preferredName, 'the name the Service user is known by'], [participantDraft.caseReference, 'a case reference']])) return;
    const payload = {
      ...participantDraft,
      desiredRoleKeys: splitKeys(participantDraft.desiredRoleKeys),
      skillKeys: splitKeys(participantDraft.skillKeys),
      vacancySearchGeographyKeys: splitKeys(participantDraft.vacancySearchGeographyKeys),
    };
    void saveAttempt(
      attempt(participantEdit || isManager ? 'participant' : 'participant_intake', selectedProgramme.id, participantEdit?.id ?? null, participantEdit?.version ?? 0, payload),
      participantEdit ? 'Employment profile saved.' : 'Service user added.',
    ).then((confirmed) => { if (confirmed) resetParticipant(); });
  };
  const saveParticipantContact = (participant: ProgrammeHubParticipant, record: ParticipantContactRecord | null, draft: ParticipantContactDraft) => {
    if (!selectedProgramme || participant.programmeId !== selectedProgramme.id || participant.workspaceId !== workspaceId) return Promise.resolve(false);
    return saveAttempt(attempt('participant_contact', selectedProgramme.id, record?.id ?? null, record?.version ?? 0, { participantId: participant.id, ...draft }), 'Contact details saved.');
  };
  const saveParticipantNote = (participant: ProgrammeHubParticipant) => {
    if (!selectedProgramme) return;
    const body = noteDrafts[participant.id]?.trim() ?? '';
    if (!body) {
      setError('Enter a participant note before saving.');
      return;
    }
    void saveAttempt(
      attempt('participant_note', selectedProgramme.id, null, 0, { participantId: participant.id, body }),
      `Note added to ${participant.preferredName}'s programme record.`,
    ).then(async (confirmed) => {
      if (!confirmed) return;
      setNoteDrafts((current) => ({ ...current, [participant.id]: '' }));
      try {
        const notes = await loadProgrammeHubParticipantNotes(workspaceId, readGateway);
        setData((current) => ({ ...current, participantNotes: notes.filter((note) => note.programmeId === selectedProgramme.id) }));
      } catch {
        setNotesError('The note was saved, but the timeline could not be refreshed. Refresh the page before adding another note.');
      }
    });
  };
  const saveParticipantStatus = (participant: ProgrammeHubParticipant) => {
    if (!selectedProgramme || !isManager || participantStatusId !== participant.id) return;
    const active = !participant.active;
    void saveAttempt(attempt('participant', selectedProgramme.id, participant.id, participant.version, {
      participantKey: participant.participantKey,
      preferredName: participant.preferredName,
      caseReference: participant.caseReference,
      desiredRoleKeys: participant.desiredRoleKeys,
      skillKeys: participant.skillKeys,
      vacancySearchGeographyKeys: participant.vacancySearchGeographyKeys,
      residencyEvidenceReference: participant.residencyEvidenceReference ?? '',
      active,
    }), active ? 'Service user reactivated.' : 'Service user archived.', 'participant_status').then((confirmed) => {
      if (!confirmed) return;
      setRecordStatusFilter(active ? 'active' : 'inactive');
      setParticipantStatusId(null);
      resetParticipant();
    });
  };

  const editProgramme = (programme: ProgrammeHubProgramme) => {
    setProgrammeEdit(programme);
    setProgrammeDraft({ name: programme.name, timezone: programme.timezone, brandingName: programme.brandingName ?? '', senderDisplayName: programme.senderDisplayName ?? '', senderReplyTo: programme.senderReplyTo ?? '', active: programme.active });
  };
  const editEmployer = (employer: ProgrammeHubEmployer) => {
    setEmployerEdit(employer);
    setEmployerDraft({ employerKey: employer.employerKey, displayName: employer.displayName, sectorKey: employer.sectorKey ?? '', primaryGeographyKey: employer.primaryGeographyKey ?? '', active: employer.active });
  };
  const editContact = (contact: ProgrammeHubEmployerContact) => {
    setContactEdit(contact);
    setContactDraft({ employerId: contact.employerId, contactKey: contact.contactKey, preferredName: contact.preferredName, roleTitle: contact.roleTitle ?? '', businessEmail: contact.businessEmail ?? '', businessPhone: contact.businessPhone ?? '', suppressed: contact.suppressed, suppressionReasonKey: contact.suppressionReasonKey ?? '', active: contact.active });
  };
  const editVacancy = (vacancy: ProgrammeHubVacancy) => {
    setVacancyEdit(vacancy);
    setVacancyDraft({ employerId: vacancy.employerId, employerContactId: vacancy.employerContactId ?? '', vacancyKey: vacancy.vacancyKey, title: vacancy.title, workGeographyKey: vacancy.workGeographyKey ?? '', requiredSkillKeys: joinKeys(vacancy.requiredSkillKeys), desiredSkillKeys: joinKeys(vacancy.desiredSkillKeys), active: vacancy.active });
  };
  const editParticipant = (participant: ProgrammeHubParticipant) => {
    setParticipantEdit(participant);
    setParticipantDraft({ participantKey: participant.participantKey, preferredName: participant.preferredName, caseReference: participant.caseReference, desiredRoleKeys: joinKeys(participant.desiredRoleKeys), skillKeys: joinKeys(participant.skillKeys), vacancySearchGeographyKeys: joinKeys(participant.vacancySearchGeographyKeys), residencyEvidenceReference: participant.residencyEvidenceReference ?? '', active: participant.active });
  };

  const exportCaseload = async () => {
    if (exporting || busy || pending || !selectedProgramme) return;
    const generation = exportContext.current.generation;
    setExporting(true); setExportMessage('');
    try {
      const previewRows = caseloadExportRows(data, workspaceId, selectedProgramme.id, userId, caseloadFilters);
      const fresh = await loadCurrentProgrammeData();
      if (exportContext.current.generation !== generation) return;
      const rows = caseloadExportRows(fresh, workspaceId, selectedProgramme.id, userId, caseloadFilters);
      if (JSON.stringify(rows) !== JSON.stringify(previewRows)) {
        setData((current) => ({ ...fresh, participantNotes: current.participantNotes }));
        setExportPreview(false);
        throw new Error('Caseload changed. Review the updated list, then export again.');
      }
      downloadCaseloadWorkbook(rows);
      setExportMessage(`Excel download started: ${rows.length} ${rows.length === 1 ? 'Service user' : 'Service users'}.`);
      setExportPreview(false);
    } catch (failure: unknown) {
      if (exportContext.current.generation === generation) setExportMessage(failure instanceof Error ? failure.message : 'Export failed. No file was downloaded.');
    } finally { setExporting(false); }
  };
  const summaryParticipants = filterCaseload(programmeParticipants, data, userId, { specialist: effectiveSpecialist, status: 'all', search: '' });
  const caseloadTools = selectedProgramme && (isManager || isAdviser) ? <div className="rev-outcomes-caseload-tools mt-4 space-y-3" aria-label="Employment Specialist overview">
    <p className="font-medium">{isManager ? 'Active Service users' : 'My active caseload'}: {summaryParticipants.filter((participant) => participant.active).length}{isManager && specialistFilter === 'all' ? ` - Unassigned: ${programmeParticipants.filter((participant) => participant.active && currentCaseload(participant, data).length === 0).length}` : ''}</p>
    <div className="grid gap-3 sm:grid-cols-2">
      {isManager && <label className="text-sm font-medium">View ES caseload<select className={`${inputClass} mt-1`} value={specialistFilter} onChange={(event) => { setSpecialistFilter(event.target.value); setCaseloadPage(1); }}>
        <option value="all">All Employment Specialists</option><option value="unassigned">Unassigned Service users</option>
        {activeProgrammeAdvisers.map((adviser) => <option key={adviser.id} value={adviser.userId}>{adviserLabel(adviser.userId, data, userId)} - {programmeParticipants.filter((participant) => participant.active && currentCaseload(participant, data).some((assignment) => assignment.adviserUserId === adviser.userId)).length} active</option>)}
      </select></label>}
      <label className="text-sm font-medium">Record status<select className={`${inputClass} mt-1`} value={recordStatusFilter} onChange={(event) => { setRecordStatusFilter(event.target.value as 'all' | 'active' | 'inactive'); setCaseloadPage(1); }}><option value="active">Active</option><option value="inactive">Archived</option><option value="all">All records</option></select></label>
    </div>
    <button type="button" className="btn-secondary" disabled={busy || !!pending || exporting || !visibleCaseload.length} onClick={() => { setExportMessage(''); setExportPreview((value) => !value); }}>Export caseload</button>
    {exportPreview && <div className="rounded border border-neutral-200 p-3 text-sm" aria-label="Caseload export preview">
      <p className="font-medium">{visibleCaseload.length} filtered {visibleCaseload.length === 1 ? 'Service user' : 'Service users'} - Excel (.xlsx) - All matching pages</p>
      <p className="mt-2">Includes: {caseloadColumns.join('; ')}.</p>
      <p className="mt-2">Excludes case notes, contact details, address evidence and restricted information. Active means an active record, not an employment outcome.</p>
      <button type="button" className="btn-primary mt-3" disabled={busy || !!pending || exporting} onClick={() => void exportCaseload()}>{exporting ? 'Checking access...' : 'Download Excel'}</button>
    </div>}
    {exportMessage && <p className="text-sm" role="status">{exportMessage}</p>}
  </div> : null;

  const localFeedbackAvailable = feedbackTarget === 'programme' ? isManager && currentArea === 'settings'
    : feedbackTarget === 'adviser' || feedbackTarget === 'participant_adviser' ? !!selectedProgramme && isManager && currentArea === 'team'
    : feedbackTarget === 'participant_status' ? !!selectedProgramme && isManager && currentArea === 'caseload' && selectedParticipants.length > 0
    : feedbackTarget === 'participant' ? !!selectedProgramme && currentArea === 'caseload' && (isManager || !!participantEdit)
    : (feedbackTarget.startsWith('participant_note:') || feedbackTarget.startsWith('participant_contact:')) ? currentArea === 'caseload' && selectedParticipants.some((participant) => feedbackTarget === `participant_note:${participant.id}` || feedbackTarget === `participant_contact:${participant.id}`)
    : !!selectedProgramme && canMaintainEmployerRecords && currentArea === (feedbackTarget === 'vacancy' ? 'jobs' : 'employers');

  const person = currentArea === 'caseload' ? selectedParticipants[0] ?? null : null;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const heroTitle = person ? person.preferredName
    : !selectedProgramme ? 'Outcomes'
      : currentArea === 'employers' ? count(programmeEmployers.length, 'employer', 'employers')
        : currentArea === 'jobs' ? count(programmeVacancies.length, 'job', 'jobs')
          : currentArea === 'team' ? 'Your team' : currentArea === 'vocational' ? 'Profile questions' : currentArea === 'settings' ? 'Settings'
            : `${count(programmeParticipants.filter((participant) => participant.active).length, 'person', 'people')} supported`;

  if (!ready && !error) return <main className="rev-outcomes" role="status">Loading Outcomes / Programme Hub...</main>;

  return (
    <main className={`rev-outcomes rev-outcomes-simple mx-auto flex max-w-7xl flex-col gap-6${person ? ' is-person' : ''}`}>
      {person && <button type="button" className="rev-outcomes-back" disabled={recordNavigationLocked} onClick={() => setOpenRecordRequest(null)}>Back to your people</button>}
      <header className="rev-outcomes-hero">
        {person ? <p>{person.participantKey}</p> : data.programmes.length > 0 && <label><span className="sr-only">Choose a programme</span>
          <select value={selectedProgrammeId} disabled={recordNavigationLocked} onChange={(event) => selectProgramme(event.target.value)}>
            {data.programmes.map((programme) => <option key={programme.id} value={programme.id}>{programme.name}</option>)}
          </select></label>}
        <h1>{heroTitle}</h1>
      </header>
      {window.location.hostname.startsWith('deploy-preview-') && <p role="note" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-900">This is a preview. Have a look around, but saving and AI only work on the live site.</p>}

      {(!feedbackTarget || !localFeedbackAvailable) && <SaveFeedback busy={busy} error={error} message={message} pending={!!pending} retry={retryPending} />}


      {ready && (isManager || isAdviser) && <>
        <nav className="rev-outcomes-areas" aria-label="Employment support areas">
          {[['caseload', 'People'], ['employers', 'Employers'], ['jobs', 'Jobs']].map(([key, label]) => <button key={key} type="button" aria-current={currentArea === key ? 'page' : undefined} className={currentArea === key ? 'rev-tab rev-tab-active' : 'rev-tab'} disabled={recordNavigationLocked && currentArea !== key} onClick={() => changeArea(key as ProgrammeArea)}>{label}</button>)}
        </nav>
        {recordNavigationLocked && <p className="text-sm" role="status">{busy || pending || employerLocked || teamLocked ? 'Finish or confirm the current request before changing areas.' : 'Save or cancel your edit before changing areas.'}</p>}
        <h2 ref={areaHeading} tabIndex={-1} className="sr-only">{currentArea === 'team' ? 'Team workspace' : currentArea === 'caseload' ? 'Caseload workspace' : currentArea === 'employers' ? 'Employer workspace' : currentArea === 'jobs' ? 'Job opportunities workspace' : currentArea === 'vocational' ? 'Vocational profile templates workspace' : 'Programme settings workspace'}</h2>
      </>}
      {isManager && currentArea === 'vocational' && selectedProgramme && !recordNavigationLocked && (
  <section className="card p-5" aria-label="Vocational profile templates">
    <VocationalProfileBuilder
      key={`${workspaceId}:${userId}:${selectedProgramme.id}`}
      workspaceId={workspaceId}
      userId={userId}
      programmeId={selectedProgramme.id}
    />
  </section>
)}
      <div hidden={currentArea !== 'settings'} className="space-y-6">
      {isManager && (
        <details className="card p-5" onToggle={(event) => { if (!event.currentTarget.open && feedbackTarget === 'programme' && (busy || pending)) event.currentTarget.open = true; }} open={data.programmes.length === 0 || (feedbackTarget === 'programme' && (busy || !!pending || !!error || !!message))}>
          <summary className="cursor-pointer font-semibold">Programme configuration</summary>
          <form className="mt-4 grid gap-4 md:grid-cols-2" data-save-target="programme" noValidate onSubmit={saveProgramme}>
            <Field label="Programme name"><input disabled={busy || !!pending} required className={inputClass} value={programmeDraft.name} onChange={(event) => setProgrammeDraft({ ...programmeDraft, name: event.target.value })} /></Field>
            <Field label="Timezone"><input disabled={busy || !!pending} required className={inputClass} value={programmeDraft.timezone} onChange={(event) => setProgrammeDraft({ ...programmeDraft, timezone: event.target.value })} /></Field>
            <Field label="Programme branding name"><input disabled={busy || !!pending} className={inputClass} value={programmeDraft.brandingName} onChange={(event) => setProgrammeDraft({ ...programmeDraft, brandingName: event.target.value })} /></Field>
            <Field label="Sender display name"><input disabled={busy || !!pending} className={inputClass} value={programmeDraft.senderDisplayName} onChange={(event) => setProgrammeDraft({ ...programmeDraft, senderDisplayName: event.target.value })} /></Field>
            <Field label="Sender reply address"><input disabled={busy || !!pending} type="email" className={inputClass} value={programmeDraft.senderReplyTo} onChange={(event) => setProgrammeDraft({ ...programmeDraft, senderReplyTo: event.target.value })} /></Field>
            <div className="flex items-end gap-2"><button className="btn-primary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || !!pending}>{busy && feedbackTarget === 'programme' ? 'Saving...' : programmeEdit ? 'Save programme changes' : 'Create programme'}</button>{programmeEdit && <button type="button" className="btn-secondary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" onClick={resetProgramme}>Cancel</button>}</div>
          {renderSaveFeedback('programme')}</form>
          {data.programmes.length > 0 && <ul className="mt-4 space-y-2">{data.programmes.map((programme) => <li key={programme.id} className="flex items-center justify-between rounded border p-3"><span>{programme.name}</span><button className="btn-secondary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={!!pending} onClick={() => editProgramme(programme)}>Edit</button></li>)}</ul>}
        </details>
      )}
      {selectedProgramme && isManager && <details className="card p-5">
        <summary className="cursor-pointer font-semibold">Programme settings</summary>
        <ConfigurationState programme={selectedProgramme} data={data} />
      </details>}

      </div>

      <div hidden={currentArea !== 'team'} className="space-y-6">
      {selectedProgramme && isManager && (
        <section className="card p-5" aria-labelledby="adviser-heading">
          <h2 id="adviser-heading" className="text-xl font-semibold">My team</h2>
          <details className="mt-4" open={staffOpen || teamLocked} onToggle={(event) => { if (!event.currentTarget.open && teamLocked) event.currentTarget.open = true; setStaffOpen(event.currentTarget.open); }}><summary className="cursor-pointer font-semibold">Invite or manage staff</summary><WorkspaceTeamPanel key={`${workspaceId}:${userId}`} workspaceId={workspaceId} userId={userId} onChanged={load} onLocked={setTeamLocked} /></details>
          <div className="mt-4 flex flex-wrap gap-3"><button type="button" className="btn-secondary" disabled={recordNavigationLocked} onClick={() => { setSpecialistFilter('all'); setCaseloadPage(1); changeArea('caseload'); }}>View all Service users</button><button type="button" className="btn-secondary" disabled={recordNavigationLocked} onClick={() => { setSpecialistFilter('unassigned'); setCaseloadPage(1); changeArea('caseload'); }}>View unassigned</button></div>
          {activeProgrammeAdvisers.length === 0 ? <p className="mt-4 text-sm">No Employment Specialists added yet.</p> : <ul className="mt-4 divide-y divide-neutral-200" aria-label="Programme Employment Specialists">{activeProgrammeAdvisers.map((adviser) => <li key={adviser.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold">{adviserLabel(adviser.userId, data, userId)}</p><p className="text-sm text-neutral-600">{programmeParticipants.filter((participant) => participant.active && currentCaseload(participant, data).some((assignment) => assignment.adviserUserId === adviser.userId)).length} active {programmeParticipants.filter((participant) => participant.active && currentCaseload(participant, data).some((assignment) => assignment.adviserUserId === adviser.userId)).length === 1 ? 'Service user' : 'Service users'}</p></div><div className="flex flex-wrap gap-2"><button type="button" className="btn-secondary" disabled={recordNavigationLocked} onClick={() => { setSpecialistFilter(adviser.userId); setCaseloadPage(1); changeArea('caseload'); }}>Open caseload</button><button type="button" className="btn-secondary" disabled={recordNavigationLocked} onClick={() => setAdviserStatusId(adviser.id)}>Remove from programme</button></div>
            {adviserStatusId === adviser.id && <div className="w-full rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="group" aria-label="Confirm Employment Specialist removal"><p>Remove this Employment Specialist from the programme? Their programme access stops immediately. Existing records and caseload links remain saved; re-adding them restores access to active links. Suspend organisation access separately if they must lose all workspace access.</p><button type="button" className="btn-primary mt-2" disabled={busy || !!pending} onClick={() => void saveAttempt(attempt('adviser', selectedProgramme.id, adviser.id, adviser.version, { userId: adviser.userId, active: false }), 'Employment Specialist removed from this programme. Existing records and caseload history were preserved.').then((confirmed) => { if (confirmed) setAdviserStatusId(null); })}>Confirm removal</button><button type="button" className="btn-secondary ml-2" disabled={busy || !!pending} onClick={() => setAdviserStatusId(null)}>Keep programme access</button></div>}
          </li>)}</ul>}

          <details className="mt-4 rounded-lg border border-neutral-200 p-4" onToggle={(event) => { if (!event.currentTarget.open && feedbackTarget === 'adviser' && (busy || pending || adviserStatusId)) event.currentTarget.open = true; }} open={feedbackTarget === 'adviser' && (busy || !!pending || !!error || !!message || !!adviserStatusId)}>
            <summary className="cursor-pointer font-medium">Add ES to programme ({activeProgrammeAdvisers.length})</summary>
            {eligibleMembers.length > 0 && <>
          <div className="mt-3 grid gap-3 md:grid-cols-[1fr_auto]">
            <select disabled={busy || !!pending} aria-label="Organisation member to add as Employment Specialist" className={inputClass} value={adviserUserId} onChange={(event) => setAdviserUserId(event.target.value)}>
              <option value="">Select an existing organisation member</option>
              {eligibleMembers.map((member) => <option key={member.userId} value={member.userId}>{adviserLabel(member.userId, data, userId)}</option>)}
            </select>
            <button className="btn-primary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={!adviserUserId || busy || !!pending} onClick={() => {
              const existing = programmeAdvisers.find((adviser) => adviser.userId === adviserUserId);
              void saveAttempt(attempt('adviser', selectedProgramme.id, existing?.id ?? null, existing?.version ?? 0, { userId: adviserUserId, active: true }), existing ? 'Employment Specialist restored to this programme.' : 'Employment Specialist added.').then((confirmed) => { if (confirmed) setAdviserUserId(''); });
            }}>{busy && feedbackTarget === 'adviser' ? 'Saving...' : 'Add Employment Specialist'}</button>
          </div>
            </>}
            {eligibleMembers.length === 0 && <p className="mt-2 text-sm text-neutral-600">No one else to add yet. Invite staff above first.</p>}
            {renderSaveFeedback('adviser')}
          {activeProgrammeAdvisers.length > 0 && <ul aria-label="Active programme Employment Specialists" className="mt-3 flex flex-wrap gap-2 text-sm">{activeProgrammeAdvisers.map((adviser) => <li key={adviser.id} className="rounded bg-neutral-100 px-3 py-2">{adviserLabel(adviser.userId, data, userId)}</li>)}</ul>}
          </details>
          <details className="mt-4 rounded border p-4" onToggle={(event) => { if (!event.currentTarget.open && feedbackTarget === 'participant_adviser' && (busy || pending || unassignId)) event.currentTarget.open = true; }} open={feedbackTarget === 'participant_adviser' && (busy || !!pending || !!error || !!message || !!unassignId)}><summary className="cursor-pointer font-medium">Assign an Employment Specialist</summary>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <select disabled={busy || !!pending || !!unassignId} aria-label="Service user for caseload" className={inputClass} value={assignmentParticipantId} onChange={(event) => setAssignmentParticipantId(event.target.value)}>
              <option value="">Select Service user</option>{programmeParticipants.filter((participant) => participant.active).map((participant) => <option key={participant.id} value={participant.id}>{participant.preferredName} - {participant.caseReference}</option>)}
            </select>
            <select disabled={busy || !!pending || !!unassignId} aria-label="Employment Specialist for caseload" className={inputClass} value={assignmentAdviserId} onChange={(event) => setAssignmentAdviserId(event.target.value)}>
              <option value="">Select Employment Specialist</option>{activeProgrammeAdvisers.map((adviser) => <option key={adviser.id} value={adviser.userId}>{adviserLabel(adviser.userId, data, userId)}</option>)}
            </select>
            <button className="btn-primary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={!assignmentParticipantId || !assignmentAdviserId || selectedCaseloadAssignment?.active || replacingAssignedSpecialist || !!unassignId || busy || !!pending} onClick={() => { if (replacingAssignedSpecialist || unassignId) return; void saveAttempt(attempt(
              'participant_adviser',
              selectedProgramme.id,
              selectedCaseloadAssignment?.id ?? null,
              selectedCaseloadAssignment?.version ?? 0,
              { participantId: assignmentParticipantId, adviserUserId: assignmentAdviserId, active: true },
            ), selectedCaseloadAssignment ? 'Assignment restored.' : 'Assigned.').then((confirmed) => {
              if (confirmed) {
                setAssignmentParticipantId('');
                setAssignmentAdviserId('');
              }
            }); }}>{busy && feedbackTarget === 'participant_adviser' ? 'Saving...' : selectedCaseloadAssignment?.active ? 'Already assigned' : selectedCaseloadAssignment ? 'Restore assignment' : 'Assign ES'}</button>{renderSaveFeedback('participant_adviser')}
          </div>
          {assignmentAdviserId && replacingAssignedSpecialist && <p className="mt-3 text-sm">This Service user already has another ES. Unassign the current ES below before assigning a replacement.</p>}
          {currentAssignments.length > 0 && <div className="mt-4" aria-label="Current Service-user ES assignments">
            <h3 className="font-semibold">Current ES assignments</h3>
            <ul className="mt-2 space-y-2">{currentAssignments.map((assignment) => <li key={assignment.id} className="rounded border p-3">
              <p>{adviserLabel(assignment.adviserUserId, data, userId)}</p>
              {unassignId !== assignment.id && <button type="button" className="btn-secondary mt-2" disabled={busy || !!pending || !!unassignId} onClick={() => setUnassignId(assignment.id)}>Unassign ES</button>}
              {unassignId === assignment.id && <div role="group" aria-label="Confirm ES unassignment" className="mt-2 space-y-2">
                <p>Unassign {adviserLabel(assignment.adviserUserId, data, userId)} from {assignmentParticipant?.preferredName}? Saved records and assignment history will remain. No replacement is assigned automatically.</p>
                <button type="button" className="btn-primary" disabled={busy || !!pending} onClick={() => void saveAttempt(attempt('participant_adviser', selectedProgramme.id, assignment.id, assignment.version, {
                  participantId: assignment.participantId, adviserUserId: assignment.adviserUserId, active: false,
                }), 'ES unassigned. You can now assign a replacement.').then((confirmed) => { if (confirmed) setUnassignId(null); })}>Confirm unassignment</button>
                <button type="button" className="btn-secondary ml-2" disabled={busy || !!pending} onClick={() => setUnassignId(null)}>Keep assignment</button>
              </div>}
            </li>)}</ul>
          </div>}
          {activeProgrammeAdvisers.length === 0 && <p className="mt-2 text-sm text-neutral-600">Add an ES to this programme first.</p>}

          </details>

        </section>
      )}

      </div>

      <div hidden={currentArea !== 'caseload'} className="space-y-6">
      <div className={`rev-outcomes-caseload-layout${selectedParticipants.length ? ' rev-outcomes-record-open' : ''}`}>
      {selectedProgramme && (isManager || isAdviser) && <section className="rev-outcomes-caseload card p-5">
          <CompactCaseload title={!isManager || specialistFilter === 'all' ? 'Your people' : specialistFilter === 'unassigned' ? 'People with no Employment Specialist' : `${adviserLabel(specialistFilter, data, userId)}: people`} tools={caseloadTools} total={programmeParticipants.length} onAssign={isManager ? () => { setAssignmentParticipantId(''); changeArea('team'); } : undefined} onAdd={() => setAddOpen(true)} onStatus={noteStatus} statuses={profileStatuses} workspaceId={workspaceId} programmeId={selectedProgramme.id} participants={visibleCaseload} visible={pageParticipants} totalMatches={visibleCaseload.length} data={data} userId={userId} search={caseloadSearch} onSearch={(value) => { setCaseloadSearch(value); setCaseloadPage(1); }} page={currentPage} pages={pageCount} setPage={setCaseloadPage} selectedId={selectedParticipantId} locked={recordNavigationLocked} openRecord={openParticipantRecord} vocationalRefreshKeys={vocationalRefreshKeys} />
      </section>}
      {selectedProgramme && (isManager || isAdviser) && selectedParticipants.map((participant) => <section key={participant.id} className="rev-outcomes-record card p-5" aria-label="Selected Service-user record">
        {!participant.active && <p role="status" className="mb-3 rounded border border-amber-300 bg-amber-50 p-3 font-medium text-amber-900">Archived - this record and its history remain available, but participant content is read-only.</p>}
        <div className="rev-steps">
        <h2>{participant.preferredName}: next steps</h2>
        <ParticipantVocationalAssessment done={profileStatuses[participant.id]?.status === 'completed'} statusLine={<VocationalStatusPanel line workspaceId={workspaceId} programmeId={selectedProgramme.id} participantId={participant.id} refresh={vocationalRefreshKeys[participant.id] ?? 0} onStatus={noteStatus} />} readOnly={!participant.active} workspaceId={workspaceId} programmeId={selectedProgramme.id} participantId={participant.id} participantName={participant.preferredName} caseReference={participant.caseReference} onReviewQuestionnaire={isManager ? () => changeArea('vocational') : undefined} onStatusChange={refreshVocationalStatus} assignedSpecialists={currentCaseload(participant, data).map((assignment) => adviserLabel(assignment.adviserUserId, data, userId))} isManager={isManager} consentAdvisers={currentCaseload(participant, data).filter((assignment) => activeProgrammeAdvisers.some((adviser) => adviser.userId === assignment.adviserUserId)).map((assignment) => ({ userId: assignment.adviserUserId, label: adviserLabel(assignment.adviserUserId, data, userId) }))} />
        <ParticipantActionPlan statusLine={<ActionPlanLine workspaceId={workspaceId} programmeId={selectedProgramme.id} participantId={participant.id} />} readOnly={!participant.active} workspaceId={workspaceId} userId={userId} onNavigationLockChange={setActionPlanLocked} programmeId={selectedProgramme.id} participantId={participant.id} assignableSpecialists={currentCaseload(participant, data).filter((assignment) => activeProgrammeAdvisers.some((adviser) => adviser.userId === assignment.adviserUserId)).map((assignment) => ({ userId: assignment.adviserUserId, label: adviserLabel(assignment.adviserUserId, data, userId) }))} staffLabel={(staffUserId) => adviserLabel(staffUserId, data, userId)} />
        <ParticipantOpportunityReview workspaceId={workspaceId} userId={userId} programmeId={selectedProgramme.id} participantId={participant.id} />
        </div>
        <ParticipantRecord key={participant.id} readOnly={!participant.active} participant={participant} contactDetails={(openRequest) => <ParticipantContactDetails readOnly={!participant.active} workspaceId={workspaceId} programmeId={selectedProgramme.id} participantId={participant.id} openRequest={openRequest} refreshKey={contactRefreshKeys[participant.id] ?? 0} busy={busy || !!pending} pending={pending} feedback={renderSaveFeedback(`participant_contact:${participant.id}`)} onEditingChange={setContactEditing} onSave={(record, draft) => saveParticipantContact(participant, record, draft)} />} openRequest={openRecordRequest?.programmeId === selectedProgramme.id && openRecordRequest.participantId === participant.id ? openRecordRequest.sequence : 1} notes={programmeNotes.filter((note) => note.participantId === participant.id)} programme={selectedProgramme} data={data} userId={userId} noteDraft={noteDrafts[participant.id] ?? ''} notesReady={notesReady} notesError={notesError} busy={busy || !!pending} saving={busy && feedbackTarget === `participant_note:${participant.id}`} feedback={renderSaveFeedback(`participant_note:${participant.id}`)} keepNotesOpen={feedbackTarget === `participant_note:${participant.id}` && (!!pending || !!error || busy)} edit={() => editParticipant(participant)} setNote={(body) => setNoteDrafts((current) => ({ ...current, [participant.id]: body }))} saveNote={() => saveParticipantNote(participant)} />
        {participant.active && participantEdit && (isManager ? <form className="grid gap-3 md:grid-cols-3" data-save-target="participant" noValidate onSubmit={saveParticipant}><p className="col-span-full text-sm text-neutral-600">Use commas to separate jobs, skills or locations.</p>
          <Field label="Service user ID"><input disabled={busy || !!pending} readOnly={hasRevId(participantEdit.participantKey)} required className={inputClass} value={participantDraft.participantKey} onChange={(event) => setParticipantDraft({ ...participantDraft, participantKey: event.target.value })} /></Field>
          <Field label="Known as"><input disabled={busy || !!pending} required className={inputClass} value={participantDraft.preferredName} onChange={(event) => setParticipantDraft({ ...participantDraft, preferredName: event.target.value })} /></Field>
          <Field label="Case reference"><input disabled={busy || !!pending} required className={inputClass} value={participantDraft.caseReference} onChange={(event) => setParticipantDraft({ ...participantDraft, caseReference: event.target.value })} /></Field>
          <Field label="Jobs of interest"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.desiredRoleKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, desiredRoleKeys: event.target.value })} /></Field>
          <Field label="Work skills"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.skillKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, skillKeys: event.target.value })} /></Field>
          <Field label="Preferred work locations"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.vacancySearchGeographyKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, vacancySearchGeographyKeys: event.target.value })} /></Field>
          <Field label="Proof of address reference (optional)"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.residencyEvidenceReference} onChange={(event) => setParticipantDraft({ ...participantDraft, residencyEvidenceReference: event.target.value })} /></Field>
          <FormActions saveLabel="Save profile" addLabel="Add Service user" editing={!!participantEdit} saving={busy && feedbackTarget === 'participant'} busy={busy || !!pending} cancel={resetParticipant} />
        {renderSaveFeedback('participant')}</form> : <form className="mt-4 grid gap-3 md:grid-cols-2" data-save-target="participant" noValidate onSubmit={saveParticipant}><p className="col-span-full text-sm text-neutral-600">Use commas to separate jobs, skills or locations.</p><Field label="Known as"><input disabled={busy || !!pending} required className={inputClass} value={participantDraft.preferredName} onChange={(event) => setParticipantDraft({ ...participantDraft, preferredName: event.target.value })} /></Field><Field label="Jobs of interest"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.desiredRoleKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, desiredRoleKeys: event.target.value })} /></Field><Field label="Work skills"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.skillKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, skillKeys: event.target.value })} /></Field><Field label="Preferred work locations"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.vacancySearchGeographyKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, vacancySearchGeographyKeys: event.target.value })} /></Field><FormActions saveLabel="Save profile" editing saving={busy && feedbackTarget === 'participant'} busy={busy || !!pending} cancel={resetParticipant} />{renderSaveFeedback('participant')}</form>)}
        {isManager && <div className="rev-outcomes-archive" aria-label="Service-user record status controls">
          {participantStatusId !== participant.id ? <button type="button" className="btn-secondary" disabled={recordNavigationLocked} onClick={() => setParticipantStatusId(participant.id)}>{participant.active ? 'Archive Service user' : 'Reactivate Service user'}</button>
            : <div role="group" aria-label={`Confirm ${participant.active ? 'archive' : 'reactivation'}`} className="space-y-2">
              <p>{participant.active
                ? `Archive ${participant.preferredName}? Notes, vocational answers, action plans and assignment history will remain. The record will become read-only and leave active caseloads.`
                : `Reactivate ${participant.preferredName}? Saved history will remain. Employment Specialists who were removed or suspended will not regain access automatically.`}</p>
              <button type="button" className="btn-primary" disabled={busy || !!pending} onClick={() => saveParticipantStatus(participant)}>{busy && feedbackTarget === 'participant_status' ? 'Saving...' : participant.active ? 'Confirm archive' : 'Confirm reactivation'}</button>
              <button type="button" className="btn-secondary ml-2" disabled={busy || !!pending} onClick={() => setParticipantStatusId(null)}>Cancel</button>
            </div>}
          {renderSaveFeedback('participant_status')}
        </div>}
      </section>)}
      </div>

      {selectedProgramme && (isManager || isAdviser) && !participantEdit && <details className="card p-5 rev-outcomes-add" onToggle={(event) => { if (!event.currentTarget.open && feedbackTarget === 'participant' && (busy || pending)) event.currentTarget.open = true; setAddOpen(event.currentTarget.open); }} open={addOpen || (feedbackTarget === 'participant' && (busy || !!pending || !!error || !!message))}>
        <summary className="cursor-pointer font-semibold">Add a person</summary>
        <form className="grid gap-3 md:grid-cols-3" data-save-target="participant" noValidate onSubmit={saveParticipant}><p className="col-span-full text-sm text-neutral-600">Use commas to separate jobs, skills or locations.</p>
          <p className="col-span-full text-sm text-neutral-600">REV gives them their own ID number when you save.</p>
          <Field label="Known as"><input disabled={busy || !!pending} required className={inputClass} value={participantDraft.preferredName} onChange={(event) => setParticipantDraft({ ...participantDraft, preferredName: event.target.value })} /></Field>
          <Field label="Case reference"><input disabled={busy || !!pending} required className={inputClass} value={participantDraft.caseReference} onChange={(event) => setParticipantDraft({ ...participantDraft, caseReference: event.target.value })} /></Field>
          <Field label="Jobs of interest"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.desiredRoleKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, desiredRoleKeys: event.target.value })} /></Field>
          <Field label="Work skills"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.skillKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, skillKeys: event.target.value })} /></Field>
          <Field label="Preferred work locations"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.vacancySearchGeographyKeys} onChange={(event) => setParticipantDraft({ ...participantDraft, vacancySearchGeographyKeys: event.target.value })} /></Field>
          <Field label="Proof of address reference (optional)"><input disabled={busy || !!pending} className={inputClass} value={participantDraft.residencyEvidenceReference} onChange={(event) => setParticipantDraft({ ...participantDraft, residencyEvidenceReference: event.target.value })} /></Field>
          <FormActions saveLabel="Save profile" addLabel="Add Service user" editing={!!participantEdit} saving={busy && feedbackTarget === 'participant'} busy={busy || !!pending} cancel={resetParticipant} />
        {renderSaveFeedback('participant')}</form>
      </details>}

      </div>

      <div hidden={currentArea !== 'employers'} className="space-y-6">
      {selectedProgramme && canMaintainEmployerRecords && (
        <>
                    <ProgrammeEmployerEngagement
            key={`${workspaceId}:${selectedProgramme.id}`}
            workspaceId={workspaceId}
            userId={userId}
            programme={selectedProgramme}
            employers={programmeEmployers}
            contacts={programmeContacts}
            advisers={programmeAdvisers}
            members={data.members}
            isManager={isManager}
            canMaintain={canMaintainEmployerRecords}
            onEmployersChanged={load}
            onNavigationLockChange={setEmployerLocked}
            vacancies={programmeVacancies}
            onEditEmployer={(employerId) => { const employer = programmeEmployers.find((item) => item.id === employerId); if (employer) editEmployer(employer); }}
            onAddContact={(employerId) => { setContactEdit(null); setContactDraft({ ...blankContact, employerId }); setEmployerListOpen(true); setAddFor(`contact:${employerId}:${Date.now()}`); }}
            onAddJob={(employerId) => { setVacancyEdit(null); setVacancyDraft({ ...blankVacancy, employerId }); setAddFor(`vacancy:${employerId}:${Date.now()}`); changeArea('jobs'); }}
          />
          <details className="card space-y-6 p-5" open={employerListOpen || !!employerEdit || !!contactEdit || ['employer', 'contact'].includes(feedbackTarget)} onToggle={(event) => { if (!event.currentTarget.open && (!!employerEdit || !!contactEdit || (['employer', 'contact'].includes(feedbackTarget) && (busy || !!pending)))) event.currentTarget.open = true; setEmployerListOpen(event.currentTarget.open); }}>
          <summary className="cursor-pointer font-semibold">Add or edit employers and contacts</summary>
          <RecordSection goTo={employerEdit ? `${employerEdit.id}:${employerEdit.version}` : addFor.startsWith('employer:') ? addFor : ''} editing={!!employerEdit} formLocked={feedbackTarget === 'employer' && (busy || !!pending)} formLabel="Add employer" formOpen={!!employerEdit || addFor.startsWith('employer:') || (feedbackTarget === 'employer' && (busy || !!pending || !!error || !!message))} title="Employers" empty="No employers have been added to this programme." form={<form className="grid gap-3 md:grid-cols-3" data-save-target="employer" noValidate onSubmit={saveEmployer}>
            <Field label="Employer reference (for example, EMP-001)"><input disabled={busy || !!pending} required className={inputClass} value={employerDraft.employerKey} onChange={(event) => setEmployerDraft({ ...employerDraft, employerKey: event.target.value })} /></Field>
            <Field label="Employer name"><input disabled={busy || !!pending} required className={inputClass} value={employerDraft.displayName} onChange={(event) => setEmployerDraft({ ...employerDraft, displayName: event.target.value })} /></Field>
            <Field label="Sector (for example, retail)"><input disabled={busy || !!pending} className={inputClass} value={employerDraft.sectorKey} onChange={(event) => setEmployerDraft({ ...employerDraft, sectorKey: event.target.value })} /></Field>
            <Field label="Primary work area reference"><input disabled={busy || !!pending} className={inputClass} value={employerDraft.primaryGeographyKey} onChange={(event) => setEmployerDraft({ ...employerDraft, primaryGeographyKey: event.target.value })} /></Field>
            <FormActions editing={!!employerEdit} saving={busy && feedbackTarget === 'employer'} busy={busy || !!pending} cancel={resetEmployer} />
          {renderSaveFeedback('employer')}</form>}>
            {programmeEmployers.map((employer) => <RecordRow key={employer.id} title={employer.displayName} detail={employer.employerKey} edit={() => editEmployer(employer)} fields={[
              ['Employer reference', employer.employerKey], ['Sector', employer.sectorKey],
              ['Work area', employer.primaryGeographyKey], ['Record status', employer.active ? 'Active' : 'Inactive'],
            ]} />)}
          </RecordSection>

          <RecordSection goTo={contactEdit ? `${contactEdit.id}:${contactEdit.version}` : addFor.startsWith('contact:') ? addFor : ''} editing={!!contactEdit} formLocked={feedbackTarget === 'contact' && (busy || !!pending)} formLabel="Add employer contact" formOpen={!!contactEdit || addFor.startsWith('contact:') || (feedbackTarget === 'contact' && (busy || !!pending || !!error || !!message))} title="Employer contacts" empty="No employer contacts have been added to this programme." form={<form className="grid gap-3 md:grid-cols-3" data-save-target="contact" noValidate onSubmit={saveContact}>
            <Field label="Employer"><select disabled={busy || !!pending} required className={inputClass} value={contactDraft.employerId} onChange={(event) => setContactDraft({ ...contactDraft, employerId: event.target.value })}><option value="">Select employer</option>{programmeEmployers.map((employer) => <option key={employer.id} value={employer.id}>{employer.displayName}</option>)}</select></Field>
            <Field label="Contact reference (for example, CONTACT-001)"><input disabled={busy || !!pending} required className={inputClass} value={contactDraft.contactKey} onChange={(event) => setContactDraft({ ...contactDraft, contactKey: event.target.value })} /></Field>
            <Field label="Preferred name"><input disabled={busy || !!pending} required className={inputClass} value={contactDraft.preferredName} onChange={(event) => setContactDraft({ ...contactDraft, preferredName: event.target.value })} /></Field>
            <Field label="Role title"><input disabled={busy || !!pending} className={inputClass} value={contactDraft.roleTitle} onChange={(event) => setContactDraft({ ...contactDraft, roleTitle: event.target.value })} /></Field>
            <Field label="Business email"><input disabled={busy || !!pending} type="email" className={inputClass} value={contactDraft.businessEmail} onChange={(event) => setContactDraft({ ...contactDraft, businessEmail: event.target.value })} /></Field>
            <Field label="Business phone"><input disabled={busy || !!pending} className={inputClass} value={contactDraft.businessPhone} onChange={(event) => setContactDraft({ ...contactDraft, businessPhone: event.target.value })} /></Field>
            <label className="flex items-center gap-2 text-sm"><input disabled={busy || !!pending} type="checkbox" checked={contactDraft.suppressed} onChange={(event) => setContactDraft({ ...contactDraft, suppressed: event.target.checked })} />Suppress engagement preparation</label>
            {contactDraft.suppressed && <Field label="Reason for suppression"><input disabled={busy || !!pending} required className={inputClass} value={contactDraft.suppressionReasonKey} onChange={(event) => setContactDraft({ ...contactDraft, suppressionReasonKey: event.target.value })} /></Field>}
            <FormActions editing={!!contactEdit} saving={busy && feedbackTarget === 'contact'} busy={busy || !!pending} cancel={resetContact} />
          {renderSaveFeedback('contact')}</form>}>
            {programmeContacts.map((contact) => <RecordRow key={contact.id} title={contact.preferredName} detail={`${programmeEmployers.find((employer) => employer.id === contact.employerId)?.displayName ?? 'Employer'}${contact.suppressed ? ' - Suppressed' : ''}`} edit={() => editContact(contact)} fields={[
              ['Contact reference', contact.contactKey], ['Employer', programmeEmployers.find((employer) => employer.id === contact.employerId)?.displayName],
              ['Role title', contact.roleTitle], ['Business email', contact.businessEmail], ['Business phone', contact.businessPhone],
              ['Engagement preparation', contact.suppressed ? 'Suppressed' : 'Not suppressed'],
              ['Record status', contact.active ? 'Active' : 'Inactive'],
            ]} />)}
          </RecordSection>
          </details>
        </>
      )}

      </div>
      <div hidden={currentArea !== 'jobs'} className="space-y-6">
        {selectedProgramme && canMaintainEmployerRecords && (
          <>
          <RecordSection goTo={vacancyEdit ? `${vacancyEdit.id}:${vacancyEdit.version}` : addFor.startsWith('vacancy:') ? addFor : ''} editing={!!vacancyEdit} formLocked={feedbackTarget === 'vacancy' && (busy || !!pending)} formLabel="Add a job" formOpen={!!vacancyEdit || addFor.startsWith('vacancy:') || (feedbackTarget === 'vacancy' && (busy || !!pending || !!error || !!message))} title="Your jobs" empty="No jobs in this programme yet. Add one, or paste a job advert below. Jobs stay in the workspace and programme they were added to." form={<form className="grid gap-3 md:grid-cols-3" data-save-target="vacancy" noValidate onSubmit={saveVacancy}>
            <Field label="Employer"><select disabled={busy || !!pending} required className={inputClass} value={vacancyDraft.employerId} onChange={(event) => setVacancyDraft({ ...vacancyDraft, employerId: event.target.value, employerContactId: '' })}><option value="">Select employer</option>{programmeEmployers.map((employer) => <option key={employer.id} value={employer.id}>{employer.displayName}</option>)}</select></Field>
            <Field label="Employer contact"><select disabled={busy || !!pending} className={inputClass} value={vacancyDraft.employerContactId} onChange={(event) => setVacancyDraft({ ...vacancyDraft, employerContactId: event.target.value })}><option value="">No contact selected</option>{programmeContacts.filter((contact) => contact.employerId === vacancyDraft.employerId).map((contact) => <option key={contact.id} value={contact.id}>{contact.preferredName}</option>)}</select></Field>
            <Field label="Vacancy reference (for example, VAC-001)"><input disabled={busy || !!pending} required className={inputClass} value={vacancyDraft.vacancyKey} onChange={(event) => setVacancyDraft({ ...vacancyDraft, vacancyKey: event.target.value })} /></Field>
            <Field label="Vacancy title"><input disabled={busy || !!pending} required className={inputClass} value={vacancyDraft.title} onChange={(event) => setVacancyDraft({ ...vacancyDraft, title: event.target.value })} /></Field>
            <Field label="Work area reference"><input disabled={busy || !!pending} className={inputClass} value={vacancyDraft.workGeographyKey} onChange={(event) => setVacancyDraft({ ...vacancyDraft, workGeographyKey: event.target.value })} /></Field>
            <Field label="Required skills (comma separated)"><input disabled={busy || !!pending} className={inputClass} value={vacancyDraft.requiredSkillKeys} onChange={(event) => setVacancyDraft({ ...vacancyDraft, requiredSkillKeys: event.target.value })} /></Field>
            <Field label="Helpful skills (comma separated)"><input disabled={busy || !!pending} className={inputClass} value={vacancyDraft.desiredSkillKeys} onChange={(event) => setVacancyDraft({ ...vacancyDraft, desiredSkillKeys: event.target.value })} /></Field>
            <FormActions editing={!!vacancyEdit} saving={busy && feedbackTarget === 'vacancy'} busy={busy || !!pending} cancel={resetVacancy} />
          {renderSaveFeedback('vacancy')}</form>}>
            {programmeVacancies.map((vacancy) => <RecordRow key={vacancy.id} title={vacancy.title} detail={vacancy.workGeographyKey ? `Work area: ${vacancy.workGeographyKey}` : 'Work area needs review'} edit={() => editVacancy(vacancy)} fields={[
              ['Job opportunity reference', vacancy.vacancyKey], ['Employer', programmeEmployers.find((employer) => employer.id === vacancy.employerId)?.displayName],
              ['Employer contact', programmeContacts.find((contact) => contact.id === vacancy.employerContactId)?.preferredName],
              ['Work area', vacancy.workGeographyKey], ['Published pay', vacancy.publishedPay], ['Published shifts', vacancy.publishedShifts],
              ['Required skills', vacancy.requiredSkillKeys], ['Helpful skills', vacancy.desiredSkillKeys], ['Stated closing date', vacancy.closingDate],
              ['Source URL', vacancy.sourceUrl], ['Date added', vacancy.sourceAddedAt?.slice(0, 10)], ['Source advert wording', vacancy.sourceText],
              ['Verification', vacancy.sourceText ? 'Not independently verified' : null],
              ['Record status', vacancy.active ? 'Active' : 'Inactive'],
            ]} />)}
          </RecordSection>
          <section className="card p-5">
            <h2 className="sr-only">Add from a job advert</h2>
            <details open={jobAdvertReview || feedbackTarget === 'job_advert_import'} onToggle={(event) => {
              if (!event.currentTarget.open && (jobAdvertReview || (feedbackTarget === 'job_advert_import' && (busy || !!pending)))) event.currentTarget.open = true;
            }}>
              <summary className="cursor-pointer font-medium">Paste a job advert</summary>
              <p className="mt-1 text-sm text-neutral-600">Record only what the advert says. REV doesn’t check that the job is real.</p>
              <form className="mt-3 grid gap-3 md:grid-cols-3" data-save-target="job_advert_import" noValidate onSubmit={reviewJobAdvert}>
                {!jobAdvertReview ? <>
                  <div className="md:col-span-3"><Field label="Job advert text"><textarea disabled={busy || !!pending} required maxLength={20000} rows={10} className={inputClass} value={jobAdvertDraft.sourceText} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, sourceText: event.target.value })} /></Field></div>
                  <div className="md:col-span-3"><Field label="Source URL (optional)"><input disabled={busy || !!pending} type="url" maxLength={2000} className={inputClass} value={jobAdvertDraft.sourceUrl} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, sourceUrl: event.target.value })} /></Field></div>
                  <Field label="Employer"><select disabled={busy || !!pending} required className={inputClass} value={jobAdvertDraft.employerId} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, employerId: event.target.value, employerContactId: '' })}><option value="">Select existing programme employer</option>{programmeEmployers.filter((employer) => employer.active).map((employer) => <option key={employer.id} value={employer.id}>{employer.displayName}</option>)}</select></Field>
                  <Field label="Employer contact (optional)"><select disabled={busy || !!pending} className={inputClass} value={jobAdvertDraft.employerContactId} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, employerContactId: event.target.value })}><option value="">Not provided</option>{programmeContacts.filter((contact) => contact.employerId === jobAdvertDraft.employerId && contact.active).map((contact) => <option key={contact.id} value={contact.id}>{contact.preferredName}</option>)}</select></Field>
                  <Field label="Job record reference"><input disabled={busy || !!pending} required maxLength={120} className={inputClass} value={jobAdvertDraft.vacancyKey} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, vacancyKey: event.target.value })} /></Field>
                  <Field label="Role"><input disabled={busy || !!pending} required maxLength={200} className={inputClass} value={jobAdvertDraft.title} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, title: event.target.value })} /></Field>
                  <Field label="Location"><input disabled={busy || !!pending} maxLength={120} placeholder="Not provided" className={inputClass} value={jobAdvertDraft.workGeographyKey} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, workGeographyKey: event.target.value })} /></Field>
                  <Field label="Published pay"><input disabled={busy || !!pending} maxLength={500} placeholder="Not provided" className={inputClass} value={jobAdvertDraft.publishedPay} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, publishedPay: event.target.value })} /></Field>
                  <Field label="Published shifts"><textarea disabled={busy || !!pending} maxLength={1000} rows={3} placeholder="Not provided" className={inputClass} value={jobAdvertDraft.publishedShifts} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, publishedShifts: event.target.value })} /></Field>
                  <Field label="Required skills (comma separated)"><textarea disabled={busy || !!pending} rows={3} placeholder="Not provided" className={inputClass} value={jobAdvertDraft.requiredSkillKeys} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, requiredSkillKeys: event.target.value })} /></Field>
                  <Field label="Stated closing date"><input disabled={busy || !!pending} type="date" className={inputClass} value={jobAdvertDraft.closingDate} onChange={(event) => setJobAdvertDraft({ ...jobAdvertDraft, closingDate: event.target.value })} /></Field>
                  <div className="md:col-span-3 flex flex-wrap gap-2"><button className="btn-primary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy || !!pending}>Review before saving</button><button type="button" className="btn-secondary" disabled={busy || !!pending} onClick={resetJobAdvert}>Clear</button></div>
                </> : <div className="md:col-span-3 rounded border border-neutral-200 bg-neutral-50 p-4">
                  <h3 className="font-semibold">Confirm reviewed job advert</h3>
                  <p className="mt-1 text-sm text-neutral-600">This records staff-confirmed fields alongside the original pasted wording. It does not mark the vacancy as independently verified.</p>
                  {likelyJobAdvertDuplicates.length > 0 && <div role="alert" className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"><strong>Possible duplicate:</strong> {likelyJobAdvertDuplicates.map((vacancy) => `${vacancy.title} (${vacancy.vacancyKey})`).join(', ')}. Check the existing record before confirming.</div>}
                  <DetailFields fields={[
                    ['Employer', programmeEmployers.find((employer) => employer.id === jobAdvertDraft.employerId)?.displayName],
                    ['Role', jobAdvertDraft.title], ['Location', jobAdvertDraft.workGeographyKey],
                    ['Published pay', jobAdvertDraft.publishedPay], ['Published shifts', jobAdvertDraft.publishedShifts],
                    ['Required skills', splitKeys(jobAdvertDraft.requiredSkillKeys)], ['Stated closing date', jobAdvertDraft.closingDate],
                    ['Source URL', jobAdvertDraft.sourceUrl], ['Source advert wording', jobAdvertDraft.sourceText],
                  ]} />
                  <div className="mt-4 flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={busy || !!pending} onClick={confirmJobAdvert}>{busy && feedbackTarget === 'job_advert_import' ? 'Saving...' : 'Confirm and save'}</button><button type="button" className="btn-secondary" disabled={busy || !!pending} onClick={() => setJobAdvertReview(false)}>Edit details</button></div>
                </div>}
                {renderSaveFeedback('job_advert_import')}
              </form>
            </details>
          </section>
          </>
        )}
      </div>

      {ready && isManager && <nav className="rev-outcomes-manage" aria-label="Team and settings">
        {[['team', 'Team'], ['vocational', 'Profile questions'], ['settings', 'Settings']].map(([key, label]) => <button key={key} type="button" aria-current={currentArea === key ? 'page' : undefined} disabled={recordNavigationLocked && currentArea !== key} onClick={() => changeArea(key as ProgrammeArea)}>{label}</button>)}
      </nav>}

      {!isManager && !isAdviser && ready && <div className="card space-y-3 p-6 text-neutral-700" role="status">
        <h2 className="font-semibold">Programme access needs to be assigned</h2>
        <p>You are signed in, but you do not have an active Programme Hub adviser assignment for this programme.</p>
        <p>Ask your organisation manager to open Employment Specialists, add your existing staff account to the intended programme, and assign your Service users. Accepting a team invitation does not complete these steps.</p>
        <p>Other sections appear only when your organisation manager grants access. Check the current workspace shown above if you expected a different organisation.</p>
      </div>}
    </main>
  );
}

function CompactCaseload({ title, tools, total, onAssign, onAdd, onStatus, statuses, workspaceId, programmeId, participants, visible, totalMatches, data, userId, search, onSearch, page, pages, setPage, selectedId, locked, openRecord, vocationalRefreshKeys }: {
  title: string; tools: React.ReactNode; total: number; onAssign?: () => void; onAdd: () => void;
  onStatus: (participantId: string, status: VocationalStatus) => void; statuses: Record<string, VocationalStatus>;
  workspaceId: string; programmeId: string;
  participants: ProgrammeHubParticipant[]; visible: ProgrammeHubParticipant[]; totalMatches: number;
  data: ProgrammeHubData; userId: string; search: string; onSearch: (value: string) => void;
  page: number; pages: number; setPage: (page: number) => void; selectedId: string | null; locked: boolean;
  openRecord: (participant: ProgrammeHubParticipant) => void;
  vocationalRefreshKeys: Record<string, number>;
}) {
  const unassigned = participants.filter((participant) => participant.active && currentCaseload(participant, data).length === 0).length;
  const unfinished = visible.find((participant) => participant.active && statuses[participant.id]?.questionnaire && statuses[participant.id].status !== 'completed');
  const next = total === 0 ? { text: 'Add your first person', button: 'Add a person', go: onAdd }
    : onAssign && unassigned ? { text: unassigned === 1 ? '1 person needs an Employment Specialist' : `${unassigned} people need an Employment Specialist`, button: 'Choose one', go: onAssign }
      : unfinished ? { text: `${statuses[unfinished.id].status === 'in_progress' ? 'Finish' : 'Start'} ${unfinished.preferredName}’s profile`, button: 'Open', go: () => openRecord(unfinished) }
        : null;
  const searchBox = <label className="mt-3 block text-sm font-medium">Search people<input className={`${inputClass} mt-1`} value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Name, case reference or ES" /></label>;
  return <section className="rev-outcomes-summary" aria-label="Caseload overview">
    {next && <div className="rev-outcomes-next" role="group" aria-label="Do this next"><div><p>Do this next</p><h2>{next.text}</h2></div><button type="button" className="btn-primary" disabled={locked} onClick={next.go}>{next.button}</button></div>}
    <h2 className="rev-outcomes-title">{title}</h2>
    {total > 5 && searchBox}
    {visible.length === 0 ? <p className="mt-3 text-neutral-600">{search.trim() ? 'No one matches this search.' : total === 0 ? 'No one here yet.' : 'No one matches these filters.'}</p>
      : <ul className="rev-outcomes-people">{visible.map((participant) => {
        const assignments = currentCaseload(participant, data);
        return <li key={participant.id} className={selectedId === participant.id ? 'rev-outcomes-caseload-selected' : undefined}>
          <div><p className="font-semibold">{participant.preferredName}{!participant.active ? ' - Archived' : ''}</p>
            <p className="text-sm text-neutral-600">{participant.participantKey}, <span>{participant.caseReference}</span></p>
            <VocationalStatusPanel line workspaceId={workspaceId} programmeId={programmeId} participantId={participant.id} refresh={vocationalRefreshKeys[participant.id] ?? 0} onStatus={onStatus} />
            {statuses[participant.id]?.status === 'completed' && <ActionPlanLine prefix="Action plan: " workspaceId={workspaceId} programmeId={programmeId} participantId={participant.id} />}
            {assignments.length === 0 ? <p className="text-sm text-amber-800">No active Employment Specialist assigned.</p> : assignments.some((assignment) => assignment.adviserUserId !== userId) && <p className="text-sm text-neutral-600">Assigned to {assignments.map((assignment) => adviserLabel(assignment.adviserUserId, data, userId)).join(', ')}</p>}</div>
          <button type="button" className="rev-outcomes-open" aria-label={`Open ${participant.preferredName}`} aria-pressed={selectedId === participant.id} disabled={locked} onClick={() => openRecord(participant)}>Open</button>
        </li>;
      })}</ul>}
    {totalMatches > 0 && <nav className={`mt-4 flex flex-wrap items-center gap-3 text-base${pages < 2 ? ' rev-closed' : ''}`} aria-label="Caseload pages">
      <span>{(page - 1) * 10 + 1}-{Math.min(page * 10, totalMatches)} of {totalMatches}</span>
      <button type="button" className="btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" className="btn-secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
    </nav>}
    <details className="rev-outcomes-row"><summary>{total > 5 ? 'Filter or export' : 'Find, filter or export'}</summary>{total <= 5 && searchBox}{tools}</details>
  </section>;
}

function ConfigurationState({ programme, data }: { programme: ProgrammeHubProgramme; data: ProgrammeHubData }) {
  const missing = programmeNeedsReview(programme, data.contracts);
  return <section className="mt-4 border-t border-neutral-200 pt-4" aria-label="Programme settings status">
    <h2 className="font-medium">Configuration status</h2>
    {missing.length
      ? <p className="mt-1 text-sm text-neutral-700">Advanced setup is not available here yet. You can still manage records and case notes.</p>
      : <p className="mt-1 text-sm text-neutral-700">Required programme settings are recorded. This does not enable unfinished features.</p>}
    <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">View setup details</summary>
      {missing.length > 0 && <p className="mt-2">Still to configure: {missing.join(', ')}. Features that need these settings remain unavailable.</p>}
      <p className="mt-2 text-neutral-600">Postcode or location overlap never proves participant residency or programme eligibility.</p>
    </details>
  </section>;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-sm font-medium text-neutral-700">{label}<span className="mt-1 block">{children}</span></label>;
}
function RecordSection({ title, empty, form, children, formLabel, formOpen, formLocked, goTo, editing }: { title: string; empty: string; form: React.ReactNode; children: React.ReactNode; formLabel: string; formOpen: boolean; formLocked: boolean; goTo?: string; editing?: boolean }) {
  const formRef = useRef<HTMLDetailsElement>(null);
  // Edit sits on a row that can be far from the form, so take people to it.
  useEffect(() => {
    if (!goTo || !formRef.current) return;
    formRef.current.open = true;
    formRef.current.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    formRef.current.querySelector<HTMLElement>('input:not([type=checkbox]),select,textarea')?.focus({ preventScroll: true });
  }, [goTo]);
  return <section className="card p-5"><h2 className="text-xl font-semibold">{title}</h2><div className="mt-3 space-y-2">{Children.count(children) ? children : <p className="text-sm text-neutral-600">{empty}</p>}</div><details ref={formRef} className="rev-outcomes-add mt-4" open={formOpen} onToggle={(event) => { if (!event.currentTarget.open && formLocked) event.currentTarget.open = true; }}><summary className="cursor-pointer font-medium">{editing ? 'Edit details' : formLabel}</summary><div className="mt-3">{form}</div></details></section>;
}
type DetailValue = string | string[] | null | undefined;
function DetailFields({ fields }: { fields: Array<[string, DetailValue]> }) {
  return <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">{fields.map(([label, value]) => {
    const display = Array.isArray(value) ? value.join(', ') : value;
    return <div key={label}><dt className="font-medium text-neutral-700">{label}</dt><dd className="whitespace-pre-wrap break-words text-neutral-600">{display?.trim() || 'Not provided'}</dd></div>;
  })}</dl>;
}
function RecordRow({ title, detail, edit, fields }: { title: string; detail: string; edit: () => void; fields: Array<[string, DetailValue]> }) {
  return <article className="rev-outcomes-record-row rounded border border-neutral-200 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-medium">{title}</h3><p className="text-sm text-neutral-600">{detail}</p></div><button type="button" className="btn-secondary focus-visible:ring-2 active:scale-[0.98]" onClick={edit}>Edit</button></div>
    <details className="mt-3"><summary className="cursor-pointer font-medium text-primary-700 focus-visible:ring-2">View details</summary><DetailFields fields={fields} /></details>
  </article>;
}
function FormActions({ editing, busy, saving, cancel, saveLabel = 'Save changes', addLabel = 'Add record' }: { editing: boolean; busy: boolean; saving: boolean; cancel: () => void; saveLabel?: string; addLabel?: string }) {
  return <div className="flex flex-wrap items-end gap-2"><button className="btn-primary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={busy}>{saving ? 'Saving...' : editing ? saveLabel : addLabel}</button>{editing && <button type="button" disabled={busy} className="btn-secondary focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" onClick={cancel}>Cancel</button>}</div>;
}
function saveTarget(attempt: ProgrammeHubSaveAttempt) {
  if (attempt.operation === 'participant_intake') return 'participant';
  return attempt.operation === 'participant_note' || attempt.operation === 'participant_contact' ? `${attempt.operation}:${attempt.payload.participantId}` : attempt.operation;
}
function SaveFeedback({ busy, error, message, pending, retry }: { busy: boolean; error: string; message: string; pending: boolean; retry: () => void }) {
  return <div className="col-span-full mt-2" aria-live="polite" aria-atomic="true">
    {busy ? <p role="status" className="rounded border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900"><span className="font-semibold">Saving.</span> <span>Saving this Programme Hub change. Please wait.</span></p>
      : error && pending ? <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"><span className="font-semibold">Save status unknown.</span> <span>{error}</span><button type="button" className="btn-secondary ml-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" onClick={retry}>Retry same change</button></div>
        : error ? <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800"><span className="font-semibold">Save error.</span> <span>{error}</span></div>
          : pending ? <div role="status" className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><span className="font-semibold">Save status unknown.</span> A retained save must be confirmed before another change.<button type="button" className="btn-secondary ml-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" onClick={retry}>Retry same change</button></div>
            : message ? <p role="status" className="rounded border border-green-200 bg-green-50 p-3 text-sm text-green-800"><span className="font-semibold">Saved.</span> <span>{message}</span></p> : null}
  </div>;
}

const adviserLabel = specialistLabel;
const currentCaseload = activeCaseloadConnections;
function CaseloadDetails({ participant, data, userId, programme }: { participant: ProgrammeHubParticipant; data: ProgrammeHubData; userId: string; programme: ProgrammeHubProgramme }) {
  const assignments = currentCaseload(participant, data);
  return <div className="mt-2 text-sm" aria-label="Assigned Employment Specialists">
    {assignments.length === 0 ? <p className="text-neutral-600">No active Employment Specialist assigned.</p>
      : <ul className="space-y-2">{assignments.map((assignment) => <li key={assignment.id}>
        <p className="font-medium">Assigned to {adviserLabel(assignment.adviserUserId, data, userId)}</p>
        <details className="mt-1"><summary className="cursor-pointer text-sm text-neutral-600">View dates</summary>
          <p className="mt-2 text-sm text-neutral-600">First assigned: {assignment.createdAt ? formatProgrammeDate(assignment.createdAt, programme.timezone) : 'Date unavailable'}</p>
          <p className="text-sm text-neutral-600">Last updated: {assignment.updatedAt ? formatProgrammeDate(assignment.updatedAt, programme.timezone) : 'Date unavailable'}</p>
        </details>
      </li>)}</ul>}
  </div>;
}

function formatProgrammeDate(value: string, timeZone: string) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    }).format(new Date(value));
  } catch {
    return 'Time unavailable - check the programme timezone';
  }
}

function ParticipantRecord({
  participant, readOnly, contactDetails, openRequest, notes, programme, data, userId, noteDraft, notesReady, notesError, busy, saving, feedback, keepNotesOpen, edit, setNote, saveNote,
}: {
  participant: ProgrammeHubParticipant;
  readOnly: boolean;
  contactDetails: (openRequest: number) => React.ReactNode;
  openRequest: number;
  notes: ProgrammeHubParticipantNote[];
  programme: ProgrammeHubProgramme;
  data: ProgrammeHubData;
  userId: string;
  noteDraft: string;
  notesReady: boolean;
  notesError: string;
  busy: boolean;
  saving: boolean;
  feedback: React.ReactNode;
  keepNotesOpen: boolean;
  edit: () => void;
  setNote: (body: string) => void;
  saveNote: () => void;
}) {
  const [notesOpen, setNotesOpen] = useState(false);
  const recordRef = useRef<HTMLElement>(null);
  const profileRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!openRequest) return;
    setNotesOpen(true);
    recordRef.current?.focus({ preventScroll: true });
    const scrollTarget = recordRef.current?.closest('.rev-outcomes-record') ?? recordRef.current;
    scrollTarget?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [openRequest]);
  const notesDisclosureOpen = notesOpen || !!noteDraft.trim() || keepNotesOpen;
  return <article ref={recordRef} tabIndex={-1} aria-label={`${participant.preferredName} - ${programme.name} record`} className="rev-outcomes-participant">
    <details className="rev-outcomes-row" open={notesDisclosureOpen} onToggle={(event) => { if (!event.currentTarget.open && (noteDraft.trim() || keepNotesOpen)) event.currentTarget.open = true; setNotesOpen(event.currentTarget.open); }}>
      <summary>Notes ({notesError ? 'could not load' : !notesReady ? 'loading' : notes.length}){!notesError && notesReady && notes[0] ? ` - Latest: ${formatProgrammeDate(notes[0].createdAt, programme.timezone)}` : ''}</summary>
      <p className="mt-1 text-xs text-neutral-600">Record employment-support facts, agreed actions and relevant progress. Avoid diagnoses and unnecessary sensitive details.</p>
      {notesError && <p className="mt-2 text-sm text-amber-800">{notesError}</p>}
      {!notesError && !notesReady && <p className="mt-2 text-sm text-neutral-600">Loading notes...</p>}
      {!notesError && notesReady && notes.length === 0 && <p className="mt-2 text-sm text-neutral-600">No notes yet.</p>}
      {!notesError && notes.length > 0 && <ol className="rev-outcomes-notes mt-3 space-y-2">{notes.map((note) => <li key={note.id} className="rounded bg-neutral-50 p-3 text-sm">
        <p className="whitespace-pre-wrap text-neutral-800">{note.body}</p>
        <p className="mt-1 text-xs text-neutral-500">{formatProgrammeDate(note.createdAt, programme.timezone)} - {adviserLabel(note.authorUserId, data, userId)}</p>
      </li>)}</ol>}
      {!readOnly && <label className="mt-3 block text-sm font-medium text-neutral-700">Add a note
        <textarea className={`${inputClass} mt-1 min-h-24`} maxLength={2000} value={noteDraft} onChange={(event) => setNote(event.target.value)} disabled={!!notesError || busy} />
      </label>}
      {!readOnly && !notesError && !noteDraft.trim() && <p className="mt-1 text-xs text-neutral-600">Write a case note before saving.</p>}
      {!readOnly && <button type="button" className="btn-primary mt-2 focus-visible:ring-2 active:scale-[0.98] disabled:cursor-not-allowed" disabled={!!notesError || busy || !noteDraft.trim()} onClick={saveNote}>{saving ? 'Saving...' : 'Save case note'}</button>}
      {feedback}
    </details>
    {contactDetails(0)}
    <details ref={profileRef} className="rev-outcomes-row"><summary>About {participant.preferredName}</summary>
      <CaseloadDetails participant={participant} data={data} userId={userId} programme={programme} />
      <DetailFields fields={[
        ['Service user ID', participant.participantKey], ['Case reference', participant.caseReference],
        ['Jobs of interest', participant.desiredRoleKeys], ['Work skills', participant.skillKeys],
        ['Preferred work locations', participant.vacancySearchGeographyKeys], ['Proof of address reference (optional)', participant.residencyEvidenceReference],
        ['Record status', participant.active ? 'Active' : 'Archived'],
      ]} />
      <p className="mt-3 text-sm text-amber-800">{participant.residencyEvidenceReference ? 'Address evidence recorded. Programme eligibility still needs checking.' : 'No address evidence recorded. Programme eligibility has not been confirmed.'}</p>
      {!readOnly && <button className="btn-secondary mt-3 disabled:cursor-not-allowed" disabled={busy} onClick={edit}>Edit profile</button>}
    </details>
  </article>;
}
