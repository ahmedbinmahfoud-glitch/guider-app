-- Staging baseline schema (generated 2026-12-14 from production cjwrmrpacgqaekvddqvk
-- via pg_catalog: tables, constraints, indexes, view, report functions).
-- Applied to the staging project (guider-staging, ihcehtzujpdmhfwufhcv).
-- From now on every migration in supabase/migrations runs on staging first,
-- then on production with the staging→main merge.
create extension if not exists pgcrypto;

create sequence if not exists public.orders_id_seq;
create sequence if not exists public.salla_events_id_seq;

create table if not exists public.alert_state (
  key text not null,
  active boolean default false not null,
  last_sent_at timestamp with time zone,
  suppressed integer default 0 not null,
  fails integer default 0 not null,
  last_value jsonb,
  updated_at timestamp with time zone default now() not null
);
create table if not exists public.conversations (
  id uuid default gen_random_uuid() not null,
  session_id text not null,
  store_id text default 'dripon'::text,
  messages jsonb not null,
  recommendation text,
  reached_recommendation boolean default false,
  drop_off_step text,
  created_at timestamp with time zone default now(),
  usage jsonb,
  latency_ms integer
);
create table if not exists public.holdout_visitors (
  store_id text not null,
  test text not null,
  visitor_id text not null,
  session_id text not null,
  arm text not null,
  first_seen timestamp with time zone default now() not null
);
create table if not exists public.orders (
  id bigint default nextval('orders_id_seq'::regclass) not null,
  created_at timestamp with time zone default now(),
  store_id text default 'dripon'::text,
  event_type text not null,
  event_timestamp timestamp with time zone,
  salla_order_id text,
  salla_order_reference text,
  customer_id text,
  customer_email text,
  customer_phone text,
  customer_name text,
  customer_city text,
  total_amount numeric(10,2),
  currency text default 'SAR'::text,
  shipping_cost numeric(10,2),
  order_status text,
  payment_status text,
  payment_method text,
  items_count integer,
  product_names text[],
  session_id text,
  attribution_method text,
  attribution_confidence text,
  raw_payload jsonb
);
create table if not exists public.products (
  store_id text not null,
  salla_product_id text not null,
  name text,
  sku text,
  type text,
  status text,
  is_available boolean,
  quantity integer,
  price numeric,
  regular_price numeric,
  sale_price numeric,
  currency text,
  url text,
  image text,
  brand text,
  categories jsonb default '[]'::jsonb not null,
  options jsonb default '[]'::jsonb not null,
  description text,
  metadata jsonb default '{}'::jsonb not null,
  raw jsonb,
  synced_at timestamp with time zone default now() not null,
  removed_at timestamp with time zone,
  content_hash text
);
create table if not exists public.salla_events (
  id bigint default nextval('salla_events_id_seq'::regclass) not null,
  created_at timestamp with time zone default now(),
  store_id text default 'dripon'::text,
  event_type text not null,
  raw_payload jsonb,
  processed boolean default false
);
create table if not exists public.session_context (
  store_id text not null,
  session_id text not null,
  created_at timestamp with time zone default now() not null,
  first_touch jsonb,
  last_touch jsonb,
  device text,
  chat_path text,
  country text,
  city text
);
create table if not exists public.session_identities (
  store_id text not null,
  session_id text not null,
  customer_id text not null,
  first_seen timestamp with time zone default now() not null,
  last_seen timestamp with time zone default now() not null,
  verified_at timestamp with time zone
);
create table if not exists public.store_config (
  store_id text not null,
  persona jsonb default '{}'::jsonb not null,
  rules jsonb default '{}'::jsonb not null,
  updated_at timestamp with time zone default now() not null
);
create table if not exists public.stores (
  id uuid default gen_random_uuid() not null,
  salla_store_id text not null,
  store_name text,
  access_token text not null,
  is_active boolean default true,
  plan text default 'trial'::text,
  created_at timestamp without time zone default now(),
  refresh_token text,
  expires_at timestamp with time zone,
  store_domain text,
  scope text,
  installed_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now(),
  salla_app text default 'public'::text not null
);
create table if not exists public.widget_settings (
  id uuid default gen_random_uuid() not null,
  store_id uuid,
  primary_color text default '#007bff'::text,
  greeting_message text default 'مرحباً! كيف أقدر أساعدك؟'::text,
  is_enabled boolean default true,
  updated_at timestamp without time zone default now()
);
create table if not exists public.widget_stats (
  id uuid default gen_random_uuid() not null,
  store_id uuid,
  visitor_count integer default 0,
  completion_count integer default 0,
  conversion_count integer default 0,
  date date default CURRENT_DATE
);

