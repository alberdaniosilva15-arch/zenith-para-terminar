import React, { Suspense } from 'react';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { Bot, LayoutDashboard, LogOut } from 'lucide-react';
import { AuthProvider, useAuth } from '../contexts/AuthContext';
import FullPageSpinner from '../components/FullPageSpinner';
import { UserRole } from '../types';
import AdminLogin from './AdminLogin';
import { ADMIN_EMAIL, isAdminEmail } from './adminConfig';



const AdminDashboard = React.lazy(() => import('../components/AdminDashboard'));

function ProtectedAdminRoute({ children }: { children: React.ReactNode }) {
  const { dbUser, loading, role, authUser } = useAuth();
  const location = useLocation();

  if (loading) {
    return <FullPageSpinner label="A abrir CRM admin..." />;
  }

  if (!dbUser) {
    const next = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }

  // Duas condições, de propósito:
  //   • `role` é o que ABRE o painel — e só existe um admin, garantido na base
  //     de dados por `admin_allowlist` + o gatilho `proteger_papel_admin`;
  //   • `isAdminEmail` serve para dar a mensagem certa a quem entrou com a conta
  //     Google errada, em vez de um "não és admin" sem explicação nenhuma.
  if (role !== UserRole.ADMIN || !isAdminEmail(authUser?.email)) {
    return <AdminAccessDenied />;
  }

  return <>{children}</>;
}

function AdminAccessDenied() {
  const { signOut, authUser } = useAuth();

  return (
    <div style={centerShellStyle}>
      <div style={cardStyle}>
        <p style={kickerStyle}>Acesso restrito</p>
        <h1 style={{ margin: '10px 0 0', fontSize: 28, fontWeight: 800 }}>Esta conta não abre o painel</h1>
        <p style={copyStyle}>
          O CRM administrativo só abre com <strong>{ADMIN_EMAIL}</strong>.
          {authUser?.email ? <> A conta activa agora é <strong>{authUser.email}</strong>.</> : null}
        </p>
        <p style={copyStyle}>
          Se escolheste outra conta Google sem querer, sai e tenta outra vez — o Google vai abrir já na conta certa.
        </p>
        <button onClick={() => void signOut()} style={buttonStyle}>
          Trocar de conta
        </button>
      </div>
    </div>
  );
}

function AdminShell() {
  const { signOut } = useAuth();

  return (
    <div style={shellStyle}>
      <header style={headerStyle}>
        <div>
          <p style={kickerStyle}>Zenith Ride</p>
          <h1 style={{ margin: '8px 0 0', fontSize: 26, fontWeight: 800, color: '#ffffff' }}>CRM Admin Core</h1>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <NavLink to="/admin/kaze" style={navLinkStyle}>
            <Bot size={16} />
            <span>Kaze Core</span>
          </NavLink>
          <NavLink to="/admin/dashboard" style={navLinkStyle}>
            <LayoutDashboard size={16} />
            <span>Operações</span>
          </NavLink>
          <button onClick={() => void signOut()} style={logoutButtonStyle}>
            <LogOut size={16} />
            <span>Sair</span>
          </button>
        </div>
      </header>

      <main style={{ flex: 1, minHeight: 0, padding: 18 }}>
        <div style={contentFrameStyle}>
          <Suspense fallback={<FullPageSpinner label="A abrir cockpit admin..." />}>
            <Routes>
              <Route path="/" element={<Navigate to="/admin/kaze" replace />} />
              <Route path="/admin" element={<Navigate to="/admin/kaze" replace />} />
              <Route path="*" element={<Navigate to="/admin/kaze" replace />} />
            </Routes>
          </Suspense>
        </div>
      </main>
    </div>
  );
}

function AdminRouter() {
  return (
    <Suspense fallback={<FullPageSpinner label="A abrir cockpit admin..." />}>
      <Routes>
        {/* Kaze Core is now integrated into the AdminDashboard */}
        <Route path="/admin/kaze" element={<Navigate to="/admin/dashboard" replace />} />
        {/* Dashboard has its own full layout (AdminLayout), renders at full viewport */}
        <Route path="/admin/dashboard" element={<AdminDashboard />} />
        {/* Everything else uses the AdminShell chrome */}
        <Route path="/*" element={<AdminShell />} />
      </Routes>
    </Suspense>
  );
}

function AdminRoutes() {
  const { dbUser, loading, role } = useAuth();

  if (loading) {
    return <FullPageSpinner label="A iniciar CRM admin..." />;
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={dbUser && role === UserRole.ADMIN ? <Navigate to="/admin/kaze" replace /> : <AdminLogin />}
      />
      <Route
        path="/*"
        element={
          <ProtectedAdminRoute>
            <AdminRouter />
          </ProtectedAdminRoute>
        }
      />
    </Routes>
  );
}

export default function AdminApp() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AdminRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}

