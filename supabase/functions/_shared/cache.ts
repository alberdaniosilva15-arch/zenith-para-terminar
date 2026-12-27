// Cache partilhado das Edge Functions.
// - Camada em memória (por instância) sempre activa.
// - Camada Redis opcional via Upstash REST: define os secrets
//   UPSTASH_REDIS_REST_URL e UPSTASH_REDIS_REST_TOKEN.
//   Sem eles, o cache continua a funcionar em memória.

const mem = new Map<string, { exp: number; value: unknown }>();
const MAX_MEM_ENTRIES = 500;

const UPSTASH_URL = Deno.env.get('UPSTASH_REDIS_REST_URL') ?? '';
const UPSTASH_TOKEN = Deno.env.get('UPSTASH_REDIS_REST_TOKEN') ?? '';

function memSet(key: string, value: unknown, ttlSec: number): void {
  if (mem.size >= MAX_MEM_ENTRIES) {
    const oldest = mem.keys().next().value;
    if (oldest) mem.delete(oldest);
  }
  mem.set(key, { exp: Date.now() + ttlSec * 1000, value });
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const hit = mem.get(key);
  if (hit) {
    if (hit.exp > Date.now()) return hit.value as T;
    mem.delete(key);
  }
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return null;
  try {
    const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (typeof data?.result !== 'string') return null;
    const value = JSON.parse(data.result) as T;
    memSet(key, value, 60);
    return value;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSec: number): Promise<void> {
  memSet(key, value, ttlSec);
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return;
  try {
    await fetch(`${UPSTASH_URL}/set/${encodeURIComponent(key)}?EX=${ttlSec}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    /* Redis indisponível — memória cobre */
  }
}

export async function cached<T>(key: string, ttlSec: number, compute: () => Promise<T>): Promise<T> {
  const hit = await cacheGet<T>(key);
  if (hit !== null) return hit;
  const value = await compute();
  await cacheSet(key, value, ttlSec);
  return value;
}
