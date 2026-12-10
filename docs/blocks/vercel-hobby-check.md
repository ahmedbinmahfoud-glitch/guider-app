# Vercel Hobby check before the Nalo install (2026-12-08)

Ahmed's decision: stay on Hobby until there is real load. Checked against the code and the project settings (Vercel API: plan `hobby`, fluid compute on, default function timeout 300 s, region iad1).

| Part | Depends on Pro? | Detail |
|---|---|---|
| Function duration | No | `api/index.js` maxDuration 300 s (2026-12-10; Hobby with fluid compute allows 300 s, the project default). Was 30 s, then 60 s. |
| Catalog sync (install + daily + webhooks) | No, but shaped by Vercel's loop limit | Vercel answers 508 after ~6 chained self-calls (seen on Nalo, 3,340 products, 2026-12-10), so runs last 200 s (≈ 30 pages each; Nalo = 2 hops). |
| (old note) Catalog sync | No | Install: 8 s inline, then signed `/api/internal/sync` self-calls of 20 s each (`waitUntil`), no cron involved. Live changes come through `product.*` webhooks. The daily full sync runs in the existing daily cron. |
| Enrichment (≈ 2,300 Nalo products) | No | Chained signed `/api/internal/enrich` runs (20 s chunks), started by the sync. The pace is set by our own cap (500/day ⇒ ≈ 5 days), not by the plan. A stalled chain is restarted by the daily cron: worst case one lost day, never lost work. |
| Token refresh | No | Daily cron; refresh window 5 days. Hobby runs it at some point within the scheduled hour, which is enough. |
| Alerts | **Partly** | Immediate alerts (Anthropic credit, uninstall, every `bot.error` stored) do not need a cron. Periodic checks (≥3 errors, widget missing, latency, sync/enrich failures) run once a day in the daily cron, not every 15 min (Hobby allows daily crons only). Effect: a silent outage can go unnoticed up to ~24 h. |
| Logs | Weak | Hobby keeps runtime logs for 1 hour; errors that matter are stored in `salla_events`, so diagnosis does not depend on Vercel logs. |
| Holdout (new) | No | One extra call per visitor session per day (`/api/holdout-seen`). |

Risks that are not technical:
- Vercel's Hobby plan is for non-commercial use under its terms. Two commercial stores on it is a standing risk (the account can be paused). This is Ahmed's decision; recorded here.

Cheap fix for the alerts gap without Pro (not done, agent's next step if wanted): a Supabase `pg_cron` job calling `/api/cron/alerts` every 15 min. `CRON_SECRET` is not set today, so `/api/cron/alerts` is open to anyone (grouping and cooldowns limit the noise); the proper version sets `CRON_SECRET` in Vercel and in Supabase Vault, which only Ahmed can do.
