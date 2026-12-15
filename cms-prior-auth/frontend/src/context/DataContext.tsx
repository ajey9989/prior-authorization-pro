import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api/endpoints';
import type { Assignment, CaseSummary, ServerNotification } from '../api/types';
import { useSession } from './SessionContext';

interface Ctx {
  cases: CaseSummary[] | null;
  casesError: Error | null;
  casesLoading: boolean;
  assignments: Assignment[];
  notifications: ServerNotification[];
  notifError: Error | null;
  /** Unread = newer than this user's server-stored read marker. */
  unread: number;
  readUpTo: string;
  markAllRead: () => Promise<void>;
  /** Re-fetch after any mutation so UI mirrors backend state. */
  refresh: () => Promise<void>;
}
const DataCtx = createContext<Ctx | null>(null);

export function DataProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const uid = session?.reviewerId ?? '';
  const [cases, setCases] = useState<CaseSummary[] | null>(null);
  const [casesError, setCasesError] = useState<Error | null>(null);
  const [casesLoading, setCasesLoading] = useState(false);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [notifications, setNotifs] = useState<ServerNotification[]>([]);
  const [notifError, setNotifError] = useState<Error | null>(null);
  const [readUpTo, setReadUpTo] = useState('');

  const refresh = useCallback(async () => {
    if (!uid) return;
    setCasesLoading(true);
    const [c, n, a, r] = await Promise.allSettled([api.listCases(), api.notifications(), api.assignments(), api.readState(uid)]);
    if (c.status === 'fulfilled') { setCases(c.value); setCasesError(null); } else setCasesError(c.reason as Error);
    if (n.status === 'fulfilled') { setNotifs(n.value); setNotifError(null); } else setNotifError(n.reason as Error);
    if (a.status === 'fulfilled') setAssignments(a.value);
    if (r.status === 'fulfilled') setReadUpTo(r.value.read_up_to);
    setCasesLoading(false);
  }, [uid]);

  useEffect(() => { void refresh(); }, [refresh]);

  const unread = useMemo(() => notifications.filter((n) => n.timestamp > readUpTo).length, [notifications, readUpTo]);
  const markAllRead = useCallback(async () => {
    const latest = notifications.reduce((m, n) => (n.timestamp > m ? n.timestamp : m), '');
    if (!latest || !uid) return;
    const res = await api.markRead(uid, latest);
    setReadUpTo(res.read_up_to);
  }, [notifications, uid]);

  const value = useMemo(() => ({ cases, casesError, casesLoading, assignments, notifications, notifError, unread, readUpTo, markAllRead, refresh }), [cases, casesError, casesLoading, assignments, notifications, notifError, unread, readUpTo, markAllRead, refresh]);
  return <DataCtx.Provider value={value}>{children}</DataCtx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useData(): Ctx {
  const c = useContext(DataCtx);
  if (!c) throw new Error('useData outside provider');
  return c;
}
