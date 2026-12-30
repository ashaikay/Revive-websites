import React, { useState } from 'react';
import { useAppStore } from '@/hooks/useAppStore';
import { Navigation } from '@/components/Navigation';
import { HomeDashboard } from '@/components/HomeDashboard';
import { REVInterface } from '@/components/REVInterface';
import { CustomersModule } from '@/components/CustomersModule';
import { GrowthArea } from '@/components/GrowthArea';
import { BusinessModule } from '@/components/BusinessModule';
import { SchedulingModule } from '@/components/SchedulingModule';
import { authProvider, classifySignInError } from '@/services/authService';
import { dataProviderMode } from '@/data/provider';
import { loadLiveWorkspaceContext } from '@/services/supabaseContextService';
import '@/styles/index.css';
import { OutlookConnectionPanel } from '@/components/OutlookConnectionPanel';
import { AppFooter } from '@/components/AppFooter';
import { calendarOAuthReturn } from '@/services/calendarOAuthBrowser';
import { emailSetupFor } from '@/services/outlookEmailSetup';
import { OutlookEmailReturn } from '@/components/email/OutlookEmailReturn';
import { BusinessMore } from '@/components/BusinessMore';
import { listedPages, underBusiness } from '@/domain/workspaceNavigation';
import { WorkspaceModuleGate } from '@/components/WorkspaceModuleGate';
import { WorkspaceInvitationPanel } from '@/components/WorkspaceInvitationPanel';
import { invitationFromLocation } from '@/services/workspaceTeam';
import { ProgrammeHubModule } from '@/components/ProgrammeHubModule';

import { passwordRecoveryEntry } from '@/services/passwordRecoveryBrowser';
import { PasswordRecoveryPanel } from '@/components/PasswordRecoveryPanel';
import { FirstPasswordPanel, useNeedsPassword } from '@/components/FirstPasswordPanel';
import { LockedPage } from '@/components/LockedPage';
import { PasswordResetRequest } from '@/components/PasswordResetRequest';
import { PasswordInput } from '@/components/PasswordInput';
import { isNewCustomerLink, JustBoughtHelp, NewCustomerLogin } from '@/components/NewCustomerLogin';

type Page = 'home' | 'rev' | 'customers' | 'growth' | 'business' | 'scheduling' | 'programme';
type LoginError = 'invalid_credentials' | 'configuration' | 'network' | 'workspace';

