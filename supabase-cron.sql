-- ════════════════════════════════════════════════════════════════
--  Schedules the update-scores function to run every minute.
--  Run once in: Supabase Dashboard → SQL Editor
--  (Deploy the edge function FIRST — see README "Automating scores")
--
--  Replace the two placeholders below with YOUR values from
--  Project Settings → API (Project URL and the anon/public key).
-- ════════════════════════════════════════════════════════════════
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'wc26-update-scores',
  '* * * * *',   -- every minute
  $$
  select net.http_post(
    url     := 'https://YOUR-PROJECT.supabase.co/functions/v1/update-scores',
    headers := '{"Authorization":"Bearer YOUR-ANON-PUBLIC-KEY"}'::jsonb
  );
  $$
);

-- To pause it later:   select cron.unschedule('wc26-update-scores');
-- To check it's there: select * from cron.job;
-- To see recent runs:  select * from cron.job_run_details order by start_time desc limit 10;
