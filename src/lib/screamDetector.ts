// =============================================================================
// screamDetector.ts — Detecta gritos (Web Audio API) e Wake-Word "Socorro" (SpeechRecognition)
// =============================================================================

const SCREAM_THRESHOLD = 0.85;    // 0-1 normalizado, 0.85 = muito alto
const SCREAM_DURATION_MS = 800;   // Deve manter-se alto por 800ms para confirmar
const COOLDOWN_MS = 30_000;       // Após detectar, espera 30s antes de detectar novamente

type ScreamCallback = (motivo: string) => void;

export interface ScreamDetectorHandle {
  stop: () => void;
}

export interface OpcoesDetector {
  /**
   * Liga o wake-word por voz ("socorro", "ajuda").
   *
   * ⚠️ `SpeechRecognition` com `continuous = true` **envia o áudio do microfone
   * para os servidores da Google**, continuamente. Por isso é opcional e só se
   * liga quando há corrida a decorrer — quando há mesmo alguém a ouvir-te.
   *
   * A detecção por amplitude (`AnalyserNode`) é 100 % local e não sai do
   * telemóvel. É essa que fica sempre armada, desde que o app abre.
   */
  voz?: boolean;
}

export function startScreamDetection(
  onScream: ScreamCallback,
  opcoes: OpcoesDetector = {},
): ScreamDetectorHandle | null {
  let active = true;
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let animFrameId: number | null = null;
  let screamStartTime: number | null = null;
  let lastTriggerTime = 0;
  let recognition: any = null;

  const trigger = (reason: string) => {
    const now = Date.now();
    if (now - lastTriggerTime >= COOLDOWN_MS) {
      lastTriggerTime = now;
      console.warn(`[ScreamDetector] 🆘 ${reason} DETECTADO`);
      onScream(reason);
    }
  };

  let retryAudioArmed = false;

  const initAudio = async () => {
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!active) { stream.getTracks().forEach(t => t.stop()); return; }

      audioCtx = new AudioContext();
      // ⚠️ Sem gesto do utilizador o browser cria o AudioContext SUSPENSO.
      // Num contexto suspenso o AnalyserNode devolve zeros e o grito nunca
      // é detectado. Retoma-se já e, se o browser recusar, fica um ouvinte
      // de gesto para retomar ao primeiro toque.
      if (audioCtx.state === 'suspended') {
        try { await audioCtx.resume(); } catch { /* retoma no gesto */ }
      }
      if (audioCtx.state === 'suspended') {
        const retomar = () => { audioCtx?.resume().catch(() => {}); };
        window.addEventListener('pointerdown', retomar, { once: true });
        window.addEventListener('touchstart', retomar, { once: true });
        window.addEventListener('keydown', retomar, { once: true });
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const detect = () => {
        if (!active) return;
        analyser.getByteTimeDomainData(dataArray);

        let maxAmplitude = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const sample = dataArray[i];
          if (sample === undefined) continue;
          const amplitude = Math.abs(sample - 128) / 128;
          if (amplitude > maxAmplitude) maxAmplitude = amplitude;
        }

        const now = Date.now();
        if (maxAmplitude >= SCREAM_THRESHOLD) {
          if (screamStartTime === null) {
            screamStartTime = now;
          } else if (now - screamStartTime >= SCREAM_DURATION_MS) {
            trigger(`GRITO (Amplitude: ${maxAmplitude.toFixed(2)})`);
            screamStartTime = null;
          }
        } else {
          screamStartTime = null;
        }

        animFrameId = requestAnimationFrame(detect);
      };

      detect();
    } catch (err) {
      console.warn('[ScreamDetector] Sem acesso ao microfone (Web Audio):', err);
      // A permissão pode ter sido pedida antes de qualquer toque. Tenta outra
      // vez no primeiro gesto, enquanto o detector ainda está activo.
      if (!retryAudioArmed && active) {
        retryAudioArmed = true;
        const tentar = () => {
          retryAudioArmed = false;
          if (active && !stream) void initAudio();
        };
        window.addEventListener('pointerdown', tentar, { once: true });
        window.addEventListener('touchstart', tentar, { once: true });
        window.addEventListener('keydown', tentar, { once: true });
      }
    }
  };

  const initSpeech = () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return;

    recognition = new SpeechRec();
    recognition.continuous = true;
    recognition.interimResults = true;
    // Português de PORTUGAL, não do Brasil. Angola fala português europeu
    // (vocabulário, pronúncia e ortografia). O Chrome não tem `pt-AO`; `pt-PT`
    // é o mais próximo e reconhece muito melhor "socorro" dito por um angolano
    // do que `pt-BR`. Antes estava `pt-BR`.
    recognition.lang = 'pt-PT';

    recognition.onresult = (event: any) => {
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        const resultado = event.results[i];

        // ⚠️ Só resultados FINAIS. Com `interimResults = true` o reconhecedor
        // emite transcrições provisórias que muda a seguir — "obrigado pela
        // ajuda" aparece primeiro como "ajuda" e só depois ganha contexto.
        // Agir sobre o provisório dava alarmes falsos a partir de conversa
        // normal dentro do carro. O resultado final já é a frase fechada.
        if (!resultado.isFinal) continue;

        const transcript = String(resultado[0]?.transcript ?? '').trim().toLowerCase();
        if (
          transcript.includes('socorro') ||
          transcript.includes('ajuda') ||
          transcript.includes('emergência') ||
          transcript.includes('emergencia') ||
          transcript.includes('polícia') ||
          transcript.includes('policia') ||
          transcript.includes('assalto') ||
          transcript.includes('help')
        ) {
          trigger(`WAKE-WORD "${transcript}"`);
        }
      }
    };

    recognition.onend = () => {
      if (active) {
        setTimeout(() => {
          try { recognition.start(); } catch { /* ignorado */ }
        }, 1000);
      }
    };

    try {
      recognition.start();
    } catch {
      // Sem gesto o Chrome pode recusar o arranque. Tenta no próximo toque.
      const tentar = () => {
        if (active) { try { recognition.start(); } catch { /* ignorado */ } }
      };
      window.addEventListener('pointerdown', tentar, { once: true });
      window.addEventListener('touchstart', tentar, { once: true });
    }
  };

  // A amplitude é LOCAL — nada sai do telemóvel. Fica sempre armada.
  initAudio();

  // O reconhecimento de voz passa pela Google. Só entra quando há corrida.
  if (opcoes.voz) initSpeech();

  return {
    stop: () => {
      active = false;
      if (animFrameId !== null) cancelAnimationFrame(animFrameId);
      if (stream) stream.getTracks().forEach(t => t.stop());
      if (audioCtx) audioCtx.close().catch(() => {});
      if (recognition) {
        recognition.onend = null;
        recognition.stop();
      }
    },
  };
}
