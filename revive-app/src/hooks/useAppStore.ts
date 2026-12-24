import { create } from 'zustand';
import { Workspace, User } from '@/types';
import { mockCurrentUser, mockWorkspaces } from '@/data/mockData';

interface AppState {
  currentUser: User;
  currentWorkspaceId: string;
  workspaces: Workspace[];
  isInitializing: boolean;
  initializationError: string | null;
  
  // Actions
  setCurrentWorkspace: (workspaceId: string) => void;
  switchWorkspace: (workspaceId: string) => void;
  setLiveContext: (context: { user: User; workspaces: Workspace[] }) => void;
  setInitialization: (isInitializing: boolean, error?: string | null) => void;
  clearTenantState: () => void;
}

// Remember the business you last opened, so rev11 reopens it instead of the first one in the list.
const LAST_WORKSPACE_KEY = 'rev.lastWorkspaceId';
const rememberWorkspace = (id: string) => { try { window.localStorage.setItem(LAST_WORKSPACE_KEY, id); } catch { /* private mode */ } };
const lastWorkspace = () => { try { return window.localStorage.getItem(LAST_WORKSPACE_KEY); } catch { return null; } };

export const useAppStore = create<AppState>((set) => ({
  currentUser: mockCurrentUser,
  currentWorkspaceId: mockWorkspaces[0].id, // Default to first workspace
  workspaces: mockWorkspaces,
  isInitializing: false,
  initializationError: null,
  
  setCurrentWorkspace: (workspaceId: string) =>
    set({ currentWorkspaceId: workspaceId }),
  
  switchWorkspace: (workspaceId: string) => {
    set((state) => {
      if (!state.workspaces.some((workspace) => workspace.id === workspaceId)) return state;
      rememberWorkspace(workspaceId);
      return { currentWorkspaceId: workspaceId };
    });
  },
  setLiveContext: ({ user, workspaces }) => set({
    currentUser: user,
    workspaces,
    currentWorkspaceId: workspaces.find((w) => w.id === lastWorkspace())?.id ?? workspaces[0]?.id ?? '',
    isInitializing: false,
    initializationError: null,
  }),
  setInitialization: (isInitializing, error = null) => set({ isInitializing, initializationError: error }),
  clearTenantState: () => set({ currentWorkspaceId: '', workspaces: [] }),
}));
