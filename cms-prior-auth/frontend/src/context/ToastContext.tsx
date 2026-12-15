import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

type Kind = 'info' | 'success' | 'error';
interface Toast { id: number; kind: Kind; text: string }
interface LocalNote { id: number; kind: Kind; text: string; at: string }
interface Ctx {
  toast: (text: string, kind?: Kind) => void;
  /** Local-only UI notifications (not persisted on the server). */
  localNotes: LocalNote[];
  clearLocal: () => void;
}
const ToastCtx = createContext<Ctx | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [localNotes, setLocal] = useState<LocalNote[]>([]);
  const seq = useRef(1);
  const toast = useCallback((text: string, kind: Kind = 'info') => {
    const id = seq.current++;
    setToasts((t) => [...t, { id, kind, text }]);
    setLocal((n) => [{ id, kind, text, at: new Date().toISOString() }, ...n].slice(0, 50));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  const clearLocal = useCallback(() => setLocal([]), []);
  const value = useMemo(() => ({ toast, localNotes, clearLocal }), [toast, localNotes, clearLocal]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} className={`toast ${t.kind}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 30 }}>
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast(): Ctx {
  const c = useContext(ToastCtx);
  if (!c) throw new Error('useToast outside provider');
  return c;
}
