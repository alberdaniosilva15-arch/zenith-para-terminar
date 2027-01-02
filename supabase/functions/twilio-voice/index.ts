// =============================================================================
// ZENITH RIDE — twilio-voice
//
// MVP de chamadas de voz com IA para o passageiro:
//   • action=call   → app invoca (JWT) para a Zenith ligar ao passageiro
//   • action=voice  → Twilio pede o TwiML inicial (saudação + Gather)
//   • action=gather → Twilio devolve SpeechResult/Digits; Gemini/Kaze responde
//   • action=status → Twilio reporta estado/duração da chamada
//
// Segredos esperados: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER,
// GEMINI_API_KEY. Opcionais: TWILIO_DEMO_NUMBER (por omissão +244938776308),
// TWILIO_VOICE, GEMINI_CHAT_MODEL.
// =============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;

const TWILIO_SID = Deno.env.get('TWILIO_ACCOUNT_SID') ?? '';
const TWILIO_TOKEN = Deno.env.get('TWILIO_AUTH_TOKEN') ?? '';
const TWILIO_FROM = Deno.env.get('TWILIO_FROM_NUMBER') ?? Deno.env.get('TWILIO_CALLER_ID') ?? '';
const TWILIO_VOICE = Deno.env.get('TWILIO_VOICE') ?? 'Google.pt-PT-Wavenet-E';
const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const GEMINI_MODEL = Deno.env.get('GEMINI_CHAT_MODEL') ?? 'gemini-2.5-flash';

// Kaze admin: só estas contas podem pedir uma chamada para um número arbitrário.
const KAZE_CALL_ALLOWLIST = (Deno.env.get('KAZE_CALL_ALLOWLIST') ?? 'alberdaniosilva15@gmail.com')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
const OUTBOUND_MAX_PER_HOUR = 5;
const OUTBOUND_MIN_INTERVAL_MS = 20_000;

const FN_URL = `${SUPABASE_URL}/functions/v1/twilio-voice`;
// Token simples para o StatusCallback (a validação de assinatura Twilio falhava
// atrás do proxy do Supabase — 403 — e o estado ficava 'queued' para sempre).
const OUTBOUND_CB_TOKEN = btoa(SERVICE_ROLE_KEY).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24);
const MAX_TURNS = 6;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizePhone(raw: string): string {
  const trimmed = (raw ?? '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) return `+${digits}`;
  if (digits.startsWith('244')) return `+${digits}`;
  if (digits.startsWith('0') && digits.length >= 10) return `+244${digits.slice(1)}`;
  if (digits.length === 9) return `+244${digits}`;
  return `+${digits}`;
}

async function twilioSignatureValid(req: Request, params: URLSearchParams, fullUrl: string): Promise<boolean> {
  if (!TWILIO_TOKEN) return true;
  const provided = req.headers.get('X-Twilio-Signature');
  if (!provided) return false;
  let data = fullUrl;
  for (const key of [...new Set(params.keys())].sort()) {
    data += key + (params.get(key) ?? '');
  }
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(TWILIO_TOKEN),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  return expected === provided;
}

function twiml(body: string): Response {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, {
    status: 200,
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
  });
}

function say(text: string): string {
  const voiceAttr = TWILIO_VOICE ? ` voice="${xmlEscape(TWILIO_VOICE)}"` : '';
  return `<Say language="pt-PT"${voiceAttr}>${xmlEscape(text)}</Say>`;
}

function gather(url: string, prompt?: string): string {
  return `<Gather input="speech dtmf" language="pt-PT" speechTimeout="auto" timeout="8" action="${xmlEscape(url)}" method="POST" actionOnEmptyResult="true">${prompt ? say(prompt) : ''}</Gather>`;
}

function buildGreeting(ctx: {
  passengerName?: string;
  driverName?: string;
  plate?: string;
  model?: string;
}): string {
  const name = ctx.passengerName ? `, ${ctx.passengerName}` : '';
  const driver = ctx.driverName ? ` O teu motorista ${ctx.driverName}` : ' O teu motorista';
  const car = ctx.plate || ctx.model
    ? `, num ${[ctx.model, ctx.plate].filter(Boolean).join(' ')}`
    : '';
  return `Olá${name}! Sou a Kaze, assistente virtual da Zenith Ride.${driver} está próximo do ponto de recolha${car}. Quando entrares no carro, confirma a matrícula e o nome do motorista, coloca o cinto e partilha a viagem com um contacto de confiança. Se te sentires insegura, diz ajuda ou usa o botão de emergência S.O.S. na aplicação, e a nossa equipa é avisada de imediato.`;
}

