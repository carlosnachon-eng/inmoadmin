-- Conciliacion auditable de saldos iniciales y periodo efectivo de mantenimiento.
-- Son datos contables; no alteran timestamps ni movimientos historicos.
create table if not exists public.owner_balance_confirmations (
  id uuid primary key default gen_random_uuid(),
  owner_email text not null,
  period_key text not null check (period_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  opening_balance numeric(14,2) not null,
  reason text not null check (length(trim(reason)) >= 10),
  confirmed_by text not null,
  created_at timestamptz not null default now(),
  constraint owner_balance_confirmations_owner_period_key unique (owner_email,period_key)
);
alter table public.maintenance_tickets add column if not exists owner_liquidation_period text;
alter table public.maintenance_tickets add column if not exists owner_liquidation_note text;
alter table public.maintenance_tickets drop constraint if exists maintenance_owner_liquidation_period_format;
alter table public.maintenance_tickets add constraint maintenance_owner_liquidation_period_format
  check (owner_liquidation_period is null or owner_liquidation_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
create index if not exists owner_balance_confirmations_email_period_idx
  on public.owner_balance_confirmations(owner_email,period_key desc);
alter table public.owner_balance_confirmations enable row level security;
revoke all on public.owner_balance_confirmations from anon;
grant select on public.owner_balance_confirmations to authenticated;
drop policy if exists owner_balance_confirmations_finance_select on public.owner_balance_confirmations;
create policy owner_balance_confirmations_finance_select
  on public.owner_balance_confirmations for select to authenticated
  using (exists (select 1 from public.profiles p where p.id=(select auth.uid())
                and p.active=true and p.role in ('admin','staff')));
-- Sin permisos de escritura cliente: Direccion confirma mediante operacion controlada.
