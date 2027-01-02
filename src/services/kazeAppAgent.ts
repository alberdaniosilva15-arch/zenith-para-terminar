// =============================================================================
// ZENITH RIDE — kazeAppAgent.ts
// Agente Operacional do Kaze para o App do Utilizador
// Suporta:
//   1. Function Calling via Gemini (request_ride, schedule_ride, create_contract, etc.)
//   2. Fallback local inteligente com NLP e limpeza de linguagem natural luandense
//   3. Validação geográfica estrita de Luanda (previne rotas absurdas de Benguela ou IP)
//   4. Proposta de Ações com confirmação de segurança (cartão interativo no chat)
// =============================================================================

import { mapService, LUANDA_STATIC_LOCATIONS } from './mapService';
import { cotarPreco, fraseDoPreco } from './fareQuote';
import { supabase, edgeFunctionUrl, SUPABASE_PUBLISHABLE_KEY } from '../lib/supabase';
import { getLocalKazeResponse } from './geminiService';
import { normalizeAngolanSpeech } from '../lib/angolaSpeechNormalizer';
import type { LatLng } from '../types';

export type KazeActionType =
  | 'REQUEST_RIDE'
  | 'SCHEDULE_RIDE'
  | 'CREATE_CONTRACT'
  | 'CHECK_BALANCE'
  | 'NAVIGATE_APP'
  | 'CANCEL_RIDE'
  | 'CALL_NUMBER';

export interface KazeProposedRide {
  origin: string;
  originCoords: LatLng;
  destination: string;
  destCoords: LatLng;
  /**
   * Preço em Kwanzas, ou `null` quando o motor de tarifação não respondeu.
   * `null` é deliberado: antes havia aqui um fallback inventado
   * (`500 + distância × 250`) e o Kaze chegava a dizer esse número em voz alta
   * ao passageiro. Um preço inventado é pior do que nenhum.
   */
  priceKz: number | null;
  distanceKm: number;
  durationMin: number;
  vehicleType: 'standard' | 'moto' | 'comfort' | 'xl';
}

export interface KazeProposedSchedule {
  origin: string;
  originCoords: LatLng;
  destination: string;
  destCoords: LatLng;
  date: string;        // YYYY-MM-DD
  time: string;        // HH:MM
  scheduledAt: string; // ISO String
  vehicleType: 'standard' | 'moto' | 'comfort' | 'xl';
}

export interface KazeProposedContract {
  contractType: 'school' | 'family' | 'corporate';
  title: string;
  address: string;
  origin: string;
  originAddress: string;
  originCoords: LatLng;
  destinationAddress: string;
  destLat: number;
  destLng: number;
  timeStart: string;
  timeEnd: string;
  contactName?: string;
  contactPhone?: string;
  startDate?: string;
}

export interface KazeProposedAction {
  id: string;
  type: KazeActionType;
  title: string;
  summary: string;
  data: any;
  status: 'pending' | 'confirmed' | 'cancelled' | 'executed';
}

export interface KazeAgentResult {
  text: string;
  action?: KazeProposedAction;
  speakText?: string;
  isConfirmationQuery?: boolean;
}

import { getResolvedKazeGroqKey, getResolvedKazeOpenRouterKey } from '../lib/kazeKey';

export const FRONTEND_GROQ_KEY = getResolvedKazeGroqKey();

/**
 * Rota HTTP alternativa para modelos Gemini 3.x (via OpenRouter).
 * Fica vazia se a chave não estiver configurada — nesse caso a rota é saltada
 * silenciosamente e a cadeia segue para o elo seguinte.
 */
export const FRONTEND_OPENROUTER_KEY = getResolvedKazeOpenRouterKey();

// Chave do Gemini no frontend: DELIBERADAMENTE VAZIA.
//
// A chave anterior foi marcada pela Google como "leaked" e revogada — porque
// uma variável com prefixo GEMINI_/VITE_ é INLINADA no bundle pelo Vite
// (ver envPrefix em vite.config.ts), ficando visível a qualquer visitante.
//
// O caminho Google directo vive agora no servidor: Edge Function `gemini-proxy`,
// que lê o secret GEMINI_API_KEY. Com esta constante vazia, o bloco
// `if (FRONTEND_GEMINI_KEY)` abaixo é saltado e a cadeia segue para a rota
// OpenRouter/Gemini 3.x, que está a funcionar.
//
// ⚠️ NÃO repor uma chave aqui. Para Gemini no cliente, usa o Edge Function.
const FRONTEND_GEMINI_KEY = '';

// Centro de Luanda (Mutamba / Baixa)
const LUANDA_CENTER: LatLng = { lat: -8.8390, lng: 13.2343 };

/**
 * Validação rigorosa: A Zenith Ride opera na Província de Luanda.
 * Se o GPS ou IP do utilizador reportar fora de Luanda (ex: Benguela, Huambo, etc.),
 * restringimos para Luanda Centro para evitar rotas de 400km e 100.000 Kz.
 */
export function isWithinLuanda(coords: LatLng): boolean {
  return coords.lat >= -9.5 && coords.lat <= -8.3 && coords.lng >= 12.9 && coords.lng <= 13.9;
}

/**
 * Sanitizador de linguagem natural para destinos e origens.
 * Remove vícios de fala como "pede para mim uma corrida para", "mais próximo de mim", etc.
 */
