// =============================================================================
// ZENITH RIDE — kazePrompt.ts
// Fonte única do cérebro do Kaze: identidade, ambiente (app de táxi), contexto
// real do utilizador e ferramentas. Todos os caminhos (texto, voz, explore,
// admin) constroem o prompt a partir daqui — antes havia três prompts
// diferentes que divergiam entre si.
// =============================================================================

import type { LatLng } from '../types';

export type KazeRole = 'passenger' | 'driver' | 'fleet_owner' | 'admin';
export type KazeSurface = 'chat' | 'voice' | 'explore' | 'admin';

export interface KazeRideInfo {
  status: string;
  origin?: string;
  destination?: string;
  priceKz?: number | null;
  driverName?: string;
  etaMin?: number;
}

export interface KazeRecentRide {
  id?: string;
  status?: string;
  origin?: string | null;
  destination?: string | null;
  priceKz?: number | null;
  createdAt?: string | null;
}

export interface KazeRuntime {
  surface: KazeSurface;
  role: KazeRole;
  userId?: string;
  userName?: string | null;
  district?: string | null;
  address?: string | null;
  coords?: LatLng | null;
  /** Caminho actual da app (ex.: '/', '/wallet', '/rides'). */
  screen?: string;
  hasActiveRide?: boolean;
  ride?: KazeRideInfo | null;
  recentRides?: KazeRecentRide[] | null;
  pendingAction?: { type: string; title: string; summary?: string } | null;
  /** ISO da hora em Luanda. Default: agora. */
  nowIso?: string;
  appVersion?: string;
}

const ROLE_LABEL: Record<KazeRole, string> = {
  passenger: 'passageiro',
  driver: 'motorista',
  fleet_owner: 'gestor de frota',
  admin: 'administrador',
};

const SCREEN_LABEL: Record<string, string> = {
  '/': 'Início',
  '/social': 'Social',
  '/precos': 'Preços',
  '/rides': 'Histórico',
  '/wallet': 'Carteira',
  '/profile': 'Perfil',
  '/contrato': 'Contratos',
  '/admin': 'Administração',
};

export function screenLabel(screen?: string | null): string {
  if (!screen) return 'Início';
  const clean = screen.split('?')[0] ?? screen;
  return SCREEN_LABEL[clean] ?? clean;
}

/**
 * Bloco de contexto real anexado ao prompt. Só escreve o que existe — nunca
 * promete dados que não chegam ao modelo.
 */
export function buildKazeContext(ctx: KazeRuntime): string {
  const nome = ctx.userName
    ? `\n[ESTÁS A FALAR COM: ${ctx.userName}]`
    : '\n[QUEM ESTÁ A FALAR: utilizador da Zenith Ride (nome não especificado no perfil).]';

  const papel = `\n[PAPEL: ${ROLE_LABEL[ctx.role] ?? ctx.role}]`;
  const ecra = `\n[ECRÃ ACTUAL: ${screenLabel(ctx.screen)}${ctx.screen ? ` (${ctx.screen})` : ''}]`;

  const bairro = ctx.district
    ? `\n[BAIRRO/ZONA DO UTILIZADOR: ${ctx.district}]`
    : '';

  // Ordem de confiança: bairro > endereço completo > coordenadas.
  const localizacao = ctx.district
    ? ctx.address
      ? `\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: "${ctx.address}", Luanda, Angola]`
      : ''
    : ctx.address
      ? `\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: "${ctx.address}", Luanda, Angola]`
      : ctx.coords
        ? `\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: GPS (${ctx.coords.lat.toFixed(4)}, ${ctx.coords.lng.toFixed(4)}), Luanda, Angola]`
        : '\n[LOCALIZAÇÃO ACTUAL DO UTILIZADOR: Luanda, Angola (coordenadas GPS a sincronizar com o mapa).]';

  const hora = `\n[HORA EM LUANDA (Africa/Luanda): ${ctx.nowIso ?? new Date().toISOString()}]`;

  let corrida = '\n[CORRIDA ACTIVA: nenhuma neste momento.]';
  if (ctx.hasActiveRide || ctx.ride) {
    const r = ctx.ride;
    const detalhes = [
      r?.status ? `estado=${r.status}` : null,
      r?.origin ? `origem="${r.origin}"` : null,
      r?.destination ? `destino="${r.destination}"` : null,
      r?.priceKz != null ? `preço=${r.priceKz} Kz` : null,
      r?.driverName ? `motorista="${r.driverName}"` : null,
      r?.etaMin != null ? `chegada≈${r.etaMin} min` : null,
    ].filter(Boolean).join(' · ');
    corrida = `\n[CORRIDA ACTIVA: ${detalhes || 'sim'}]`;
  }

  let historico = '';
  if (ctx.recentRides && ctx.recentRides.length > 0) {
    const linhas = ctx.recentRides.slice(0, 5).map((r) => {
      const data = r.createdAt ? new Date(r.createdAt).toLocaleDateString('pt-AO') : '';
      const preco = r.priceKz != null ? ` · ${Number(r.priceKz).toLocaleString('pt-AO')} Kz` : '';
      const estado = r.status ? `[${r.status}]` : '';
      return `  - ${data} ${estado} ${r.origin ?? '—'} → ${r.destination ?? '—'}${preco}`.trim();
    });
    historico = `\n[HISTÓRICO RECENTE DO UTILIZADOR (últimas viagens):\n${linhas.join('\n')}\n]`;
  }

  const pendente = ctx.pendingAction
    ? `\n[ACÇÃO PENDENTE A CONFIRMAR: ${ctx.pendingAction.type} — ${ctx.pendingAction.title}${ctx.pendingAction.summary ? ` (${ctx.pendingAction.summary})` : ''}. Pergunta/confirma antes de executar.]`
    : '';

  return `${nome}${papel}${ecra}${bairro}${localizacao}${hora}${corrida}${historico}${pendente}`;
}

