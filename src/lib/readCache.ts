// Cache de leitura no cliente (localStorage) + deduplicação de pedidos em voo.
// Serve para o arranque/ecrãs não dependerem exclusivamente da base de dados:
// mostra o último retrato guardado e revalida em segundo plano.

const PREFIX = 'zr-cache-v1:';

interface CacheEnvelope<T> {
  t: number;
  d: T;
}

export interface CacheHit<T> {
  data: T;
  fresh: boolean;
}

export function readCache<T>(key: string, ttlMs: number): CacheHit<T> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEnvelope<T>;
    if (!parsed || typeof parsed.t !== 'number') return null;
    return { data: parsed.d, fresh: Date.now() - parsed.t < ttlMs };
  } catch {
    return null;
  }
}

export function writeCache<T>(key: string, data: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify({ t: Date.now(), d: data }));
  } catch {
    /* quota cheia / modo privado — cache é best-effort */
  }
}

const inFlight = new Map<string, Promise<unknown>>();

/** Junta chamadas simultâneas com a mesma chave numa única promessa. */
export function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  const promise = fn().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}