export function cleanDestinationQuery(raw: string): string {
  let q = normalizeAngolanSpeech(String(raw || '')).trim();

  // 1. Remover comandos e saudações comuns
  q = q.replace(/^(?:olá|ola|ei|oi|por favor|kaze|podes|faz favor|mano|cota|kota)\s+/i, '');
  q = q.replace(/^(?:pede|pedir|chama|chamar|quero|preciso de|marca|marcar|levar|leva[- ]me|ir|vai|vamos|bazar|vamos bazar para|quero bazar para)\s+/i, '');
  q = q.replace(/^(?:para mim|pra mim|pro mim)\s+/i, '');

  // 2. Remover o tipo de transporte
  q = q.replace(/^(?:uma corrida|corrida|um táxi|táxi|um taxi|taxi|um carro|carro|uma viagem|viagem|uma moto|moto|um mambo|o mambo)\s+/i, '');

  // 3. Remover preposições e artigos iniciais
  q = q.replace(/^(?:para|pra|pro|ao|à|a|no|na|nos|nas|em|ate|até)\s+/i, '');
  q = q.replace(/^(?:o|a|os|as|um|uma)\s+/i, '');

  // 4. Remover sufixos de proximidade e conversacionais
  q = q.replace(/\s+(?:mais pr[oó]ximo(?: de mim)?|mais perto(?: de mim)?|por perto|aqui perto)$/i, '');
  q = q.replace(/\s+(?:de mim|onde estou|por favor)$/i, '');

  if (/^(?:minha\s+localiza[cç][aã]o(?:\s+act?ual)?|onde\s+estou|aqui|daqui)$/i.test(q)) {
    return 'Minha localização actual';
  }

  // 5. Preservar quarteirões e sub-zonas específicas (NÃO colapsar para o centro se o utilizador especificou)
  const hasSpecificSubzone = /quarteir[aã]o|bloco|zona\s+[a-z0-9]|fase\s+[0-9]|setor|mercado|rotunda|hospital|rua|avenida|estalagem|capalanga|kikolo|sequele|patriota|kk\s*5000/i.test(q);
  if (hasSpecificSubzone) {
    return q.trim();
  }

  // 6. Normalização de marcos famosos gerais quando não há sub-zona detalhada
  if (/bela[s]?\s*shopping/i.test(q)) return 'Belas Shopping';
  if (/x[y|i]ami\s*kilamba/i.test(q)) return 'Kilamba — Xyami Shopping Kilamba';
  if (/x[y|i]ami/i.test(q)) return 'Xyami Shopping';
  if (/aeroporto|4\s*de\s*fevereiro/i.test(q)) return 'Aeroporto 4 de Fevereiro';
  if (/ilha\s*do\s*cabo|ilha\s*de\s*luanda|\bilha\b/i.test(q) && !/maianga|talatona/i.test(q)) return 'Ilha do Cabo';
  if (/^mutamba$/i.test(q)) return 'Mutamba — Baixa de Luanda';
  if (/^kinaxixi$/i.test(q)) return 'Kinaxixi';
  if (/^talatona$/i.test(q)) return 'Talatona — Centro Administrativo';
  if (/^kilamba$/i.test(q)) return 'Kilamba — Centro & Rotunda Principal';
  if (/^golf\s*2$|^golfe\s*2$/i.test(q)) return 'Golf 2 — Centro';
  if (/^golf\s*1$|^golfe\s*1$/i.test(q)) return 'Golf 1 — Centro';
  if (/^nova\s*vida$/i.test(q)) return 'Nova Vida — Fase 1';
  if (/^viana$/i.test(q)) return 'Viana — Vila de Viana / Centro';
  if (/^cacuaco$/i.test(q)) return 'Cacuaco — Centro / Vila de Cacuaco';
  if (/^morro\s*bento$/i.test(q)) return 'Morro Bento — Morro Bento 1';
  if (/^benfica$/i.test(q)) return 'Benfica — Centro';
  if (/^camama$/i.test(q)) return 'Camama — Centro / Rotunda da Camama';
  if (/^alvalade$/i.test(q)) return 'Alvalade — Centro';
  if (/^maianga$/i.test(q)) return 'Maianga — Centro';
  if (/^cazenga$/i.test(q)) return 'Cazenga — Centro / Marco Histórico 4 de Fevereiro';
  if (/^samba$/i.test(q)) return 'Samba — Centro / Nó da Samba';

  return q.trim();
}

// ── Prompt e ferramentas vivem em kazePrompt.ts ─────────────────────────────
// Fonte única para texto, voz, explore e admin. Re-exportado aqui para manter
// os imports existentes (ex.: kazeLiveClient).
import {
  KAZE_APP_TOOLS,
  KAZE_AGENT_SYSTEM_PROMPT,
  buildKazePrompt,
  buildKazeContext,
  toolsForRole,
  type KazeRole,
  type KazeRuntime,
  type KazeRideInfo,
} from './kazePrompt';
export { KAZE_APP_TOOLS, KAZE_AGENT_SYSTEM_PROMPT, buildKazePrompt, buildKazeContext, toolsForRole };
export type { KazeRole, KazeRuntime, KazeRideInfo };

/**
 * Contexto real que se anexa ao fim do prompt do Kaze.
 *
 * ⚠️ PORQUE É QUE ISTO EXISTE COMO FUNÇÃO E NÃO COMO CÓDIGO INLINE:
 * O KAZE_AGENT_SYSTEM_PROMPT promete ao modelo, em texto, que recebe sempre um
 * bloco `[ESTÁS A FALAR COM: …]` e um bloco `[LOCALIZAÇÃO ACTUAL DO PASSAGEIRO:
 * …]` e, quando existe, um bloco `[O passageiro tem uma corrida activa neste
 * momento.]`. Essa promessa estava a ser cumprida de forma desigual: o caminho
 * de voz (kazeLiveClient) enviava dois dos três, mas os dois caminhos de texto
 * (Gemini e OpenAI-compatible) só enviavam a localização — o `hasActiveRide` era
 * aceite no contexto e nunca usado.
 *
 * Um prompt que promete dados que não chegam é pior do que um prompt sem
 * promessa nenhuma: o modelo ou inventa a informação em falta, ou responde a
 * pedir algo que já lá devia estar. Com uma única função, os blocos passam a ser
 * impossíveis de esquecer num dos caminhos.
 *
 * O bloco do nome entrou por último e pelo mesmo motivo: o `KazeMascot` já
 * recebia `userName` e já cumprimentava a pessoa pelo nome, mas a conversa a
 * partir daí corria sem ele — o Kaze falava sem saber com quem, e um modelo sem
 * o nome no contexto tem tendência a inventá-lo.
 */
export interface ContextoDeVoz {
  userName?: string | null;
  userLocation?: LatLng | null;
  userAddress?: string | null;
  /**
   * Bairro/zona, quando conhecido (ex.: "Kilamba", "Viana", "Talatona").
   *
   * Separado do `userAddress` de propósito. São coisas diferentes e servem
   * para coisas diferentes: o endereço completo é bom para geocodificar e para
   * o motor de preços; o bairro é o que um humano de Luanda diz. O modelo
   * responde "estás no Kilamba" — que soa a gente — em vez de recitar uma
   * morada comprida ou largar duas coordenadas.
   */
  userDistrict?: string | null;
  hasActiveRide?: boolean;
  /** Caminho actual da app (ex.: '/', '/wallet', '/rides'). */
  currentScreen?: string;
  /** Detalhes reais da corrida activa, quando existem. */
  ride?: KazeRideInfo | null;
  /** Últimas viagens do utilizador (para o histórico e get_ride_history). */
  recentRides?: Array<{ id?: string; status?: string; origin?: string | null; destination?: string | null; priceKz?: number | null; createdAt?: string | null }>;
}

/**
 * Contexto completo do agente: o que a voz usa, mais o que só o texto usa.
 *
 * Existe para que os três caminhos (voz, Gemini, OpenAI-compatible) partilhem
 * UM tipo. Antes, cada método declarava o seu objecto inline — e foi assim que
 * o `hasActiveRide` ficou aceite-mas-nunca-usado num deles. Um campo a mais
 * numa assinatura e a menos noutra não dá erro nenhum: dá um prompt a prometer
 * dados que não chegam. Com um tipo único, acrescentar um campo obriga a
 * olhar para todos os sítios.
 */
export interface ContextoDoAgente extends ContextoDeVoz {
  userId?: string;
  userRole?: string;
  /** Conta admin real (email allowlist) — o KazeMascot recebe papel "passageiro". */
  isAdmin?: boolean;
  pendingAction?: KazeProposedAction | null;
}

