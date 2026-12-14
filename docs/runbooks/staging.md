# Staging (approved by Ahmed 2026-12-14)

Plan: https://claude.ai/artifact/NFY4agSh7PhegZJWowLvHw — (a) second free Supabase project, (b) at most one staging→main merge a day, on a decision card with both stores' regression results and latency, (c) emergency: `WIDGET_OFF_STORES` at once without waiting; the fix itself still goes through staging.

## Pieces

| Piece | Production | Staging |
|---|---|---|
| Git branch | `main` | `staging` |
| Vercel | production deployment (guider-app.vercel.app) | every Preview deployment; fixed URL of the branch: `guider-app-git-staging-<team>.vercel.app` (deployment protection, `x-vercel-protection-bypass`) |
| Supabase | `cjwrmrpacgqaekvddqvk` | `ihcehtzujpdmhfwufhcv` (guider-staging, free plan, ap-southeast-2) |
| `APP_ENV` | unset | `staging` (Preview target) |

Vercel env (2026-12-14): `SUPABASE_URL`, `SUPABASE_KEY`, `APP_ENV` have separate Preview values pointing at staging. `SALLA_CLIENT_SECRET`, `SALLA_PRIVATE_CLIENT_SECRET`, `SALLA_ACCESS_TOKEN` are production-only, so no Preview can refresh a Salla token even without the code guard. Hobby has no custom environments, so "staging" = all of Preview; feature-branch previews use the staging DB too.

## What `APP_ENV=staging` blocks (api/index.js, lib/alerts.js)

Salla token refresh, catalog sync (cron, chained, webhooks), order backfill, shopper verification, every `/api/salla/*`, `/api/cron/*` and `/api/internal/sync` route, auto-enrichment (Claude spend), Telegram alerts. `httpsGet/httpsPost` refuse Salla and Telegram hosts as a last net. Test: `tests/integration/staging.js` (part of `bash tests/integration/run.sh`; it fails 8 checks if the guard is removed).

## Data

Schema baseline: `supabase/staging/schema.sql` (generated from production 2026-12-14). New migrations run on staging first, on production at the staging→main merge.

Catalog copy (production → staging, read-only on production, no customer data): `scripts/staging-copy.sh <staging-url>` copies `stores` rows **without tokens**, `store_config` and `products` (no `raw`) for Drip On and Nalo through the staging-only `/api/admin/staging-import`. Run it before every staging→main test run (the free project also pauses after 7 days without activity; regression runs keep it awake). Conversations, orders and identities are never copied.

## Flow

1. Work branch → PR into `staging` → regression on the staging URL (`node scripts/regression.js <staging-url> --set=dripon` and `--set=nalo`) → merge into `staging` under the autonomy rule.
2. PR `staging` → `main`, at most once a day: decision card to Ahmed with the change summary, both stores' results and latency vs production.
3. After approval: merge, apply migrations/store_config changes to production, read-only check on production.

Exceptions: emergency kill switch `WIDGET_OFF_STORES` (production env + redeploy) without waiting; Nalo-only changes need Ahmed's approval anyway; docs-only changes go through staging without a regression run.

`scripts/regression.js` now refuses to run without a URL or against guider-app.vercel.app.
