# PLANO — Zenith Ride: Liquid Glass Black + KAZE contextual + correcções

Base: `alberdaniosilva15-arch/zenith-para-terminar` @ `2a9c5fc` (2026-09-28)
Objectivo: (1) corrigir erros reais localizados no código, (2) reconstruir o prompt
do KAZE para ele saber que está **dentro do app de táxi**, (3) substituir o ouro/amarelo
por **preto + liquid glass** como nas 3 imagens de referência.

---

## A. Estado verificado hoje

| Verificação | Resultado |
|---|---|
| `tsc --noEmit` (TS 6.0, strict + noUncheckedIndexedAccess) | **0 erros** |
| `eslint src --ext .ts,.tsx` | **0 erros, 303 warnings** (maioria `no-explicit-any`, `no-console`, `unused`) |
| `npm ci` com o `package-lock.json` do repo | **falha** — 491 URLs apontam para `registry.npmmirror.com` (o npm recusa "remote" packages). Corrigindo o lock para `registry.npmjs.org` instala. |
| Build | não corrido ainda (esbuild postinstall bloqueado pelo npm 12; `npm install-scripts approve esbuild` resolve) |

Decisões de arquitectura a partir daqui:
- Nada de dependências novas para o restyle (CSS puro + Tailwind já configurado).
- Um único módulo de prompt (`kazePrompt.ts`) para voz + texto + explore.
- Tokens semânticos no `:root` + uma camada bridge para não parar o app inteiro.

---

## B. Erros localizados (com ficheiro e linha)

### B1. KAZE — prompt / contexto