export function blocoDeContexto(context: ContextoDeVoz): string {
  // O nome vem primeiro, e é o bloco que faltava. O Kaze cumprimentava o
  // utilizador pelo nome no arranque (`KazeMascot`), mas a partir daí falava
  // sem saber com quem — e a "quem estou a falar?" respondia com uma
  // generalidade. Pior: sem o nome no contexto, o modelo tem tendência a
  // inventá-lo, e inventar o nome de uma pessoa real é o erro que já nos
  // custou uma sessão inteira (o "Jão Silva").
  const quem = context.userName
    ? `\n[ESTÁS A FALAR COM: ${context.userName}]`
    : '\n[QUEM ESTÁ A FALAR: utilizador da Zenith Ride (nome não especificado no perfil).]';

  // O bairro entra PRIMEIRO, e como linha própria. Sem ele, quem tem GPS mas
  // não tem morada recebia duas coordenadas em bruto — e o modelo, sem nada
  // humano a que se agarrar, inventava um sítio de Luanda à sorte. Com o
  // bairro na linha, o endereço comprido passa a ser o detalhe e não o todo.
  const bairro = context.userDistrict
    ? `\n[BAIRRO/ZONA DO UTILIZADOR: ${context.userDistrict}]`
    : '';

  // Tripla ordem de confiança: bairro > endereço completo > coordenadas.
  // São todos a mesma localização, mas com utilidade diferente para o modelo.
  const localizacao = bairro
    ? context.userAddress
      ? `${bairro}\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: "${context.userAddress}", Luanda, Angola]`
      : bairro
    : context.userAddress
      ? `\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: "${context.userAddress}", Luanda, Angola]`
      : context.userLocation
        ? `\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: GPS (${context.userLocation.lat.toFixed(4)}, ${context.userLocation.lng.toFixed(4)}), Luanda, Angola]`
        : '\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: Luanda, Angola (coordenadas GPS a sincronizar com o mapa).]';

  const corrida = context.hasActiveRide
    ? '\n[O utilizador tem uma corrida activa neste momento.]'
    : '';

  return `${quem}${localizacao}${corrida}`;
}

/**
 * Constrói o KazeRuntime a partir do contexto do agente — o mesmo para texto,
 * voz e explore. Inclui papel, ecrã, hora de Luanda, corrida real e acção
 * pendente (os campos que antes se perdiam pelo caminho).
 */
export function runtimeFromContext(
  context: ContextoDoAgente,
  surface: KazeRuntime['surface'] = 'chat',
): KazeRuntime {
  const role = (['passenger', 'driver', 'fleet_owner', 'admin'] as const).includes(
    context.userRole as KazeRole,
  )
    ? (context.userRole as KazeRole)
    : 'passenger';

  return {
    surface,
    role,
    userId: context.userId,
    userName: context.userName ?? null,
    district: context.userDistrict ?? null,
    address: context.userAddress ?? null,
    coords: context.userLocation ?? null,
    screen: context.currentScreen ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
    hasActiveRide: !!context.hasActiveRide || !!context.ride,
    ride: context.ride ?? null,
    recentRides: context.recentRides ?? null,
    pendingAction: context.pendingAction
      ? { type: context.pendingAction.type, title: context.pendingAction.title, summary: context.pendingAction.summary }
      : null,
    nowIso: new Date().toISOString(),
  };
}

/**
 * Orçamento de tempo para resolver uma ferramenta pedida pela VOZ.
 *
 * Porque existe: a Live API só aceita *function calling* síncrono — o modelo
 * fica bloqueado à espera do `sendToolResponse`. O caminho `request_ride`
 * geocodifica o destino e a origem, e essas chamadas ao Mapbox **não tinham
 * limite nenhum**: com a rede pendurada, o `sendToolResponse` nunca saía, o
 * turno morria e o Kaze ficava em silêncio absoluto.
 *
 * Medido contra o código real (`.tmp-kaze-ferramenta-voz.mjs`, rede pendurada):
 *   - destino conhecido → ~2,2 s de silêncio
 *   - destino desconhecido → **nunca respondia**
 *
 * 2,5 s deixa passar os casos que hoje já funcionam (2,2 s) e transforma o
 * silêncio infinito numa resposta honesta. Não altera preços nem rotas.
 */
const PRAZO_FERRAMENTA_VOZ_MS = 9_000;