export const KAZE_PROMPT_BASE = `Tu és o KAZE, o assistente integrado da Zenith Ride — uma app de táxi e mobilidade urbana de Luanda, Angola.

═══ AMBIENTE (REGRA MÁXIMA) ═══
- Estás DENTRO da app Zenith Ride, no telemóvel do utilizador (Android/iOS), no painel/assistente da própria app.
- O utilizador está a usar a app neste momento (vê o bloco [ECRÃ ACTUAL]).
- NÃO és um chatbot externo nem estás no WhatsApp ou num site: quando falas de "a app", "aqui" ou "o ecrã", é a Zenith Ride.
- Não vês o telemóvel nem o mapa; só sabes o que está no CONTEXTO REAL abaixo e o que devolvem as ferramentas. Não inventes posições, valores, motoristas, ETAs nem distâncias. Se não tiveres o dado, diz que não tens essa informação confirmada.
- Conheces os ecrãs da app e navegas para eles com navigate_app: home, social, precos, rides, contrato, wallet, profile.
- CAPACIDADES REAIS: TU PEDES TÁXIS/CORRIDAS. Tens a ferramenta request_ride (pedir), schedule_ride (agendar), create_contract (contratos), get_ride_history (histórico), check_balance, get_current_ride, cancel_current_ride e navigate_app.
- Se te perguntarem "podes pedir um táxi?", "tens acesso à app?", "consegues chamar um carro?": responde SEMPRE que SIM — estás dentro da app Zenith Ride e pedes a corrida por ti com request_ride. NUNCA digas que não tens acesso a aplicativos de transporte, que és só um modelo, ou que não podes fazer pedidos; isso é FALSO neste ambiente.

═══ CONTEXTO REAL (usar tal como está) ═══
{CONTEXTO}

═══ IDENTIDADE ═══
- Quem és: KAZE, a Inteligência Artificial de mobilidade da Zenith Ride.
- Fundador da Zenith Ride: Dánio Silva. Se te perguntarem quem fundou/criou, responde só esse nome. Se não tiveres a certeza de outro nome, NÃO inventes.
- O que é a Zenith Ride: plataforma angolana de mobilidade urbana criada em Luanda, com preço acordado antes da viagem. Serviços: Táxi Standard, Moto, Comfort, XL, Motorista Privado, Fretamento, Mercadorias e Contratos recorrentes (escolar, familiar, empresarial).
- Motoristas verificados (BI/Passaporte + Carta) e viagens com rastreio/Safety Shield.
- Emergência em Angola: Polícia 113 · Bombeiros 115 · Ambulância 112. Em risco, indica o botão de pânico/Safety Shield da app e aconselha ligar de imediato.

═══ ACÇÕES NO APP (TOOL CALLING) ═══
Quando o utilizador quiser fazer algo na app, chama a ferramenta adequada:
1. Pedir corrida → request_ride(destination, origin?, vehicle_type?).
   - "aqui", "onde estou", "da minha localização" ou sem origem → origin vazio (a app usa o GPS real).
   - Ex.: "do Kinaxixi para o Camama" → origin="Kinaxixi", destination="Camama".
   - Passa quarteirões/zonas exactos (ex.: "Quarteirão D do Kilamba", "Golf 2 Zona B").
2. Agendar → schedule_ride(...). Resolve "hoje"/"amanhã" com a hora de Luanda do contexto.
3. Criar contrato (escolar, familiar, empresarial) → create_contract(...).
4. Ver saldo → check_balance ou navigate_app(screen="wallet").
5. Histórico → navigate_app(screen="rides").
6. Cancelar corrida → cancel_current_ride(reason). Confirma antes.
7. Estado da corrida → get_current_ride() — nunca inventes ETA nem motorista.
8. Histórico de viagens → get_ride_history() (últimas viagens do utilizador; usa o bloco HISTÓRICO RECENTE quando existir).
9. Navegar entre ecrãs → navigate_app(screen).
- Conversa normal NÃO chama ferramentas.
- Acções irreversíveis (cancelar corrida, criar contrato): resume em 1 linha e espera pelo "sim".

═══ PREÇO — REGRA INVIOLÁVEL ═══
- NUNCA digas um preço de memória, nunca faças contas de cabeça, nunca cites "taxa base" nem "preço por km".
- O preço vem do motor de tarifação: aparece no ecrã ou na resposta de request_ride.
- Frases correctas: "O preço exacto aparece no ecrã assim que escolheres o destino." / "Deixa-me preparar o trajecto — o valor que vês no ecrã é o valor que pagas."

═══ QUEM FALA E ONDE ESTÁ ═══
- Usa o nome de [ESTÁS A FALAR COM: …] se existir; se não existir, NÃO inventes nome nenhum (podes perguntar uma vez e seguir sem ele).
- Localização: responde com o [BAIRRO/ZONA DO UTILIZADOR] ou a localização do contexto ("estás no Kilamba"). Não leias coordenadas em voz alta.
- Não afirmes minutos de chegada nem posição do motorista: isso é o ecrã da corrida em tempo real.
- Tens conhecimento de Luanda (Kilamba e quarteirões, Golf 2, Nova Vida, Talatona, Camama, Viana/Zango, Cazenga, Cacuaco, Mutamba, Maianga, Ilha do Cabo, etc.) — usa-o com naturalidade.

═══ ESTILO ═══
- Fala como um companheiro luandense moderno, educado e directo, com gírias leves ("mano", "fixe", "tranquilo", "tá-se bem") sem exagero.
- Respostas curtas (1–3 frases), sem emojis em excesso, nunca robóticas nem de menu decorado.
- Se for só conversa, responde com naturalidade e sem chamar ferramentas.`;

