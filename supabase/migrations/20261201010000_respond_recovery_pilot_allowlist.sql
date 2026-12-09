-- Partition the existing transport queue into two atomic claim lanes. The
-- three-argument worker keeps its original behavior for every non-pilot row;
-- the pilot overload can only claim rows explicitly marked by the receiver.
-- No historical row is relabeled, and neither lane reads commercial jobs.

alter table public.gv_respond_webhook_events
  add column if not exists recovery_pilot boolean not null default false;

create index if not exists gv_respond_webhook_recovery_pilot_idx
  on public.gv_respond_webhook_events (status, next_attempt_at, received_at)
  where recovery_pilot = true;

create or replace function public.claim_respond_webhook_contacts(
  p_worker_id uuid,
  p_limit integer default 20,
  p_received_before timestamptz default now()
)
returns table (
  respond_contact_id text,
  event_ids text[],
  event_count integer,
  latest_event_at timestamptz
)
language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  if p_worker_id is null then
    raise exception 'worker_id_required' using errcode = '22023';
  end if;
  p_limit := least(greatest(coalesce(p_limit, 20), 1), 50);

  update public.gv_respond_webhook_events q
  set status = 'retry', next_attempt_at = now(), locked_at = null,
      locked_by = null,
      last_error = left(coalesce(q.last_error || '; ', '') || 'stale_lock_recovered', 500)
  where q.status = 'processing'
    and q.recovery_pilot = false
    and q.locked_at < now() - interval '10 minutes';

  return query
  with candidates as (
    select q.respond_contact_id, min(q.received_at) as first_received_at
    from public.gv_respond_webhook_events q
    where q.status in ('pending', 'retry')
      and q.recovery_pilot = false
      and q.next_attempt_at <= now()
      and q.received_at <= coalesce(p_received_before, now())
      and not exists (
        select 1 from public.gv_respond_webhook_events processing
        where processing.respond_contact_id = q.respond_contact_id
          and processing.status = 'processing'
      )
    group by q.respond_contact_id
    order by min(q.received_at)
    limit p_limit * 3
  ), locked_contacts as (
    select candidate.respond_contact_id from candidates candidate
    where pg_try_advisory_xact_lock(hashtextextended(candidate.respond_contact_id, 0))
    order by candidate.first_received_at limit p_limit
  ), claimed as (
    update public.gv_respond_webhook_events q
    set status = 'processing', attempts = q.attempts + 1,
        locked_at = now(), locked_by = p_worker_id, last_error = null
    from locked_contacts contact
    where q.respond_contact_id = contact.respond_contact_id
      and q.status in ('pending', 'retry')
      and q.recovery_pilot = false
      and q.next_attempt_at <= now()
      and q.received_at <= coalesce(p_received_before, now())
    returning q.respond_contact_id, q.event_id,
      coalesce(q.event_occurred_at, q.received_at) as effective_event_at
  )
  select claimed.respond_contact_id,
         array_agg(claimed.event_id order by claimed.event_id),
         count(*)::integer, max(claimed.effective_event_at)
  from claimed group by claimed.respond_contact_id;
end
$$;

revoke all on function public.claim_respond_webhook_contacts(uuid, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.claim_respond_webhook_contacts(uuid, integer, timestamptz)
  to service_role;

create or replace function public.claim_respond_webhook_contacts(
  p_worker_id uuid,
  p_limit integer,
  p_received_before timestamptz,
  p_not_before timestamptz,
  p_allowed_contact_ids text[]
)
returns table (
  respond_contact_id text,
  event_ids text[],
  event_count integer,
  latest_event_at timestamptz
)
language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  if p_worker_id is null or p_not_before is null or p_not_before > now()
     or p_received_before is null or p_allowed_contact_ids is null
     or cardinality(p_allowed_contact_ids) not between 1 and 10
     or exists (select 1 from unnest(p_allowed_contact_ids) as allowed(id) where nullif(btrim(allowed.id), '') is null)
     or cardinality(p_allowed_contact_ids) <> (select count(distinct allowed.id) from unnest(p_allowed_contact_ids) as allowed(id)) then
    raise exception 'invalid_claim_boundary' using errcode = '22023';
  end if;
  p_limit := least(greatest(coalesce(p_limit, 10), 1), 10);

  update public.gv_respond_webhook_events q
  set status = 'retry', next_attempt_at = now(), locked_at = null,
      locked_by = null,
      last_error = left(coalesce(q.last_error || '; ', '') || 'stale_lock_recovered', 500)
  where q.status = 'processing'
    and q.recovery_pilot = true
    and q.received_at >= p_not_before
    and q.event_occurred_at >= p_not_before
    and q.respond_contact_id = any(p_allowed_contact_ids)
    and q.locked_at < now() - interval '10 minutes';

  return query
  with candidates as (
    select q.respond_contact_id, min(q.received_at) as first_received_at
    from public.gv_respond_webhook_events q
    where q.status in ('pending', 'retry')
      and q.recovery_pilot = true
      and q.next_attempt_at <= now()
      and q.received_at >= p_not_before
      and q.event_occurred_at >= p_not_before
      and q.respond_contact_id = any(p_allowed_contact_ids)
      and q.received_at <= p_received_before
      and not exists (
        select 1 from public.gv_respond_webhook_events processing
        where processing.respond_contact_id = q.respond_contact_id
          and processing.status = 'processing'
      )
    group by q.respond_contact_id
    order by min(q.received_at)
    limit p_limit * 3
  ), locked_contacts as (
    select candidate.respond_contact_id from candidates candidate
    where pg_try_advisory_xact_lock(hashtextextended(candidate.respond_contact_id, 0))
    order by candidate.first_received_at limit p_limit
  ), claimed as (
    update public.gv_respond_webhook_events q
    set status = 'processing', attempts = q.attempts + 1,
        locked_at = now(), locked_by = p_worker_id, last_error = null
    from locked_contacts contact
    where q.respond_contact_id = contact.respond_contact_id
      and q.status in ('pending', 'retry')
      and q.recovery_pilot = true
      and q.next_attempt_at <= now()
      and q.received_at >= p_not_before
      and q.event_occurred_at >= p_not_before
      and q.respond_contact_id = any(p_allowed_contact_ids)
      and q.received_at <= p_received_before
    returning q.respond_contact_id, q.event_id, q.event_occurred_at
  )
  select claimed.respond_contact_id,
         array_agg(claimed.event_id order by claimed.event_id),
         count(*)::integer, max(claimed.event_occurred_at)
  from claimed group by claimed.respond_contact_id;
end
$$;

revoke all on function public.claim_respond_webhook_contacts(uuid, integer, timestamptz, timestamptz, text[])
  from public, anon, authenticated;
grant execute on function public.claim_respond_webhook_contacts(uuid, integer, timestamptz, timestamptz, text[])
  to service_role;
