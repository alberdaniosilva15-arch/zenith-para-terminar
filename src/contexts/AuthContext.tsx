// =============================================================================
// ZENITH RIDE v3.1 — AuthContext
// FIXES v3.1:
//   1. loadUserData: retries com backoff (5 tentativas, orçamento ~18s) para
//      absorver BD lenta; auto-repair via ensure_user_exists também quando
//      falta profiles (não só users).
//   2. CORREÇÃO BUG 11: loadUserData agora usa while loop para retry,
//      garantindo que a Promise só resolve APÓS todos os retries terminarem
//      (elimina race condition com init())
//   3. retryProfile(): refaz o bootstrap sem reload/logout (botão do ecrã preso)
// =============================================================================

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, SUPABASE_PUBLISHABLE_KEY } from '../lib/supabase';
import type { DbUser, DbProfile, AppError } from '../types';
import { UserRole } from '../types';
import { useAppStore } from '../store/useAppStore';
import { logError } from '../lib/logger';
import { sanitizeRedirectTarget } from '../lib/authUtils';

const CLIENT_ONLY_STORAGE_KEYS = [
  'zenith-ride-store-v3',
  'auth_role_intent',
  'oauth_role_intent',
  'zenith_ia_provider',
  'zenith_ia_model',
  'zenith_ia_api_key',
  'zenith_ia_base_url',
  'zenith_ia_models_cache',
];

// Global lock to prevent DOS on auto-repair during mass incidents
let autoRepairInProgress = false;
let autoRepairTimeout: ReturnType<typeof setTimeout> | null = null;

const ROLE_INTENT_STORAGE_KEY = 'auth_role_intent';
const LEGACY_ROLE_INTENT_STORAGE_KEY = 'oauth_role_intent';
const REST_FALLBACK_TIMEOUT_MS = 5000;
const REST_FALLBACK_ABORT_MS = 4000;
const LOAD_RETRY_BUDGET_MS = 18000;
const INIT_WATCHDOG_MS = 24000;
const INIT_STEP_TIMEOUT_MS = 22000;
const AUTH_REDIRECT_STORAGE_KEY = 'auth_redirect_target';

function clearBrowserAuthStorage(): void {
  if (typeof window === 'undefined') {
    return;
  }

  clearKnownStorage(window.localStorage);
  clearKnownStorage(window.sessionStorage);
}

function clearKnownStorage(storage: Storage): void {
  for (const key of CLIENT_ONLY_STORAGE_KEYS) {
    storage.removeItem(key);
  }

  const keysToRemove: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key) {
      continue;
    }

    if (isSupabaseAuthStorageKey(key)) {
      keysToRemove.push(key);
    }
  }

  for (const key of keysToRemove) {
    storage.removeItem(key);
  }
}

function isSupabaseAuthStorageKey(key: string): boolean {
  return (
    /^sb-.*-auth-token$/.test(key) ||
    key.startsWith('supabase.auth.') ||
    key.includes('-auth-token')
  );
}

function clearStoredRoleIntent(): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.localStorage.removeItem(ROLE_INTENT_STORAGE_KEY);
  window.localStorage.removeItem(LEGACY_ROLE_INTENT_STORAGE_KEY);
}

function readStoredRoleIntent(): UserRole | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const storedRole =
    window.localStorage.getItem(ROLE_INTENT_STORAGE_KEY) ??
    window.localStorage.getItem(LEGACY_ROLE_INTENT_STORAGE_KEY);

  if (
    storedRole === UserRole.PASSENGER ||
    storedRole === UserRole.DRIVER ||
    storedRole === UserRole.FLEET_OWNER
  ) {
    return storedRole;
  }

  if (storedRole) {
    clearStoredRoleIntent();
  }

  return null;
}

function persistStoredRoleIntent(role: UserRole): void {
  if (typeof window === 'undefined') {
    return;
  }

  if (
    role !== UserRole.PASSENGER &&
    role !== UserRole.DRIVER &&
    role !== UserRole.FLEET_OWNER
  ) {
    clearStoredRoleIntent();
    return;
  }

  window.localStorage.setItem(ROLE_INTENT_STORAGE_KEY, role);
  window.localStorage.setItem(LEGACY_ROLE_INTENT_STORAGE_KEY, role);
}

function resolveSessionRole(role: unknown): UserRole {
  if (role === UserRole.FLEET_OWNER) {
    return UserRole.FLEET_OWNER;
  }

  // "Frota" funciona como uma entrada própria do app.
  // Mesmo quando a conta também é passageiro, se o utilizador escolheu
  // abrir a frota no login, mantemos esse modo activo nesta sessão.
  if (readStoredRoleIntent() === UserRole.FLEET_OWNER) {
    return UserRole.FLEET_OWNER;
  }

  if (role === UserRole.DRIVER || role === UserRole.ADMIN || role === UserRole.PASSENGER) {
    return role;
  }

  return UserRole.PASSENGER;
}

