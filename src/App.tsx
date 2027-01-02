import React, { Suspense, useEffect, useRef } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import FullPageSpinner from './components/FullPageSpinner';
import ThemePour from './components/ThemePour';
import { hasRecoveryType, sanitizeRedirectTarget } from './lib/authUtils';
import type { AppError } from './types';

const Login = React.lazy(() => import('./components/Login'));
const ParentTrackingPage = React.lazy(() => import('./components/ParentTrackingPage'));
const AuthenticatedApp = React.lazy(() => import('./app/AuthenticatedApp'));
const AUTH_REDIRECT_STORAGE_KEY = 'auth_redirect_target';
const CRM_ADMIN_ORIGIN = import.meta.env.VITE_CRM_ADMIN_ORIGIN ?? 'http://127.0.0.1:4000';

function readStoredRedirectTarget(): string | null {
  if (typeof window === 'undefined') return null;
  return sanitizeRedirectTarget(window.localStorage.getItem(AUTH_REDIRECT_STORAGE_KEY));
}

function persistRedirectTarget(target: string | null): void {
  if (typeof window === 'undefined') return;
  const safeTarget = sanitizeRedirectTarget(target);
  if (!safeTarget) {
    window.localStorage.removeItem(AUTH_REDIRECT_STORAGE_KEY);
    return;
  }
  window.localStorage.setItem(AUTH_REDIRECT_STORAGE_KEY, safeTarget);
}

function readRedirectTargetFromSearch(search: string): string | null {
  const searchParams = new URLSearchParams(search);
  return sanitizeRedirectTarget(searchParams.get('next'));
}



const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { dbUser, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0B0B0B] flex flex-col items-center justify-center gap-6">
        <div className="w-16 h-16 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-white/60 text-xs font-black uppercase tracking-widest">Zenith Ride</p>
      </div>
    );
  }

  if (!dbUser) {
    const requestedPath = `${location.pathname}${location.search}${location.hash}`;
    const safeTarget = sanitizeRedirectTarget(requestedPath);
    if (safeTarget?.startsWith('/admin')) {
      window.location.replace(`${CRM_ADMIN_ORIGIN}/login?next=${encodeURIComponent(safeTarget)}`);
      return <FullPageSpinner label="A abrir CRM admin..." />;
    }
    persistRedirectTarget(safeTarget);
    const loginTarget = safeTarget ? `/login?next=${encodeURIComponent(safeTarget)}` : '/login';
    return <Navigate to={loginTarget} replace />;
  }
  return <>{children}</>;
};

const StuckRegistrationScreen: React.FC<{
  onSignOut: () => void;
  onRetry: () => Promise<void>;
  authError: AppError | null;
}> = ({ onSignOut, onRetry, authError }) => {
  const [retrying, setRetrying] = React.useState(false);
  const [timedOut, setTimedOut] = React.useState(false);

  useEffect(() => {
    setTimedOut(false);
    const timer = window.setTimeout(() => setTimedOut(true), 30000);
    return () => window.clearTimeout(timer);
  }, [retrying, authError]);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  const showError = !retrying && (timedOut || Boolean(authError));
  const isSlowService = !authError || authError.code === 'service_unavailable';
  const errorTitle = isSlowService
    ? 'Serviço temporariamente lento'
    : 'Não foi possível carregar o teu perfil';
  const errorText = authError?.message
    ? authError.message
    : 'A base de dados está a demorar mais do que o normal. Tenta novamente em alguns segundos.';

  return (
    <div className="min-h-screen bg-[#0B0B0B] flex flex-col items-center justify-center gap-6 p-6">
      {!showError ? (
        <>
          <div className="w-16 h-16 border-4 border-primary border-t-transparent rounded-full animate-spin" />
          <div className="text-center">
            <p className="text-white/80 font-bold">Conta autenticada. A finalizar registo...</p>
          </div>
          <p className="text-white/40 text-sm max-w-sm text-center">
            Estamos a carregar o teu perfil. Aguarda um momento.
          </p>
        </>
      ) : (
        <>
          <div className="w-16 h-16 bg-amber-500/20 rounded-full flex items-center justify-center">
            <span className="text-3xl">!</span>
          </div>
          <div className="text-center space-y-2">
            <p className="text-white font-black">{errorTitle}</p>
            <p className="text-white/50 text-sm max-w-sm text-center">{errorText}</p>
          </div>
          <div className="flex flex-col gap-3 w-full max-w-xs">
            <button
              onClick={handleRetry}
              disabled={retrying}
              className="w-full py-4 bg-primary text-white rounded-2xl font-black text-sm uppercase tracking-widest hover:bg-primary/90 transition-all disabled:opacity-60"
            >
              {retrying ? 'A tentar...' : 'Tentar de Novo'}
            </button>
            <button
              onClick={onSignOut}
              className="w-full py-4 bg-white/5 text-white/70 rounded-2xl font-black text-sm uppercase tracking-widest hover:bg-white/10 transition-all border border-white/10"
            >
              Voltar ao Login
            </button>
          </div>
        </>
      )}
    </div>
  );
};

function SessionResetScreen({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void onSignOut();
  }, [onSignOut]);

  return <FullPageSpinner label="A limpar a sessao antiga..." />;
}

function hasSessionResetRequest(pathname: string, search: string): boolean {
  if (pathname === '/logout' || pathname === '/switch-account') return true;
  const searchParams = new URLSearchParams(search);
  return searchParams.get('logout') === '1' || searchParams.get('switch') === '1';
}

function AuthShellRoutes() {
  const { dbUser, loading, session, authError, signOut, retryProfile } = useAuth();
  const location = useLocation();

  const isRecoveryRoute = hasRecoveryType(location.search, location.hash);
  const isSessionResetRoute = hasSessionResetRequest(location.pathname, location.search);
  const nextTarget = readRedirectTargetFromSearch(location.search) ?? readStoredRedirectTarget();

  if (isSessionResetRoute && !isRecoveryRoute) {
    return <SessionResetScreen onSignOut={signOut} />;
  }

  if (loading) {
    return <FullPageSpinner label="A iniciar Zenith Ride..." />;
  }

  const loginScreen = (
    <Suspense fallback={<FullPageSpinner label="A abrir login..." />}>
      <Login />
    </Suspense>
  );

  return (
    <Routes>
      <Route
        path="/login"
        element={
          dbUser && !isRecoveryRoute ? (
            (() => {
              persistRedirectTarget(null);
              return <Navigate to={nextTarget ?? '/'} replace />;
            })()
          ) : (
            session ? (
              isRecoveryRoute
                ? loginScreen
                : <StuckRegistrationScreen onSignOut={signOut} onRetry={retryProfile} authError={authError} />
            ) : loginScreen
          )
        }
      />
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <Suspense fallback={<FullPageSpinner label="A abrir a tua conta..." />}>
              <AuthenticatedApp />
            </Suspense>
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}

function AuthenticatedRoutesRoot() {
  return (
    <AuthProvider>
      <AuthShellRoutes />
    </AuthProvider>
  );
}

const trackingScreen = (
  <Suspense fallback={<FullPageSpinner label="A carregar rastreamento..." />}>
    <ParentTrackingPage />
  </Suspense>
);

const App: React.FC = () => {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <ThemePour />
        <Routes>
          <Route path="/track/:token" element={trackingScreen} />
          <Route path="/tracking/:token" element={trackingScreen} />
          <Route path="/*" element={<AuthenticatedRoutesRoot />} />
        </Routes>
      </BrowserRouter>
    </ThemeProvider>
  );
};

export default App;
