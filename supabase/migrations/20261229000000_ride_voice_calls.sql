-- ============================================================================
-- Chamadas de voz IA (Twilio) para aviso/segurança do passageiro.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ride_voice_calls (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id       uuid REFERENCES public.rides(id) ON DELETE CASCADE,
  requested_by  uuid,
  target_user_id uuid,
  target_phone  text NOT NULL,
  trigger       text NOT NULL DEFAULT 'manual',
  twilio_sid    text,
  status        text NOT NULL DEFAULT 'queued',
  duration_sec  integer,
  transcript    jsonb NOT NULL DEFAULT '[]'::jsonb,
  emergency     boolean NOT NULL DEFAULT false,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ride_voice_calls_ride_created
  ON public.ride_voice_calls (ride_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ride_voice_calls_sid
  ON public.ride_voice_calls (twilio_sid);

ALTER TABLE public.ride_voice_calls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ride voice calls read participants" ON public.ride_voice_calls;
CREATE POLICY "ride voice calls read participants"
  ON public.ride_voice_calls
  FOR SELECT TO authenticated
  USING (
    requested_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.rides r
      WHERE r.id = ride_voice_calls.ride_id
        AND (r.passenger_id = auth.uid() OR r.driver_id = auth.uid())
    )
    OR public.is_admin_secure()
  );

REVOKE ALL ON TABLE public.ride_voice_calls FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ride_voice_calls TO authenticated;
