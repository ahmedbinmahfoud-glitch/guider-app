-- Chat holdout on Drip On (Ahmed, 2026-12-10). Unit = a session that sent at
-- least one chat message; arm in conversations.usage->chat_holdout (control
-- got a fixed reply pointing to the store's WhatsApp, treatment got the bot).
-- Buyer = a session linked (session_identities, verified or not) to a customer
-- who placed an order within 7 days after the session's first message.
-- Dropped: canceled/restored orders, the owner's orders, customers linked to
-- sessions in both arms. Only sessions whose 7-day window has closed by
-- p_until count, so the readout never mixes complete and partial windows.
create or replace function public.chat_holdout_report(p_store text, p_test text, p_until timestamptz default now())
returns table(arm text, sessions bigint, buyers bigint, conversion_pct numeric, orders bigint,
              revenue_sar numeric, revenue_per_session_sar numeric, mixed_customers bigint)
language sql stable set search_path = public as $$
with s as (
  select session_id, min(usage->'chat_holdout'->>'arm') as arm, min(created_at) as t0
  from conversations
  where store_id = p_store and usage->'chat_holdout'->>'test' = p_test
    and usage->'chat_holdout'->>'arm' in ('control', 'treatment')
  group by session_id having count(distinct usage->'chat_holdout'->>'arm') = 1
),
sw as (select * from s where t0 <= p_until - interval '7 days'),
sc as (
  select distinct sw.session_id, sw.arm, sw.t0, si.customer_id
  from sw join session_identities si on si.store_id = p_store and si.session_id = sw.session_id
),
owner as (select distinct customer_id from orders where store_id = p_store and attribution_method = 'excluded'),
mixed as (select customer_id from sc group by customer_id having count(distinct arm) > 1),
o as (
  select distinct on (salla_order_id) salla_order_id, customer_id, total_amount,
    coalesce((raw_payload->>'order_date')::timestamptz, event_timestamp) as at,
    raw_payload->>'status_slug' as slug
  from orders where store_id = p_store and event_type <> 'backfill' and salla_order_id is not null
  order by salla_order_id, event_timestamp desc
),
ok_orders as (
  select o.* from o where coalesce(o.slug, '') not in ('canceled', 'restored', 'restoring')
    and o.customer_id not in (select customer_id from owner) and o.customer_id not in (select customer_id from mixed)
),
so as (
  select distinct sc.session_id, sc.arm, oo.salla_order_id, oo.total_amount
  from sc join ok_orders oo on oo.customer_id = sc.customer_id and oo.at >= sc.t0 and oo.at < sc.t0 + interval '7 days'
)
select a.arm,
  (select count(*) from sw where sw.arm = a.arm),
  (select count(distinct session_id) from so where so.arm = a.arm),
  round(100.0 * (select count(distinct session_id) from so where so.arm = a.arm) / nullif((select count(*) from sw where sw.arm = a.arm), 0), 2),
  (select count(distinct salla_order_id) from so where so.arm = a.arm),
  (select coalesce(sum(t), 0) from (select distinct salla_order_id, total_amount t from so where so.arm = a.arm) x),
  round((select coalesce(sum(t), 0) from (select distinct salla_order_id, total_amount t from so where so.arm = a.arm) x)
        / nullif((select count(*) from sw where sw.arm = a.arm), 0), 2),
  (select count(*) from mixed)
from (values ('control'), ('treatment')) a(arm);
$$;
revoke all on function public.chat_holdout_report(text, text, timestamptz) from public, anon, authenticated;