function timeoutAfter<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]);
}

async function fetchPublicRow<T>(path: string, accessToken: string): Promise<T | null> {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const supabaseAnonKey = SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('VITE_SUPABASE_URL em falta para fallback REST.');
  }

  // Sem tecto de tempo, uma ligação pendurada deixava o arranque preso minutos.
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REST_FALLBACK_ABORT_MS);
  let response: Response;
  try {
    response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
      },
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`REST fallback falhou (${response.status}): ${details}`);
  }

  const rows = await response.json() as T[];
  return rows[0] ?? null;
}

/**
 * Indisponibilidade temporária (BD lenta / a arrancar / sem rede) — distinta de
 * erro de permissão ou de papel inválido. Só este tipo de erro deve ser
 * apresentado ao utilizador como "lentidão do serviço" e merece retry.
 */
function isServiceUnavailableError(err: unknown): boolean {
  const anyErr = err as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown } | null;
  const code = String(anyErr?.code ?? '');
  const msg = `${anyErr?.message ?? ''} ${anyErr?.details ?? ''} ${anyErr?.hint ?? ''}`.toLowerCase();
  return (
    code === '57014' ||
    code === 'PGRST002' ||
    code === 'PGRST003' ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('failed to fetch') ||
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('econn') ||
    msg.includes('connection') ||
    msg.includes('upstream') ||
    msg.includes('service unavailable') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('544')
  );
}

function pickUserName(user: User): string {
  const metaName = (user.user_metadata?.name as string | undefined) ?? '';
  const emailLocal = (user.email ?? '').split('@')[0] ?? '';
  return (
    metaName.trim() ||
    (/^[a-zà-ú]+$/i.test(emailLocal) ? emailLocal : '') ||
    'Utilizador Zenith Ride'
  );
}

function pickUserRole(user: User): string {
  const metaRole = String((user.user_metadata?.role as string | undefined) ?? '');
  return metaRole === UserRole.DRIVER || metaRole === UserRole.FLEET_OWNER || metaRole === UserRole.PASSENGER
    ? metaRole
    : 'passenger';
}

// =============================================================================
// TIPOS DO CONTEXTO
// =============================================================================

interface AuthContextValue {
  session:   Session | null;
  authUser:  User | null;         // auth.users do Supabase
  dbUser:    DbUser | null;       // public.users (inclui role)
  profile:   DbProfile | null;
  role:      UserRole;
  loading:   boolean;
  authError: AppError | null;
  clearAuthError: () => void;

