-- 2026-12-12 (Ahmed): conversations from test devices (?guider=test, logged
-- with usage.test = true) are left out of the reports. Claude cost still
-- counts every turn (it is real spend); sessions and bot-linked products
-- count shoppers only. Attribution in api/index.js skips them too.
-- Before this date test turns carry no flag: on Nalo every turn before its
-- public launch is a test (store in test mode).

CREATE OR REPLACE FUNCTION public.ab_report(p_store text, p_test text)
 RETURNS TABLE(arm text, sessions bigint, with_link bigint, added_to_cart bigint, add_pct numeric, bought_linked bigint, buy_pct numeric, revenue_sar numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
with t as (
  select session_id, min(usage->'ab'->>'arm') as arm, min(created_at) as first_at, string_agg(messages::text, ' ') as txt
  from conversations where store_id = p_store and usage->'ab'->>'test' = p_test and session_id not like 'session_regress_%' and coalesce(usage->>'test', '') <> 'true'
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
$function$;

CREATE OR REPLACE FUNCTION public.bot_value_report(p_store text, p_from timestamp with time zone, p_to timestamp with time zone, p_full_cost_sar numeric DEFAULT 215, p_margin numeric DEFAULT 0.4, p_haircut numeric DEFAULT 0.5)
 RETURNS TABLE(orders_with_bot_products bigint, bot_product_revenue_sar numeric, profit_sar numeric, profit_after_haircut_sar numeric, claude_cost_sar numeric, full_cost_sar numeric, chat_sessions bigint, ratio_raw numeric, ratio_after_haircut numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
with links as (
  select c.session_id, c.created_at, (regexp_matches(c.messages::text, '/p(\d{5,})', 'g'))[1] as product_id
  from conversations c where c.store_id = p_store and c.created_at >= p_from - interval '7 days' and c.created_at < p_to
    and c.session_id not like 'session_regress_%' and coalesce(c.usage->>'test', '') <> 'true'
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
  select coalesce(sum((usage->>'cost_usd')::numeric), 0) * 3.75 as sar,
    count(distinct session_id) filter (where coalesce(usage->>'test', '') <> 'true') as sessions
  from conversations where store_id = p_store and created_at >= p_from and created_at < p_to and session_id not like 'session_regress_%'
),
f as (select greatest(p_full_cost_sar * extract(epoch from (p_to - p_from)) / (30 * 86400), (select sar from cost)) as full)
select (select count(distinct salla_order_id) from hits), round(rev.r, 0), round(rev.r * p_margin, 0),
  round(rev.r * p_margin * (1 - p_haircut), 0), round(cost.sar, 0), round(f.full, 0), cost.sessions,
  round(rev.r * p_margin / nullif(f.full, 0), 1), round(rev.r * p_margin * (1 - p_haircut) / nullif(f.full, 0), 1)
from rev, cost, f;
$function$;