function selectAcceptedWorkspace(workspaces: Array<{ id: string }>, select: (id: string) => void) {
  const url = new URL(window.location.href);
  const ids = url.searchParams.getAll('rev_team_workspace');
  if (!ids.length) return;
  if (ids.length === 1 && workspaces.some((workspace) => workspace.id === ids[0])) select(ids[0]);
  url.searchParams.delete('rev_team_workspace');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

function App() {
  const { currentWorkspaceId, isInitializing, initializationError, setLiveContext, setInitialization, clearTenantState, switchWorkspace } = useAppStore();
  const [currentPage, setCurrentPage] = useState<Page>('home');
  const [currentView, setCurrentView] = useState<string | undefined>();
  const [liveSession, setLiveSession] = useState(authProvider.getSession());
  const [needsPassword, passwordSaved] = useNeedsPassword(dataProviderMode === 'supabase' ? liveSession?.userId : null);
  const [newCustomer, setNewCustomer] = useState(() => dataProviderMode === 'supabase' && isNewCustomerLink(window.location.search));
  const [loginEmail, setLoginEmail] = useState(''); // kept after a failed sign-in, so the link can be sent to it
  const [loginError, setLoginError] = useState<LoginError | null>(null);

  React.useEffect(() => {
    if (passwordRecoveryEntry.active || dataProviderMode !== 'supabase' || !authProvider.initialize) return;
    let mounted = true;
    setInitialization(true);
    void authProvider.initialize()
      .then(async (session) => {
        if (!mounted) return;
        if (!session) {
          setLiveSession(null);
          clearTenantState();
          setInitialization(false);
          return;
        }
        setLiveSession(session);
        const context = await loadLiveWorkspaceContext(session.userId, session.email);
        if (mounted) { setLiveContext(context); selectAcceptedWorkspace(context.workspaces, switchWorkspace); }
      })
      .catch((error: unknown) => {
        if (mounted) setInitialization(false, error instanceof Error ? error.message : 'Unable to load live workspace context');
      });
    const unsubscribe = authProvider.subscribe?.((session) => {
      setLiveSession(session);
      if (!session) clearTenantState();
    });
    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, [clearTenantState, setInitialization, setLiveContext, switchWorkspace]);

  const handleSignIn = async (email: string, password: string) => {
    if (!authProvider.signIn) return;
    setInitialization(true);
    setLoginEmail(email);
    setLoginError(null);
    try {
      const session = await authProvider.signIn(email, password);
      setLiveSession(session);
      try {
        const context = await loadLiveWorkspaceContext(session.userId, session.email);
        setLiveContext(context);
        selectAcceptedWorkspace(context.workspaces, switchWorkspace);
      } catch {
        await authProvider.signOut();
        setLiveSession(null);
        clearTenantState();
        setInitialization(false);
        setLoginError('workspace');
      }
    } catch (error) {
      setInitialization(false);
      setLoginError(classifySignInError(error));
    }
  };

  const handleSignOut = async () => {
    await authProvider.signOut();
    setLiveSession(null);
    clearTenantState();
  };

  // Handle hash-based navigation
  React.useEffect(() => {
    const handleHashChange = () => {
      // "#customers/sales" opens the Sales tab of Customers.
      const [hash, view] = (window.location.hash.slice(1) || 'home').split('/');
      if (['home', 'rev', 'customers', 'growth', 'business', 'scheduling', 'programme'].includes(hash)) {
        setCurrentPage(hash as Page);
        setCurrentView(view);
      }
    };

    window.addEventListener('hashchange', handleHashChange);
    handleHashChange();

    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  if (dataProviderMode === 'supabase' && passwordRecoveryEntry.active) return <PasswordRecoveryPanel />;
  // Before any signed-in screen: someone else may be signed in to REV on this browser.
  if (newCustomer) return <NewCustomerLogin onHavePassword={() => { window.history.replaceState(null, '', window.location.pathname + window.location.hash); setNewCustomer(false); }} />;
  if (dataProviderMode === 'supabase' && liveSession && needsPassword) return <FirstPasswordPanel email={liveSession.email ?? ''} onSaved={passwordSaved} />;
  const teamInvitationId = invitationFromLocation(window.location.search);
  if (dataProviderMode === 'supabase' && teamInvitationId && !calendarOAuthReturn) {
    return <WorkspaceInvitationPanel invitationId={teamInvitationId} onAccepted={(workspaceId) => window.location.replace(window.location.origin + window.location.pathname + '?rev_team_workspace=' + encodeURIComponent(workspaceId) + '#programme')} />;
  }

  if (dataProviderMode === 'supabase' && isInitializing) {
    return <div className="min-h-screen grid place-items-center text-neutral-600">Loading your REV workspace...</div>;
  }

  if (dataProviderMode === 'supabase' && !liveSession) {
    return <LoginPanel initialEmail={loginEmail} error={loginError} onSignIn={handleSignIn} />;
  }

  if (dataProviderMode === 'supabase' && initializationError) {
    return <div className="min-h-screen grid place-items-center px-6 text-center text-red-700">Unable to load your authorized REV workspace.</div>;
  }

  if (dataProviderMode === 'supabase' && !currentWorkspaceId) {
    return (
      <div className="min-h-screen grid place-items-center px-6 text-center text-neutral-600">
        <div>
          <p>No active workspace is available for this account.</p>
          <button className="btn-secondary mt-4" onClick={() => void handleSignOut()}>Sign out</button>
        </div>
      </div>
    );
  }


  const renderWorkspace = (allowedPages?: string[], allowedPage: Page = currentPage, locked: string[] = []) => {
    const isLocked = locked.includes(allowedPage);
    return (
    <div className="rev-app-shell">
      <Navigation activePage={allowedPages && underBusiness(allowedPage, allowedPages) ? 'business' : allowedPage} accountName={liveSession?.displayName} accountEmail={liveSession?.email} allowedPages={navPages(allowedPages)} lockedPages={locked} onSignOut={dataProviderMode === 'supabase' ? handleSignOut : undefined} />

      <div className="rev-app-body">
      {/* Main Content */}
      <main id="rev-main-content" className="rev-app-content" tabIndex={-1}>
        {isLocked ? <LockedPage key={`${currentWorkspaceId}:${allowedPage}`} page={allowedPage} workspaceId={currentWorkspaceId} /> : <>
        {dataProviderMode === 'supabase' && allowedPage === 'rev' && liveSession && <OutlookConnectionPanel key={currentWorkspaceId} workspaceId={currentWorkspaceId} userId={liveSession.userId} />}
        {allowedPage === 'home' && <HomeDashboard key={currentWorkspaceId} workspaceId={currentWorkspaceId} pages={allowedPages} user={liveSession ?? undefined} />}
        {allowedPage === 'rev' && <REVInterface workspaceId={currentWorkspaceId} />}
        {/* Growth and Customers are one screen with different tabs, so moving between them keeps your place. */}
        {(allowedPage === 'growth' || (allowedPage === 'customers' && dataProviderMode === 'supabase')) && (
          <GrowthArea key={currentWorkspaceId} workspaceId={currentWorkspaceId} area={allowedPage} view={currentView} canFind={hasLeads(allowedPages)} />
        )}
        {allowedPage === 'customers' && dataProviderMode !== 'supabase' && <CustomersModule workspaceId={currentWorkspaceId} />}
        {allowedPage === 'business' && <BusinessModule workspaceId={currentWorkspaceId} />}
        {dataProviderMode === 'supabase' && liveSession && allowedPages && (allowedPage === 'business' || (allowedPage === 'growth' && !allowedPages.includes('business'))) && (
          <BusinessMore key={`more:${currentWorkspaceId}`} workspaceId={currentWorkspaceId} userId={liveSession.userId} pages={allowedPages} />
        )}
        {allowedPage === 'scheduling' && (dataProviderMode === 'supabase' && liveSession
          ? <SchedulingModule key={`${currentWorkspaceId}:${liveSession.userId}`} workspaceId={currentWorkspaceId} userId={liveSession.userId} />
          : <div className="p-6">Scheduling requires a signed-in business workspace.</div>)}
        {allowedPage === 'programme' && (dataProviderMode === 'supabase' && liveSession
          ? <ProgrammeHubModule key={`${currentWorkspaceId}:${liveSession.userId}`} workspaceId={currentWorkspaceId} userId={liveSession.userId} />
          : <div className="p-6">Outcomes / Programme Hub requires a signed-in workspace.</div>)}
        </>}
      </main>

      <AppFooter />
      </div>
    </div>
    );
  };
  if (dataProviderMode === 'supabase' && liveSession) return <WorkspaceModuleGate key={`${currentWorkspaceId}:${liveSession.userId}`} workspaceId={currentWorkspaceId} userId={liveSession.userId} page={calendarOAuthReturn ? 'growth' : currentPage} onSignOut={handleSignOut}>{(pages,page,locked) => calendarOAuthReturn ? (emailSetup && (pages.includes('growth') || (emailSetup.purpose === 'calendar' && pages.includes('rev'))) ? <OutlookEmailReturn setup={emailSetup} returned={calendarOAuthReturn} userId={liveSession.userId} /> : pages.includes('rev') || pages.includes('growth') ? <OutlookConnectionPanel workspaceId={currentWorkspaceId} userId={liveSession.userId} callback returnHref={!pages.includes('growth') ? '/#rev' : pages.includes('business') ? '/#business/outlook' : '/#growth'} /> : <main className="p-6">Calendar connection access is unavailable for this account.</main>) : renderWorkspace(pages,page as Page,locked)}</WorkspaceModuleGate>;
  return renderWorkspace();
}

// Read once at load: finishing the setup clears it.
const emailSetup = typeof window === 'undefined' ? null : emailSetupFor(calendarOAuthReturn, window.sessionStorage);
const hasLeads = (pages?: string[]) => dataProviderMode === 'supabase' && (!pages || pages.includes('growth'));
const navPages = (pages?: string[]) => (dataProviderMode === 'supabase' && pages ? listedPages(pages) : pages);

function LoginPanel({ initialEmail, onSignIn, error }: { initialEmail: string; onSignIn: (email: string, password: string) => Promise<void>; error: LoginError | null }) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');

  return (
    <main className="min-h-screen bg-neutral-50 grid place-items-center px-6">
      <form className="w-full max-w-md card p-8" onSubmit={(event) => { event.preventDefault(); void onSignIn(email, password); }}>
        <p className="text-xs font-semibold tracking-[0.2em] text-primary-600 mb-3">REV LIVE MODE</p>
        <h1 className="text-3xl font-bold text-neutral-900 mb-2">Sign in to REV</h1>
        <p className="text-neutral-600 mb-6">Use your REV workspace account to continue.</p>
        {error === 'invalid_credentials' && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">That email and password don&apos;t match. If you have never set a password, use &quot;Just bought REV?&quot; below.</p>}
        {error === 'configuration' && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">REV cannot connect to the authentication service because the app configuration is incomplete.</p>}
        {error === 'network' && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">REV could not reach the authentication service. Please try again.</p>}
        {error === 'workspace' && <p className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">You signed in successfully, but REV could not load your workspace.</p>}
        <label className="block text-sm font-medium text-neutral-700 mb-2" htmlFor="rev-email">Email</label>
        <input id="rev-email" className="w-full rounded-md border border-neutral-300 px-3 py-2 mb-4" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" required />
        <label className="block text-sm font-medium text-neutral-700 mb-2" htmlFor="rev-password">Password</label>
        <PasswordInput id="rev-password" className="w-full rounded-md border border-neutral-300 px-3 py-2" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        <div className="mb-6" />
        <button className="btn-primary w-full" type="submit">Sign in</button>
        <PasswordResetRequest email={email} />
        <JustBoughtHelp email={email} />
      </form>
    </main>
  );
}

export default App;