export class KazeAppAgent {
  /**
   * Processa a mensagem do utilizador e determina se há acção para executar no app
   */
  /** Agente via Edge Function (chaves de IA ficam no servidor). */
  private async _callServerAgent(message: string, context: ContextoDoAgente): Promise<KazeAgentResult | null> {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) return null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14000);
      let res: Response;
      try {
        res = await fetch(edgeFunctionUrl('gemini-proxy'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_PUBLISHABLE_KEY,
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({
            action: 'kaze_agent',
            message,
            kazeContext: {
              userName: context.userName ?? undefined,
              userRole: context.userRole,
              userLocation: context.userLocation ?? undefined,
              userAddress: context.userAddress ?? undefined,
              userDistrict: context.userDistrict ?? undefined,
              hasActiveRide: !!context.hasActiveRide,
              ride: context.ride ?? null,
              recentRides: context.recentRides ?? null,
              currentScreen: context.currentScreen ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
              pendingAction: context.pendingAction ?? null,
            },
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) return null;
      const data = await res.json() as { result?: { thought?: string; text?: string; action?: { name?: string; args?: Record<string, unknown> } | null } | null };
      const result = data?.result;
      if (!result || !result.text) return null;
      if (result.action?.name) {
        const resolved = await this._resolveToolAction(result.action.name, result.action.args ?? {}, result.text, context, message);
        if (resolved) return resolved;
      }
      return { text: result.text, speakText: result.text };
    } catch (err) {
      console.warn('[KazeAppAgent] server agent falhou:', err);
      return null;
    }
  }

  async processUserMessage(
    message: string,
    context: ContextoDoAgente
  ): Promise<KazeAgentResult> {
    const trimmed = message.trim();

    // ── 1. Verificar se é uma resposta de confirmação de acção pendente ──────
    if (context.pendingAction && context.pendingAction.status === 'pending') {
      const isAffirmative = /^(?:sim|confirma|confirmar|pode|pode pedir|pode ser|pedir|bora|avan[cç]a|avan[cç]ar|ok|positivo|agendar|ativar|vai|vamos|claro|manda|faz isso|com certeza|por favor)\b/i.test(trimmed);
      const isNegative = /^(?:n[aã]o|cancela|cancelar|esquece|deixa|agora n[aã]o|para|parar)\b/i.test(trimmed);

      if (isAffirmative) {
        return {
          text: `Perfeito! A confirmar ${context.pendingAction.title.toLowerCase()} agora mesmo... 🚀`,
          action: { ...context.pendingAction, status: 'confirmed' },
          speakText: 'Confirmado! A processar o teu pedido.',
        };
      }

      if (isNegative) {
        return {
          text: `Sem problemas, mano! Cancelei a acção. Se precisares de outra coisa, é só dizer. 👍`,
          action: { ...context.pendingAction, status: 'cancelled' },
          speakText: 'Cancelado. Qualquer coisa avisa.',
        };
      }
    }

    // ── 1b. Admin: "liga para +244..." resolvido deterministicamente ─────────
    // O modelo de texto às vezes responde "não consigo fazer chamadas" em vez
    // de emitir a tool. Para o admin, um comando explícito de chamada com
    // número resolve-se aqui, sem depender do modelo.
    if (context.isAdmin) {
      const m = trimmed.match(/\b(liga|ligar|telefona|telefonar|chama|chamar)\b/i);
      const p = trimmed.match(/(\+?\d[\d\s\-().]{7,}\d)/);
      if (m && p) {
        const phone = (p[1] ?? '').replace(/[().]/g, '').replace(/\s+/g, ' ').trim();
        const msgMatch = trimmed.match(/(?:diz(?:er)?(?:\s+que)?|mensagem|fala(?:r)?(?:\s+que)?)\s+(.+)$/i);
        const message = msgMatch?.[1]?.trim() ?? '';
        const resolved = await this._resolveToolAction(
          'call_phone_number',
          { phone_number: phone, message, purpose: 'kaze_admin' },
          '',
          context,
          trimmed,
        );
        if (resolved) return resolved;
      }
    }

    // ── 2. Tentar via Groq AI Ultra-rápido (Qwen 3.8 / Compound) ──────────────
    try {
      const groqResult = await this._callGroqWithTools(trimmed, context);
      if (groqResult) return groqResult;
    } catch (err) {
      console.warn('[KazeAppAgent] Groq tool call falhou:', err);
    }

    // ── 3. Gemini 3.x via OpenRouter (rota HTTP independente) ────────────────
    //  Independente da chave directa do Google: se uma rota cair, esta segura.
    if (FRONTEND_OPENROUTER_KEY) {
      try {
        const orResult = await this._callOpenRouterGeminiWithTools(trimmed, context);
        if (orResult) return orResult;
      } catch (err) {
        console.warn('[KazeAppAgent] OpenRouter/Gemini 3.x falhou:', err);
      }
    }

    // ── 4. Tentar via Gemini Function Calling (IA Nativa de reserva) ───────────
    if (FRONTEND_GEMINI_KEY) {
      try {
        const aiResult = await this._callGeminiWithTools(trimmed, context);
        if (aiResult) return aiResult;
      } catch (err) {
        console.warn('[KazeAppAgent] Gemini tool call falhou, usando analisador local:', err);
      }
    }

    // ── 4b. Agente no servidor (Edge Function, chaves de IA nunca no browser) ──
    try {
      const serverResult = await this._callServerAgent(trimmed, context);
      if (serverResult) return serverResult;
    } catch (err) {
      console.warn('[KazeAppAgent] Agente servidor falhou, usando analisador local:', err);
    }

    // ── 5. Fallback Local Inteligente (Regex & NLP local sem rede) ───────────
    return await this._processLocalIntent(trimmed, context);
  }

  /**
   * Resolve uma tool call vinda de uma sessão **Live (voz)** reutilizando
   * exactamente a mesma lógica de `_resolveToolAction` que o Groq/Gemini usam.
   *
   * Puramente aditivo — não altera nenhum fluxo existente. Existe para que a
   * voz bidirecional do Kaze possa despoletar acções reais (pedir corrida,
   * agendar, abrir contrato) sem duplicar a camada de resolução de intenções
   * nem manter duas fontes de verdade sobre o que cada ferramenta faz.
   */
  async resolveToolCall(
    toolName: string,
    args: Record<string, unknown>,
    context: ContextoDoAgente,
    fallbackText = '',
    rawUserMessage = '',
  ): Promise<KazeAgentResult> {
    const resolvido = await this._comPrazo(
      this._resolveToolAction(toolName, args, fallbackText, context, rawUserMessage),
      PRAZO_FERRAMENTA_VOZ_MS,
    );

    if (resolvido) return resolvido;

    // O prazo estourou. O modelo TEM de receber alguma coisa — é a única forma
    // de o Live continuar a conversa em vez de ficar à espera para sempre.
    return {
      text: 'Não consegui confirmar os detalhes agora. Podes repetir o destino, mano?',
      speakText: 'Não consegui confirmar isso agora. Podes dizer outra vez?',
    };
  }

  /**
   * Corre `tarefa` com um tecto de tempo. Devolve `null` se o prazo estourar.
   *
   * Usa `Promise.race` e não `AbortController` porque as chamadas que podem
   * pendurar-se estão em `mapService`, que ainda não aceita um sinal em todas
   * as rotas. O pedido pendurado fica pendurado — mas o Kaze responde na
   * mesma, que é o que o utilizador ouve. Fica aqui o único ponto a mudar
   * quando o `mapService` passar a cancelar a sério.
   */
  private async _comPrazo<T>(
    tarefa: Promise<T>,
    ms: number,
  ): Promise<T | null> {
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const prazo = new Promise<null>((res) => {
      temporizador = setTimeout(() => res(null), ms);
    });

    try {
      return await Promise.race([tarefa, prazo]);
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
  }

  /**
   * Chamada a qualquer endpoint compatível com OpenAI (Groq, OpenRouter, …) em
   * modo JSON, resolvendo acções pelo mesmo `_resolveToolAction`.
   *
   * Existe para que todas as rotas HTTP de texto do Kaze partilhem uma única
   * implementação — o prompt, o parsing e o tratamento de erros não são
   * duplicados. Comportamento idêntico ao anterior, apenas parametrizado.
   */
  private async _callOpenAiCompatibleWithTools(
    endpoint: string,
    apiKey: string,
    models: string[],
    message: string,
    context: ContextoDoAgente,
    timeoutMs = 4500,
  ): Promise<KazeAgentResult | null> {
    if (!apiKey) return null;

    const runtime = runtimeFromContext(context, 'chat');
    const systemPrompt = `${buildKazePrompt(runtime)}

Responde SEMPRE e OBRIGATORIAMENTE em formato JSON válido com esta estrutura exacta:
{
  "thought": "pensamento curto sobre o pedido",
  "text": "resposta amigável e acolhedora do Kaze em português de Luanda",
  "action": null ou {
    "name": "request_ride" | "schedule_ride" | "create_contract" | "check_balance" | "get_current_ride" | "navigate_app" | "cancel_current_ride" | "call_phone_number",
    "args": {
      "destination": "destino em Luanda (se pedido de corrida ou agendamento)",
      "origin": "origem se especificada, ou vazio",
      "vehicle_type": "standard" | "moto" | "comfort" | "xl",
      "date": "YYYY-MM-DD se schedule_ride",
      "time": "HH:MM se schedule_ride",
      "screen": "home" | "social" | "wallet" | "rides" | "contrato" | "precos" | "profile"
    }
  }
}`;

    for (const model of models) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

        const res = await fetch(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: message },
            ],
            temperature: 0.6,
            max_tokens: 450,
          }),
        });
        clearTimeout(timeoutId);

        if (!res.ok) {
          console.warn(`[KazeAppAgent] ${model} status ${res.status}`);
          continue;
        }

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (!content) continue;

        let parsed: any;
        try {
          parsed = JSON.parse(content);
        } catch {
          const jsonMatch = content.match(/\{[\s\S]*\}/);
          if (jsonMatch) parsed = JSON.parse(jsonMatch[0]);
        }

        if (parsed) {
          if (parsed.action && parsed.action.name) {
            return await this._resolveToolAction(
              parsed.action.name,
              parsed.action.args || {},
              parsed.text || 'A preparar o teu pedido...',
              context,
              message
            );
          }

          if (parsed.text && parsed.text.trim()) {
            return {
              text: parsed.text.trim(),
              speakText: parsed.text.trim(),
            };
          }
        }
      } catch (err) {
        console.warn(`[KazeAppAgent] Erro ao chamar ${model}:`, err);
      }
    }

    return null;
  }

  /**
   * Chamada primária de alta performance via Groq (Qwen 3.8 27B / Compound)
   * Suporta extração de intenções, chamadas de acções e conversa rica em português de Luanda
   */
  private async _callGroqWithTools(
    message: string,
    context: ContextoDoAgente
  ): Promise<KazeAgentResult | null> {
    // ⚠️ Os modelos têm de ser os que a chave REALMENTE tem acesso. A lista
    // anterior (`llama-3.3-70b-versatile`, `llama-3.1-8b-instant`,
    // `mixtral-8x7b-32768`) dava HTTP 404 `model_not_found` — o Groq
    // descontinuou-os. Como esta é a rota primária do chat, o resultado era o
    // Kaze parecer offline. Conferido contra `GET /openai/v1/models` com a
    // chave do projecto (26/09): `qwen/qwen3.8-27b` responde limpo.
    //
    // ⚠️ `openai/gpt-oss-*` também existe, mas NÃO serve para o Kaze: gastam o
    // orçamento em `reasoning` e devolvem `content` vazio com `max_tokens`
    // baixo — um chat que responde em branco. Não os repor aqui.
    return this._callOpenAiCompatibleWithTools(
      'https://api.groq.com/openai/v1/chat/completions',
      FRONTEND_GROQ_KEY,
      ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b'],
      message,
      context,
    );
  }

  /**
   * Rota alternativa com **Gemini 3.x** servido por HTTP via OpenRouter.
   *
   * Porque existe: o Live API (voz) precisa da chave directa do Google, mas os
   * modelos Gemini 3.x de *texto* também estão disponíveis via OpenRouter. Isto
   * dá uma segunda rota independente — se uma chave cair, a outra mantém o Kaze
   * a conversar. Timeout mais generoso porque o pedido atravessa mais hops.
   */
  private async _callOpenRouterGeminiWithTools(
    message: string,
    context: ContextoDoAgente
  ): Promise<KazeAgentResult | null> {
    return this._callOpenAiCompatibleWithTools(
      'https://openrouter.ai/api/v1/chat/completions',
      FRONTEND_OPENROUTER_KEY,
      ['google/gemini-3.1-flash-lite', 'google/gemini-3.5-flash-lite', 'google/gemini-2.5-flash'],
      message,
      context,
      7000,
    );
  }

  /**
   * Chamada de reserva à API do Gemini com declarações de ferramentas (tools)
   */
  private async _callGeminiWithTools(
    message: string,
    context: ContextoDoAgente
  ): Promise<KazeAgentResult | null> {
    const runtime = runtimeFromContext(context, 'chat');
    const systemInstruction = buildKazePrompt(runtime);

    // Gemini 3.1 primeiro — é o modelo que queremos para a demo.
    // Os restantes ficam como degradação progressiva se a cota apertar.
    const modelsToTry = [
      'gemini-3.1-flash-lite',
      'gemini-flash-lite-latest',
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash',
    ];

    for (const model of modelsToTry) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${FRONTEND_GEMINI_KEY}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              system_instruction: { parts: [{ text: systemInstruction }] },
              contents: [{ role: 'user', parts: [{ text: message }] }],
              tools: toolsForRole(runtime.role),
              generationConfig: {
                temperature: 0.65,
                maxOutputTokens: 500,
              },
            }),
          }
        );

        if (!res.ok) {
          console.warn(`[KazeAppAgent] Modelo ${model} falhou com status ${res.status}, tentando alternativa...`);
          continue;
        }

        const data = await res.json();
        const candidate = data?.candidates?.[0];
        const parts = candidate?.content?.parts || [];

        // Procurar se houve chamada de função
        const toolCall = parts.find((p: any) => p.functionCall);
        const textPart = parts.find((p: any) => p.text)?.text || '';

        if (import.meta.env.DEV) {
          console.debug(`[KazeAppAgent] ${model} response:`, {
            message,
            hasTool: !!toolCall,
            toolName: toolCall?.functionCall?.name,
            toolArgs: toolCall?.functionCall?.args,
            textPart: textPart?.slice(0, 120),
          });
        }

        if (toolCall) {
          const { name, args } = toolCall.functionCall;
          return await this._resolveToolAction(name, args || {}, textPart, context, message);
        }

        if (textPart && textPart.trim()) {
          return {
            text: textPart.trim(),
            speakText: textPart.trim(),
          };
        }
      } catch (err) {
        console.warn(`[KazeAppAgent] Erro ao chamar modelo ${model}:`, err);
      }
    }

    return null;
  }

  /**
   * Resolve a ferramenta solicitada, geocodifica pontos e cria o cartão de acção
   */
  private async _resolveToolAction(
    toolName: string,
    args: any,
    fallbackText: string,
    context: ContextoDoAgente,
    rawUserMessage?: string
  ): Promise<KazeAgentResult> {
    switch (toolName) {
      case 'request_ride': {
        const rawDest = args.destination;
        if (!rawDest) return { text: 'Para onde gostarias de ir em Luanda, mano?' };

        // 1. Limpar o destino de frases conversacionais
        let destStr = cleanDestinationQuery(rawDest);

        // 2. Origem: detectar se o utilizador quer a localização actual
        const rawMessageMentionsCurrent = rawUserMessage && /minha localiza|onde estou|aqui|minha posi|daqui|localiza[cç][aã]o actual|localiza[cç][aã]o atual/i.test(rawUserMessage);
        const argMentionsCurrent = !args.origin || /aqui|onde estou|minha localiza|minha posi|daqui|localiza[cç][aã]o actual|localiza[cç][aã]o atual/i.test(args.origin);
        const isCurrentLocationOrigin = rawMessageMentionsCurrent || argMentionsCurrent;

        let originStr = isCurrentLocationOrigin
          ? (context.userAddress || 'Minha localização actual')
          : cleanDestinationQuery(args.origin);

        let originCoords: LatLng | null = isCurrentLocationOrigin ? (context.userLocation || null) : null;

        if (!isCurrentLocationOrigin && originStr) {
          originCoords = await mapService.geocodeAddress(originStr);
        }

        // Se a origem é a localização actual e ainda não há coordenadas:
        // tentar geocodificar a morada conhecida e depois pedir GPS com tempo
        // razoável para o utilizador autorizar. NUNCA inventar "Mutamba".
        if (!originCoords && isCurrentLocationOrigin && originStr && originStr !== 'Minha localização actual') {
          try {
            originCoords = await Promise.race([
              mapService.geocodeAddress(originStr),
              new Promise<null>((res) => setTimeout(() => res(null), 2500)),
            ]);
          } catch { /* tenta GPS abaixo */ }
        }
        if (!originCoords) {
          try {
            const gpsPromise = mapService.getCurrentPosition();
            const timeoutPromise = new Promise<null>(res => setTimeout(() => res(null), 6000));
            const gps = await Promise.race([gpsPromise, timeoutPromise]);
            if (gps && isWithinLuanda(gps)) {
              originCoords = gps;
              const geoAddress = await mapService.reverseGeocode(originCoords);
              if (geoAddress && geoAddress.trim()) originStr = geoAddress;
            }
          } catch { /* GPS negado/indisponível */ }
        }

        // Sem localização real → pedir ao utilizador em vez de crear acção falsa
        if (!originCoords || !isWithinLuanda(originCoords)) {
          return {
            text: 'Não consegui obter a tua localização actual (o GPS está desligado ou sem permissão). Autoriza a localização na app ou diz-me o ponto de partida — por exemplo: "pede um táxi da Mutamba para o Belas Shopping".',
            speakText: 'Não consegui obter a tua localização. Autoriza o GPS ou diz-me o ponto de partida.',
          };
        }

        // Se originStr ainda for genérico ("Minha localização actual") e temos coordenadas válidas,
        // resolver o nome real do bairro/rua com reverse geocoding
        if ((originStr === 'Minha localização actual' || originStr.toLowerCase().includes('localiza')) && originCoords) {
          try {
            const resolvedName = await mapService.reverseGeocode(originCoords);
            if (resolvedName && resolvedName.trim()) {
              originStr = resolvedName;
            }
          } catch { /* manter fallback */ }
        }

        // 3. Destino: Geocodificar com mapa e base local de Luanda
        let destCoords: LatLng | null = await mapService.geocodeAddress(destStr);
        if (!destCoords) {
          const search = await mapService.searchPlaces(destStr, originCoords);
          if (search.length > 0 && search[0]?.coords) {
            destCoords = search[0].coords;
            destStr = search[0].name;
          } else {
            const staticMatch = LUANDA_STATIC_LOCATIONS.find(loc =>
              loc.name.toLowerCase().includes(destStr.toLowerCase())
            );
            if (staticMatch) {
              destCoords = staticMatch.coords;
              destStr = staticMatch.name;
            } else {
              // Buscar de forma mais abrangente com Mapbox
              const broadSearch = await mapService.searchPlaces(`${destStr}, Luanda`);
              if (broadSearch.length > 0 && broadSearch[0]?.coords) {
                destCoords = broadSearch[0].coords;
                destStr = broadSearch[0].name;
              } else {
                // Manter o destino que o utilizador pediu (não forçar Belas!)
                destCoords = LUANDA_CENTER;
              }
            }
          }
        }

        // 4. Rota via Mapbox Directions com fallback rápido (máximo 2s)
        let route: { distanceKm: number; durationMin: number };
        try {
          const routePromise = mapService.getRouteDistance(originCoords, destCoords);
          const routeTimeout = new Promise<any>(res => setTimeout(() => res(null), 2000));
          const r = await Promise.race([routePromise, routeTimeout]);
          if (r) {
            route = r;
          } else {
            const d = mapService.calculateDistance(originCoords, destCoords);
            route = { distanceKm: Math.max(1, Math.round(d * 10) / 10), durationMin: Math.max(5, Math.ceil((d / 25) * 60)) };
          }
        } catch {
          const d = mapService.calculateDistance(originCoords, destCoords);
          route = { distanceKm: Math.max(1, Math.round(d * 10) / 10), durationMin: Math.max(5, Math.ceil((d / 25) * 60)) };
        }

        // ── Preço: SEMPRE pelo motor real, nunca por uma fórmula local ──────
        // Antes isto era `zp?.price_kz ?? Math.max(500, Math.round(500 +
        // route.distanceKm * 250))` — uma fórmula de tarifa escrita em
        // TypeScript, que é exactamente o que este projecto proíbe, e que o
        // Kaze dizia em voz alta. Agora passa tudo por `cotarPreco`, que
        // respeita a prioridade zona-fixa → motor e devolve `null` em vez de
        // inventar.
        const cotacao = await cotarPreco({
          origemNome: originStr,
          destinoNome: destStr,
          origemCoords: originCoords,
          destinoCoords: destCoords,
          distanciaKm: route.distanceKm,
          duracaoMin: route.durationMin,
          tipoVeiculo: (args.vehicle_type as KazeProposedRide['vehicleType']) || 'standard',
          prazoZonaMs: 1200,
        });

        const priceKz = cotacao.precoKz;
        const vehicleType = (args.vehicle_type as any) || 'standard';

        if (import.meta.env.DEV) {
          console.debug('[KazeAppAgent] request_ride resolved:', {
            originStr, originCoords,
            destStr, destCoords,
            route: { distanceKm: route.distanceKm, durationMin: route.durationMin },
            preco: { valor: priceKz, fonte: cotacao.fonte, motivo: cotacao.motivo },
            vehicleType,
          });
        }

        const proposed: KazeProposedRide = {
          origin: originStr,
          originCoords,
          destination: destStr,
          destCoords,
          priceKz,
          distanceKm: route.distanceKm,
          durationMin: route.durationMin,
          vehicleType,
        };

        const detalheRota = `🚗 Rota: ${originStr} → ${destStr} (~${route.distanceKm.toFixed(1)} km)`;
        const summaryText =
          priceKz != null
            ? `${detalheRota} · ~${priceKz.toLocaleString('pt-AO')} Kz`
            : detalheRota;

        const frase = fraseDoPreco(cotacao, destStr);

        return {
          text: `Encontrei o melhor trajecto de **${originStr}** para **${destStr}**!\n\n${summaryText}\n\n${frase}\n\nQueres que eu peça a corrida agora?`,
          speakText: `Encontrei o trajecto para ${destStr}. ${frase} Queres que confirme?`,
          isConfirmationQuery: true,
          action: {
            id: crypto.randomUUID(),
            type: 'REQUEST_RIDE',
            title: 'Pedir Corrida',
            summary: summaryText,
            data: proposed,
            status: 'pending',
          },
        };
      }

      case 'schedule_ride': {
        const destStr = cleanDestinationQuery(args.destination);
        const timeStr = args.time || '08:00';
        let dateStr = args.date || '';

        const now = new Date();
        if (!dateStr || /hoje/i.test(dateStr)) {
          dateStr = now.toISOString().split('T')[0] ?? '';
        } else if (/amanh[aã]/i.test(dateStr)) {
          const tmrw = new Date();
          tmrw.setDate(tmrw.getDate() + 1);
          dateStr = tmrw.toISOString().split('T')[0] ?? '';
        }

        let originCoords = context.userLocation || LUANDA_CENTER;
        if (!isWithinLuanda(originCoords)) originCoords = LUANDA_CENTER;
        const originStr = args.origin ? cleanDestinationQuery(args.origin) : 'Minha localização actual';

        let destCoords = await mapService.geocodeAddress(destStr);
        if (!destCoords) destCoords = { lat: -8.9280, lng: 13.1950 };

        const scheduledAt = new Date(`${dateStr}T${timeStr}:00+01:00`).toISOString();

        const proposedSchedule: KazeProposedSchedule = {
          origin: originStr,
          originCoords,
          destination: destStr,
          destCoords,
          date: dateStr,
          time: timeStr,
          scheduledAt,
          vehicleType: (args.vehicle_type as any) || 'standard',
        };

        const summaryText = `📅 Agendamento: ${dateStr} às ${timeStr} (${originStr} → ${destStr})`;

        return {
          text: `Preparei o teu agendamento para **${dateStr} às ${timeStr}** com destino a **${destStr}**.\n\nQueres confirmar o agendamento?`,
          speakText: `Preparei o teu agendamento para ${dateStr} às ${timeStr}. Posso confirmar?`,
          isConfirmationQuery: true,
          action: {
            id: crypto.randomUUID(),
            type: 'SCHEDULE_RIDE',
            title: 'Agendar Corrida',
            summary: summaryText,
            data: proposedSchedule,
            status: 'pending',
          },
        };
      }

      case 'create_contract': {
        const rawDest = args.destination_address || args.dest_address || '';
        if (!rawDest) return { text: 'Para onde é o contrato? Diz-me a escola, empresa ou destino.' };
        let destStr = cleanDestinationQuery(rawDest);
        const titleStr = args.title || `Contrato ${args.contract_type || 'Escolar'}`;
        const timeStart = args.time_start || '07:30';
        const timeEnd = args.time_end || '13:00';
        const originStr = (args.origin_address || args.origin)
          ? cleanDestinationQuery(args.origin_address || args.origin)
          : (context.userAddress || 'Minha localização actual');
        let originCoords = context.userLocation || null;
        if (!originCoords && originStr && originStr !== 'Minha localização actual') {
          originCoords = await Promise.race([
            mapService.geocodeAddress(originStr),
            new Promise<null>((res) => setTimeout(() => res(null), 1500)),
          ]);
        }
        if (!originCoords) originCoords = LUANDA_CENTER;
        let destCoords = await Promise.race([
          mapService.geocodeAddress(destStr),
          new Promise<null>((res) => setTimeout(() => res(null), 2000)),
        ]);
        if (!destCoords) {
          const search = await mapService.searchPlaces(destStr, originCoords).catch(() => []);
          destCoords = search[0]?.coords ?? { lat: -8.9280, lng: 13.1950 };
          if (search[0]?.name) destStr = search[0].name;
        }

        const proposedContract: KazeProposedContract = {
          contractType: (args.contract_type as KazeProposedContract['contractType']) || 'school',
          title: titleStr,
          address: destStr,
          origin: originStr,
          originAddress: originStr,
          originCoords,
          destinationAddress: destStr,
          destLat: destCoords.lat,
          destLng: destCoords.lng,
          timeStart,
          timeEnd,
          contactName: typeof args.contact_name === 'string' ? args.contact_name : undefined,
          contactPhone: typeof args.contact_phone === 'string' ? args.contact_phone : undefined,
          startDate: new Date().toISOString().split('T')[0],
        };

        const summaryText = `Contrato: ${titleStr} (${timeStart} - ${timeEnd}) · ${originStr} → ${destStr}`;

        return {
          text: `Preparei a proposta do teu **${titleStr}** para **${destStr}** (${timeStart} - ${timeEnd}), com recolha em ${originStr}.\n\nQueres que active o contrato agora?`,
          speakText: `Preparei o teu contrato para ${destStr}. Posso confirmar?`,
          isConfirmationQuery: true,
          action: {
            id: crypto.randomUUID(),
            type: 'CREATE_CONTRACT',
            title: 'Criar Contrato',
            summary: summaryText,
            data: proposedContract,
            status: 'pending',
          },
        };
      }

      case 'check_balance': {
        if (!context.userId) {
          return { text: 'Faz login para consultares o teu saldo na carteira.' };
        }
        const { data: wallet } = await supabase
          .from('wallets')
          .select('balance, currency')
          .eq('user_id', context.userId)
          .maybeSingle();

        const balance = wallet?.balance ?? 0;
        const cur = wallet?.currency ?? 'Kz';
        const text = `💰 O teu saldo actual na carteira Zenith é de **${balance.toLocaleString('pt-AO')} ${cur}**.`;

        return {
          text: `${text}\n\nDesejas aceder à tua carteira para recarregar ou ver transacções?`,
          speakText: `O teu saldo actual é de ${balance} Kwanzas.`,
          action: {
            id: crypto.randomUUID(),
            type: 'NAVIGATE_APP',
            title: 'Abrir Carteira',
            summary: 'Ver Carteira e Recargas',
            data: { screen: 'wallet', balanceKz: balance },
            status: 'pending',
          },
        };
      }

      case 'get_ride_history': {
        const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 10);
        let linhas = context.recentRides;
        if ((!linhas || linhas.length === 0) && context.userId) {
          try {
            const { data } = await supabase
              .from('rides')
              .select('id,status,origin_address,dest_address,price_kz,created_at')
              .eq('passenger_id', context.userId)
              .order('created_at', { ascending: false })
              .limit(limit);
            linhas = (data ?? []).map((r: any) => ({
              id: r.id, status: r.status, origin: r.origin_address, destination: r.dest_address,
              priceKz: r.price_kz, createdAt: r.created_at,
            }));
          } catch { linhas = []; }
        }
        const rows = (linhas ?? []).slice(0, limit);
        if (rows.length === 0) {
          return { text: 'Ainda não encontrei viagens no teu histórico, mano.', speakText: 'Ainda não tens viagens no histórico.' };
        }
        const txt = rows.map((r) => {
          const data = r.createdAt ? new Date(r.createdAt).toLocaleDateString('pt-AO') : '';
          const preco = r.priceKz != null ? ` — ${Number(r.priceKz).toLocaleString('pt-AO')} Kz` : '';
          return `${data}: ${r.origin ?? '—'} → ${r.destination ?? '—'} (${r.status ?? '—'})${preco}`;
        }).join('\n');
        const last = rows[0];
        return {
          text: `As tuas últimas viagens:\n\n${txt}`,
          speakText: `A tua última viagem foi de ${last?.origin ?? 'origem'} para ${last?.destination ?? 'destino'}.`,
        };
      }

      case 'get_current_ride': {
        const ride = context.ride;
        if (!context.hasActiveRide && !ride) {
          return {
            text: 'Não tens nenhuma corrida activa neste momento, mano. Queres pedir uma?',
            speakText: 'Não tens nenhuma corrida activa neste momento.',
          };
        }
        const partes: string[] = [];
        if (ride?.status) partes.push(`estado: ${ride.status}`);
        if (ride?.origin) partes.push(`origem: ${ride.origin}`);
        if (ride?.destination) partes.push(`destino: ${ride.destination}`);
        if (ride?.priceKz != null) partes.push(`preço: ${ride.priceKz.toLocaleString('pt-AO')} Kz`);
        if (ride?.driverName) partes.push(`motorista: ${ride.driverName}`);
        if (ride?.etaMin != null) partes.push(`chegada ≈ ${ride.etaMin} min`);
        const texto = partes.length
          ? `Corrida activa — ${partes.join(' · ')}.`
          : 'Tens uma corrida activa neste momento.';
        return { text: texto, speakText: texto };
      }

      case 'navigate_app': {
        const screen = args.screen || 'home';
        const labels: Record<string, string> = {
          wallet: 'a tua Carteira',
          rides: 'o teu Histórico de Corridas',
          contrato: 'os teus Contratos',
          precos: 'a Tabela de Tarifas por Zona',
          profile: 'o teu Perfil',
          social: 'o Feed Social',
          home: 'o Ecrã Principal',
        };
        const label = labels[screen] || screen;

        return {
          text: `A abrir ${label}... 📲`,
          speakText: `A abrir ${label}.`,
          action: {
            id: crypto.randomUUID(),
            type: 'NAVIGATE_APP',
            title: `Navegar para ${screen}`,
            summary: `Abrir ${label}`,
            data: { screen },
            status: 'confirmed',
          },
        };
      }

      case 'cancel_current_ride': {
        if (!context.hasActiveRide) {
          return { text: 'Não tens nenhuma corrida activa no momento para cancelar, mano.' };
        }
        return {
          text: `⚠️ Queres mesmo cancelar a tua corrida activa?`,
          speakText: 'Tens a certeza de que queres cancelar a corrida?',
          isConfirmationQuery: true,
          action: {
            id: crypto.randomUUID(),
            type: 'CANCEL_RIDE',
            title: 'Cancelar Corrida Activa',
            summary: 'Cancelar corrida em curso',
            data: { reason: args.reason || 'Cancelado pelo passageiro via Kaze' },
            status: 'pending',
          },
        };
      }

      case 'call_phone_number': {
        // A permissão é validada NO SERVIDOR (twilio-voice: allowlist
        // alberdaniosilva15@gmail.com + role admin). O KazeMascot recebe o
        // papel "passageiro" para contas admin, por isso não se corta aqui —
        // caso contrário o próprio admin era bloqueado no cliente.
        const rawPhone = String(args.phone_number ?? args.phone ?? '').trim();
        const digits = rawPhone.replace(/\D/g, '');
        if (digits.length < 9) {
          return {
            text: 'Qual é o número completo? Manda no formato +244 9xx xxx xxx.',
            speakText: 'Qual é o número completo?',
          };
        }
        const normalized = rawPhone.startsWith('+')
          ? `+${digits}`
          : digits.startsWith('244')
            ? `+${digits}`
            : `+244${digits}`;
        const message = typeof args.message === 'string' ? args.message.trim().slice(0, 500) : '';
        const summary = `Chamada Twilio para ${normalized}${message ? ` · "${message.slice(0, 60)}"` : ''}`;
        return {
          text: `📞 Vou ligar para **${normalized}**.${message ? `\nMensagem: "${message}"` : ''}\n\nConfirmas a chamada?`,
          speakText: `Vou ligar para ${normalized}. Confirmas?`,
          isConfirmationQuery: true,
          action: {
            id: crypto.randomUUID(),
            type: 'CALL_NUMBER',
            title: 'Ligar por telefone',
            summary,
            data: { phoneNumber: normalized, message, purpose: 'kaze_admin' },
            status: 'pending',
          },
        };
      }

      default:
        return { text: fallbackText || 'Comando processado pelo Kaze.' };
    }
  }

  /**
   * Analisador local por Expressões Regulares caso a IA esteja offline
   */
  private async _processLocalIntent(
    message: string,
    context: ContextoDoAgente
  ): Promise<KazeAgentResult> {
    const text = message.toLowerCase();

    // 1. Pedir Corrida
    if (/(?:pede|pedir|chama|chamar|quero|preciso de|levar|leva[- ]me|ir |vai |corrida|t[aá]xi|carro|moto)\b/i.test(text) && !/agenda|amanh|saldo|contrato/i.test(text)) {
      let origin: string | undefined;
      let dest: string | undefined;

      // Estratégia A: "de/da/do/desde X para/ao/até/pra Y"
      const routeMatch = text.match(/(?:de|da|do|desde)\s+([^,]+?)\s+(?:para|até|ao|à|pro|pra)\s+(.+)/i);
      if (routeMatch) {
        const rawOrig = (routeMatch[1] ?? '').trim();
        if (/minha localiza|onde estou|aqui|minha posi|daqui/i.test(rawOrig)) {
          origin = undefined; // Usar GPS real
        } else {
          origin = cleanDestinationQuery(rawOrig);
        }
        dest = cleanDestinationQuery(routeMatch[2] ?? '');
      }

      // Estratégia B: "para/ao/até/pro/no X"
      if (!dest || dest.length < 2) {
        const destMatch = text.match(/(?:para|pra|pro|ao|à|até|no|na)\s+(?:o\s+|a\s+)?(.+)/i);
        if (destMatch) {
          dest = cleanDestinationQuery(destMatch[1] ?? '');
        }
      }

      // Estratégia C: limpar texto completo (último recurso)
      if (!dest || dest.length < 2) {
        dest = cleanDestinationQuery(text);
      }

      // Se o utilizador disse "da minha localização", "onde estou", etc., garantir que origin é undefined
      if (/minha localiza|onde estou|aqui|minha posi|daqui/i.test(text)) {
        origin = undefined;
      }

      // Se ainda não temos destino válido, PERGUNTAR ao utilizador em vez de enviar lixo
      if (!dest || dest.length < 2 || /^(corrida|táxi|taxi|carro|viagem|moto)$/i.test(dest)) {
        return {
          text: 'Para onde gostarias de ir em Luanda, mano? Diz-me o destino! 🗺️',
          speakText: 'Para onde queres ir?',
        };
      }

      if (import.meta.env.DEV) {
        console.debug('[KazeAppAgent] _processLocalIntent request_ride:', { origin, dest, rawMessage: message });
      }

      return await this._resolveToolAction('request_ride', { destination: dest, origin }, '', context, message);
    }

    // 2. Agendar Corrida
    if (/agenda|agendar/i.test(text)) {
      const timeMatch = text.match(/(\d{1,2}(?::\d{2})|\d{1,2}h|\d{1,2}\s+horas?)/i);
      const time = timeMatch ? timeMatch[0].replace('h', ':00').replace(' horas', ':00').padStart(5, '0') : '08:00';

      // Extrair destino do agendamento
      const destMatch = text.match(/(?:para|pra|pro|ao|à|até|no|na)\s+(?:o\s+|a\s+)?(.+?)(?:\s+(?:às|as|para|amanha|hoje|$))/i);
      const dest = destMatch ? cleanDestinationQuery(destMatch[1] ?? '') : cleanDestinationQuery(text);
      const isTomorrow = /amanh[aã]/i.test(text);

      return await this._resolveToolAction('schedule_ride', {
        destination: dest || 'Aeroporto 4 de Fevereiro',
        time,
        date: isTomorrow ? 'amanhã' : 'hoje',
      }, '', context);
    }

    // 3. Contrato
    if (/contrato/i.test(text)) {
      const dest = cleanDestinationQuery(text) || 'Luanda';
      return await this._resolveToolAction('create_contract', {
        contract_type: /escola/i.test(text) ? 'school' : /empresa|trabalho/i.test(text) ? 'corporate' : 'family',
        title: 'Novo Contrato de Transporte',
        destination_address: dest,
        time_start: '07:30',
        time_end: '13:00',
      }, '', context);
    }

    // 4. Saldo / Carteira
    if (/saldo|carteira|dinheiro|quanto tenho/i.test(text)) {
      return await this._resolveToolAction('check_balance', {}, '', context);
    }

    // 5. Histórico de Corridas
    if (/hist[oó]rico|corridas anteriores|viagens passadas/i.test(text)) {
      return await this._resolveToolAction('navigate_app', { screen: 'rides' }, '', context);
    }

    // 6. Cancelar corrida
    if (/cancela.*corrida|cancelar viagem/i.test(text)) {
      return await this._resolveToolAction('cancel_current_ride', {}, '', context);
    }

    // 6b. Admin: ligar para um número ("liga para +244...")
    if (/\b(liga|ligar|telefona|telefonar|chama|chamar)\b/i.test(text) && /\+?\d[\d\s-]{7,}/.test(text)) {
      const phoneMatch = text.match(/(\+?\d[\d\s-]{7,}\d)/);
      const phone = phoneMatch?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
      const msgMatch = text.match(/(?:diz(?:er)?|mensagem|fala(?:r)?)\s+(?:que\s+)?(.+)$/i);
      return await this._resolveToolAction('call_phone_number', {
        phone_number: phone,
        message: msgMatch?.[1]?.trim() ?? '',
      }, '', context, message);
    }

    // 7. Conversa natural e inteligente offline / local (sem respostas robóticas repetitivas)
    const localReply = getLocalKazeResponse(text);
    return {
      text: localReply,
      speakText: localReply,
    };
  }
}

export const kazeAppAgent = new KazeAppAgent();
