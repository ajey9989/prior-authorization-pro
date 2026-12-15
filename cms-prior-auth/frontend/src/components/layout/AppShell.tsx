import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Icon } from '../ui/Icon';
import { useSession, ROLE_LABEL } from '../../context/SessionContext';
import { useData } from '../../context/DataContext';
import { useToast } from '../../context/ToastContext';
import { ErrorBoundary } from '../ErrorBoundary';
import { fmtDateTime } from '../../lib/format';

interface NavItem { to: string; label: string; icon: string; badge?: number; needs?: 'intake' }

export function AppShell() {
  const { session, signOut, can } = useSession();
  const { cases, notifications, unread, markAllRead, refresh } = useData();
  const { localNotes } = useToast();
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('pa.nav.collapsed') === '1'; } catch { return false; } });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => { try { return (localStorage.getItem('pa.theme') as 'light' | 'dark') || 'light'; } catch { return 'light'; } });
  const [jump, setJump] = useState('');
  const loc = useLocation();
  const nav = useNavigate();
  const reduce = useReducedMotion();
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('pa.theme', theme); } catch { /* ignore */ } }, [theme]);
  useEffect(() => { setMobileOpen(false); setNotifOpen(false); setUserOpen(false); }, [loc.pathname]);
  useEffect(() => { try { localStorage.setItem('pa.nav.collapsed', collapsed ? '1' : '0'); } catch { /* ignore */ } }, [collapsed]);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (popRef.current && !popRef.current.contains(e.target as Node)) { setNotifOpen(false); setUserOpen(false); } };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setNotifOpen(false); setUserOpen(false); setMobileOpen(false); } };
    document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, []);

  const pendingReview = (cases ?? []).filter((c) => c.human_review_required && c.current_recommendation !== 'AWAITING_INTAKE').length;
  const items: NavItem[] = [
    { to: '/', label: 'Overview', icon: 'overview' },
    { to: '/requests', label: 'Authorization Requests', icon: 'requests', badge: cases?.length },
    { to: '/new', label: 'New Authorization', icon: 'plus', needs: 'intake' },
    { to: '/patients', label: 'Patient Records', icon: 'patients' },
    { to: '/evidence', label: 'Clinical Evidence', icon: 'evidence' },
    { to: '/policies', label: 'Policy Intelligence', icon: 'policy' },
    { to: '/analysis', label: 'AI Analysis', icon: 'ai' },
    { to: '/queue', label: 'Review Queue', icon: 'queue', badge: pendingReview },
    { to: '/history', label: 'Decision History', icon: 'history' },
    { to: '/reports', label: 'Reports & Analytics', icon: 'chart' },
    { to: '/notifications', label: 'Notifications', icon: 'bell', badge: unread },
    { to: '/settings', label: 'Settings', icon: 'settings' },
  ];

  const go = (e: React.FormEvent) => { e.preventDefault(); const id = jump.trim(); if (id) { nav(`/cases/${encodeURIComponent(id)}`); setJump(''); } };

  return (
    <div className="shell">
      <a href="#main" className="sr-only">Skip to content</a>
      <div className={`scrim ${mobileOpen ? 'show' : ''}`} onClick={() => setMobileOpen(false)} aria-hidden="true" />
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'open' : ''}`} aria-label="Primary">
        <div className="sidebar-brand">
          <div className="brand-mark"><Icon name="shield" size={18} stroke="#fff" /></div>
          <span className="brand-text">PriorAuth<span style={{ color: 'var(--cyan-400)' }}>IQ</span></span>
        </div>
        <nav>
          {items.filter((i) => !i.needs || can(i.needs)).map((i) => (
            <NavLink key={i.to} to={i.to} end={i.to === '/'} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`} title={collapsed ? i.label : undefined}>
              <Icon name={i.icon} />
              <span className="nav-label">{i.label}</span>
              {!!i.badge && <span className="nav-badge" aria-label={`${i.badge} items`}>{i.badge > 99 ? '99+' : i.badge}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button className="nav-link collapse-btn" style={{ width: '100%', background: 'none', border: 0, cursor: 'pointer' }} onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}>
            <Icon name={collapsed ? 'chevR' : 'chevL'} /><span className="nav-label">Collapse</span>
          </button>
        </div>
      </aside>

      <div className={`main ${collapsed ? 'collapsed' : ''}`}>
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Icon name="menu" /></button>
          <form onSubmit={go} role="search" className="row" style={{ gap: 6, flex: '0 1 340px' }}>
            <label htmlFor="jump" className="sr-only">Open case by authorization ID</label>
            <input id="jump" className="input" style={{ minHeight: 38 }} placeholder="Open case by ID, e.g. AUTH-…" value={jump} onChange={(e) => setJump(e.target.value)} />
          </form>
          <div className="grow" />
          <button className="icon-btn" onClick={() => void refresh()} aria-label="Refresh data"><Icon name="refresh" /></button>
          <button className="icon-btn" onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))} aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}><Icon name={theme === 'light' ? 'moon' : 'sun'} /></button>
          <div ref={popRef} className="row" style={{ position: 'relative', gap: 4 }}>
            <button className="icon-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={notifOpen} onClick={() => { setNotifOpen((o) => !o); setUserOpen(false); }}>
              <Icon name="bell" />{unread > 0 && <span className="dot-badge">{unread > 9 ? '9+' : unread}</span>}
            </button>
            <AnimatePresence>
              {notifOpen && (
                <motion.div className="dropdown" style={{ right: 46 }} initial={reduce ? false : { opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                  <div className="row between" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
                    <h4>Server activity</h4><button className="btn sm ghost" onClick={() => { void markAllRead().catch(() => undefined); }}>Mark all read</button>
                  </div>
                  <ul className="list-plain" style={{ maxHeight: 340, overflowY: 'auto', padding: 8, gap: 2 }}>
                    {notifications.slice(0, 8).map((n) => (
                      <li key={n.id}><NavLink to={`/cases/${encodeURIComponent(n.authorization_id)}`} style={{ display: 'block', padding: '8px 10px', borderRadius: 8, color: 'inherit', textDecoration: 'none' }}>
                        <div className="small" style={{ fontWeight: 600 }}>{n.title}</div>
                        <div className="muted small">{n.authorization_id} · {fmtDateTime(n.timestamp)}</div>
                      </NavLink></li>
                    ))}
                    {notifications.length === 0 && <li className="muted small" style={{ padding: 12 }}>No server activity recorded yet.</li>}
                  </ul>
                  <div className="row between" style={{ padding: '8px 16px', borderTop: '1px solid var(--border)' }}>
                    <span className="muted small">{localNotes.length} local UI message(s)</span>
                    <NavLink to="/notifications" className="small">View all</NavLink>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            <button className="btn ghost" onClick={() => { setUserOpen((o) => !o); setNotifOpen(false); }} aria-expanded={userOpen} aria-haspopup="menu">
              <Icon name="user" /><span className="nav-label-lg" style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis' }}>{session?.displayName}</span><Icon name="chevD" size={14} />
            </button>
            <AnimatePresence>
              {userOpen && (
                <motion.div className="dropdown" style={{ width: 260 }} role="menu" initial={reduce ? false : { opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                  <div style={{ padding: 16 }}>
                    <div style={{ fontWeight: 700 }}>{session?.displayName}</div>
                    <div className="muted small">{session ? ROLE_LABEL[session.role] : ''}</div>
                    <div className="muted small mono">{session?.reviewerId}</div>
                  </div>
                  <button role="menuitem" className="btn ghost" style={{ width: '100%', justifyContent: 'flex-start', borderRadius: 0, borderTop: '1px solid var(--border)' }} onClick={() => { signOut(); nav('/login'); }}><Icon name="logout" />Sign out</button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </header>
        <main id="main" className="page" tabIndex={-1}>
          <ErrorBoundary key={loc.pathname}>
            <motion.div key={loc.pathname} initial={reduce ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
              <Outlet />
            </motion.div>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
