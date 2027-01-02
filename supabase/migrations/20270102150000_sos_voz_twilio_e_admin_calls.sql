-- =============================================================================
-- ZENITH RIDE — SOS: chamada de voz Twilio ao contacto + Kaze admin call log
-- Data: 2027-01-02
--   • panic_alerts: guarda o SID/estado da chamada de voz (primeiro canal do SOS)
--   • admin_outbound_calls: auditoria das chamadas pedidas pelo Kaze admin
-- =============================================================================

ALTER TABLE public.panic_alerts
  ADD COLUMN IF NOT EXISTS contact_call_sid    TEXT,
  ADD COLUMN IF NOT EXISTS contact_call_status TEXT,
  ADD COLUMN IF NOT EXISTS contact_called_at   TIMESTAMPTZ;

COMMENT ON COLUMN public.panic_alerts.contact_call_sid IS
  'Twilio Call SID da chamada de voz feita ao contacto de emergência.';
COMMENT ON COLUMN public.panic_alerts.contact_call_status IS
  'Estado devolvido pelo Twilio (queued, ringing, in-progress, completed, failed...).';
COMMENT ON COLUMN public.panic_alerts.contact_called_at IS
  'Quando a chamada de voz ao contacto foi iniciada.';

CREATE TABLE IF NOT EXISTS public.admin_outbound_calls (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_email TEXT,
  to_number       TEXT NOT NULL,
  message         TEXT,
  purpose         TEXT,
  twilio_sid      TEXT,
  status          TEXT NOT NULL DEFAULT 'queued',
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_outbound_calls_created_at
  ON public.admin_outbound_calls (created_at DESC);

ALTER TABLE public.admin_outbound_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_outbound_calls FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_outbound_calls TO authenticated;
GRANT ALL ON TABLE public.admin_outbound_calls TO service_role;

DROP POLICY IF EXISTS admin_outbound_calls_select_admin ON public.admin_outbound_calls;
CREATE POLICY admin_outbound_calls_select_admin
  ON public.admin_outbound_calls FOR SELECT TO authenticated
  USING (public.is_admin_secure());
