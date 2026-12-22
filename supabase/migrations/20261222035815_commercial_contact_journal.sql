begin;

-- Ordinary supervisory notes are independent of formal interventions and opportunities.
create table if not exists public.gv_commercial_contact_notes (
  id uuid primary key default gen_random_uuid(),
  respond_contact_id text not null check (respond_contact_id ~ '^[0-9]{1,20}$'),
  advisor_profile_id uuid null references public.profiles(id),
  actor_profile_id uuid not null references public.profiles(id),
  observation text not null check (length(btrim(observation)) between 1 and 1000),
  agreed_action text null check (agreed_action is null or length(agreed_action) <= 500),
  review_on date null,
  context jsonb not null default '{}'::jsonb check (jsonb_typeof(context) = 'object'),
  created_at timestamptz not null default now()
);
create index if not exists gv_commercial_contact_notes_contact_created
  on public.gv_commercial_contact_notes (respond_contact_id, created_at desc);
alter table public.gv_commercial_contact_notes enable row level security;
revoke all on public.gv_commercial_contact_notes from public, anon, authenticated;
grant all on public.gv_commercial_contact_notes to service_role;

-- This focused RPC writes the existing intervention and immutable event tables atomically.
-- It does not change the global supervision function, historical rows or Respond.io.
create or replace function public.create_respond_management_intervention(
  p_actor_profile_id uuid,
  p_contact_id text,
  p_advisor_profile_id uuid,
  p_reason text,
  p_agreed_action text,
  p_review_on date default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := p_actor_profile_id;
  v_role text;
  v_contact public.gv_respond_contact_snapshots%rowtype;
  v_intervention public.gv_management_interventions%rowtype;
  v_event public.gv_management_intervention_events%rowtype;
  v_key text;
begin
  select role_id into v_role from public.profiles where id = v_actor and active = true;
  if v_actor is null or v_role is null or v_role not in ('admin', 'gerente_ventas') then
    raise exception using errcode = '42501', message = 'Supervision no autorizada.';
  end if;
  if p_contact_id is null or p_contact_id !~ '^[0-9]{1,20}$'
     or nullif(btrim(p_reason), '') is null
     or nullif(btrim(p_agreed_action), '') is null then
    raise exception using errcode = '22023', message = 'Datos de intervencion invalidos.';
  end if;
  select * into v_contact from public.gv_respond_contact_snapshots
  where respond_contact_id = p_contact_id
    and metadata->>'sync_mode' = 'direct_poll_live'
    and sales_relevant = true
    and respond_record_active = true
    and respond_blocked = false
    and respond_conversation_status = 'open'
    and respond_last_synced_at between now() - interval '2 hours' and now()
    and (nullif(btrim(atn_area), '') is null or lower(btrim(atn_area)) = 'ventas')
    and coalesce(atn_servicio, '') !~* '(administr|condomin|inmoadmin)';
  if not found or v_contact.mapped_profile_id is distinct from p_advisor_profile_id then
    raise exception using errcode = '42501', message = 'Contacto fuera del alcance comercial.';
  end if;
  if not exists (select 1 from public.profiles p
                 where p.id = p_advisor_profile_id and p.active = true and p.role_id = 'asesor') then
    raise exception using errcode = '42501', message = 'Asesor no verificado.';
  end if;
  v_key := 'respond:' || p_contact_id;
  -- Serialize formal registrations for the same contact before checking the
  -- existing active intervention, without locking unrelated conversations.
  perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  select * into v_intervention from public.gv_management_interventions
  where advisor_profile_id = p_advisor_profile_id and scope = 'ventas'
    and indicators->>'contextKey' = v_key
    and status in ('pendiente', 'en_seguimiento', 'sin_mejora')
  order by created_at desc limit 1;
  if found then
    return jsonb_build_object('intervention', to_jsonb(v_intervention), 'duplicate', true);
  end if;

  -- The legacy intervention RPC still requires an individual supervision edge.
  -- This contact-scoped path enforces the approved Ventas/Rentas manager scope
  -- against the current snapshot and writes the same intervention/event tables.
  insert into public.gv_management_interventions (
    advisor_profile_id, actor_profile_id, scope, reason, agreed_action,
    review_on, status, indicators, notes
  ) values (
    p_advisor_profile_id, v_actor, 'ventas', left(btrim(p_reason), 220),
    left(btrim(p_agreed_action), 220), p_review_on, 'pendiente',
    jsonb_build_object('contextKey', v_key, 'respondContactId', p_contact_id,
                       'signalType', 'revision_contacto', 'source', 'mi_gerencia'),
    nullif(left(btrim(coalesce(p_notes, '')), 500), '')
  ) returning * into v_intervention;

  insert into public.gv_management_intervention_events (
    intervention_id, event_type, actor_profile_id, old_status, new_status,
    review_on, notes, indicators_snapshot, comparison
  ) values (
    v_intervention.id, 'created', v_actor, null, 'pendiente', p_review_on,
    v_intervention.notes, jsonb_build_object('respondContactId', p_contact_id), '{}'::jsonb
  ) returning * into v_event;

  return jsonb_build_object('intervention', to_jsonb(v_intervention), 'event', to_jsonb(v_event), 'duplicate', false);
exception when unique_violation then
  select * into v_intervention from public.gv_management_interventions
  where advisor_profile_id = p_advisor_profile_id and scope = 'ventas'
    and indicators->>'contextKey' = v_key
    and status in ('pendiente', 'en_seguimiento', 'sin_mejora')
  order by created_at desc limit 1;
  if found then
    return jsonb_build_object('intervention', to_jsonb(v_intervention), 'duplicate', true);
  end if;
  raise;
end;
$$;

-- Only the server may invoke this RPC, after JWT validation and a live GET
-- confirming the contact is still open and assigned to the snapshot advisor.
revoke all on function public.create_respond_management_intervention(uuid, text, uuid, text, text, date, text) from public, anon, authenticated;
grant execute on function public.create_respond_management_intervention(uuid, text, uuid, text, text, date, text) to service_role;

commit;
