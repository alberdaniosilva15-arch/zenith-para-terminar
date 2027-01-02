/*
  From Uiverse.io by Priyanshu02020 - https://uiverse.io/Priyanshu02020/fluffy-treefrog-31
  MIT License, Copyright (c) Priyanshu02020
  Adaptado: estilo Liquid Glass preto. Classes com prefixo "lg-" para evitar colisões.
*/
// =============================================================================
// ZENITH RIDE - Login.tsx - MFUMU ZENITH EDITION
// Design: Liquid Glass preto · Supabase Auth real
// =============================================================================

import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { UserRole } from '../types';
import { hasRecoveryType, sanitizeRedirectTarget } from '../lib/authUtils';
import { useTheme } from '../contexts/ThemeContext';

type Screen = 'signin' | 'signup' | 'forgot' | 'reset';

const RECOVERY_PATH = '/login?type=recovery';
const ROLE_INTENT_STORAGE_KEY = 'auth_role_intent';
const LEGACY_ROLE_INTENT_STORAGE_KEY = 'oauth_role_intent';
const AUTH_REDIRECT_STORAGE_KEY = 'auth_redirect_target';
const CRM_ADMIN_ORIGIN = import.meta.env.VITE_CRM_ADMIN_ORIGIN ?? (import.meta.env.PROD ? 'https://admin.zenithride.ao' : 'http://127.0.0.1:4000');

function readRedirectTarget(): string | null {
  if (typeof window === 'undefined') return null;
  const fromSearch = sanitizeRedirectTarget(new URLSearchParams(window.location.search).get('next'));
  const fromStorage = sanitizeRedirectTarget(window.localStorage.getItem(AUTH_REDIRECT_STORAGE_KEY));
  return fromSearch ?? fromStorage;
}

function buildAuthRedirectUrl(): string {
  if (typeof window === 'undefined') return '';
  const nextTarget = readRedirectTarget();
  return nextTarget
    ? `${window.location.origin}/login?next=${encodeURIComponent(nextTarget)}`
    : `${window.location.origin}/login`;
}