alter table public.alert_state add constraint alert_state_pkey PRIMARY KEY (key);
alter table public.conversations add constraint conversations_pkey PRIMARY KEY (id);
alter table public.holdout_visitors add constraint holdout_visitors_pkey PRIMARY KEY (store_id, test, visitor_id, session_id);
alter table public.orders add constraint orders_pkey PRIMARY KEY (id);
alter table public.products add constraint products_pkey PRIMARY KEY (store_id, salla_product_id);
alter table public.salla_events add constraint salla_events_pkey PRIMARY KEY (id);
alter table public.session_context add constraint session_context_pkey PRIMARY KEY (store_id, session_id);
alter table public.session_identities add constraint session_identities_pkey PRIMARY KEY (store_id, session_id, customer_id);
alter table public.store_config add constraint store_config_pkey PRIMARY KEY (store_id);
alter table public.stores add constraint stores_pkey PRIMARY KEY (id);
alter table public.widget_settings add constraint widget_settings_pkey PRIMARY KEY (id);
alter table public.widget_stats add constraint widget_stats_pkey PRIMARY KEY (id);
alter table public.stores add constraint stores_salla_store_id_key UNIQUE (salla_store_id);
alter table public.widget_settings add constraint widget_settings_store_id_key UNIQUE (store_id);
alter table public.holdout_visitors add constraint holdout_visitors_arm_check CHECK ((arm = ANY (ARRAY['control'::text, 'treatment'::text, 'forced'::text])));
alter table public.widget_settings add constraint widget_settings_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores(id);
alter table public.widget_stats add constraint widget_stats_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores(id);

CREATE INDEX idx_orders_salla_order_id ON public.orders USING btree (salla_order_id);
CREATE INDEX idx_salla_events_created_at ON public.salla_events USING btree (created_at);
CREATE INDEX idx_orders_customer_email ON public.orders USING btree (customer_email);
CREATE INDEX idx_orders_event_type ON public.orders USING btree (event_type);
CREATE INDEX idx_orders_session_id ON public.orders USING btree (session_id);
CREATE INDEX idx_orders_created_at ON public.orders USING btree (created_at);
CREATE INDEX holdout_visitors_session ON public.holdout_visitors USING btree (store_id, session_id);
CREATE INDEX idx_salla_events_processed ON public.salla_events USING btree (processed);
CREATE INDEX conversations_session_id ON public.conversations USING btree (session_id);
CREATE INDEX idx_salla_events_type ON public.salla_events USING btree (event_type);
CREATE INDEX session_identities_lookup ON public.session_identities USING btree (store_id, customer_id, last_seen DESC);
CREATE INDEX products_store_available ON public.products USING btree (store_id, is_available) WHERE (removed_at IS NULL);
CREATE UNIQUE INDEX stores_salla_store_id_unique ON public.stores USING btree (salla_store_id);
CREATE INDEX idx_orders_customer_phone ON public.orders USING btree (customer_phone);

create or replace view public.products_enrich_queue with (security_invoker=true) as
 SELECT store_id,
    salla_product_id,
    name,
    brand,
    categories,
    description,
    metadata,
    is_available,
    content_hash
   FROM products
  WHERE ((removed_at IS NULL) AND (COALESCE(status, 'sale'::text) <> 'hidden'::text) AND (content_hash IS NOT NULL) AND (COALESCE((metadata ->> 'source'::text), ''::text) <> 'manual'::text) AND (((metadata ->> 'vertical'::text) IS NULL) OR ((metadata ->> 'enrich_hash'::text) IS DISTINCT FROM content_hash)));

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
$function$
;
CREATE OR REPLACE FUNCTION public.holdout_report(p_store text, p_test text, p_until timestamp with time zone DEFAULT now())
 RETURNS TABLE(arm text, visitors bigint, buyers bigint, conversion_pct numeric, orders bigint, aov_sar numeric, revenue_per_visitor_sar numeric, mixed_customers bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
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
$function$
;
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
$function$
;
CREATE OR REPLACE FUNCTION public.chat_holdout_report(p_store text, p_test text, p_until timestamp with time zone DEFAULT now())
 RETURNS TABLE(arm text, sessions bigint, buyers bigint, conversion_pct numeric, orders bigint, revenue_sar numeric, revenue_per_session_sar numeric, mixed_customers bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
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
$function$
;

-- Same lock-down as production (Block 0): server-only access with the secret key.
do $$ declare r record; begin
  for r in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', r.tablename);
  end loop;
end $$;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;