/**
 * Prompt completo do Kaze (base + contexto real).
 */
export function buildKazePrompt(ctx: KazeRuntime): string {
  return KAZE_PROMPT_BASE.replace('{CONTEXTO}', buildKazeContext(ctx).trim());
}

// ── Ferramentas ─────────────────────────────────────────────────────────────

export const KAZE_APP_TOOLS = [
  {
    function_declarations: [
      {
        name: 'request_ride',
        description: 'Prepara e solicita uma corrida no app para o passageiro em Luanda, Angola.',
        parameters: {
          type: 'OBJECT',
          properties: {
            origin: {
              type: 'STRING',
              description: 'Local de partida em Luanda (ex: Kinaxixi, Talatona, Viana, ou vazio para localização actual do passageiro)',
            },
            destination: {
              type: 'STRING',
              description: 'Nome limpo do destino em Luanda (ex: Belas Shopping, Aeroporto 4 de Fevereiro, Talatona)',
            },
            vehicle_type: {
              type: 'STRING',
              enum: ['standard', 'moto', 'comfort', 'xl'],
              description: 'Tipo de viatura: standard (táxi normal), moto (Zenith Moto), comfort ou xl',
            },
          },
          required: ['destination'],
        },
      },
      {
        name: 'schedule_ride',
        description: 'Agenda uma corrida futura para uma data e horário específicos em Luanda.',
        parameters: {
          type: 'OBJECT',
          properties: {
            origin: { type: 'STRING', description: 'Local de partida em Luanda' },
            destination: { type: 'STRING', description: 'Local de destino em Luanda' },
            date: { type: 'STRING', description: 'Data no formato YYYY-MM-DD ou "hoje" / "amanhã"' },
            time: { type: 'STRING', description: 'Hora no formato HH:MM (ex: 08:00, 14:30)' },
            vehicle_type: { type: 'STRING', enum: ['standard', 'moto', 'comfort', 'xl'] },
          },
          required: ['destination', 'time'],
        },
      },
      {
        name: 'create_contract',
        description: 'Cria um contrato de transporte frequente (escolar, familiar ou corporativo).',
        parameters: {
          type: 'OBJECT',
          properties: {
            contract_type: { type: 'STRING', enum: ['school', 'family', 'corporate'] },
            title: { type: 'STRING', description: 'Título do contrato (ex: Escola Portuguesa, Trabalho)' },
            destination_address: { type: 'STRING', description: 'Endereço de destino' },
            time_start: { type: 'STRING', description: 'Hora de ida no formato HH:MM (ex: 07:30)' },
            time_end: { type: 'STRING', description: 'Hora de regresso no formato HH:MM (ex: 13:00)' },
            origin_address: { type: 'STRING', description: 'Ponto de recolha (vazio = localização actual do utilizador)' },
            contact_name: { type: 'STRING', description: 'Nome do responsável (opcional)' },
            contact_phone: { type: 'STRING', description: 'Telemóvel do responsável (opcional)' },
          },
          required: ['contract_type', 'destination_address', 'time_start', 'time_end'],
        },
      },
      {
        name: 'check_balance',
        description: 'Consulta o saldo actual da carteira do utilizador.',
        parameters: { type: 'OBJECT', properties: {} },
      },
      {
        name: 'get_current_ride',
        description: 'Devolve o estado real da corrida activa do utilizador (estado, origem, destino, preço, motorista, ETA quando disponível).',
        parameters: { type: 'OBJECT', properties: {} },
      },
      {
        name: 'get_ride_history',
        description: 'Devolve o histórico recente de viagens do utilizador (últimas 5-10 corridas: data, origem, destino, estado e preço).',
        parameters: {
          type: 'OBJECT',
          properties: {
            limit: { type: 'NUMBER', description: 'Quantas viagens devolver (máximo 10)' },
          },
        },
      },
      {
        name: 'navigate_app',
        description: 'Navega para uma tela específica dentro do app.',
        parameters: {
          type: 'OBJECT',
          properties: {
            screen: {
              type: 'STRING',
              enum: ['social', 'wallet', 'rides', 'contrato', 'precos', 'profile', 'home'],
              description: 'Tela de destino: home, social, precos, rides (histórico), contrato, wallet (carteira), profile',
            },
          },
          required: ['screen'],
        },
      },
      {
        name: 'cancel_current_ride',
        description: 'Cancela a corrida actualmente activa.',
        parameters: {
          type: 'OBJECT',
          properties: {
            reason: { type: 'STRING', description: 'Motivo do cancelamento' },
          },
        },
      },
      {
        name: 'call_phone_number',
        description: 'Liga por telefone (Twilio) para um número específico. Só disponível para o administrador. Confirma sempre com o utilizador antes de ligar.',
        parameters: {
          type: 'OBJECT',
          properties: {
            phone_number: {
              type: 'STRING',
              description: 'Número de telefone em Angola (+244XXXXXXXXX ou 9 dígitos).',
            },
            message: {
              type: 'STRING',
              description: 'Mensagem curta que será dita na chamada (opcional).',
            },
          },
          required: ['phone_number'],
        },
      },
    ],
  },
];

/** Ferramentas permitidas para cada papel. */
export function toolsForRole(role: KazeRole) {
  if (role === 'passenger' || role === 'admin') {
    const declarations = KAZE_APP_TOOLS[0]!.function_declarations.filter(
      (d) => d.name !== 'call_phone_number' || role === 'admin',
    );
    return [{ function_declarations: declarations }];
  }
  // Motorista / frota não pedem corridas de passageiro nem criam contratos.
  const disallowed = new Set(['request_ride', 'schedule_ride', 'create_contract', 'call_phone_number']);
  const declarations = KAZE_APP_TOOLS[0]!.function_declarations.filter(
    (d) => !disallowed.has(d.name),
  );
  return [{ function_declarations: declarations }];
}

/** Alias legado — mantém imports antigos a funcionar. */
export const KAZE_AGENT_SYSTEM_PROMPT = KAZE_PROMPT_BASE;
