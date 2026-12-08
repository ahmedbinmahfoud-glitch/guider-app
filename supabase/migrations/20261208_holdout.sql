-- Holdout on Drip On (Ahmed, 2026-12-08). One row per visitor + session.
-- arm: control (widget hidden), treatment (widget shown), forced (?guider=test
-- device, shown and left out of the analysis). Joins to orders through
-- session_identities (session -> Salla customer).
create table if not exists public.holdout_visitors (
  store_id   text        not null,
  test       text        not null,
  visitor_id text        not null,
  session_id text        not null,
  arm        text        not null check (arm in ('control', 'treatment', 'forced')),
  first_seen timestamptz not null default now(),
  primary key (store_id, test, visitor_id, session_id)
);
create index if not exists holdout_visitors_session on public.holdout_visitors (store_id, session_id);
alter table public.holdout_visitors enable row level security;
revoke all on public.holdout_visitors from anon, authenticated;

-- Per-arm readout. Unit = visitor (intention to treat by assigned arm).
-- Buyer = a visitor linked to a customer who placed an order after the
-- visitor's first exposure (latest status not canceled/restored).
-- Customers linked to visitors in both arms ("mixed", e.g. two devices) and
-- the owner's own orders (attribution_method 'excluded') are dropped.
create or replace function public.holdout_report(p_store text, p_test text, p_until timestamptz default now())
returns table(arm text, visitors bigint, buyers bigint, conversion_pct numeric, orders bigint,
              aov_sar numeric, revenue_per_visitor_sar numeric, mixed_customers bigint)
language sql stable set search_path = public as $$
with v as (
  select visitor_id, min(arm) as arm, min(first_seen) as first_seen
  from holdout_visitors
  where store_id = p_store and test = p_test and arm in ('control', 'treatment') and first_seen <= p_until
  group by visitor_id having count(distinct arm) = 1
),
vc as (
  select distinct v.visitor_id, v.arm, v.first_seen, si.customer_id
  from v join holdout_visitors hv on hv.store_id = p_store and hv.test = p_test and hv.visitor_id = v.visitor_id
  join session_identities si on si.store_id = p_store and si.session_id = hv.session_id
),
owner as (select distinct customer_id from orders where store_id = p_store and attribution_method = 'excluded'),
mixed as (select customer_id from vc group by customer_id having count(distinct arm) > 1),
o as (
  select distinct on (salla_order_id) salla_order_id, customer_id, total_amount,
    coalesce((raw_payload->>'order_date')::timestamptz, event_timestamp) as at,
    raw_payload->>'status_slug' as slug
  from orders where store_id = p_store and event_type <> 'backfill' and salla_order_id is not null
  order by salla_order_id, event_timestamp desc
),
ok_orders as (
  select o.* from o where coalesce(o.slug, '') not in ('canceled', 'restored', 'restoring') and o.at <= p_until
    and o.customer_id not in (select customer_id from owner) and o.customer_id not in (select customer_id from mixed)
),
vo as (
  select distinct vc.visitor_id, vc.arm, oo.salla_order_id, oo.total_amount
  from vc join ok_orders oo on oo.customer_id = vc.customer_id and oo.at >= vc.first_seen
)
select a.arm,
  (select count(*) from v where v.arm = a.arm),
  (select count(distinct visitor_id) from vo where vo.arm = a.arm),
  round(100.0 * (select count(distinct visitor_id) from vo where vo.arm = a.arm) / nullif((select count(*) from v where v.arm = a.arm), 0), 3),
  (select count(distinct salla_order_id) from vo where vo.arm = a.arm),
  (select round(avg(t), 1) from (select distinct salla_order_id, total_amount t from vo where vo.arm = a.arm) x),
  round((select coalesce(sum(t), 0) from (select distinct salla_order_id, total_amount t from vo where vo.arm = a.arm) x)
        / nullif((select count(*) from v where v.arm = a.arm), 0), 2),
  (select count(*) from mixed)
from (values ('control'), ('treatment')) a(arm);
$$;
revoke all on function public.holdout_report(text, text, timestamptz) from public, anon, authenticated;
