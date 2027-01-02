import type { CSSProperties } from 'react';
import { useMemo, useState } from 'react';
import { ShieldCheck, Sparkles } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { UserRole } from '../types';
import { ADMIN_EMAIL } from './adminConfig';

const AUTH_REDIRECT_STORAGE_KEY = 'auth_redirect_target';

function sanitizeRedirectTarget(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  if (!candidate.startsWith('/')) return null;
  if (candidate.startsWith('//')) return null;
  if (candidate.startsWith('/login')) return null;
  return candidate;
}

function readNextTarget() {
  if (typeof window === 'undefined') return '/admin/kaze';
  const searchTarget = sanitizeRedirectTarget(new URLSearchParams(window.location.search).get('next'));
  const storedTarget = sanitizeRedirectTarget(window.localStorage.getItem(AUTH_REDIRECT_STORAGE_KEY));
  return searchTarget ?? storedTarget ?? '/admin/kaze';
}

export default function AdminLogin() {
  const { signIn, signInWithGoogle } = useAuth();
  // ⚠️ Não há estado de email: só existe UMA conta com acesso ao painel.
  // O campo mostra-a mas não deixa alterá-la. Quem manda é a base de dados
  // (`admin_allowlist` + gatilho `proteger_papel_admin`), não este formulário.
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextTarget = useMemo(() => readNextTarget(), []);

  const persistNextTarget = () => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(AUTH_REDIRECT_STORAGE_KEY, nextTarget);
  };

  const handlePasswordSignIn = async () => {
    if (!password.trim()) {
      setError('Preenche a palavra-passe de admin.');
      return;
    }

    persistNextTarget();
    setLoading(true);
    setError(null);
    const authError = await signIn(ADMIN_EMAIL, password);
    setLoading(false);
    if (authError) {
      setError(authError.message);
    }
  };

  const handleGoogleSignIn = async () => {
    persistNextTarget();
    setLoading(true);
    setError(null);
    // `ADMIN_EMAIL` vai como `login_hint`: o Google abre já na conta certa.
    const authError = await signInWithGoogle(UserRole.ADMIN, nextTarget, ADMIN_EMAIL);
    setLoading(false);
    if (authError) {
      setError(authError.message);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background:
          'radial-gradient(circle at 18% 22%, rgba(255,255,255,0.16), transparent 28%), radial-gradient(circle at 85% 72%, rgba(255,255,255,0.10), transparent 32%), radial-gradient(circle at 55% 100%, rgba(140,150,170,0.14), transparent 40%), #000000',
        color: '#ffffff',
        display: 'grid',
        placeItems: 'center',
        padding: '24px',
      }}
    >
      <div
        style={{
          width: 'min(100%, 480px)',
          borderRadius: 34,
          border: '1px solid rgba(255,255,255,0.14)',
          background: 'linear-gradient(160deg, rgba(40,40,44,0.55), rgba(6,6,8,0.72) 45%, rgba(18,18,22,0.62))',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(255,255,255,0.10), inset 0 0 24px rgba(255,255,255,0.06), 0 24px 60px rgba(0,0,0,0.65), 0 0 16px rgba(255,255,255,0.06)',
          backdropFilter: 'blur(24px) saturate(180%)',
          WebkitBackdropFilter: 'blur(24px) saturate(180%)',
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '22px 24px', borderBottom: '1px solid rgba(255,255,255,0.10)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: 16,
                display: 'grid',
                placeItems: 'center',
                background: 'linear-gradient(180deg, rgba(255,255,255,0.16), rgba(255,255,255,0.05) 55%, rgba(255,255,255,0.09))',
                border: '1px solid rgba(255,255,255,0.28)',
                boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.45), inset 0 -2px 5px rgba(0,0,0,0.6)',
              }}
            >
              <ShieldCheck size={22} color="#ffffff" />
            </div>
            <div>
              <div style={{ fontSize: 12, letterSpacing: '0.22em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.55)' }}>Zenith CRM</div>
              <div style={{ marginTop: 6, fontSize: 28, fontWeight: 800 }}>Admin Core</div>
            </div>
          </div>
          <p style={{ marginTop: 14, fontSize: 14, lineHeight: 1.6, color: 'rgba(255,255,255,0.52)' }}>
            Entrada dedicada do CRM administrativo. Aqui abres diretamente o cockpit do Kaze Core e operações.
          </p>
        </div>

        <div style={{ padding: 24, display: 'grid', gap: 16 }}>
          {error ? (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 21,
                border: '1px solid rgba(239,68,68,0.35)',
                background: 'rgba(239,68,68,0.16)',
                color: '#fecaca',
                fontSize: 13,
              }}
            >
              {error}
            </div>
          ) : null}

          {/* A via normal é o Google — por isso é o botão principal, e não uma alternativa. */}
          <button onClick={() => void handleGoogleSignIn()} disabled={loading} className="zr-button zr-button--block" style={{ minHeight: 46 }}>
            <Sparkles size={18} />
            <span>{loading ? 'A ligar ao Google...' : 'Entrar com Google'}</span>
          </button>

          <div style={{ position: 'relative', textAlign: 'center', color: 'rgba(255,255,255,0.50)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.16em' }}>
            <span style={{ background: '#000000', padding: '0 10px', position: 'relative', zIndex: 1 }}>ou</span>
            <div style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 1, background: 'rgba(255,255,255,0.12)' }} />
          </div>

          <label style={{ display: 'grid', gap: 8 }}>
            <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.18em', color: 'rgba(255,255,255,0.55)' }}>Conta autorizada</span>
            <input
              value={ADMIN_EMAIL}
              readOnly
              aria-readonly="true"
              title="Só esta conta tem acesso ao painel."
              className="zr-input"
              style={inputStyle}
            />
          </label>

          <label style={{ display: 'grid', gap: 8 }}>
            <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.18em', color: 'rgba(255,255,255,0.55)' }}>Palavra-passe (só se o Google falhar)</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="A tua palavra-passe de admin"
              className="zr-input"
              style={inputStyle}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void handlePasswordSignIn();
                }
              }}
            />
          </label>

          <button onClick={() => void handlePasswordSignIn()} disabled={loading} className="zr-button zr-button--secondary zr-button--block" style={{ minHeight: 46 }}>
            {loading ? 'A entrar...' : 'Entrar com palavra-passe'}
          </button>
        </div>
      </div>
    </div>
  );
}

const inputStyle = {
  width: '100%',
  fontSize: 16,
} satisfies CSSProperties;


