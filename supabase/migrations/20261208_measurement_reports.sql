-- Applied 2026-12-08 via execute_sql. Two readouts that replace the stopped holdout.
-- Product line = product name with sizes/units removed, so the 1 kg of a bean the bot linked at 250 g counts.

-- 1) Monthly decision rule (Ahmed 2026-10-26; 50% haircut agreed 2026-12-08):
--    profit (40% margin) from products the bot linked to a customer in the 7 days before their order,
--    matched by product line, vs full monthly cost (default 215 SAR/30 days, or Claude spend if higher).
--    Keep if ratio_after_haircut >= 2; two months below -> stop or redesign.
--    select * from bot_value_report('676367158', '2026-11-01', '2026-12-01');
create or replace function public.bot_value_report(p_store text, p_from timestamptz, p_to timestamptz,
  p_full_cost_sar numeric default 215, p_margin numeric default 0.4, p_haircut numeric default 0.5)
returns table(orders_with_bot_products bigint, bot_product_revenue_sar numeric, profit_sar numeric, profit_after_haircut_sar numeric,
              claude_cost_sar numeric, full_cost_sar numeric, chat_sessions bigint, ratio_raw numeric, ratio_after_haircut numeric)
language sql stable set search_path = public as $$
with links as (
  select c.session_id, c.created_at, (regexp_matches(c.messages::text, '/p(\d{5,})', 'g'))[1] as product_id
  from conversations c where c.store_id = p_store and c.created_at >= p_from - interval '7 days' and c.created_at < p_to
    and c.session_id not like 'session_regress_%'
),
norm as (
  select salla_product_id::text as pid,
    trim(regexp_replace(regexp_replace(name, '[0-9٠-٩]+\s*(جرام|جم|غرام|كيلو|كجم|g|kg|ml|مل|حبة|ظرف|كبسولة)?', '', 'gi'), '\s+', ' ', 'g')) as line
  from products where store_id = p_store
),
owner as (select distinct customer_id from orders where store_id = p_store and attribution_method = 'excluded'),
o as (
  select distinct on (salla_order_id) salla_order_id, customer_id, raw_payload,
    coalesce((raw_payload->>'order_date')::timestamptz, event_timestamp) as at
  from orders where store_id = p_store and event_type <> 'backfill' and salla_order_id is not null
  order by salla_order_id, event_timestamp desc
),
ok as (
  select * from o where at >= p_from and at < p_to
    and coalesce(raw_payload->>'status_slug', '') not in ('canceled', 'restored', 'restoring')
    and customer_id not in (select customer_id from owner)
),
hits as (
  select distinct ok.salla_order_id, it->>'product_id' as product_id, (it->>'total')::numeric as total
  from ok cross join lateral jsonb_array_elements(coalesce(ok.raw_payload->'items', '[]')) it
  join norm ni on ni.pid = it->>'product_id'
  join session_identities si on si.store_id = p_store and si.customer_id = ok.customer_id
  join links l on l.session_id = si.session_id and l.created_at <= ok.at and l.created_at >= ok.at - interval '7 days'
  join norm nl on nl.pid = l.product_id and nl.line = ni.line
),
rev as (select coalesce(sum(total), 0) as r from hits),
cost as (
  select coalesce(sum((usage->>'cost_usd')::numeric), 0) * 3.75 as sar, count(distinct session_id) as sessions
  from conversations where store_id = p_store and created_at >= p_from and created_at < p_to and session_id not like 'session_regress_%'
),
f as (select greatest(p_full_cost_sar * extract(epoch from (p_to - p_from)) / (30 * 86400), (select sar from cost)) as full)
select (select count(distinct salla_order_id) from hits), round(rev.r, 0), round(rev.r * p_margin, 0),
  round(rev.r * p_margin * (1 - p_haircut), 0), round(cost.sar, 0), round(f.full, 0), cost.sessions,
  round(rev.r * p_margin / nullif(f.full, 0), 1), round(rev.r * p_margin * (1 - p_haircut) / nullif(f.full, 0), 1)
