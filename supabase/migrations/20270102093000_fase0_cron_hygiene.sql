-- Fase 0 — higiene de cron / pg_net que saturava o Postgres Nano
-- Aplicada manualmente em 2026-01-02 via MCP (execute_sql). Este ficheiro mantém
-- o repositório fiel ao que ficou na BD; é idempotente.
--
-- 1. Remove o job duplicado cleanup_expired_posts (o cleanup-expired-posts já
--    apaga os posts expirados com `expires_at < now()`; NULL nunca entra).
-- 2. Funde os 3 jobs por minuto (dispatch-timeout-handler, sos-escalation,
--    notifications_outbox_worker) num só (`zenith-minute-tick`) para reduzir
--    arranques de background workers (max_worker_processes = 6 no Nano) e
--    só faz o POST às edge functions quando há trabalho real.
-- 3. Lê o segredo do Vault em runtime em vez de o ter embutido no comando
--    (limpeza_audio_panico e notifications-worker antigos).
-- 4. Retenção do histórico de cron: 7 → 2 dias.
-- 5. VACUUM diário das tabelas de infraestrutura (net._http_response e
--    cron.job_run_details), que acumulavam 13 MB / 31 MB de bloat.

DO $mig$
BEGIN
  -- 1. Duplicado fora
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup_expired_posts') THEN
    PERFORM cron.unschedule('cleanup_expired_posts');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cleanup-expired-posts') THEN
    PERFORM cron.unschedule('cleanup-expired-posts');
  END IF;
  PERFORM cron.schedule(
    'cleanup-expired-posts',
    '*/15 * * * *',
    'DELETE FROM public.posts WHERE expires_at < now()'
  );

  -- 2. Jobs por minuto antigos fora
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dispatch-timeout-handler') THEN
    PERFORM cron.unschedule('dispatch-timeout-handler');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'sos-escalation-a-cada-minuto') THEN
    PERFORM cron.unschedule('sos-escalation-a-cada-minuto');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notifications_outbox_worker') THEN
    PERFORM cron.unschedule('notifications_outbox_worker');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'zenith-minute-tick') THEN
    PERFORM cron.unschedule('zenith-minute-tick');
  END IF;

  PERFORM cron.schedule(
    'zenith-minute-tick',
    '* * * * *',
    $cmd$
    DO $corpo$
    DECLARE
      v_erros text := '';
      v_segredo text;
      v_sos boolean;
      v_outbox boolean;
      v_ride_id uuid;
    BEGIN
      -- Dispatch timeout (saída da fila de notificações ao motorista)
      BEGIN
        FOR v_ride_id IN
          WITH expired AS (
            UPDATE public.driver_notifications
            SET notif_status = 'expired'
            WHERE notif_status = 'pending'
              AND expires_at < NOW()
            RETURNING ride_id
          )
          SELECT DISTINCT e.ride_id
          FROM expired e
          INNER JOIN public.rides r ON r.id = e.ride_id AND r.status = 'searching'
        LOOP
          PERFORM public.re_dispatch_ride(v_ride_id);
        END LOOP;
      EXCEPTION WHEN OTHERS THEN
        v_erros := v_erros || 'dispatch:' || SQLERRM || '; ';
      END;

      -- SOS só corre se houver corrida em curso, escada aberta ou alerta por notificar
      SELECT
        EXISTS (SELECT 1 FROM public.rides WHERE status = 'in_progress')
        OR EXISTS (SELECT 1 FROM public.ride_safety_checks
                   WHERE estado IN ('pergunta','alerta_admin','whatsapp_enviado'))
        OR EXISTS (
          SELECT 1 FROM public.panic_alerts
          WHERE contact_notified_at IS NULL
            AND (status = 'active'
                 OR (contact_attempts < 3 AND created_at >= now() - interval '6 hours'))
        )
      INTO v_sos;

      -- Worker de notificações só corre se houver linha pendente vencida ou em processamento
      SELECT EXISTS (
        SELECT 1 FROM public.notifications_outbox
        WHERE status = 'processing'
           OR (status = 'pending' AND COALESCE(next_retry_at, created_at) <= now())
      ) INTO v_outbox;

      IF v_sos OR v_outbox THEN
        SELECT decrypted_secret INTO v_segredo
        FROM vault.decrypted_secrets
        WHERE name = 'cron_secret'
        LIMIT 1;

        IF v_segredo IS NULL OR v_segredo = '' THEN
          v_erros := v_erros || 'cron_secret em falta no Vault; ';
        ELSE
          IF v_sos THEN
            PERFORM net.http_post(
              url := 'https://mhahnhnsaquqgqvnnwld.supabase.co/functions/v1/sos-escalation',
              headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',v_segredo),
              body := '{}'::jsonb,
              timeout_milliseconds := 10000
            );
          END IF;
          IF v_outbox THEN
            PERFORM net.http_post(
              url := 'https://mhahnhnsaquqgqvnnwld.supabase.co/functions/v1/notifications-worker',
              headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',v_segredo),
              body := '{}'::jsonb,
              timeout_milliseconds := 10000
            );
          END IF;
        END IF;
      END IF;

      IF v_erros <> '' THEN
        RAISE EXCEPTION 'zenith-minute-tick: %', v_erros;
      END IF;
    END
    $corpo$;
    $cmd$
  );

  -- 3. limpeza_audio_panico sem segredo embutido
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'limpeza_audio_panico') THEN
    PERFORM cron.unschedule('limpeza_audio_panico');
  END IF;
  PERFORM cron.schedule(
    'limpeza_audio_panico',
    '0 3 * * *',
    $cmd$
    DO $corpo$
    DECLARE
      v_segredo text;
    BEGIN
      SELECT decrypted_secret INTO v_segredo
      FROM vault.decrypted_secrets
      WHERE name = 'cron_secret'
      LIMIT 1;

      IF v_segredo IS NULL OR v_segredo = '' THEN
        RAISE EXCEPTION 'cron_secret em falta no Vault';
      END IF;

      PERFORM net.http_post(
        url := 'https://mhahnhnsaquqgqvnnwld.supabase.co/functions/v1/sos-escalation?tarefa=limpar-audio',
        headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',v_segredo),
        body := '{}'::jsonb,
        timeout_milliseconds := 30000
      );
    END
    $corpo$;
    $cmd$
  );

  -- 4. Retenção do histórico de cron: 2 dias
  PERFORM cron.schedule(
    'purge_cron_history_daily',
    '15 4 * * *',
    'SELECT public.purge_cron_history(2)'
  );

  -- 5. Vacuum diário das tabelas de infraestrutura
  PERFORM cron.schedule(
    'vacuum-infra-tables-daily',
    '25 4 * * *',
    'VACUUM (ANALYZE) net._http_response, cron.job_run_details'
  );
END
$mig$;
