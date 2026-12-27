/**
 * Verifica se a URL actual contém tokens de recuperação de password ou confirmação de email
 * do Supabase, permitindo redireccionar o utilizador para o fluxo de reset.
 */
/**
 * Sanitiza um caminho de redirecionamento para prevenir open-redirect attacks.
 * Apenas aceita paths relativos que não apontem para caminhos perigosos.
 */
export function sanitizeRedirectTarget(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  if (!candidate.startsWith('/')) return null;
  if (candidate.startsWith('//')) return null;
  if (candidate.startsWith('/login')) return null;
  // Nunca guardar/redireccionar para URLs de erro OAuth/pkce (ex.: `/?error=...`)
  if (/(?:[?&](?:error|error_code|error_description|code|access_token)=)/i.test(candidate)) return null;
  if (/bad_oauth_state|invalid_grant|invalid_request/i.test(candidate)) return null;
  return candidate;
}

export function hasRecoveryType(search: string, hash: string): boolean {
  // Só é recuperação de password quando a URL traz explicitamente
  // `type=recovery`. O login Google/OAuth devolve `#access_token=...` no hash
  // (mesmo formato de um link de recuperação) — antes isso era tratado como
  // recovery e mandava o utilizador para o ecrã "Nova palavra-passe" logo
  // após o Google, impedindo-o de entrar.
  const searchParams = new URLSearchParams(search);
  if (searchParams.get('type') === 'recovery') return true;

  const normalizedHash = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!normalizedHash) return false;
  const hashParams = new URLSearchParams(normalizedHash);
  return hashParams.get('type') === 'recovery';
}