const centerShellStyle = {
  minHeight: '100vh',
  display: 'grid',
  placeItems: 'center',
  padding: 24,
  background:
    'radial-gradient(circle at 18% 22%, rgba(255,255,255,0.16), transparent 28%), radial-gradient(circle at 85% 72%, rgba(255,255,255,0.10), transparent 32%), radial-gradient(circle at 55% 100%, rgba(140,150,170,0.14), transparent 40%), #000000',
  color: '#ffffff',
} satisfies React.CSSProperties;

const cardStyle = {
  width: 'min(100%, 520px)',
  borderRadius: 34,
  border: '1px solid rgba(255,255,255,0.14)',
  background: 'linear-gradient(160deg, rgba(40,40,44,0.55), rgba(6,6,8,0.72) 45%, rgba(18,18,22,0.62))',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(255,255,255,0.10), inset 0 0 24px rgba(255,255,255,0.06), 0 24px 60px rgba(0,0,0,0.65), 0 0 16px rgba(255,255,255,0.06)',
  backdropFilter: 'blur(24px) saturate(180%)',
  WebkitBackdropFilter: 'blur(24px) saturate(180%)',
  padding: 28,
} satisfies React.CSSProperties;

const shellStyle = {
  minHeight: '100vh',
  display: 'flex',
  flexDirection: 'column',
  background:
    'radial-gradient(circle at 18% 22%, rgba(255,255,255,0.12), transparent 28%), radial-gradient(circle at 85% 72%, rgba(255,255,255,0.08), transparent 32%), radial-gradient(circle at 55% 100%, rgba(140,150,170,0.12), transparent 40%), #000000',
} satisfies React.CSSProperties;

const headerStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 16,
  padding: '18px 22px',
  borderBottom: '1px solid rgba(255,255,255,0.12)',
  background: 'linear-gradient(160deg, rgba(30,30,34,0.72), rgba(6,6,8,0.84) 55%, rgba(16,16,20,0.76))',
  backdropFilter: 'blur(24px) saturate(180%)',
  WebkitBackdropFilter: 'blur(24px) saturate(180%)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.18), 0 8px 24px rgba(0,0,0,0.45)',
} satisfies React.CSSProperties;

const contentFrameStyle = {
  height: 'calc(100vh - 108px)',
  borderRadius: 34,
  overflow: 'auto',
  border: '1px solid rgba(255,255,255,0.14)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(255,255,255,0.10), inset 0 0 24px rgba(255,255,255,0.06), 0 24px 60px rgba(0,0,0,0.65)',
  background: 'linear-gradient(160deg, rgba(40,40,44,0.55), rgba(6,6,8,0.72) 45%, rgba(18,18,22,0.62))',
} satisfies React.CSSProperties;

const kickerStyle = {
  margin: 0,
  fontSize: 11,
  textTransform: 'uppercase',
  letterSpacing: '0.22em',
  color: 'rgba(255,255,255,0.55)',
} satisfies React.CSSProperties;

const copyStyle = {
  marginTop: 14,
  color: 'rgba(255,255,255,0.52)',
  lineHeight: 1.6,
} satisfies React.CSSProperties;

const buttonStyle = {
  marginTop: 20,
  borderRadius: 21,
  border: 0,
  background: 'linear-gradient(180deg, rgba(255,255,255,0.16), rgba(255,255,255,0.05) 55%, rgba(255,255,255,0.09))',
  boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.45), inset 0 -2px 5px rgba(0,0,0,0.60), 0 4px 12px rgba(0,0,0,0.35)',
  color: '#ffffff',
  padding: '14px 18px',
  fontWeight: 600,
  cursor: 'pointer',
} satisfies React.CSSProperties;

const navLinkStyle = ({ isActive }: { isActive: boolean }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  padding: '10px 14px',
  borderRadius: 21,
  border: `1px solid ${isActive ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.14)'}`,
  background: isActive
    ? 'linear-gradient(180deg, rgba(255,255,255,0.20), rgba(255,255,255,0.07) 55%, rgba(255,255,255,0.11))'
    : 'linear-gradient(180deg, rgba(255,255,255,0.10), rgba(255,255,255,0.035) 55%, rgba(255,255,255,0.06))',
  boxShadow: isActive
    ? 'inset 0 1px 1px rgba(255,255,255,0.45), inset 0 -2px 5px rgba(0,0,0,0.60), 0 0 14px rgba(255,255,255,0.12)'
    : 'inset 0 1px 1px rgba(255,255,255,0.25), inset 0 -1px 2px rgba(0,0,0,0.5)',
  color: '#ffffff',
  textDecoration: 'none',
  fontWeight: 600,
}) satisfies React.CSSProperties;

const logoutButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  padding: '10px 14px',
  borderRadius: 21,
  border: '1px solid rgba(255,255,255,0.16)',
  background: 'linear-gradient(180deg, rgba(255,255,255,0.10), rgba(255,255,255,0.035) 55%, rgba(255,255,255,0.06))',
  boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.25), inset 0 -1px 2px rgba(0,0,0,0.5)',
  color: '#ffffff',
  cursor: 'pointer',
  fontWeight: 600,
} satisfies React.CSSProperties;