const EMERGENCY_WORDS = [
  'socorro', 'ajuda', 'perigo', 'insegura', 'inseguro', 'assalto', 'sequestro',
  'emergencia', 'emergência', 'medo', 'ameaça', 'ameaca', 'assedio', 'assédio',
];

function isEmergency(text: string): boolean {
  const lower = text.toLowerCase();
  return EMERGENCY_WORDS.some((word) => lower.includes(word));
}

function isGoodbye(text: string): boolean {
  const lower = text.toLowerCase();
  return ['obrigado', 'obrigada', 'nao preciso', 'não preciso', 'ate logo', 'até logo', 'tchau', 'adeus', 'podes desligar'].some((w) => lower.includes(w));
}

async function askGemini(
  systemPrompt: string,
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  userText: string,
): Promise<string> {
  if (!GEMINI_API_KEY) return '';
  const contents = [
    ...history.slice(-8).map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.text }],
    })),
    { role: 'user', parts: [{ text: userText }] },
  ];
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: { temperature: 0.5, maxOutputTokens: 120 },
        }),
        signal: AbortSignal.timeout(9000),
      },
    );
    if (!res.ok) return '';
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts ?? [];
    return parts.map((p: { text?: string }) => p.text ?? '').join('').trim();
  } catch (err) {
    console.warn('[twilio-voice] Gemini falhou:', err);
    return '';
  }
}

function fallbackReply(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes('matricula') || lower.includes('matrícula')) {
    return 'A matrícula está visível na aplicação, no cartão do motorista. Confirma sempre antes de entrar no carro.';
  }
  if (lower.includes('cinto')) {
    return 'Coloca sempre o cinto de segurança antes de arrancar. Se o cinto não funcionar, avisa o motorista e a equipa.';
  }
  if (lower.includes('sos') || lower.includes('emergencia') || lower.includes('emergência')) {
    return 'Usa o botão SOS na aplicação. A equipa Zenith recebe a tua localização em tempo real e entra em contacto contigo.';
  }
  return 'Entendido. Mantém-te em segurança e usa o botão SOS ou o chat da aplicação sempre que precisares.';
}

