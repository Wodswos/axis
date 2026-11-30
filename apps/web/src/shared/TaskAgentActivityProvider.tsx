import React, { createContext, useContext, useEffect, useState } from 'react';
import { currentStore, useNexus } from '@nexus/crdt';
import { useAuth } from '@/app/auth';
import { agentWorkspaceApi } from './agentWorkspaceApi';
import { taskAgentActivity, type TaskAgentActivity } from './taskAgentActivity';

const empty = new Map<string, TaskAgentActivity>();
const Context = createContext(empty);
export const useTaskAgentActivities = () => useContext(Context);

/** One account-scoped request for the entire view, regardless of task count. */
export function TaskAgentActivityProvider({ children }: { children: React.ReactNode }) {
  const store = useNexus();
  const { user } = useAuth();
  const [snapshot, setSnapshot] = useState({ owner: '', activities: empty });
  useEffect(() => {
    if (!user || user.id !== store.userId) return;
    let cancelled = false, pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (cancelled || pending || document.hidden) return;
      clearTimeout(timer);
      pending = true;
      let delay = 5000;
      try {
        const activities = taskAgentActivity(await agentWorkspaceApi.all());
        if (!cancelled && currentStore() === store) setSnapshot(old =>
          old.owner === user.id && JSON.stringify([...old.activities]) === JSON.stringify([...activities])
            ? old : { owner: user.id, activities });
      } catch {
        // Do not present a previous live execution state as current when offline.
        delay = 15000;
        if (!cancelled && currentStore() === store) setSnapshot({ owner: user.id, activities: empty });
      } finally {
        pending = false;
        if (!cancelled) timer = setTimeout(() => void refresh(), delay);
      }
    };
    const wake = () => { void refresh(); };
    void refresh();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
    };
  }, [store, user?.id]);
  return <Context.Provider value={user?.id === store.userId && snapshot.owner === user?.id ? snapshot.activities : empty}>{children}</Context.Provider>;
}