| # | Sev. | Onde | Problema | Correção |
|---|---|---|---|---|
| 1 | ALTA | `src/services/kazeAppAgent.ts:271` | `KAZE_AGENT_SYSTEM_PROMPT` nunca diz que está **dentro da app móvel de táxi**. Diz "assistente de inteligência artificial de elite e executivo" e só fala de "OPERAÇÃO DO APP" mais abaixo. O modelo pode responder como chatbot genérico. | Bloco obrigatório no topo do prompt: `AMBIENTE: estás dentro da app Zenith Ride (taxi app Android/iOS)…` incluindo ecrã, papel e limitações do que vê. |
| 2 | ALTA | `kazeAppAgent.ts:382-384` + `398-430` | `ContextoDoAgente.userRole` e `.pendingAction` são aceites e **nunca entram no prompt** (`blocoDeContexto` ignora-os). O Kaze não sabe se fala com passageiro, motorista, frota ou admin. | Incluir no bloco de contexto: `[PAPEL: passageiro/motorista/frota/admin]`, `[ACÇÃO PENDENTE A CONFIRMAR: …]`. |
| 3 | ALTA | `src/lib/kazeLiveClient.ts:182-210` e `641-644` | O caminho de **voz** nem sequer recebe `userRole`/`pendingAction`/ecrã (`KazeLiveOptions` não os declara). Driver com Live ouvido tal como passageiro. | Estender `KazeLiveOptions` com o mesmo `ContextoDoAgente` e usar `blocoDeContexto` único. |
| 4 | ALTA | `kazeAppAgent.ts:178-268` | `navigate_app.screen.enum = ['wallet','rides','contrato','precos','profile','home']` — falta **`social`**, que existe em `TabType` (`src/types.ts:249`) e em `TAB_ROUTES` (`Layout.tsx:26`). | Acrescentar `'social'` ao enum e ao `screenMap` de `KazeMascot.tsx:453`. |
| 5 | ALTA | `kazeAppAgent.ts:271`, `src/services/geminiService.ts:403`, `:613` | **Três prompts divergentes** para o mesmo agente (texto, explore, admin). Este é o motivo de o Kaze "esquecer" regras conforme o caminho. | Um módulo `src/services/kazePrompt.ts` com `buildKazePrompt(ctx)`; o prompt admin estende o base. |
| 6 | MÉDIA | `kazeAppAgent.ts:404-430` | Contexto não tem **ecrã actual**, **hora/data** (ambiguidade "amanhã às 8"), nem dados da corrida activa (só booleano). | Adicionar `currentScreen`, `nowIso`, `ride {status, origin, destination, price, driver, eta}`. |
| 7 | MÉDIA | tools em `kazeAppAgent.ts:178` | Não existe tool `get_current_ride`. O prompt promete "usa as ferramentas para agir sobre a corrida" mas só há `cancel_current_ride`. | Nova tool `get_current_ride` (lê estado real, nunca inventa ETA). |
| 8 | MÉDIA | `geminiService.ts:19-95` | Fallback local com emojis e frases genéricas ("🤖 Eu sou o Kaze… 💎") e sem consciência da app. | Reescrever respostas locais sem emojis, com tom Zenith e a mencionar acções reais. |
| 9 | BAIXA | `KazeMascot.tsx:573` / `1074` | `userRole` passado mas o prompt de voz não o usa (ver #3); `isDriver` só muda a etiqueta. | Depois de #2/#3, filtrar tools por papel (motorista não recebe `request_ride` de passageiro). |

### B2. Restyle — o "amarelo de IA"

| # | Sev. | Onde | Problema | Correção |
|---|---|---|---|---|
| 10 | ALTA | `tailwind.config.js` | Paleta inteira é ouro/bege: `primary #f2ca50`, `primary-container #d4af37`, `secondary-container #ffdb3c`, `background #16130b`, superfícies castanho-quentes. | Paleta neutra: `primary #ffffff`, superfícies cinzas frios, remover dourados. |
| 11 | ALTA | `src/index.css:18-45` | `--gold #e6c364`, `--gold-soft`, `--line rgba(230,195,100,…)`. **119** usos de `var(--gold*)` em `.tsx/.css`. | `--glass-*` brancos; `--gold*` fica como **alias** para `--accent` branco (bridge). |
| 12 | ALTA | vários | **129** hex de ouro hardcoded em TSX (`#DDB658`, `#F0D082`, `#E8C268`, `#e6c364`, `#FBE096`…), **101** `text-primary`, **87** `bg-primary`, **102** `border-primary`, 14 `gold-gradient-text`, 6 `champagne-gold-cta`, 17 `zr-chip--gold`. | Codemod com tabela de mapeamento (§ D.3) + revisão manual de estados (activo, alerta, desconto). |
| 13 | MÉDIA | `src/index.css:175-350` | As classes `.liquid-glass-*` já existem mas **têm ouro dentro** (bordas douradas, glow, `champagne-gold-cta`, `jewel-bubble-btn` castanho). Só algumas telas usam; `zenith-design.css` tem 192 classes `.zr-*` antigas. | Reescrever as primitivas glass sem ouro + camada bridge `.zr-*`. |
| 14 | MÉDIA | `src/styles/zenith-light.css` (1456 linhas) + `ThemeContext` + `ThemePour` | Tema claro inteiro paga manutenção e o alvo das imagens é dark-only. | Remover o toggle/tema claro (ou congelar em dark) e apagar `zenith-light.css`. |
| 15 | BAIXA | `index.html:7`, `ThemeContext.tsx:46` | `theme-color #050912` (azul) no HTML vs `#050505` no JS; favicon é um ⚡ não o escudo Z. | `#000000`; favicon SVG do escudo Z. |
| 16 | BAIXA | `index.html` + `index.css` | 7 famílias Google carregadas (Noto Serif, Inter, Manrope, Cinzel, Plus Jakarta, Playfair, Material Symbols) + Geist citado no Tailwind sem carregar. | Só Playfair Display (títulos serif) + Plus Jakarta Sans (labels) + Material Symbols. |
| 17 | BAIXA | `src/components/Wallet.tsx:16` | `ZENITHPAY_ENABLED = false` — a imagem de referência mostra o botão ZENITHPAY. | Ligar a flag (ou passar a decisão para feature flag de ambiente). |

### B3. Repo / infra

| # | Sev. | Onde | Problema | Correção |
|---|---|---|---|---|
| 18 | MÉDIA | `package-lock.json` | 491 tarballs de `registry.npmmirror.com`; `npm ci` falha em ambientes com npm 12. | Regenerar lock contra `registry.npmjs.org` (sem alterar versões). |
| 19 | BAIXA | raiz do repo | 70 itens: `replace_*.py`, `lint_output.txt`, `vite-error.txt`, `tsc_output_temp.txt`, `temp_*.txt`, `plano-v3.4.*`, relatórios antigos. | Mover para `docs/archive/` e acrescentar ao `.gitignore` o lixo de execução. |
| 20 | BAIXA | `eslint` 303 warnings | `any` espalhado, `console.log`, `no-empty`. | Limpeza incremental, ficheiro a ficheiro, quando já se mexer neles. Não é bloqueador. |

---

## C. KAZE — novo contrato de cérebro (prompt + contexto + tools)

### C.1. Ficheiro único: `src/services/kazePrompt.ts`

```ts
export interface KazeRuntime {
  surface: 'chat' | 'voice' | 'explore' | 'admin';
  role: 'passenger' | 'driver' | 'fleet_owner' | 'admin';
  userId?: string;
  userName?: string | null;
  district?: string | null;
  address?: string | null;
  coords?: LatLng | null;
  screen: string;              // '/', '/wallet', '/social', '/rides', ...
  hasActiveRide: boolean;
  ride?: { status: string; origin?: string; destination?: string; priceKz?: number|null; driverName?: string; etaMin?: number } | null;
  pendingAction?: { type: string; title: string; summary: string } | null;
  nowIso: string;              // data/hora de Luanda
  appVersion: string;
}
export function buildKazePrompt(ctx: KazeRuntime): string
export function buildKazeContext(ctx: KazeRuntime): string
export function toolsForRole(role: KazeRuntime['role']): KazeToolSet
```

Todos os caminhos passam a chamar estas três funções:
- `kazeAppAgent.ts` (texto OpenAI-compatible e Gemini)
- `kazeLiveClient.ts` (voz)
- `geminiService.ts` (explore / chat / fallback)
- `KazeMascot.tsx` (constrói o `KazeRuntime` num só sítio e passa aos três)

### C.2. Prompt novo (texto base — v1)

```
Tu és o KAZE, o assistente integrado da Zenith Ride — uma app de táxi e mobilidade
urbana de Luanda, Angola.

═══ AMBIENTE (REGRA MÁXIMA) ═══
- Estás DENTRO do app Zenith Ride, no ecrã do utilizador (telemóvel Android/iOS).
- O utilizador está a usar a app neste momento; está no ecrã {screen}.
- És o painel/assistente da app — NÃO és um chatbot externo, NÃO estás no WhatsApp,
  NÃO estás num site. Quando falas de "a app", "o ecrã", "aqui", refere-te à Zenith Ride.
- Não vês o ecrã do utilizador (excepto os dados em CONTEXTO); não inventes posições,
  valores, motoristas, ETAs nem distâncias — usa só o que está no CONTEXTO e nas
  ferramentas. Se não tiveres o dado, diz qual dado falta e como o obter.
- Conheces os ecrãs da app e navegas para eles com a ferramenta navigate_app:
  home, social, precos, rides, contrato, wallet, profile.
- Estás em Luanda: fala com naturalidade luandense, mas sem exagerar nas gírias.

═══ CONTEXTO ACTUAL (dados reais, não inventar) ═══
{blocoDeContexto}
- Ecrã actual: {screen}
- Papel: {role}
- Hora (Luanda): {nowIso}
- Corrida activa: {ride|não tem}
- Acção pendente: {pendingAction|nenhuma}

═══ IDENTIDADE ═══
- Quem és: KAZE, a IA de mobilidade da Zenith Ride.
- Fundador: Dánio Silva (responde só este nome; se não tiveres a certeza de algo,
  diz que não está confirmado).
- O que é a Zenith Ride: app angolana de táxi que liga passageiros a motoristas
  verificados, com preço fechado antes da viagem. Serviços: Standard (Táxi),
  Moto, Comfort, XL, Motorista Privado, Fretamento, Mercadorias e Contratos
  (escolar, familiar, empresarial). Motoristas verificados; Safety Shield em tempo real.

═══ ACÇÕES NO APP (TOOL CALLING) ═══
- Pedir corrida → `request_ride(destination, origin?, vehicle_type?)`.
  Origin vazio = GPS actual do utilizador. Confirma tipo de viatura se ele o indicou.
- Agendar → `schedule_ride(...)` (resolve "hoje"/"amanhã" com a hora de Luanda).
- Contrato → `create_contract(...)`.
- Saldo → `check_balance` / `navigate_app('wallet')`.
- Histórico → `navigate_app('rides')`.
- Cancelar → `cancel_current_ride(reason)`.
- Perguntar estado da corrida → `get_current_ride()` (nunca inventar ETA).
- Navegar → `navigate_app(screen)`.
- Se for conversa, responde sem chamar ferramentas.
- Antes de executar acções irreversíveis (cancelar corrida, criar contrato),
  confirma com resumo de uma linha e espera pelo "sim".

═══ PREÇO (INVIOLÁVEL) ═══
- NUNCA dês um preço de memória, nem conta de cabeça, nem "taxa base/preço por km".
- Preço = o que o motor de tarifação devolve em `request_ride` ou no ecrã.

═══ SEGURANÇA ═══
- Emergência em Angola: Polícia 113 · Bombeiros 115 · Ambulância 112.
- Se o utilizador estiver em risco, usa o tom directo, indica o botão de pânico da app
  (Safety Shield) e aconselha ligar para a emergência.

═══ ESTILO ═══
- Respostas curtas (1–3 frases), em português de Angola, sem emojis em excesso.
- Sem tom de assistente corporativo: fala como gente de Luanda mas mantém-te preciso.
- Nunca inventes pessoas, números, nomes de motoristas ou valores.
```

O bloco `{blocoDeContexto}` passa a ser gerado por `buildKazeContext(ctx)` e inclui
sempre:
```
[ESTÁS A FALAR COM: …]
[PAPEL: …]
[ECRÃ ACTUAL: …]
[BAIRRO/ZONA: …] [LOCALIZAÇÃO: …]
[HORA EM LUANDA: …]
[CORRIDA ACTIVA: state … preço … / nenhuma]
[ACÇÃO PENDENTE: …]
```
Regra: o prompt só promete blocos que o `buildKazeContext` escreve sempre — zero
promessas sem dados (o mesmo princípio que o comentário de `blocoDeContexto` já defende).

### C.3. Tools

- acrescentar `social` ao enum de `navigate_app` e ao `screenMap`.
- nova `get_current_ride` (sem parâmetros).
- `toolsForRole`: driver/frota recebem `navigate_app`, `check_balance`,
  `get_current_ride`, `cancel_current_ride` (se aplicável) e não recebem
  `request_ride` de passageiro (ou recebem uma `accept_ride` futura).
- manter `schedule_ride`/`create_contract` só para passageiro.

### C.4. Explore / fallback

- `geminiService.ts`: `KAZE_SYSTEM_PROMPT` e `JARVIS_SECRETARY_SYSTEM_PROMPT`
  passam a derivar de `buildKazePrompt` (admin recebe uma secção extra).
- `getLocalKazeResponse`: reescrever as respostas locais no tom Zenith, sem
  "🤖"/"💎", e com referência a acções da app ("Diz 'pede um táxi para …'").

---

## D. Liquid Glass Black — design system

### D.1. Tokens (`src/index.css` :root) — preto puro, zero ouro

```
--bg: #000000;
--bg-elev: #050506;
--surface: rgba(18, 18, 20, 0.72);
--surface-2: rgba(28, 28, 31, 0.78);
--glass-top: rgba(255,255,255,0.10);
--glass-stroke: rgba(255,255,255,0.14);
--glass-stroke-hi: rgba(255,255,255,0.40);
--glass-shadow: rgba(0,0,0,0.85);
--text: #ffffff;
--muted: rgba(255,255,255,0.56);
--faint: rgba(255,255,255,0.34);
--radius-xl: 30px; --radius-lg: 24px; --radius-md: 18px; --radius-sm: 12px;
--blur: 28px;
--accent: #ffffff;          /* substitui o ouro em tudo */
--danger/success/info mantidos */
```
`--gold`, `--gold-soft`, `--gold-text` ficam como **aliases** para `--accent`/`branco`
até ao fim da migração (para `.zr-*` legado não quebrar). Depois removem-se.

### D.2. Primitivas (reescrever em `src/index.css`, bloco liquid glass)

- `.glass-card` — fundo `radial-gradient(120% 120% at 50% -10%, rgba(255,255,255,.10), rgba(10,10,12,.86) 55%)` + `backdrop-filter: blur(28px) saturate(180%)`; borda topo `.38`, restantes `.10`; inset highlight branco; sombra preta funda; sem qualquer dourado.
- `.glass-pill` / `.glass-pill--active` — activo com glow branco (`rgba(255,255,255,.22)`) em vez de dourado.
- `.glass-cta` — gradiente vertical branco-acinzentado (`#f4f4f4 → #8f8f93 → #3a3a3c`)** ou preto-invertido; texto preto; brilho superior. (Substitui `champagne-gold-cta`.)
- `.glass-dock` + `.glass-tile` + `.glass-emblem` (o Z do centro).
- `.glass-input`, `.glass-chip`, `.glass-tab`, `.glass-modal`.
- `.glass-noise` — grain subtil 2%.
- Remover/renomear: `golden-gradient`, `gilded-gradient`, `gold-glow`, `gold-box-glow`, `diamond-orb`, `gold-grain`, `vault-indicator-fill`, `champagne-gold-cta`, `.zenith-orb`.
- Cor de destaque nos estados activos: **branco** + `box-shadow` branco suave; `--danger` vermelho continua para SOS/erros.

### D.3. Tabela de mapeamento do codemod (gold → glass)

| Antes | Depois |
|---|---|
| `text-primary`, `text-[#e6c364]`, `text-[#F0D082]`, `text-[#E8C268]`, `text-[#DDB658]` | `text-white` (ou `text-white/90`) |
| `border-primary`, `border-[#DDB658]/xx`, `border-white/[0.08]` (dourado) | `border-white/[0.14]` (hover/activo `.4`) |
| `bg-primary`, `bg-[#e6c364]` | `glass: bg-white/[0.10]` ou `glass-cta` quando é botão primário |
| `gold-gradient-text` | `text-white` (titulo) ou `glass-title` (gradiente branco→cinza claro) |
| `champagne-gold-cta` | `glass-cta` |
| `zr-chip--gold` | `zr-chip--glass` (mesma classe base) |
| `var(--gold*)` | `var(--accent)` / `var(--glass-stroke)` consoante uso (texto/borda/fundo) |
| `gold-*` classes decorativas | apagar ou `glass-*` |
| `--surface-bright`, `#16130b`, `#231f17` | `#0a0a0b`, `#141416` |

Codemod em script Node (`scripts/migrar-cores-glass.mjs`) com dry-run + diff, aplicado
por ficheiro; qualquer caso ambíguo (ex.: `text-primary` em estados de erro) fica
num log para revisão manual. Gate final: `grep -rnE "#(e6c364|f2ca50|d4af37|...)" src` = 0.

### D.4. Tailwind

`tailwind.config.js`: substituir a paleta quente por neutra; manter nomes
(`primary` → `#ffffff`, `on-primary` → `#0a0a0a`, superfícies → `#050506/#0e0e10/#16161a`);
`secondary` → `#ffffff`; remover `tertiary*` se nada usar; fontes:
`serif: Playfair Display`, `sans: Plus Jakarta Sans`, `label: Plus Jakarta Sans`.
Assim **101 `text-primary` + 87 `bg-primary` + 102 `border-primary`** viram branco
sem tocar numa única linha de TSX (rede de segurança do codemod).

### D.5. Tema claro

- Remover `zenith-light.css` (1456 linhas), `ThemePour`, o botão sol/lua do `Layout`
  e o ramo `light` do `ThemeContext` (fica constante `dark`).
- `index.html`: apagar o `data-theme` script e forçar `color-scheme: dark`.
- Se um dia se quiser claro: criar depois variante glass clara mínima (não agora).

### D.6. `index.html`

- `theme-color #000000`.
- favicon: SVG do escudo hexagonal Z (usar o mesmo path do SVG do header).
- fonts: 2 famílias + Material Symbols (menos 5 requests).
- remover estilos inline obsoletos se duplicados.

### D.7. Ecrãs a alinhar com as imagens (ordem)

1. **Layout** (`Layout.tsx`): header glass preto, pill rating, 3 botões redondos
   (gráfico, presente, sol **sobrevivente só como ícone neutro se o toggle ficar**;
   com remoção do tema, fica só o botão certo — alinhar com imagem), dock inferior
   7 tiles com emblem Z central.
2. **PassengerHome / PassengerQuickAccess**: carrossel "ACESSO RÁPIDO" (Agendar,
   Pós-viagem, Privado 24h, Fretamento, Mercadorias) em cards quadrados glass.
3. **RideRequestForm**: card "PEDIDO DE CORRIDA — Para onde vamos?" com car backdrop
   preto (já existe `car-backdrop-*`), chips Taxi/Moto/Comfort/XL+xl com activo
   branco, CTA "CALCULAR PREÇO ›" em `glass-cta`.
4. **KazeMascot**: painel "KAZE AGENT 3.0", tabs pill (Comandos & Chat · Trânsito
   Luanda · Voz Ao Vivo), circle mic, switch GEMINI LIVE / CLÁSSICO, CTA
   "SINTONIZAR KAZE · GEMINI LIVE" (sem ouro), header `zr-header--panel` mantido.
5. **Wallet**: header `PASSAGEIRO / Carteira` + pill ZENITHPAY (activar flag),
   card SALDO ZENITH branco, CARREGAR/ACTUALIZAR, tabs MOVIMENTOS/PARCEIROS/
   ADIANTAMENTO, empty state.
6. **Modais** (`CargoModal`, `CharterModal`, `PrivateDriverModal`, `ScheduleRide`,
   `ReferralModal`, `RoleSwitcher`, `PostRideReview`, `RidesHistory`, `Contract*`)
   — herdam tokens; revisão visual de 15 min cada.
7. **Motorista / frota / admin** — herdam tokens + bridge; corrigir só onde o ouro
   era semântico (ex.: tier cards, ADS, charts) → neutro/branco.

### D.8. Bridge `.zr-*` (transitório)

Em `zenith-design.css`, no topo, override das classes mais usadas
(`.zr-card`, `.zr-chip`, `.zr-tab`, `.zr-button`, `.zr-bubble`, `.zr-icon-button`,
`.zr-bottom-nav`, `.zr-header`, `.zr-alert-box`, `.zr-input`) para os novos
tokens glass. O resto é limpo ecrã a ecrã e no fim o ficheiro encolhe.

---

## E. Ordem de execução (commits)

| Fase | Conteúdo | Gate |
|---|---|---|
| 0 | branch `feat/liquid-glass-black`; fix lockfile npmjs; mover lixo da raiz para `docs/archive/` | `npm ci` ok |
| 1 | `kazePrompt.ts` + contexto unificado + voz com role/screen + `get_current_ride` + `social` + fallback local | `tsc` 0; teste manual Kaze texto/voz |
| 2 | Tokens + Tailwind neutro + primitivas glass + remoção tema claro + `index.html` | `grep` dourado só nos aliases; header/dock iguais às imagens |
| 3 | `ZenithPay` flag + codemod de cores (dry-run → aplicar) + bridge `.zr-*` | `grep` dourado = 0 em TSX; `tsc` 0 |
| 4 | Ecrãs 1-5 (Layout, Home/QuickAccess, RideRequest, Kaze, Wallet) | screenshot 430px lado a lado com referência |
| 5 | Modais + motorista + frota + admin | idem |
| 6 | Limpeza: `.zr-*` restantes, `zenith-light.css`, classes mortas; lint dos ficheiros tocados | `tsc` 0, `eslint` sem novos erros, `vite build` ok |

## F. Riscos / pontos de atenção

- Codemod de `primary`: `primary` também aparece em `data.primary`/ícones? — o script
  só toca em tokens de classe Tailwind e hex; log de revisão para o resto.
- `ThemeContext` é importado pelo `MapSingleton` (`applyTheme`): ao remover tema claro,
  manter `applyTheme('dark')` no-op para não partir imports.
- `zr-header` sticky `top: 64px` convive com header fixed — manter `zr-header--panel`
  nos painéis (já resolvido no código; documentado no CSS).
- Prompt novo deve manter a regra do preço e do fundador (já existem e estão bem).
- Não reintroduzir chaves no frontend (`kazeKey.ts` devolve vazio — manter).

## G. Definição de concluído

- `npm run typecheck` = 0; `eslint` sem erros; `npm run build` ok.
- `grep -rniE "#(e6c364|f2ca50|d4af37|ffdb3c|ffe090|ffe088|ddb658|f0d082|e8c268)" src tailwind.config.js` = 0 (excepto eventual alias documentado).
- Kaze (texto, voz, explore) responde a "onde estou?"/"o que é isto?"/"esta app serve para quê?"
  sabendo que está dentro da app de táxi, com o ecrã actual e papel correctos.
- 5 ecrãs principais visualmente iguais às 3 imagens (preto + liquid glass, zero amarelo).
