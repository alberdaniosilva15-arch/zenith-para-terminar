import { supabase } from '../lib/supabase';

export interface VoiceCallResult {
  success: boolean;
  reason?: string;
  message?: string;
  to?: string;
  call_id?: string;
}

export async function callPassengerWithAI(
  rideId: string,
  trigger: 'manual' | 'driver_near' = 'manual',
): Promise<VoiceCallResult> {
  try {
    const { data, error } = await supabase.functions.invoke('twilio-voice', {
      body: { ride_id: rideId, trigger },
    });

    if (error) {
      let payload: VoiceCallResult | null = null;
      try {
        const ctx = (error as { context?: Response }).context;
        if (ctx && typeof ctx.json === 'function') payload = await ctx.json();
      } catch {
        /* ignore */
      }
      return payload ?? { success: false, reason: 'invoke_failed', message: error.message };
    }

    const result = (data ?? {}) as VoiceCallResult;
    return result;
  } catch (err) {
    return {
      success: false,
      reason: 'network_error',
      message: err instanceof Error ? err.message : 'Falha de rede ao ligar.',
    };
  }
}

export function describeVoiceCallError(result: VoiceCallResult): string {
  switch (result.reason) {
    case 'twilio_not_configured':
      return 'Chamadas ainda não configuradas (credenciais Twilio em falta).';
    case 'recent_call':
      return result.message || 'Já foi feita uma chamada há menos de 90 segundos.';
    case 'no_target_phone':
      return 'Sem número de telefone para ligar.';
    case 'not_authenticated':
    case 'invalid_token':
      return 'Sessão expirada. Volta a entrar.';
    case 'ride_not_found':
      return 'Corrida não encontrada.';
    case 'not_participant':
      return 'Não tens permissão para ligar sobre esta corrida.';
    case 'twilio_error': {
      const msg = result.message ?? '';
      if (/verified|trial/i.test(msg)) {
        return 'Número ainda não verificado na conta Twilio trial.';
      }
      return msg || 'A Twilio recusou a chamada.';
    }
    default:
      return result.message || 'Não foi possível iniciar a chamada.';
  }
}

export interface CustomCallResult {
  success: boolean;
  reason?: string;
  message?: string;
  to?: string;
  sid?: string | null;
  status?: string;
}

/** Kaze admin: liga via Twilio para um número específico. */
export async function callPhoneNumber(params: {
  phoneNumber: string;
  message?: string;
  purpose?: string;
}): Promise<CustomCallResult> {
  try {
    const { data, error } = await supabase.functions.invoke('twilio-voice', {
      body: {
        action: 'call_number',
        phone_number: params.phoneNumber,
        message: params.message,
        purpose: params.purpose ?? 'kaze_admin',
      },
    });
    if (error) {
      let payload: CustomCallResult | null = null;
      try {
        const ctx = (error as { context?: Response }).context;
        if (ctx && typeof ctx.json === 'function') payload = await ctx.json();
      } catch { /* ignore */ }
      return payload ?? { success: false, reason: 'invoke_failed', message: error.message };
    }
    return (data ?? { success: false }) as CustomCallResult;
  } catch (err) {
    return {
      success: false,
      reason: 'network_error',
      message: err instanceof Error ? err.message : 'Falha de rede ao ligar.',
    };
  }
}
