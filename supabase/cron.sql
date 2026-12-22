-- The shop's timer: every 5 minutes the database calls the function, which sends
-- reminders to pay, cancels orders that are not paid in time, and sends cart reminders
-- and the next part of a news broadcast. Run once in the SQL editor
-- after schema.sql. Replace <project-ref> with the project's reference
-- (Settings → General), or keep the URL that is already there.
-- The key never leaves the database: it is made by schema.sql (table shop_kv).

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'shop-cron';

select cron.schedule('shop-cron', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/shop',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := jsonb_build_object('action', 'cron', 'key', (select value from public.shop_kv where key = 'cron_key')),
    timeout_milliseconds := 10000
  );
$$);

-- To stop the timer: select cron.unschedule('shop-cron');
-- To see the last runs: select * from cron.job_run_details order by start_time desc limit 10;