async function handleCall(req: Request, admin: ReturnType<typeof createClient>): Promise<Response> {
  if (!TWILIO_SID || !TWILIO_TOKEN || !TWILIO_FROM) {
    return json({ success: false, reason: 'twilio_not_configured' }, 503);
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ success: false, reason: 'not_authenticated' }, 401);

  const userClient = createClient(SUPABASE_URL, ANON_KEY);
  const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
  if (userError || !userData?.user) {
    return json({ success: false, reason: 'invalid_token' }, 401);
  }
  const callerId = userData.user.id;

  let body: { ride_id?: string; trigger?: string } = {};
  try {
    body = await req.json();
  } catch {
    return json({ success: false, reason: 'invalid_body' }, 400);
  }
  const rideId = body.ride_id;
  if (!rideId) return json({ success: false, reason: 'ride_id_required' }, 400);

  const { data: ride, error: rideError } = await admin
    .from('rides')
    .select('id, passenger_id, driver_id, status, origin_address, dest_address, pickup_at')
    .eq('id', rideId)
    .maybeSingle();
  if (rideError || !ride) return json({ success: false, reason: 'ride_not_found' }, 404);

  const isPassenger = ride.passenger_id === callerId;
  const isDriver = ride.driver_id === callerId;
  if (!isPassenger && !isDriver) {
    return json({ success: false, reason: 'not_participant' }, 403);
  }

  // Rate limit: 1 chamada por corrida a cada 90s
  const since = new Date(Date.now() - 90_000).toISOString();
  const { data: recent } = await admin
    .from('ride_voice_calls')
    .select('id, status, created_at')
    .eq('ride_id', rideId)
    .in('status', ['queued', 'ringing', 'in-progress', 'completed'])
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(1);
  if (recent && recent.length > 0) {
    return json({ success: false, reason: 'recent_call', message: 'Já foi feita uma chamada há menos de 90 segundos.' }, 429);
  }

  const { data: passengerProfile } = await admin
    .from('profiles')
    .select('name, phone')
    .eq('user_id', ride.passenger_id)
    .maybeSingle();

  // Demo trial: TWILIO_DEMO_NUMBER força o destino para o número verificado.
  const demoOverride = (Deno.env.get('TWILIO_DEMO_NUMBER') ?? '+244938776308').trim();
  const targetPhone = normalizePhone(
    demoOverride || passengerProfile?.phone || '',
  );
  if (!targetPhone) {
    return json({ success: false, reason: 'no_target_phone' }, 400);
  }

  const { data: inserted, error: insertError } = await admin
    .from('ride_voice_calls')
    .insert({
      ride_id: rideId,
      requested_by: callerId,
      target_user_id: ride.passenger_id,
      target_phone: targetPhone,
      trigger: isDriver ? 'driver_near' : (body.trigger ?? 'manual'),
      status: 'queued',
    })
    .select('id')
    .single();
  if (insertError || !inserted?.id) {
    return json({ success: false, reason: 'db_insert_failed', detail: insertError?.message }, 500);
  }

  const callRowId = inserted.id;
  const twimlUrl = `${FN_URL}?action=voice&call_id=${callRowId}`;
  const statusUrl = `${FN_URL}?action=status&call_id=${callRowId}`;

  const params = new URLSearchParams();
  params.set('To', targetPhone);
  params.set('From', TWILIO_FROM);
  params.set('Url', twimlUrl);
  params.set('Timeout', '25');
  params.append('StatusCallback', statusUrl);
  for (const ev of ['initiated', 'ringing', 'answered', 'completed']) {
    params.append('StatusCallbackEvent', ev);
  }

  const twilioRes = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Calls.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${TWILIO_SID}:${TWILIO_TOKEN}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    },
  );

  const twilioJson = await twilioRes.json().catch(() => ({}));
  if (!twilioRes.ok) {
    const message = String(twilioJson?.message ?? `twilio_error_${twilioRes.status}`);
    await admin
      .from('ride_voice_calls')
      .update({ status: 'failed', error: message.slice(0, 400), updated_at: new Date().toISOString() })
      .eq('id', callRowId);
    return json({ success: false, reason: 'twilio_error', message }, 502);
  }

  await admin
    .from('ride_voice_calls')
    .update({
      twilio_sid: twilioJson.sid ?? null,
      status: String(twilioJson.status ?? 'queued'),
      updated_at: new Date().toISOString(),
    })
    .eq('id', callRowId);

  return json({ success: true, call_id: callRowId, sid: twilioJson.sid, status: twilioJson.status, to: targetPhone });
}

async function handleVoice(req: Request, callId: string, admin: ReturnType<typeof createClient>): Promise<Response> {
  const params = new URLSearchParams(await req.text());
  console.log('[twilio-voice] voice', callId, req.url, 'sig?', !!req.headers.get('X-Twilio-Signature'));
  if (!(await twilioSignatureValid(req, params, req.url))) {
    console.warn('[twilio-voice] assinatura inválida em voice');
    return new Response('invalid signature', { status: 403 });
  }

  const { data: call } = await admin
    .from('ride_voice_calls')
    .select('id, ride_id, target_user_id')
    .eq('id', callId)
    .maybeSingle();
  if (!call) return twiml(say('Não foi possível identificar a corrida.') + '<Hangup/>');

  const { data: ride } = await admin
    .from('rides')
    .select('id, passenger_id, driver_id')
    .eq('id', call.ride_id)
    .maybeSingle();

  const ids = [ride?.passenger_id, ride?.driver_id].filter(Boolean) as string[];
  const { data: profiles } = await admin
    .from('profiles')
    .select('user_id, name')
    .in('user_id', ids);
  const nameById = Object.fromEntries((profiles ?? []).map((p) => [p.user_id, p.name]));

  let plate = '';
  let model = '';
  if (ride?.driver_id) {
    const { data: car } = await admin
      .from('fleet_cars')
      .select('plate, model')
      .eq('driver_id', ride.driver_id)
      .eq('active', true)
      .limit(1)
      .maybeSingle();
    plate = car?.plate ?? '';
    model = car?.model ?? '';
  }

  const greeting = buildGreeting({
    passengerName: nameById[ride?.passenger_id ?? ''],
    driverName: nameById[ride?.driver_id ?? ''],
    plate,
    model,
  });

  const transcriptUrl = `${FN_URL}?action=gather&call_id=${callId}`;
  const body =
    say(greeting) +
    gather(transcriptUrl, 'Podes falar agora. Estou a ouvir.');

  await admin
    .from('ride_voice_calls')
    .update({ status: 'in-progress', updated_at: new Date().toISOString() })
    .eq('id', callId);

  return twiml(body);
}

