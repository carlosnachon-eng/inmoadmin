-- An identity decision is independent of sales opportunities and appointments.
-- No phone or message content is stored in this bridge.
create table if not exists public.respond_cliente_review_links (
  respond_contact_id text primary key
    check (respond_contact_id ~ '^[A-Za-z0-9._:-]{1,200}$'),
  cliente_id uuid not null references public.clientes(id) on delete restrict,
  review_status text not null check (review_status in ('pending', 'confirmed', 'rejected')),
  match_method text not null default 'exact_phone_unique'
    check (match_method = 'exact_phone_unique'),
  reviewed_by uuid not null references public.profiles(id) on delete restrict,
  reviewed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists respond_cliente_review_links_cliente_idx
  on public.respond_cliente_review_links (cliente_id);

alter table public.respond_cliente_review_links enable row level security;
revoke all on public.respond_cliente_review_links from anon, authenticated;
grant select, insert, update on public.respond_cliente_review_links to service_role;
