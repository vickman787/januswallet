-- Walrus receipts for Arc Testnet shared purchases.
-- One row per (purchase_id, event). The unique key is what makes a
-- publish retry idempotent: a second publish of the same purchase + event
-- returns the stored receipt instead of creating a duplicate.
-- Rows are written only by the JANUS API with the Supabase service key;
-- no browser role can read or write them directly.
begin;

create table public.walrus_receipts (
  id uuid primary key default gen_random_uuid(),
  purchase_id text not null,
  event text not null check (event in ('created', 'contributed', 'funded', 'released', 'cancelled', 'expired')),
  entry_id bigint not null,
  entry_name text not null,
  blob_id text not null,
  blob_object_id text not null,
  walrus_url text not null,
  publication_id text not null,
  collection_name text not null default 'receipts',
  sui_tx text not null,
  receipt_json jsonb not null,
  created_at timestamptz not null default now(),
  unique (purchase_id, event)
);

create unique index walrus_receipts_blob_unique on public.walrus_receipts (blob_id);
create index walrus_receipts_purchase_idx on public.walrus_receipts (purchase_id, created_at);

alter table public.walrus_receipts enable row level security;
revoke all on public.walrus_receipts from anon, authenticated;
grant select, insert, update, delete on public.walrus_receipts to service_role;

commit;
