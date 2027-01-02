// =============================================================================
// EmergencyContactGate — contacto de emergência ao aceitar a corrida
// =============================================================================
// Quando o motorista aceita, o passageiro (ou motorista) tem de ter um contacto
// de emergência para o SOS conseguir avisar alguém. Aparece uma única vez por
// corrida; pode descartar, mas fica registado o aviso dos Termos e Serviços:
// sem contacto, a Zenith Ride não tem como notificar terceiros.
// =============================================================================
import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useAppStore } from '../store/useAppStore';
import { normalizeAngolanPhone } from '../lib/phone';
import { RideStatus } from '../types';

interface EmergencyContactGateProps {
  rideId?: string;
  status: RideStatus;
}

export default function EmergencyContactGate({ rideId, status }: EmergencyContactGateProps) {
  const { profile, updateProfile } = useAuth();
  const showToast = useAppStore((s) => s.showToast);

  const [dismissedRide, setDismissedRide] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTerms, setShowTerms] = useState(false);

  const emCorrida =
    status === RideStatus.ACCEPTED ||
    status === RideStatus.PICKING_UP ||
    status === RideStatus.IN_PROGRESS;

  const hasContact = Boolean(profile?.emergency_contact_phone?.trim());

  // Reset ao mudar de corrida
  useEffect(() => {
    if (!rideId) return;
    const saved = sessionStorage.getItem(`zr_ec_skip_${rideId}`);
    if (saved === '1') setDismissedRide(rideId);
  }, [rideId]);

  if (!rideId || !emCorrida || hasContact || dismissedRide === rideId) return null;

  const handleSave = async () => {
    const normalized = normalizeAngolanPhone(phone.trim());
    if (!normalized) {
      setError('Número inválido. Usa 9 dígitos e começa com 9 (ex.: 923 111 222).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateProfile({ emergency_contact_phone: normalized });
      showToast('Contacto de emergência guardado.', 'success');
    } catch {
      setError('Não foi possível guardar agora. Tenta outra vez.');
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = () => {
    try { sessionStorage.setItem(`zr_ec_skip_${rideId}`, '1'); } catch { /* ignore */ }
    setDismissedRide(rideId);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Contacto de emergência"
      style={{
        position: 'fixed', inset: 0, zIndex: 4000,
        background: 'rgba(0,0,0,0.78)',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        style={{
          width: '100%', maxWidth: 430,
          maxHeight: 'calc(100vh - 32px)', overflowY: 'auto',
          borderRadius: 34,
          padding: '26px 22px',
          color: '#fff',
          background: 'linear-gradient(160deg, rgba(40,40,44,0.72), rgba(6,6,8,0.86) 45%, rgba(18,18,22,0.78))',
          border: '1px solid rgba(255,255,255,0.16)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(255,255,255,0.10), 0 24px 60px rgba(0,0,0,0.7)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <span className="material-symbols-outlined" style={{ fontSize: 34, color: 'var(--danger-soft)' }}>emergency</span>
          <div>
            <p style={{ margin: 0, fontSize: 10, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.5)' }}>
              Segurança da viagem
            </p>
            <h2 style={{ margin: '4px 0 0', fontSize: 20, fontWeight: 800 }}>
              {showTerms ? 'Antes de continuares' : 'Adiciona um contacto de emergência'}
            </h2>
          </div>
        </div>

        {!showTerms ? (
          <>
            <p style={{ margin: '0 0 16px', fontSize: 13, lineHeight: 1.55, color: 'rgba(255,255,255,0.72)' }}>
              O motorista aceitou a tua corrida. Se precisares de ajuda durante a viagem, a Zenith
              avisa este contacto por chamada, WhatsApp e SMS com a tua localização.
            </p>

            <label htmlFor="ec-gate-phone" style={{ display: 'block', fontSize: 10, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.55)', marginBottom: 8 }}>
              Telefone do contacto de emergência
            </label>
            <input
              id="ec-gate-phone"
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => { setPhone(e.target.value); setError(null); }}
              placeholder="+244 9XX XXX XXX"
              autoComplete="tel"
              style={{ width: '100%', marginBottom: error ? 8 : 14 }}
            />
            {error && (
              <p style={{ margin: '0 0 12px', fontSize: 12, color: '#fca5a5' }}>{error}</p>
            )}

            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || !phone.trim()}
              className="zr-button zr-button--block"
            >
              {saving ? 'A guardar…' : 'Guardar contacto de emergência'}
            </button>

            <button
              type="button"
              onClick={() => setShowTerms(true)}
              className="zr-button zr-button--secondary zr-button--block"
              style={{ marginTop: 10 }}
            >
              Continuar sem contacto
            </button>

            <p style={{ margin: '14px 0 0', fontSize: 11, lineHeight: 1.55, color: 'rgba(255,255,255,0.48)' }}>
              O contacto é opcional. Podes adicioná-lo mais tarde em Perfil → Editar Perfil.
            </p>
          </>
        ) : (
          <>
            <p style={{ margin: '0 0 12px', fontSize: 13, lineHeight: 1.6, color: 'rgba(255,255,255,0.78)' }}>
              Se continuares <strong>sem contacto de emergência</strong>, a Zenith Ride continua a
              registar o alerta e a avisar o painel de segurança, mas <strong>não consegue notificar
              nenhum contacto teu</strong> durante a viagem.
            </p>
            <div
              style={{
                border: '1px solid rgba(255,255,255,0.14)',
                borderRadius: 21,
                padding: '14px 16px',
                background: 'rgba(255,255,255,0.05)',
                fontSize: 12,
                lineHeight: 1.6,
                color: 'rgba(255,255,255,0.72)',
                marginBottom: 16,
              }}
            >
              <strong style={{ display: 'block', marginBottom: 6, color: '#fff' }}>Termos e Serviços — Segurança</strong>
              Ao optar por continuar sem contacto de emergência, declaras que compreendes e aceitas
              que a Zenith Ride não pode notificar terceiros em caso de emergência e que a
              responsabilidade de pedir ajuda directamente (112/113 ou pessoas presentes) é tua.
              Esta cláusula aplica-se a toda a viagem activa.
            </div>

            <button
              type="button"
              onClick={handleSkip}
              className="zr-button zr-button--danger zr-button--block"
            >
              Aceito e continuo sem contacto
            </button>
            <button
              type="button"
              onClick={() => setShowTerms(false)}
              className="zr-button zr-button--secondary zr-button--block"
              style={{ marginTop: 10 }}
            >
              Voltar e adicionar contacto
            </button>
          </>
        )}
      </div>
    </div>
  );
}