  // Acções
  signIn:      (email: string, password: string) => Promise<AppError | null>;
  signInWithGoogle: (role: UserRole, redirectPath?: string, loginHint?: string) => Promise<AppError | null>;
  signInAsLocalGuest: (role?: UserRole, name?: string) => void;
  signUp:      (email: string, password: string, name: string, role: UserRole) => Promise<AppError | null>;
  signOut:     () => Promise<void>;
  retryProfile: () => Promise<void>;
  updateProfile: (data: Partial<Pick<DbProfile, 'name' | 'avatar_url' | 'phone' | 'emergency_contact_phone'>>) => Promise<AppError | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

// =============================================================================
// PROVIDER
// =============================================================================

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session,  setSession]  = useState<Session | null>(null);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [loading,  setLoading]  = useState(true);
  const [authError, setAuthError] = useState<AppError | null>(null);

  // ZUSTAND STATE
  const dbUser = useAppStore(s => s.dbUser);
  const profile = useAppStore(s => s.profile);
  const setUser = useAppStore(s => s.setUser);
  const clearUser = useAppStore(s => s.clearUser);
  const updateProfileStore = useAppStore(s => s.updateProfile);
  const isInitRef = useRef(false);
  const pendingAuthEventRef = useRef<{ event: string; newSession: Session | null } | null>(null);
  const syncedDbUserIdRef = useRef<string | null>(null);

  const signInAsLocalGuest = useCallback((targetRole: UserRole = UserRole.PASSENGER, customName?: string) => {
    const isDriver = targetRole === UserRole.DRIVER;
    const email = isDriver ? 'alberdaniosilva16@gmail.com' : 'alberdaniosilva15@gmail.com';
    // ⚠️ O nome do convidado NÃO pode ser o email truncado.
    //
    // Era `alberdaniosilva15` / `alberdaniosilva16` — o e-mail sem o domínio.
    // Como este nome vai para o prompt do Kaze como "estás a falar com X", ele
    // cumprimentava a pessoa por um endereço de correio. Numa demo a
    // investidores, isso é o primeiro segundo da conversa.
    //
    // Agora: se ninguém deu um nome, usa-se um nome apresentável. O email fica
    // onde deve ficar — no campo `email`, que não é falado.
    const name = customName?.trim() || (isDriver ? 'Motorista Convidado' : 'Passageiro Convidado');
    const guestId = isDriver
      ? '00000000-0000-0000-0000-000000000002'
      : '00000000-0000-0000-0000-000000000001';

    const now = new Date().toISOString();
    const guestUser: DbUser = {
      id: guestId,
      email,
      role: targetRole,
      created_at: now,
      updated_at: now,
    };
    const guestProfile: DbProfile = {
      id: guestId,
      user_id: guestId,
      name,
      avatar_url: null,
      bio: isDriver ? 'Motorista Oficial Zenith Ride (Toyota Corolla LD-45-89-AA)' : 'Utilizador Zenith Ride',
      phone: '+244923000000',
      rating: 5.0,
      total_rides: 12,
      phone_privacy: false,
      emergency_contact_name: 'Central Zenith',
      emergency_contact_phone: '+244923111222',
      level: 'Ouro',
      km_total: 45,
      km_to_next_perk: 15,
      free_km_available: 5,
      last_known_lat: -8.8368,
      last_known_lng: 13.2343,
      created_at: now,
      updated_at: now,
    };
    try {
      window.localStorage.setItem('zenith_guest_session', JSON.stringify({ user: guestUser, profile: guestProfile }));
    } catch { /* ignore */ }

    setUser(guestUser, guestProfile);
    setLoading(false);
  }, [setUser]);

  const clearSyncedUserState = useCallback(() => {
    syncedDbUserIdRef.current = null;
    clearUser();
  }, [clearUser]);

  const syncSessionBoundary = useCallback((nextSession: Session | null) => {
    const nextUserId = nextSession?.user?.id ?? null;
    const hasSwitchedUser = syncedDbUserIdRef.current !== nextUserId;

    if (hasSwitchedUser) {
      clearSyncedUserState();
    }

    setSession(nextSession);
    setAuthUser(nextSession?.user ?? null);

    if (hasSwitchedUser && nextUserId) {
      setLoading(true);
    }

    return { nextUserId, hasSwitchedUser };
  }, [clearSyncedUserState]);

  const purgeClientSession = useCallback(() => {
    setSession(null);
    setAuthUser(null);
    clearSyncedUserState();
    setAuthError(null);
    setLoading(false);
    clearBrowserAuthStorage();
  }, [clearSyncedUserState]);

  // ------------------------------------------------------------------
  // ensure_user_exists — auto-repair idempotente da linha users/profiles/
  // wallets/user_privacy quando o trigger handle_new_user falhou por timeout,
  // ou quando o signup ocorreu mas os registos ficaram a meio.
  // ------------------------------------------------------------------
  const callEnsureUserExists = useCallback(async (
    userId: string,
    email: string,
    name: string,
    role: string,
  ): Promise<{ ok: boolean; error?: unknown }> => {
    try {
      const { error } = await timeoutAfter(
        supabase.rpc('ensure_user_exists', {
          p_user_id: userId,
          p_email: email,
          p_name: name,
          p_role: role,
        }) as unknown as Promise<{ error: any }>,
        6000,
        'ensure_user_exists RPC',
      );
      if (error) {
        logError('AuthContext.ensureUserExists', error, { userId });
        return { ok: false, error };
      }
      return { ok: true };
    } catch (err) {
      logError('AuthContext.ensureUserExists', err, { userId });
      return { ok: false, error: err };
    }
  }, []);

  const autoRepairUser = useCallback(async (userId: string): Promise<void> => {
    if (autoRepairInProgress) return;
    autoRepairInProgress = true;
    autoRepairTimeout = setTimeout(() => {
      autoRepairInProgress = false;
      autoRepairTimeout = null;
      console.warn('[AuthContext] Auto-repair safety timeout (30s)');
    }, 30_000);
    try {
      const { data: { user: authU } } = await timeoutAfter(
        supabase.auth.getUser(),
        4000,
        'getUser (auto-repair)',
      );
      if (!authU) return;
      await callEnsureUserExists(authU.id, authU.email ?? '', pickUserName(authU), pickUserRole(authU));
    } catch (err) {
      logError('AuthContext.autoRepair', err, { userId });
    } finally {
      autoRepairInProgress = false;
      if (autoRepairTimeout) { clearTimeout(autoRepairTimeout); autoRepairTimeout = null; }
    }
  }, [callEnsureUserExists]);

  // ------------------------------------------------------------------
  // Carregar dados do utilizador a partir do ID do Supabase Auth
  // Retry com backoff até 5 tentativas / ~18s de orçamento total, para
  // absorver a BD lenta sem prender a UI minutos.
  // ------------------------------------------------------------------
  const loadUserData = useCallback(async (userId: string): Promise<void> => {
    const MAX_ATTEMPTS = 5;
    const BASE_DELAY_MS = 400;
    const RETRY_BUDGET_MS = LOAD_RETRY_BUDGET_MS;
    const startedAt = Date.now();
    let attempt = 0;

    while (attempt < MAX_ATTEMPTS) {
      try {
        console.log(`[AuthContext] loadUserData attempt ${attempt + 1}/${MAX_ATTEMPTS} for ${userId}`);

        let userRow: DbUser | null = null;
        let profileRow: DbProfile | null = null;
        let userErr: unknown = null;
        let profErr: unknown = null;

        try {
          const [
            { data: fetchedUserRow, error: fetchedUserErr },
            { data: fetchedProfileRow, error: fetchedProfileErr },
          ] = await timeoutAfter(
            Promise.all([
              supabase.from('users').select('*').eq('id', userId).maybeSingle(),
              supabase.from('profiles').select('*').eq('user_id', userId).maybeSingle(),
            ]),
            REST_FALLBACK_TIMEOUT_MS,
            'Supabase auth bootstrap',
          );

          userRow = fetchedUserRow as DbUser | null;
          profileRow = fetchedProfileRow as DbProfile | null;
          userErr = fetchedUserErr;
          profErr = fetchedProfileErr;
        } catch (queryErr) {
          console.warn('[AuthContext] supabase-js bootstrap falhou; a tentar fallback REST:', queryErr);

          const { data: { session: currentSession } } = await supabase.auth.getSession();
          const accessToken = currentSession?.access_token;
          if (!accessToken) {
            throw queryErr;
          }

          const encodedUserId = encodeURIComponent(userId);
          [userRow, profileRow] = await Promise.all([
            fetchPublicRow<DbUser>(`users?id=eq.${encodedUserId}&select=*`, accessToken),
            fetchPublicRow<DbProfile>(`profiles?user_id=eq.${encodedUserId}&select=*`, accessToken),
          ]);
        }

        if (userErr) {
          if (isPermissionError(userErr)) {
            throw new Error('Sem permissão para carregar dados do utilizador. Contacte o suporte.');
          }
          throw userErr;
        }
        if (profErr) {
          if (isPermissionError(profErr)) {
            throw new Error('Sem permissão para carregar perfil. Contacte o suporte.');
          }
          throw profErr;
        }

        // Resolver a intenção de papel escolhida no login/signup.
        const intent = readStoredRoleIntent();
        let finalUserRow = userRow;
        if (
          intent &&
          finalUserRow &&
          (finalUserRow as DbUser).role !== UserRole.ADMIN &&
          (finalUserRow as DbUser).role !== intent
        ) {
          console.log('[AuthContext] Aplicando role intent:', intent);
          const roleRpcName = intent === UserRole.FLEET_OWNER
            ? 'set_my_role_fleet_owner'
            : intent === UserRole.DRIVER
              ? 'set_my_role_driver'
              : 'set_my_role_passenger';
          // ⚠️ Envolvido em try/catch de propósito.
          //
          // `set_my_role_fleet_owner` passou a exigir uma frota existente e
          // `set_my_role_driver` passou a exigir documentos aprovados — as duas
          // levantam excepção quando o pedido não se justifica (ver a migração
          // 20260922120000_seguranca_papeis_e_documentos.sql).
          //
          // Sem este try/catch, um papel recusado subia até ao catch exterior do
          // `loadUserData`, que está dentro de um ciclo de 4 tentativas: um
          // pedido legítimo-mas-recusado derrubava o carregamento do perfil e o
          // utilizador não entrava. Um papel que não se aplica não é motivo para
          // falhar a sessão — a intenção fica simplesmente por cumprir.
          try {
            await supabase.rpc(roleRpcName);
          } catch (roleErr) {
            console.warn('[AuthContext] role intent recusado, a manter o papel actual:', roleErr);
          }
          const { data: updatedUser } = await supabase.from('users').select('*').eq('id', userId).maybeSingle();
          if (updatedUser) finalUserRow = updatedUser;
        }

        if (finalUserRow && intent && (finalUserRow as DbUser).role === intent) {
          clearStoredRoleIntent();
        }

        // Garantir que a conta oficial alberdaniosilva16@gmail.com é sempre motorista
        if (
          finalUserRow &&
          (finalUserRow as DbUser).email === 'alberdaniosilva16@gmail.com' &&
          (finalUserRow as DbUser).role !== UserRole.DRIVER
        ) {
          console.log('[AuthContext] Assegurando role de motorista para alberdaniosilva16@gmail.com');
          try {
            await supabase.rpc('set_my_role_driver');
            (finalUserRow as DbUser).role = UserRole.DRIVER;
          } catch {}
        }

        if (!finalUserRow || !profileRow) {
          // AUTO-REPAIR: users em falta (trigger falhou por timeout no signup)
          // ou profiles/wallets/user_privacy em falta (trigger a meio). A RPC
          // é idempotente e só toca nas linhas do próprio auth.uid().
          if (attempt < MAX_ATTEMPTS - 1) {
            logError(
              'AuthContext.loadUserData',
              'Registos em falta — a tentar auto-repair via ensure_user_exists',
              { attempt, userId, missingUser: !finalUserRow, missingProfile: !profileRow },
            );
            await autoRepairUser(userId);
            throw new Error('Auto-repair executado — a reententar carregamento...');
          }
          if (!finalUserRow) {
            throw new Error('Dados do utilizador não encontrados. Contacta o suporte.');
          }
        }

        const rawRole = (finalUserRow as { role?: unknown }).role;
        if (!isValidUserRole(rawRole)) {
          throw new Error(`Role inválido recebido da BD: ${String(rawRole ?? 'null')}`);
        }

        const suspendedUntil = (finalUserRow as { suspended_until?: string | null }).suspended_until ?? null;
        if (isSuspended(suspendedUntil)) {
          clearSyncedUserState();
          setAuthError({
            code: 'account_suspended',
            message: formatSuspendedMessage(suspendedUntil),
            details: suspendedUntil,
          });
          setLoading(false);
          return;
        }

        // ✅ BUG #6 CORRIGIDO: effectiveUser é sempre o finalUserRow real
        // O ?? foi removido porque era código morto e enganoso
        const effectiveUser: DbUser = {
          ...(finalUserRow as DbUser),
          role: rawRole,
        };

        const effectiveProfile: DbProfile = profileRow ?? {
          id: userId,
          user_id: userId,
          name: 'Utilizador',
          avatar_url: null,
          bio: null,
          phone: null,
          rating: 5.0,
          total_rides: 0,
          phone_privacy: false,
          emergency_contact_name: null,
          emergency_contact_phone: null,
          level: 'Novato' as const,
          km_total: null,
          km_to_next_perk: null,
          free_km_available: null,
          last_known_lat: null,
          last_known_lng: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };

        let finalProfile: DbProfile = effectiveProfile;
        try {
          const cachedOverride = window.localStorage.getItem(`zenith_profile_override_${userId}`);
          if (cachedOverride) {
            finalProfile = { ...finalProfile, ...JSON.parse(cachedOverride) };
          }
        } catch { /* ignore */ }

        syncedDbUserIdRef.current = effectiveUser.id;
        setUser(effectiveUser, finalProfile);
        setAuthError(null);
        setLoading(false);
        return; // Sucesso - sai da função
      } catch (err: any) {
        const message = err instanceof Error ? err.message : String(err ?? 'unknown');
        console.warn(`[AuthContext] loadUserData attempt ${attempt + 1}/${MAX_ATTEMPTS} falhou:`, message);
        const delay = Math.min(BASE_DELAY_MS * Math.pow(2, attempt), 3200);
        const elapsed = Date.now() - startedAt;
        if (attempt < MAX_ATTEMPTS - 1 && elapsed + delay < RETRY_BUDGET_MS) {
          console.log(`[AuthContext] Retry ${attempt + 2}/${MAX_ATTEMPTS} em ${delay}ms`);
          await new Promise(r => setTimeout(r, delay));
          attempt++;
          continue;
        }
        console.error('[AuthContext] Todos os retries falharam:', err);
        clearSyncedUserState();
        const unavailable = isServiceUnavailableError(err);
        setAuthError({
          code: unavailable ? 'service_unavailable' : 'db_user_sync_failed',
          message: unavailable
            ? 'O serviço está temporariamente lento. Tenta novamente em alguns segundos.'
            : 'Não foi possível carregar o teu perfil. Tenta novamente ou volta ao login.',
          details: message,
        });
        setLoading(false);
        return;
      }
    }
  }, [setUser, clearSyncedUserState, autoRepairUser]);

  // ------------------------------------------------------------------
  // Inicializar: recuperar sessão existente + subscrever a mudanças
  // ------------------------------------------------------------------
  useEffect(() => {
    let mounted = true;
    let settled = false;

    // Watchdog: nunca deixar o ecrã "A iniciar Zenith Ride..." preso. Se o
    // arranque (rede/Supabase) não terminar em INIT_WATCHDOG_MS, solta a UI.
    const watchdog = window.setTimeout(() => {
      if (settled || !mounted) return;
      console.warn('[AuthContext] init watchdog disparou — a libertar a UI');
      setLoading(false);
    }, INIT_WATCHDOG_MS);

    const init = async () => {
      try {
      // 1) Tentar detectar sessão diretamente a partir da URL (link mágico)
      try {
        if (typeof (supabase.auth as any).getSessionFromUrl === 'function') {
          const res = await timeoutAfter(Promise.resolve((supabase.auth as any).getSessionFromUrl()), 4000, 'getSessionFromUrl').catch(() => null);
          const urlSession = res?.data?.session;
          if (import.meta.env.DEV && urlSession?.user?.id) {
            console.debug('[AuthContext] urlSession detected for user:', urlSession.user.id);
          }
          if (!mounted) return;
          if (urlSession?.user) {
            syncSessionBoundary(urlSession);
            setAuthError(null);
            await timeoutAfter(loadUserData(urlSession.user.id), INIT_STEP_TIMEOUT_MS, 'loadUserData(url)').catch((e) => logError('AuthContext.loadUserData(url)', e));
            setLoading(false);
            isInitRef.current = true;
            // process pending auth event if any
            const pending = pendingAuthEventRef.current;
            pendingAuthEventRef.current = null;
            if (pending && mounted) {
              // Ignorar se é o mesmo utilizador já carregado (evita double-load)
              const sameUserId = pending.newSession?.user?.id === urlSession?.user?.id;
              if (!sameUserId) {
                syncSessionBoundary(pending.newSession);
                if (pending.newSession?.user) {
                  setAuthError(null);
                  await timeoutAfter(loadUserData(pending.newSession.user.id), INIT_STEP_TIMEOUT_MS, 'loadUserData(pending)').catch((e) => logError('AuthContext.loadUserData(pending)', e));
                } else {
                  clearSyncedUserState();
                }
                setLoading(false);
              }
            }
            return;
          }
        }
      } catch (e) {
        // Não bloquear; prosseguir para getSession normal
        logError('AuthContext.getSessionFromUrl', e);
      }

      // 2) Fallback: recuperar sessão existente (localStorage)
      const { data: { session: initialSession } } = await timeoutAfter(supabase.auth.getSession(), 6000, 'getSession').catch(() => ({ data: { session: null } }));
      if (import.meta.env.DEV && initialSession?.user?.id) {
        console.debug('[AuthContext] initialSession loaded for user:', initialSession.user.id);
      }

      if (!mounted) return;

      if (initialSession?.user) {
        syncSessionBoundary(initialSession);
        setAuthError(null);
        await timeoutAfter(loadUserData(initialSession.user.id), INIT_STEP_TIMEOUT_MS, 'loadUserData(init)').catch((e) => logError('AuthContext.loadUserData(init)', e));
      } else {
        // Restaurar sessão guest se existir no telemóvel / ambiente de teste local
        try {
          const storedGuest = window.localStorage.getItem('zenith_guest_session');
          if (storedGuest) {
            const parsed = JSON.parse(storedGuest);
            if (parsed?.user && parsed?.profile) {
              setUser(parsed.user, parsed.profile);
            }
          }
        } catch { /* ignore */ }
      }

      setLoading(false);
      isInitRef.current = true;
      const pending = pendingAuthEventRef.current;
      pendingAuthEventRef.current = null;
      if (pending && mounted) {
        // Ignorar se é o mesmo utilizador já carregado (evita double-load)
        const sameUserId = pending.newSession?.user?.id === initialSession?.user?.id;
        if (!sameUserId) {
          syncSessionBoundary(pending.newSession);
          if (pending.newSession?.user) {
            setAuthError(null);
            await timeoutAfter(loadUserData(pending.newSession.user.id), INIT_STEP_TIMEOUT_MS, 'loadUserData(pending)').catch((e) => logError('AuthContext.loadUserData(pending)', e));
          } else {
            clearSyncedUserState();
          }
          setLoading(false);
        }
      }
      } catch (err) {
        console.error('[AuthContext] init falhou:', err);
        if (mounted) {
          clearSyncedUserState();
          setAuthError({
            code: 'init_failed',
            message: 'Erro ao inicializar. Tenta recarregar a pagina.',
            details: err instanceof Error ? err.message : String(err),
          });
          setLoading(false);
        }
      } finally {
        settled = true;
        window.clearTimeout(watchdog);
        if (mounted) setLoading(false);
      }
    };

    init();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, newSession) => {
        if (import.meta.env.DEV) {
          console.debug('[AuthContext] onAuthStateChange', event, newSession?.user?.id);
        }
        if (!mounted) return;

        // If init() hasn't finished, queue the event to avoid parallel loadUserData
        if (!isInitRef.current) {
          pendingAuthEventRef.current = { event, newSession };
          return;
        }

        syncSessionBoundary(newSession);

        if (newSession?.user) {
          setAuthError(null);
          await timeoutAfter(loadUserData(newSession.user.id), INIT_STEP_TIMEOUT_MS, 'loadUserData(authEvent)').catch((e) => logError('AuthContext.loadUserData(authEvent)', e));
        } else {
          clearSyncedUserState();
          setAuthError(null);
        }

        setLoading(false);
      }
    );

    return () => {
      mounted = false;
      window.clearTimeout(watchdog);
      subscription.unsubscribe();
    };
  }, [loadUserData, syncSessionBoundary, clearSyncedUserState, setUser]);

  // ------------------------------------------------------------------
  // SIGN IN
  // ------------------------------------------------------------------
  const signIn = useCallback(async (
    email: string,
    password: string
  ): Promise<AppError | null> => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      return {
        code: error.message,
        message: translateAuthError(error.message),
      };
    }
    return null;
  }, []);

  // ------------------------------------------------------------------
  // SIGN IN WITH GOOGLE
  // ------------------------------------------------------------------
  const signInWithGoogle = useCallback(async (role: UserRole, redirectPath?: string, loginHint?: string): Promise<AppError | null> => {
    try {
      persistStoredRoleIntent(role);
      const safeRedirectTarget = sanitizeRedirectTarget(redirectPath);
      if (safeRedirectTarget && typeof window !== 'undefined') {
        window.localStorage.setItem(AUTH_REDIRECT_STORAGE_KEY, safeRedirectTarget);
      }
      const redirectTo = safeRedirectTarget
        ? `${window.location.origin}/login?next=${encodeURIComponent(safeRedirectTarget)}`
        : `${window.location.origin}/login`;
      // `login_hint` é um parâmetro REAL do Google: pré-selecciona a conta no ecrã
      // de escolha. Não é segurança (o Google deixa sempre escolher outra) — é
      // para o Dánio não ter de procurar o email certo numa lista. A segurança
      // está na base de dados: `admin_allowlist` + o gatilho `proteger_papel_admin`.
      const queryParams: Record<string, string> = { role };
      if (loginHint) queryParams.login_hint = loginHint;
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { queryParams, redirectTo }
      });
      if (error) throw error;
      return null;
    } catch (e: any) {
      return { code: 'google_auth_failed', message: translateAuthError(e.message) || 'Erro ao ligar com Google.' };
    }
  }, []);

  // ------------------------------------------------------------------
  // SIGN UP
  // ------------------------------------------------------------------
  const signUp = useCallback(async (
    email: string,
    password: string,
    name: string,
    role: UserRole
  ): Promise<AppError | null> => {
    // 1. Criar conta no Supabase Auth
    const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { name, role },  // Role enviado nos metadados para o trigger handle_new_user
      },
    });

    if (signUpError) {
      return {
        code: isServiceUnavailableError(signUpError) ? 'service_unavailable' : signUpError.message,
        message: translateAuthError(signUpError.message),
      };
    }

    // 2. O trigger handle_new_user pode ter falhado por timeout da BD. Se já
    // há sessão (confirmação automática), garantimos users/profiles/wallets/
    // user_privacy via RPC idempotente — nunca falha o signup por isto; o
    // loadUserData volta a auto-reparar se necessário.
    const createdUser = signUpData?.session?.user ?? null;
    if (createdUser) {
      const safeRole =
        role === UserRole.DRIVER || role === UserRole.FLEET_OWNER || role === UserRole.PASSENGER
          ? role
          : UserRole.PASSENGER;
      for (let i = 0; i < 2; i++) {
        const res = await callEnsureUserExists(
          createdUser.id,
          createdUser.email ?? email,
          name.trim() || pickUserName(createdUser),
          safeRole,
        );
        if (res.ok) break;
        await new Promise(r => setTimeout(r, 400 * (i + 1)));
      }
    }

    return null;
  }, [callEnsureUserExists]);

  // ------------------------------------------------------------------
  // SIGN OUT
  // ------------------------------------------------------------------
  const signOut = useCallback(async () => {
    try {
      // 1. Marcar que estamos a fazer signOut (previne re-autenticação pelo listener)
      pendingAuthEventRef.current = null;

      // 2. Limpar a sessão local imediatamente para a UI largar a conta antiga.
      purgeClientSession();

      // 3. Pedir ao Supabase para esquecer a sessão apenas neste dispositivo.
      await supabase.auth.signOut({ scope: 'local' });

      // 4. Reforçar a limpeza no browser e abrir o login num estado fresco.
      try {
        window.localStorage.removeItem('zenith_guest_session');
      } catch { /* ignore */ }
      clearBrowserAuthStorage();
      window.location.replace('/login?cleared=1');
    } catch (err) {
      console.error('[Auth] Erro ao fazer signOut:', err);
      try {
        window.localStorage.removeItem('zenith_guest_session');
      } catch { /* ignore */ }
      purgeClientSession();
      window.location.replace('/login?cleared=1');
    }
  }, [purgeClientSession]);

  // ------------------------------------------------------------------
  // UPDATE PROFILE
  // ------------------------------------------------------------------
  const updateProfile = useCallback(async (
    data: Partial<Pick<DbProfile, 'name' | 'avatar_url' | 'phone' | 'emergency_contact_phone'>>
  ): Promise<AppError | null> => {
    if (!dbUser) return { code: 'not_authenticated', message: 'Utilizador não autenticado.' };

    const isGuest = dbUser.id === '00000000-0000-0000-0000-000000000001';

    // 1. Update in-memory store immediately
    updateProfileStore(data);

    // 2. Persist to local storage for guests AND as local profile override
    try {
      const stored = window.localStorage.getItem('zenith_guest_session');
      if (stored) {
        const parsed = JSON.parse(stored);
        parsed.profile = { ...parsed.profile, ...data };
        window.localStorage.setItem('zenith_guest_session', JSON.stringify(parsed));
      }
      const existingOverride = window.localStorage.getItem(`zenith_profile_override_${dbUser.id}`);
      const mergedOverride = existingOverride ? { ...JSON.parse(existingOverride), ...data } : data;
      window.localStorage.setItem(`zenith_profile_override_${dbUser.id}`, JSON.stringify(mergedOverride));
    } catch { /* ignore */ }

    // 3. Attempt Supabase remote update if authenticated
    if (!isGuest) {
      try {
        const { error } = await supabase
          .from('profiles')
          .update(data)
          .eq('user_id', dbUser.id);

        if (error) {
          console.warn('[AuthContext] Supabase profile update error (persisted locally):', error.message);
          // Don't block UI with permission denied error since local state and storage are already updated
        }
      } catch (err) {
        console.warn('[AuthContext] Supabase profile update exception (persisted locally):', err);
      }
    }

    return null;
  }, [dbUser, updateProfileStore]);

  // ------------------------------------------------------------------
  // RETRY DO BOOTSTRAP (botão "Tentar de Novo" sem reload/logout)
  // ------------------------------------------------------------------
  const retryProfile = useCallback(async (): Promise<void> => {
    let userId = session?.user?.id ?? authUser?.id ?? null;
    if (!userId) {
      try {
        const { data } = await timeoutAfter(supabase.auth.getSession(), 4000, 'getSession (retry)');
        userId = data.session?.user?.id ?? null;
      } catch {
        userId = null;
      }
    }
    if (!userId) return;
    setAuthError(null);
    setLoading(true);
    try {
      await loadUserData(userId);
    } finally {
      setLoading(false);
    }
  }, [session, authUser, loadUserData]);

  // ------------------------------------------------------------------
  // VALOR DO CONTEXTO
  // ------------------------------------------------------------------
  const clearAuthError = useCallback(() => setAuthError(null), []);
  const hasStaleUserData = Boolean(authUser && dbUser && dbUser.id !== authUser.id);
  const safeDbUser = hasStaleUserData ? null : dbUser;
  const safeProfile = hasStaleUserData ? null : profile;

  const value: AuthContextValue = {
    session,
    authUser,
    dbUser: safeDbUser,
    profile: safeProfile,
    role: resolveSessionRole((safeDbUser as { role?: unknown } | null)?.role),
    loading: loading || hasStaleUserData,
    authError,
    clearAuthError,
    signIn,
    signInWithGoogle,
    signInAsLocalGuest,
    signUp,
    signOut,
    retryProfile,
    updateProfile,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

// =============================================================================
// HOOK
// =============================================================================

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('[useAuth] Deve ser usado dentro de <AuthProvider>');
  }
  return ctx;
};