async function handleGather(req: Request, callId: string, admin: ReturnType<typeof createClient>): Promise<Response> {
  const rawBody = await req.text();
  console.log('[twilio-voice] gather', callId, 'speech?', rawBody.includes('SpeechResult'), 'sig?', !!req.headers.get('X-Twilio-Signature'));
  const params = new URLSearchParams(rawBody);
  if (!(await twilioSignatureValid(req, params, req.url))) {
    console.warn('[twilio-voice] assinatura inválida em gather');
    return new Response('invalid signature', { status: 403 });
  }

  const speech = (params.get('SpeechResult') ?? '').trim();
  const digits = (params.get('Digits') ?? '').trim();

  const { data: call } = await admin
    .from('ride_voice_calls')
    .select('*')
    .eq('id', callId)
    .maybeSingle();
  if (!call) return twiml(say('A chamada terminou. Até breve.') + '<Hangup/>');

  const transcript: Array<{ role: string; text: string; at: string }> =
    Array.isArray(call.transcript) ? call.transcript : [];
  const turnCount = transcript.filter((t) => t.role === 'assistant').length;
  const actionUrl = `${FN_URL}?action=gather&call_id=${callId}`;

  let reply = '';
  let emergency = Boolean(call.emergency);

  if (digits === '9') {
    const greeting = buildGreeting({
      passengerName: '',
      driverName: '',
    });
    await admin
      .from('ride_voice_calls')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', callId);
    return twiml(say(greeting) + gather(actionUrl, 'Podes falar agora. Estou a ouvir.'));
  }

  if (digits === '0') {
    emergency = true;
    reply = 'Vou avisar a equipa Zenith para te contactar. Mantém-te em local seguro e usa o botão SOS na aplicação se estiveres em perigo.';
    transcript.push({ role: 'user', text: '[pediu para falar com humano]', at: new Date().toISOString() });
    transcript.push({ role: 'assistant', text: reply, at: new Date().toISOString() });
    await admin
      .from('ride_voice_calls')
      .update({ transcript, emergency, updated_at: new Date().toISOString() })
      .eq('id', callId);
    return twiml(say(reply) + gather(actionUrl, 'Podes falar agora.'));
  }

  if (!speech) {
    const bye = 'Não consegui ouvir. Obrigada por usar a Zenith Ride. Até breve.';
    transcript.push({ role: 'assistant', text: bye, at: new Date().toISOString() });
    await admin
      .from('ride_voice_calls')
      .update({ transcript, updated_at: new Date().toISOString() })
      .eq('id', callId);
    return twiml(say(bye) + '<Hangup/>');
  }

  transcript.push({ role: 'user', text: speech, at: new Date().toISOString() });
  if (isEmergency(speech)) emergency = true;

  const { data: ride } = await admin
    .from('rides')
    .select('status, origin_address, dest_address')
    .eq('id', call.ride_id)
    .maybeSingle();

  const systemPrompt = [
    'És a Kaze, assistente virtual de voz da Zenith Ride, em Luanda, Angola.',
    'Estás ao telefone com um passageiro a caminho da recolha. Fala português de Angola/pt-PT.',
    'Responde em 1 a 2 frases curtas (máximo 35 palavras), tom calmo e tranquilizador, sem markdown, sem emojis.',
    'Orienta o passageiro: confirmar matrícula e nome do motorista, cinto, partilhar viagem, e usar o botão SOS ou dizer "ajuda" em caso de insegurança.',
    'Nunca peças códigos, senhas ou pagamentos por telefone e nunca inventes preços ou tempos exactos.',
    'Se o passageiro disser que está em perigo, diz-lhe para manter a calma, ficar em local seguro e usar o botão SOS na app; diz que a equipa Zenith foi avisada.',
    `Contexto da corrida: estado=${ride?.status ?? 'picking_up'}, origem=${ride?.origin_address ?? 'recolha'}, destino=${ride?.dest_address ?? 'destino'}.`,
  ].join('\n');

  const history = transcript
    .filter((t) => t.text && !t.text.startsWith('['))
    .map((t) => ({
      role: t.role === 'assistant' ? 'assistant' as const : 'user' as const,
      text: t.text,
    }));

  const geminiReply = await askGemini(systemPrompt, history, speech);
  reply = geminiReply || fallbackReply(speech);

  // Limpa respostas com markdown
  reply = reply.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 320);

  if (emergency && !reply.toLowerCase().includes('sos')) {
    reply += ' Mantém-te em segurança e usa o botão SOS na aplicação.';
  }

  transcript.push({ role: 'assistant', text: reply, at: new Date().toISOString() });

  await admin
    .from('ride_voice_calls')
    .update({ transcript, emergency, updated_at: new Date().toISOString() })
    .eq('id', callId);

  if (turnCount >= MAX_TURNS || isGoodbye(speech)) {
    return twiml(say(reply) + say('Obrigada por usar a Zenith Ride. Até breve.') + '<Hangup/>');
  }

  return twiml(say(reply) + gather(actionUrl, 'Podes falar agora.'));
}

