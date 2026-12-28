# Background jobs

Vercel freezes the API between requests, so work that has to happen on its own is started by a
scheduler calling a secret-protected address on the live site.

| Address | How often | What it does |
|---|---|---|
| `/api/internal/frequent-sweep` | every 5 minutes, from GitHub Actions (`.github/workflows/background-jobs.yml`) | asks Monime about cash-outs still waiting, resends ones it never answered (same idempotency key, so nothing is paid twice), pays out the 15% refund holds that came due, retries "paid" messages to shops such as ABU, and runs the money check when its 15-minute turn has come |
| `/api/internal/rail-sweep` | daily at 06:00, from Vercel Cron (`vercel.json`) | the same jobs, plus the full money check and removing ID photos past their keep date |

Both need `Authorization: Bearer <CRON_SECRET>`; without it they answer 404.

Only one run does the work at a time, across all server instances. A run that starts while
another is going answers `{"skipped": true, ...}` and does nothing. The lease is a row in
`guard_state` (key `jobs:quick`) and frees itself after 4 minutes if a run dies. Each job is also
safe by itself if two ever met: webhook deliveries and refund holds are claimed with row locks,
and payouts are resent with their original idempotency key.

## One-time setup

1. In Vercel, check that **Settings → Environment Variables** has `CRON_SECRET` (16+ characters).
   The daily cron already uses it.
2. In GitHub: **repository → Settings → Secrets and variables → Actions → New repository secret**.
   Name it `CRON_SECRET` and paste the same value as in Vercel.
3. Run it once by hand: **Actions → Background jobs every 5 minutes → Run workflow**. The run's log
   ends with a line like `{"skipped":false,"settled":0,"resent":0,"refundHolds":{"shops":0,"amount":0},"webhooks":0}`.

Until the secret is added, each run only shows a warning. If the secret is wrong, runs fail with
404 and GitHub emails about it.

To point it at another address (a staging site), add a repository **variable** `ANBARR_SITE_URL`.

## Things to know

- GitHub can start scheduled runs a few minutes late when it is busy, so "every 5 minutes" is
  sometimes every 10 to 15. That is still far better than once a day.
- GitHub turns off schedules in a public repository after 60 days with no commits. It emails first,
  and **Actions → Background jobs every 5 minutes → Enable workflow** turns it back on.

## Other schedulers

Any of these can replace the GitHub workflow. Use only one, or turn the workflow off.

**Vercel Pro.** Pro allows cron jobs down to every minute (the free Hobby plan allows only daily
ones, and a deploy with a more frequent cron fails there). Add to `crons` in `vercel.json`:

```json
{ "path": "/api/internal/frequent-sweep", "schedule": "*/5 * * * *" }
```

**Supabase pg_cron.** Runs on time to the minute, inside the database. In the Supabase dashboard,
turn on the `pg_cron` and `pg_net` extensions under **Database → Extensions**, then in the SQL
editor (put the real secret in place of `PASTE_CRON_SECRET_HERE`, and do not save it in a file):

```sql
select vault.create_secret('PASTE_CRON_SECRET_HERE', 'anbarr_cron_secret');

select cron.schedule('anbarr-frequent-sweep', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://anbarrpay.com/api/internal/frequent-sweep',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'anbarr_cron_secret')
    ),
    timeout_milliseconds := 60000
  );
$$);
```

To stop it: `select cron.unschedule('anbarr-frequent-sweep');`