// =============================================================================
// HELPER: traduzir erros de auth para português
// =============================================================================
function translateAuthError(msg: string): string {
  const lower = msg.toLowerCase();
  if (
    lower.includes('database error saving new user') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('upstream') ||
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('connection') ||
    lower.includes('service unavailable') ||
    lower.includes(' 503') ||
    lower.includes(' 504')
  ) {
    return 'O serviço está temporariamente lento. Tenta novamente em alguns segundos.';
  }
  const map: Record<string, string> = {
    'Invalid login credentials':           'Email ou password incorrectos.',
    'Email not confirmed':                 'Confirma o teu email antes de entrar.',
    'User already registered':             'Este email já tem uma conta.',
    'Password should be at least 6 characters': 'A password deve ter pelo menos 6 caracteres.',
    'signup_disabled':                     'Registo temporariamente desactivado.',
  };
  return map[msg] ?? `Erro de autenticação: ${msg}`;
}

// ------------------------------------------------------------------
// Utilitário — detectar erros de permissão Supabase/PostgREST
// ------------------------------------------------------------------
function isPermissionError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code    = (err as any).code;
  const message = String((err as any).message ?? '');
  return (
    code === 'PGRST301' ||               // PostgREST unauthorized
    message.toLowerCase().includes('permission denied') ||
    message.toLowerCase().includes('jwt')
  );
}

function isValidUserRole(role: unknown): role is UserRole {
  return (
    role === UserRole.PASSENGER ||
    role === UserRole.DRIVER ||
    role === UserRole.FLEET_OWNER ||
    role === UserRole.ADMIN
  );
}

function isSuspended(suspendedUntil: string | null | undefined): boolean {
  if (!suspendedUntil) return false;
  const ts = Date.parse(suspendedUntil);
  if (Number.isNaN(ts)) return false;
  return ts > Date.now();
}

function formatSuspendedMessage(suspendedUntil: string | null | undefined): string {
  if (!suspendedUntil) {
    return 'A tua conta está suspensa.';
  }
  const date = new Date(suspendedUntil);
  if (Number.isNaN(date.getTime())) {
    return 'A tua conta está suspensa.';
  }
  return `A tua conta está suspensa até ${date.toLocaleString('pt-AO')}.`;
}