async function handleDiag(req: Request, admin: ReturnType<typeof createClient>): Promise<Response> {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ success: false, reason: 'not_authenticated' }, 401);
  const userClient = createClient(SUPABASE_URL, ANON_KEY);
  const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
  if (userError || !userData?.user) return json({ success: false, reason: 'invalid_token' }, 401);
  let body: { call_id?: string; sid?: string } = {};
  try { body = await req.json(); } catch { /* empty */ }
  let sid = body.sid ?? '';
  if (!sid && body.call_id) {
    const { data: row } = await admin.from('ride_voice_calls').select('twilio_sid').eq('id', body.call_id).maybeSingle();
    sid = row?.twilio_sid ?? '';
  }
  if (!sid) return json({ success: false, reason: 'sid_required' }, 400);
  const auth = btoa(`${TWILIO_SID}:${TWILIO_TOKEN}`);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Calls/${sid}.json`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  const data = await res.json().catch(() => ({}));
  return json({
    success: res.ok,
    from_configured: TWILIO_FROM,
    from_matches_hint: TWILIO_FROM === '+12187724609',
    sid,
    twilio: {
      status: data?.status,
      duration: data?.duration,
      from: data?.from,
      to: data?.to,
      answered_by: data?.answered_by,
      direction: data?.direction,
      price: data?.price,
      start_time: data?.start_time,
      end_time: data?.end_time,
      error_message: data?.error_message,
      uri: data?.uri,
    },
  });
}

async function handleStatus(req: Request, callId: string, admin: ReturnType<typeof createClient>): Promise<Response> {
  const params = new URLSearchParams(await req.text());
  console.log('[twilio-voice] status', callId, params.get('CallStatus'), params.get('CallDuration'), params.get('ErrorMessage'));
  const callStatus = params.get('CallStatus') ?? '';
  const duration = params.get('CallDuration');
  const errorMessage = params.get('ErrorMessage');

  if (callStatus) {
    const update: Record<string, unknown> = {
      status: callStatus,
      updated_at: new Date().toISOString(),
    };
    if (duration && !Number.isNaN(Number(duration))) update.duration_sec = Number(duration);
    if (errorMessage) update.error = errorMessage.slice(0, 400);
    else if (callStatus === 'completed') update.error = null;
    await admin.from('ride_voice_calls').update(update).eq('id', callId);
  }
  return new Response(null, { status: 204 });
}

// ── Kaze admin: ligar para um número específico ──────────────────────────────
// Endpoint autenticado (JWT do utilizador). Só a allowlist (admin) pode pedir;
// o browser nunca fala com o Twilio directamente nem conhece as credenciais.
async function handleCallNumber(req: Request, admin: ReturnType<typeof createClient>): Promise<Response> {
  if (!TWILIO_SID || !TWILIO_TOKEN || !TWILIO_FROM) {
    return json({ success: false, reason: 'twilio_not_configured' }, 503);
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ success: false, reason: 'not_authenticated' }, 401);

  const userClient = createClient(SUPABASE_URL, ANON_KEY);
  const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
  if (userError || !userData?.user) {
    return json({ success: false, reason: 'invalid_token' }, 401);
  }
  const callerId = userData.user.id;
  const email = (userData.user.email ?? '').trim().toLowerCase();

  if (!KAZE_CALL_ALLOWLIST.includes(email)) {
    return json({ success: false, reason: 'not_allowed', message: 'Conta sem permissão para chamadas Kaze.' }, 403);
  }

  const { data: userRow } = await admin.from('users').select('role').eq('id', callerId).maybeSingle();
  if ((userRow as { role?: string } | null)?.role !== 'admin') {
    return json({ success: false, reason: 'not_admin' }, 403);
  }

  let body: { phone_number?: string; message?: string; purpose?: string } = {};
  try { body = await req.json(); } catch { return json({ success: false, reason: 'invalid_body' }, 400); }

  const target = normalizePhone(String(body.phone_number ?? ''));
  const digits = target.replace(/\D/g, '');
  if (!target || digits.length < 9) {
    return json({ success: false, reason: 'invalid_phone' }, 400);
  }

  const customMessage = String(body.message ?? '').trim().slice(0, 500);
  const purpose = String(body.purpose ?? 'kaze_admin').slice(0, 80);

  // Rate limit por conta: máx 5/hora e intervalo mínimo entre chamadas.
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await admin
    .from('admin_outbound_calls')
    .select('id', { count: 'exact', head: true })
    .eq('requested_by', callerId)
    .gte('created_at', oneHourAgo);
  if (typeof count === 'number' && count >= OUTBOUND_MAX_PER_HOUR) {
    return json({ success: false, reason: 'rate_limit', message: 'Limite de 5 chamadas por hora atingido.' }, 429);
  }
  const since = new Date(Date.now() - OUTBOUND_MIN_INTERVAL_MS).toISOString();
  const { data: recent } = await admin
    .from('admin_outbound_calls')
    .select('id')
    .eq('requested_by', callerId)
    .gte('created_at', since)
    .limit(1);
  if (recent && recent.length > 0) {
    return json({ success: false, reason: 'recent_call', message: 'Aguarda alguns segundos antes de ligar outra vez.' }, 429);
  }

  const { data: inserted, error: insertError } = await admin
    .from('admin_outbound_calls')
    .insert({
      requested_by: callerId,
      requested_email: email,
      to_number: target,
      message: customMessage || null,
      purpose,
      status: 'queued',
    })
    .select('id')
    .single();
  if (insertError || !inserted?.id) {
    return json({ success: false, reason: 'db_insert_failed', detail: insertError?.message }, 500);
  }
  const rowId = (inserted as { id: string }).id;

  const esc = (v: string) =>
    v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  // Créditos: mensagem única, toca no máximo 10 s e corta aos 15 s depois de
  // atendida. Usa `Url` (como o twilio-demo-call que funcionou ontem) em vez
  // de `Twiml` inline — foi o caminho comprovado a tocar no telemóvel.
  const params = new URLSearchParams();
  params.set('To', target);
  params.set('From', TWILIO_FROM);
  params.set('Url', `${FN_URL}?action=outbound_voice&call_id=${rowId}`);
  params.set('Timeout', '10');
  params.set('TimeLimit', '15');
  params.set('StatusCallback', `${FN_URL}?action=outbound_status&call_id=${rowId}&k=${encodeURIComponent(OUTBOUND_CB_TOKEN)}`);
  for (const ev of ['initiated', 'ringing', 'answered', 'completed']) {
    params.append('StatusCallbackEvent', ev);
  }

  const twilioRes = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Calls.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${TWILIO_SID}:${TWILIO_TOKEN}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    },
  );
  const twilioJson = await twilioRes.json().catch(() => ({}));
  if (!twilioRes.ok) {
    const message = String((twilioJson as { message?: string })?.message ?? `twilio_error_${twilioRes.status}`);
    await admin
      .from('admin_outbound_calls')
      .update({ status: 'failed', error: message.slice(0, 400), updated_at: new Date().toISOString() })
      .eq('id', rowId);
    return json({ success: false, reason: 'twilio_error', message }, 502);
  }

  await admin
    .from('admin_outbound_calls')
    .update({
      twilio_sid: (twilioJson as { sid?: string })?.sid ?? null,
      status: String((twilioJson as { status?: string })?.status ?? 'queued'),
      updated_at: new Date().toISOString(),
    })
    .eq('id', rowId);

  return json({
    success: true,
    call_id: rowId,
    sid: (twilioJson as { sid?: string })?.sid ?? null,
    status: (twilioJson as { status?: string })?.status ?? 'queued',
    to: target,
  });
}

async function handleOutboundVoice(req: Request, callId: string, admin: ReturnType<typeof createClient>): Promise<Response> {
  const { data } = await admin
    .from('admin_outbound_calls')
    .select('message')
    .eq('id', callId)
    .maybeSingle();
  const msg = String((data as { message?: string | null } | null)?.message ?? '').trim()
    || 'Chamada da Zenith Ride. O administrador pediu para te contactar.';
  const fala = xmlEscape(msg.slice(0, 500));
  return twiml(
    `<Say language="pt-PT" voice="${xmlEscape(TWILIO_VOICE)}">${fala}</Say><Hangup/>`,
  );
}

async function handleOutboundStatus(req: Request, callId: string, admin: ReturnType<typeof createClient>): Promise<Response> {req: Request, callId: string, admin: ReturnType<typeof createClient>): Promise<Response> {
  const params = new URLSearchParams(await req.text());
  const k = new URL(req.url).searchParams.get('k') ?? '';
  if (k !== OUTBOUND_CB_TOKEN) {
    return new Response('forbidden', { status: 403 });
  }
  const status = params.get('CallStatus') ?? '';
  if (callId && status) {
    const update: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
    const err = params.get('ErrorMessage') || params.get('ErrorCode');
    if (err) update.error = String(err).slice(0, 400);
    else if (status === 'completed') update.error = null;
    await admin.from('admin_outbound_calls').update(update).eq('id', callId);
  }
  return new Response(null, { status: 204 });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }

  const url = new URL(req.url);
  let action = url.searchParams.get('action') ?? '';
  if (!action) {
    // `supabase.functions.invoke('twilio-voice', { body: { action: 'call_number' } })`
    // manda a acção no BODY, não na query string. Sem isto caía no default
    // 'call' (handleCall) e devolvia 400 ride_id_required.
    try {
      const peek = await req.clone().json() as { action?: string } | null;
      if (peek && typeof peek.action === 'string' && peek.action.trim()) {
        action = peek.action.trim();
      }
    } catch { /* corpo vazio/inválido — segue o default */ }
    if (!action) action = 'call';
  }
  const callId = url.searchParams.get('call_id') ?? '';
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  try {
    if (action === 'call') return await handleCall(req, admin);
    if (action === 'voice') return await handleVoice(req, callId, admin);
    if (action === 'gather') return await handleGather(req, callId, admin);
    if (action === 'status') return await handleStatus(req, callId, admin);
    if (action === 'diag') return await handleDiag(req, admin);
    if (action === 'call_number') return await handleCallNumber(req, admin);
    if (action === 'outbound_status') return await handleOutboundStatus(req, callId, admin);
    if (action === 'outbound_voice') return await handleOutboundVoice(req, callId, admin);
    return json({ success: false, reason: 'unknown_action' }, 404);
  } catch (err) {
    console.error('[twilio-voice] erro inesperado:', err);
    return json({ success: false, reason: 'internal_error' }, 500);
  }
});
