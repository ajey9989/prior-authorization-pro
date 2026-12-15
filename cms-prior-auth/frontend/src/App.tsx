import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { SessionProvider, useSession } from './context/SessionContext';
import { ToastProvider } from './context/ToastContext';
import { DataProvider } from './context/DataContext';
import { AppShell } from './components/layout/AppShell';
import { SkeletonBlock, Card, EmptyState } from './components/ui/primitives';
import { Link } from 'react-router-dom';

const Overview = lazy(() => import('./pages/Overview'));
const NewAuthorization = lazy(() => import('./pages/NewAuthorization'));
const AIAnalysis = lazy(() => import('./pages/AIAnalysis'));
const CaseDetail = lazy(() => import('./pages/CaseDetail'));
const Requests = lazy(() => import('./pages/CasesPages').then((m) => ({ default: m.Requests })));
const ReviewQueue = lazy(() => import('./pages/CasesPages').then((m) => ({ default: m.ReviewQueue })));
const DecisionHistory = lazy(() => import('./pages/CasesPages').then((m) => ({ default: m.DecisionHistory })));
const Patients = lazy(() => import('./pages/PatientsPages').then((m) => ({ default: m.Patients })));
const PatientProfile = lazy(() => import('./pages/PatientsPages').then((m) => ({ default: m.PatientProfile })));
const EvidenceWorkspace = lazy(() => import('./pages/EvidencePolicy').then((m) => ({ default: m.EvidenceWorkspace })));
const PolicyIntelligence = lazy(() => import('./pages/EvidencePolicy').then((m) => ({ default: m.PolicyIntelligence })));
const Reports = lazy(() => import('./pages/Misc').then((m) => ({ default: m.Reports })));
const Notifications = lazy(() => import('./pages/Misc').then((m) => ({ default: m.Notifications })));
const Settings = lazy(() => import('./pages/Misc').then((m) => ({ default: m.Settings })));
const Login = lazy(() => import('./pages/Misc').then((m) => ({ default: m.Login })));
const NotFound = lazy(() => import('./pages/Misc').then((m) => ({ default: m.NotFound })));

function Protected({ children }: { children: React.ReactNode }) {
  const { session } = useSession();
  const loc = useLocation();
  if (!session) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  return <DataProvider>{children}</DataProvider>;
}

function Requires({ cap, children }: { cap: 'intake' | 'review'; children: React.ReactNode }) {
  const { can } = useSession();
  if (!can(cap)) {
    return <Card><EmptyState icon="shield" title="You do not have access to this page" text="Your role does not include this capability. Ask an administrator if you need it." action={<Link className="btn" to="/">Back to overview</Link>} /></Card>;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <SessionProvider>
      <ToastProvider>
        <Suspense fallback={<div className="page"><Card><SkeletonBlock rows={6} /></Card></div>}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route element={<Protected><AppShell /></Protected>}>
              <Route index element={<Overview />} />
              <Route path="requests" element={<Requests />} />
              <Route path="new" element={<Requires cap="intake"><NewAuthorization /></Requires>} />
              <Route path="patients" element={<Patients />} />
              <Route path="patients/:id" element={<PatientProfile />} />
              <Route path="evidence" element={<EvidenceWorkspace />} />
              <Route path="policies" element={<PolicyIntelligence />} />
              <Route path="analysis" element={<Requires cap="intake"><AIAnalysis /></Requires>} />
              <Route path="queue" element={<ReviewQueue />} />
              <Route path="cases/:id" element={<CaseDetail />} />
              <Route path="history" element={<DecisionHistory />} />
              <Route path="reports" element={<Reports />} />
              <Route path="notifications" element={<Notifications />} />
              <Route path="settings" element={<Settings />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </Suspense>
      </ToastProvider>
    </SessionProvider>
  );
}
