# Nalo install day: Sunday 2026-12-06 (private app 1670010202)

Nalo's Salla store id is **71470216** (read from the storefront's `salla.config`, `store.id`). There is no export step: the bot reads the live catalog via the app. The team fixes prices in the store itself and **hides** any product with a wrong price or quantity until it is fixed. Hidden products never reach the bot.

## Done in advance (2026-12-03)
- `store_config` row for `71470216` seeded from `docs/merchants/nalo-config.json` + `nalo-playbook.md`: vertical `perfume`, persona Arij, contacts, store facts.
- Production env: `TOOLS_STORES=676367158,71470216` and `CART_ALL_STORES=676367158,71470216`. These take effect with the next production deploy, before Sunday. Nalo gets the same tools, memory and cart button as Drip On. No holdout, per Ahmed's 2026-10-26 decision.
- Automatic enrichment (#52) starts by itself when the first full sync ends, because the store's vertical is `perfume`.
- Alerts (#54) cover Nalo automatically: errors, widget presence, sync and enrich failures, latency.

## Test mode (Ahmed, 2026-12-03)
Nalo installs in test mode: production `WIDGET_TEST_ONLY_STORES=71470216`. Visitors don't see the widget. Ahmed sees it on any device after opening `https://naloksa.com/?guider=test` once (`?guider=off` to stop).
Open to everyone only on Ahmed's decision, after all three hold:
1. Enrichment ≥ 95% of visible available products.
2. The Nalo regression on the live catalog passes.
3. Latency is under 8 s.

Then remove `71470216` from the env and redeploy.

## Saturday 2026-12-05
1. ~~Ahmed upgrades Vercel to Pro~~ — cancelled 2026-12-08 (Ahmed: stay on Hobby until real load). Nothing in the install needs Pro; see `docs/blocks/vercel-hobby-check.md`. Alerts run once a day inside the daily cron.
3. **Ahmed:** confirms Salla has activated Nalo on the private app. Salla's 2026-10-12 terms require the store link, a commercial register showing the same owner as Drip On, and Nalo's own coupon. Without this the install link will not work for Nalo.
4. **Agent:** confirms the Telegram alerts work (test message), if the token is set.

## Sunday: steps (start in the morning, not late)
1. **Ahmed:** installs the private app on naloksa.com from the private install link, logged in as Nalo's owner.
2. **Agent verifies (≈ 10 min):**
   - `stores` row `71470216`: `salla_app='private'`, active, token present, `store_domain` = naloksa.com.
   - Sync: the authorize webhook syncs 8 s inline, then chained `/api/internal/sync` runs follow. `salla_events` shows `catalog.sync_done` with ≈ 2,300 products; hidden ones are stored but excluded from the bot.
   - Enrichment: `catalog.enrich_running`, then `catalog.enrich_done` events. Available visible products go first: ≈ 400 in ≈ 10–15 min. The rest follow at ≤ 500/day.
   - Spot check: 10 products' prices in `products` equal the storefront.
3. **Agent verifies the storefront:**
   - The page loads `snippets/prod/1670010202/...`.
   - The widget appears once, with Arij's texts.
4. **Ahmed:** 3–5 real questions on the storefront. Examples: a perfume by name, "something like Bleu de Chanel", a gift under 300 SAR, a product page question.
   - **Agent:** checks `conversations` rows under `71470216`, the tool calls, that prices match, and that links are live.
5. **Agent, after install:** rebuilds the Nalo regression set (30 cases) on the live catalog. Ahmed's 2026-12-02 decision: the old set was built on the October export. Runs it on Preview with `--max-ms=8000`.
   - Preview then maps `https://naloksa.com` → `71470216` (env `EXTRA_ORIGINS`) and includes it in `TOOLS_STORES`.
6. **Later, needs Ahmed's approval:** delete the staging rows `store_id='nalo'` (2,296 products + config). This is a production data deletion.

## Watch (first 48 h)
- Enrichment coverage of visible available products reaches ≥ 95% (cron alert below that).
- Cost per session vs Drip On (≈ 0.6 SAR/session in November). Nalo's traffic is unknown. There is no per-store cost cap yet, so check daily spend on day 1.
- `widget.perfume_request` events and the request WhatsApp link.

## Rollback
- Bot misbehaving: remove `71470216` from `TOOLS_STORES` and redeploy. The bot then falls back to prompt mode, which has no perfume catalog, so prefer the next option.
- Hiding the widget: set env `WIDGET_OFF_STORES=71470216` on production and redeploy. `/api/widget-config` then returns `disabled` (the widget hides within ≈ 5 min, the config cache) and chat answers 503. The Salla app stays installed.
- Never uninstall the app as a quick fix (Salla's terms): contact Salla.
