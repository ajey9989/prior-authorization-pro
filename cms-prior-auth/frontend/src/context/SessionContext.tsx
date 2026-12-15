import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { setAuthToken, setUnauthorizedHandler } from '../api/client';

/**
 * Two modes, chosen by the backend (GET /api/auth/config):
 *  - server auth ON : sign-in verifies a password server-side; the role and reviewer ID come from the
 *    signed token and are enforced by the API (this is a real security boundary).
 *  - server auth OFF: a LOCAL identity label only (audit attribution + UI filtering). Not a security boundary.
 */
export type Role = 'REVIEWER' | 'INTAKE' | 'ADMIN' | 'VIEWER';

export const ROLE_LABEL: Record<Role, string> = {
  REVIEWER: 'Clinical reviewer',
  INTAKE: 'Intake coordinator',
  ADMIN: 'Administrator',
  VIEWER: 'Read-only analyst',
};

export interface Session { reviewerId: string; displayName: string; role: Role; token?: string }

type Cap = 'intake' | 'review' | 'settings' | 'assign-others';
interface Ctx {
  session: Session | null;
  /** True when the session was issued by the server (role is enforced server-side). */
  serverAuth: boolean;
  signIn: (s: Session) => void;
  signOut: () => void;
  can: (cap: Cap) => boolean;
}

const KEY = 'pa.session.v2';
const SessionCtx = createContext<Ctx | null>(null);

function load(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (!s || typeof s.reviewerId !== 'string' || !s.reviewerId) return null;
    setAuthToken(s.token ?? null);
    return s;
  } catch { return null; }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(load);
  const signIn = useCallback((s: Session) => {
    setAuthToken(s.token ?? null);
    try { sessionStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
    setSession(s);
  }, []);
  const signOut = useCallback(() => {
    setAuthToken(null);
    try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
    setSession(null);
  }, []);
  useEffect(() => { setUnauthorizedHandler(signOut); return () => setUnauthorizedHandler(null); }, [signOut]);

  const can = useCallback((cap: Cap) => {
    if (!session) return false;
    if (session.role === 'ADMIN') return true;
    if (cap === 'intake') return session.role === 'INTAKE' || session.role === 'REVIEWER';
    if (cap === 'review') return session.role === 'REVIEWER';
    return false;
  }, [session]);
  const value = useMemo(() => ({ session, serverAuth: !!session?.token, signIn, signOut, can }), [session, signIn, signOut, can]);
  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSession(): Ctx {
  const c = useContext(SessionCtx);
  if (!c) throw new Error('useSession outside provider');
  return c;
}