from rev, cost, f;
$$;
revoke all on function public.bot_value_report(text, timestamptz, timestamptz, numeric, numeric, numeric) from public, anon, authenticated;

-- 2) In-chat A/B readout (store_config.rules.experiment, arm in conversations.usage.ab).
--    select * from ab_report('676367158', 'rec1');
create or replace function public.ab_report(p_store text, p_test text)
returns table(arm text, sessions bigint, with_link bigint, added_to_cart bigint, add_pct numeric, bought_linked bigint, buy_pct numeric, revenue_sar numeric)
language sql stable set search_path = public as $$
with t as (
  select session_id, min(usage->'ab'->>'arm') as arm, min(created_at) as first_at, string_agg(messages::text, ' ') as txt
  from conversations where store_id = p_store and usage->'ab'->>'test' = p_test and session_id not like 'session_regress_%'
  group by session_id having count(distinct usage->'ab'->>'arm') = 1
),
links as (select t.session_id, m[1] as product_id from t cross join lateral regexp_matches(t.txt, '/p(\d{5,})', 'g') m),
norm as (
  select salla_product_id::text as pid,
    trim(regexp_replace(regexp_replace(name, '[0-9٠-٩]+\s*(جرام|جم|غرام|كيلو|كجم|g|kg|ml|مل|حبة|ظرف|كبسولة)?', '', 'gi'), '\s+', ' ', 'g')) as line
  from products where store_id = p_store
),
adds as (select distinct raw_payload->>'session_id' as sid from salla_events where store_id = p_store and event_type = 'widget.cart_add'),
owner as (select distinct customer_id from orders where store_id = p_store and attribution_method = 'excluded'),
o as (
  select distinct on (salla_order_id) salla_order_id, customer_id, raw_payload,
    coalesce((raw_payload->>'order_date')::timestamptz, event_timestamp) as at
  from orders where store_id = p_store and event_type <> 'backfill' and salla_order_id is not null
  order by salla_order_id, event_timestamp desc
),
buys as (
  select distinct t.session_id, o.salla_order_id, (it->>'total')::numeric as total, it->>'product_id' as pid
  from t join session_identities si on si.store_id = p_store and si.session_id = t.session_id
  join o on o.customer_id = si.customer_id and o.at >= t.first_at and o.at <= t.first_at + interval '7 days'
    and coalesce(o.raw_payload->>'status_slug', '') not in ('canceled', 'restored', 'restoring') and o.customer_id not in (select customer_id from owner)
  cross join lateral jsonb_array_elements(coalesce(o.raw_payload->'items', '[]')) it
  join norm ni on ni.pid = it->>'product_id'
  join links l on l.session_id = t.session_id
  join norm nl on nl.pid = l.product_id and nl.line = ni.line
)
select a.arm,
  (select count(*) from t where t.arm = a.arm),
  (select count(distinct l.session_id) from links l join t using (session_id) where t.arm = a.arm),
  (select count(*) from t where t.arm = a.arm and t.session_id in (select sid from adds)),
  round(100.0 * (select count(*) from t where t.arm = a.arm and t.session_id in (select sid from adds)) / nullif((select count(*) from t where t.arm = a.arm), 0), 1),
  (select count(distinct b.session_id) from buys b join t using (session_id) where t.arm = a.arm),
  round(100.0 * (select count(distinct b.session_id) from buys b join t using (session_id) where t.arm = a.arm) / nullif((select count(*) from t where t.arm = a.arm), 0), 1),
  (select round(coalesce(sum(x.total), 0), 0) from (select distinct b.salla_order_id, b.pid, b.total from buys b join t using (session_id) where t.arm = a.arm) x)
from (values ('A'), ('B')) a(arm);
$$;
revoke all on function public.ab_report(text, text) from public, anon, authenticated;