const Login: React.FC = () => {
  const { signIn, signUp, signInWithGoogle } = useAuth();
  const { theme, toggle: toggleTema, isTransitioning } = useTheme();

  const [screen, setScreen] = useState<Screen>(() => (
    hasRecoveryType(window.location.search, window.location.hash) ? 'reset' : 'signin'
  ));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>(UserRole.PASSENGER);
  const [authRole, setAuthRole] = useState<UserRole | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const isPasswordRole = true;
  const isPasswordAuthRole = true;

  // O botão de tema só existia dentro do Layout — ou seja, só depois de entrar.
  // Quem ainda não tem sessão não conseguia ver o modo claro de todo.

  const clearFeedback = () => {
    setError(null);
    setSuccess(null);
  };

  const clearPasswordFields = () => {
    setPassword('');
    setConfirmPassword('');
  };

  const switchScreen = (next: Screen) => {
    setScreen(next);
    clearFeedback();

    if (next !== 'forgot') {
      clearPasswordFields();
    }

    if (next !== 'signin') {
      setAuthRole(null);
    }
  };

  const emblemVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = emblemVideoRef.current;
    if (!video) return;
    video.muted = true;
    video.defaultMuted = true;
    const tryPlay = () => {
      if (video.paused) video.play().catch(() => {});
    };
    tryPlay();
    video.addEventListener('canplay', tryPlay);
    video.addEventListener('loadeddata', tryPlay);
    document.addEventListener('visibilitychange', tryPlay);
    window.addEventListener('touchstart', tryPlay, { passive: true });
    window.addEventListener('pointerdown', tryPlay);
    return () => {
      video.removeEventListener('canplay', tryPlay);
      video.removeEventListener('loadeddata', tryPlay);
      document.removeEventListener('visibilitychange', tryPlay);
      window.removeEventListener('touchstart', tryPlay);
      window.removeEventListener('pointerdown', tryPlay);
    };
  }, []);

  useEffect(() => {
    // Se ficou no ecrã "reset" sem URL de recuperação válida (ex.: após OAuth),
    // voltar ao login normal em vez de prender o utilizador.
    if (screen === 'reset' && !hasRecoveryType(window.location.search, window.location.hash)) {
      setScreen('signin');
    }
  }, [screen]);

  useEffect(() => {
    const syncRecoveryState = () => {
      if (hasRecoveryType(window.location.search, window.location.hash)) {
        setError(null);
        setSuccess(null);
        setPassword('');
        setConfirmPassword('');
        setScreen('reset');
      }
    };

    const searchParams = new URLSearchParams(window.location.search);
    const oauthErr = searchParams.get('error') || searchParams.get('error_code');
    if (oauthErr) {
      setError('O login com Google falhou ou expirou. Tenta novamente.');
    }
    if (searchParams.get('cleared') === '1') {
      setError(null);
      setSuccess('Sessao anterior terminada neste dispositivo. Ja podes entrar noutra conta.');
    }
    const nextTarget = sanitizeRedirectTarget(searchParams.get('next'));
    if (nextTarget) {
      window.localStorage.setItem(AUTH_REDIRECT_STORAGE_KEY, nextTarget);
      if (nextTarget.startsWith('/admin')) {
        window.location.replace(`${CRM_ADMIN_ORIGIN}/login?next=${encodeURIComponent(nextTarget)}`);
        return;
      }
    }

    // Limpar code/error da URL para evitar repetir o exchange (invalid_grant)
    try {
      const url = new URL(window.location.href);
      let changed = false;
      for (const k of ['code', 'error', 'error_code', 'error_description']) {
        if (url.searchParams.has(k)) { url.searchParams.delete(k); changed = true; }
      }
      if (!/type=recovery/.test(url.search) && /access_token=|refresh_token=/.test(url.hash)) {
        url.hash = '';
        changed = true;
      }
      if (changed) window.history.replaceState({}, '', url.pathname + (url.search ? url.search : '') + url.hash);
    } catch { /* ignore */ }

    syncRecoveryState();
    window.addEventListener('hashchange', syncRecoveryState);
    window.addEventListener('popstate', syncRecoveryState);

    return () => {
      window.removeEventListener('hashchange', syncRecoveryState);
      window.removeEventListener('popstate', syncRecoveryState);
    };
  }, []);

  const handleSignIn = async () => {
    if (!email || !password) {
      setError('Preenche email e palavra-passe.');
      return;
    }

    persistRoleIntent(authRole);
    setLoading(true);
    clearFeedback();
    const err = await Promise.race([
      signIn(email, password),
      new Promise<{ code: string; message: string }>((resolve) => setTimeout(() => resolve({ code: 'timeout', message: 'O servidor demorou a responder. Verifica a ligação e tenta novamente.' }), 12000)),
    ]);
    setLoading(false);

    if (err) {
      setError(err.message);
    }
  };

  const handleSendMagicLink = async () => {
    if (!email) {
      setError('Indica o email para onde enviar o link.');
      return;
    }

    persistRoleIntent(null);
    setLoading(true);
    clearFeedback();

    try {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: buildAuthRedirectUrl() },
      });

      if (error) {
        setError(error.message);
      } else {
        setSuccess('Link de acesso enviado! Verifica o teu email (e a pasta de spam).');
      }
    } catch (e: any) {
      setError(e.message ?? 'Erro ao enviar link.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!email) {
      setError('Indica o email para recuperar a palavra-passe.');
      return;
    }

    setLoading(true);
    clearFeedback();

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}${RECOVERY_PATH}`,
      });

      if (error) {
        setError(error.message);
      } else {
        setSuccess('Email de recuperação enviado! Abre o link para redefinir a palavra-passe.');
      }
    } catch (e: any) {
      setError(e.message ?? 'Erro ao enviar recuperação.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    if (!password || password.length < 6) {
      setError('A palavra-passe deve ter pelo menos 6 caracteres.');
      return;
    }

    if (password !== confirmPassword) {
      setError('As palavras-passe não coincidem.');
      return;
    }

    setLoading(true);
    clearFeedback();

    try {
      const { error } = await supabase.auth.updateUser({ password });

      if (error) {
        setError(error.message);
        return;
      }

      setSuccess('Palavra-passe atualizada com sucesso. Vamos abrir a tua conta.');
      clearPasswordFields();
      window.setTimeout(() => {
        window.location.href = '/';
      }, 900);
    } catch (e: any) {
      setError(e.message ?? 'Erro ao atualizar a palavra-passe.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleAuth = async (targetRole: UserRole) => {
    setLoading(true);
    clearFeedback();
    const err = await signInWithGoogle(targetRole, readRedirectTarget() ?? undefined);
    setLoading(false);

    if (err) {
      setError(err.message);
    }
  };

  const handleSignUp = async () => {
    if (!email || !name) {
      setError('Preenche todos os campos.');
      return;
    }

    if (isPasswordRole) {
      if (!password || password.length < 6) {
        setError('Define uma palavra-passe com pelo menos 6 caracteres.');
        return;
      }

      persistRoleIntent(role);
      setLoading(true);
      clearFeedback();
      const err = await signUp(email, password, name, role);
      setLoading(false);

      if (err) {
        setError(err.message);
      } else {
        setSuccess(
          role === UserRole.FLEET_OWNER
            ? 'Conta criada! Confirma o teu email para entrares como dono de frota.'
            : role === UserRole.DRIVER
            ? 'Conta criada! Confirma o teu email para entrares como motorista.'
            : 'Conta criada com sucesso! Já podes entrar com a tua palavra-passe.',
        );
        clearPasswordFields();
        setScreen('signin');
        setAuthRole(role);
      }

      return;
    }

    setLoading(true);
    clearFeedback();
    persistRoleIntent(null);

    try {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          data: { name, role: 'passenger' },
          emailRedirectTo: buildAuthRedirectUrl(),
        },
      });

      if (error) {
        setError(error.message);
      } else {
        setSuccess('Link mágico enviado! Verifica o teu email (e a pasta de spam).');
        setScreen('signin');
      }
    } catch (e: any) {
      setError(e.message ?? 'Erro ao enviar link.');
    } finally {
      setLoading(false);
    }
  };

  const GOOGLE_ICON = (
    <svg viewBox="0 0 24 24" width="20" height="20" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
    </svg>
  );

  return (
    <div className="zr-shell zr-shell--login">
      <button
        type="button"
        onClick={toggleTema}
        disabled={isTransitioning}
        aria-label={theme === 'dark' ? 'Mudar para modo claro' : 'Mudar para modo escuro'}
        title={theme === 'dark' ? 'Modo claro' : 'Modo escuro'}
        className="zr-theme-fab liquid-glass-subcard"
      >
        <span className="material-symbols-outlined" style={{ fontSize: '20px' }}>
          {theme === 'dark' ? 'light_mode' : 'dark_mode'}
        </span>
      </button>
      <div className="zr-app zr-app--login">
        <main className="zr-main login-main">
          <section className="login-hero lg-card">
            <div className="login-emblem">
              <video
                ref={emblemVideoRef}
                src="/zenith-emblem-loop.mp4"
                autoPlay
                loop
                muted
                playsInline
                preload="auto"
                onCanPlay={(e) => { e.currentTarget.play().catch(() => {}); }}
                aria-label="Emblema Zenith Ride"
              />
            </div>

            <div className="login-kicker">
              <span aria-hidden="true" />
              <p>Acesso Zenith</p>
              <span aria-hidden="true" />
            </div>

            <div className="login-tabs" role="tablist" aria-label="Modo de acesso">
              <button
                role="tab"
                aria-selected={screen === 'signin'}
                onClick={() => switchScreen('signin')}
                className={`login-tab ${screen === 'signin' ? 'is-active' : ''}`}
              >
                Entrar
              </button>
              <button
                role="tab"
                aria-selected={screen === 'signup'}
                onClick={() => switchScreen('signup')}
                className={`login-tab ${screen === 'signup' ? 'is-active' : ''}`}
              >
                Criar Conta
              </button>
              <span className="login-tabs-sep" aria-hidden="true" />
              <button
                role="tab"
                aria-selected={screen === 'forgot'}
                onClick={() => switchScreen('forgot')}
                className={`login-tab ${screen === 'forgot' ? 'is-active' : ''}`}
              >
                Recuperar
              </button>
            </div>

            <div className="login-body">
              {error && (
                <div className="zr-alert-box zr-alert-box--danger">
                  <p className="zr-note" style={{ color: '#fda4af' }}>{error}</p>
                </div>
              )}
              {success && (
                <div className="zr-alert-box zr-alert-box--success">
                  <p className="zr-note" style={{ color: '#86efac' }}>{success}</p>
                </div>
              )}

              {screen === 'signin' && (
                <section>
                  <p className="login-label">Entrar como</p>
                  <div className="login-role-grid">
                    <button
                      onClick={() => setAuthRole(UserRole.PASSENGER)}
                      className={`login-role-card ${authRole === UserRole.PASSENGER || !authRole ? 'is-active' : ''}`}
                    >
                      <span className="material-symbols-outlined">person</span>
                      <span>Passageiro</span>
                    </button>
                    <button
                      onClick={() => setAuthRole(UserRole.DRIVER)}
                      className={`login-role-card ${authRole === UserRole.DRIVER ? 'is-active' : ''}`}
                    >
                      <span className="material-symbols-outlined">two_wheeler</span>
                      <span>Motorista</span>
                    </button>
                    <button
                      onClick={() => setAuthRole(UserRole.FLEET_OWNER)}
                      className={`login-role-card ${authRole === UserRole.FLEET_OWNER ? 'is-active' : ''}`}
                    >
                      <span className="material-symbols-outlined">apartment</span>
                      <span>Frota</span>
                    </button>
                  </div>

                  <div className="login-form">
                    <div>
                      <label className="login-label" htmlFor="login-email">Email</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">mail</span>
                        <input
                          id="login-email"
                          className="login-input"
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          placeholder="o.teu.email@exemplo.com"
                          value={email}
                          onChange={e => setEmail(e.target.value)}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="login-label" htmlFor="login-password">Palavra-passe</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">lock</span>
                        <input
                          id="login-password"
                          className="login-input login-input--password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="current-password"
                          placeholder="A tua palavra-passe"
                          value={password}
                          onChange={e => setPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          className="login-eye"
                          onClick={() => setShowPassword(v => !v)}
                          aria-label={showPassword ? 'Esconder palavra-passe' : 'Mostrar palavra-passe'}
                        >
                          <span className="material-symbols-outlined">
                            {showPassword ? 'visibility' : 'visibility_off'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <button onClick={handleSignIn} disabled={loading} className="login-cta">
                      <span>{loading ? 'A entrar…' : 'Entrar com Palavra-passe'}</span>
                      <span className="material-symbols-outlined" aria-hidden="true">chevron_right</span>
                    </button>

                    {!isPasswordAuthRole && (
                      <button onClick={handleSendMagicLink} disabled={loading} className="zr-button zr-button--ghost zr-button--block" style={{ marginTop: '4px', fontSize: '11px' }}>
                        Ou enviar link mágico por email
                      </button>
                    )}

                    <div className="login-or" aria-hidden="true">
                      <span />
                      <p>ou</p>
                      <span />
                    </div>

                    <button
                      onClick={() => handleGoogleAuth(authRole || UserRole.PASSENGER)}
                      disabled={loading}
                      className="login-google"
                    >
                      {GOOGLE_ICON}
                      <span>Continuar com Google</span>
                    </button>
                    <button onClick={() => switchScreen('forgot')} className="zr-button zr-button--ghost zr-button--block">
                      Redefinir password
                    </button>
                  </div>
                </section>
              )}

              {screen === 'signup' && (
                <section>
                  <p className="login-label">Criar conta como</p>
                  <div className="login-role-grid">
                    <button
                      onClick={() => setRole(UserRole.PASSENGER)}
                      className={`login-role-card ${role === UserRole.PASSENGER ? 'is-active' : ''}`}
                    >
                      <span className="material-symbols-outlined">person</span>
                      <span>Passageiro</span>
                    </button>
                    <button
                      onClick={() => setRole(UserRole.DRIVER)}
                      className={`login-role-card ${role === UserRole.DRIVER ? 'is-active' : ''}`}
                    >
                      <span className="material-symbols-outlined">two_wheeler</span>
                      <span>Motorista</span>
                    </button>
                    <button
                      onClick={() => setRole(UserRole.FLEET_OWNER)}
                      className={`login-role-card ${role === UserRole.FLEET_OWNER ? 'is-active' : ''}`}
                    >
                      <span className="material-symbols-outlined">apartment</span>
                      <span>Frota</span>
                    </button>
                  </div>
                  <div className="login-form">
                    <div>
                      <label className="login-label" htmlFor="signup-name">Nome completo</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">badge</span>
                        <input id="signup-name" className="login-input" placeholder="Mario Bento" value={name} onChange={e => setName(e.target.value)} />
                      </div>
                    </div>
                    <div>
                      <label className="login-label" htmlFor="signup-email">Email</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">mail</span>
                        <input id="signup-email" className="login-input" type="email" autoComplete="email" placeholder="mario@zenithride.ao" value={email} onChange={e => setEmail(e.target.value)} />
                      </div>
                    </div>
                    <div>
                      <label className="login-label" htmlFor="signup-password">Palavra-passe</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">lock</span>
                        <input id="signup-password" className="login-input" type="password" autoComplete="new-password" placeholder="Mínimo de 6 caracteres" value={password} onChange={e => setPassword(e.target.value)} />
                      </div>
                    </div>
                    <button onClick={handleSignUp} disabled={loading} className="login-cta">
                      <span>{loading ? 'A criar conta…' : 'Criar conta'}</span>
                      <span className="material-symbols-outlined" aria-hidden="true">chevron_right</span>
                    </button>

                    <div className="login-or" aria-hidden="true">
                      <span />
                      <p>ou</p>
                      <span />
                    </div>

                    <button onClick={() => handleGoogleAuth(role)} disabled={loading} className="login-google">
                      {GOOGLE_ICON}
                      <span>Continuar com Google</span>
                    </button>
                  </div>
                </section>
              )}

              {screen === 'forgot' && (
                <section>
                  <div className="login-form">
                    <div>
                      <label className="login-label" htmlFor="forgot-email">Email de recuperação</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">mail</span>
                        <input id="forgot-email" className="login-input" type="email" placeholder="exemplo@zenithride.ao" value={email} onChange={e => setEmail(e.target.value)} />
                      </div>
                    </div>
                    <p className="zr-copy">
                      Iremos enviar um link para definires uma nova palavra-passe. Apenas para Motoristas e Frotas.
                    </p>
                    <button onClick={handleForgotPassword} disabled={loading} className="login-cta">
                      <span>Enviar recuperação</span>
                      <span className="material-symbols-outlined" aria-hidden="true">chevron_right</span>
                    </button>
                  </div>
                </section>
              )}

              {screen === 'reset' && (
                <section>
                  <div className="login-form">
                    <div>
                      <label className="login-label" htmlFor="reset-password">Nova palavra-passe</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">lock</span>
                        <input id="reset-password" className="login-input" type="password" placeholder="Mínimo 6 caracteres" value={password} onChange={e => setPassword(e.target.value)} />
                      </div>
                    </div>
                    <div>
                      <label className="login-label" htmlFor="reset-confirm">Confirmar palavra-passe</label>
                      <div className="login-field">
                        <span className="material-symbols-outlined login-field-icon">lock</span>
                        <input id="reset-confirm" className="login-input" type="password" placeholder="Repete a palavra-passe" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} />
                      </div>
                    </div>
                    <button onClick={handleResetPassword} disabled={loading} className="login-cta">
                      <span>Atualizar password</span>
                      <span className="material-symbols-outlined" aria-hidden="true">chevron_right</span>
                    </button>
                  </div>
                </section>
              )}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
};

function persistRoleIntent(role: UserRole | null): void {
  if (typeof window === 'undefined') {
    return;
  }

  if (role === UserRole.DRIVER || role === UserRole.FLEET_OWNER) {
    window.localStorage.setItem(ROLE_INTENT_STORAGE_KEY, role);
    window.localStorage.setItem(LEGACY_ROLE_INTENT_STORAGE_KEY, role);
    return;
  }

  window.localStorage.removeItem(ROLE_INTENT_STORAGE_KEY);
  window.localStorage.removeItem(LEGACY_ROLE_INTENT_STORAGE_KEY);
}

export default Login;
