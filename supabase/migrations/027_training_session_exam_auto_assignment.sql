-- Automatic examination assignment for a training session.
-- Explicit TDO link; learners with a recorded time-in are assigned (not final attendance approval).
-- Existing assignments and results are preserved if automatic assignment is stopped.
begin;
create schema if not exists training_exam_internal;
revoke all on schema training_exam_internal from public, anon, authenticated;

create table if not exists public.training_session_exams (
  session_id uuid primary key references public.training_sessions(id) on delete cascade,
  exam_id uuid not null references public.exams(id) on delete cascade,
  enabled boolean not null default true,
  linked_by uuid not null references auth.users(id),
  linked_at timestamptz not null default now()
);
alter table public.training_session_exams enable row level security;
revoke all on public.training_session_exams from public, anon, authenticated;

-- Internal functions are not exposed to PostgREST.
create or replace function training_exam_internal.eligible(p_session_id uuid)
returns table(user_id uuid) language sql stable security definer set search_path='' as $$
  select ta.user_id
  from public.training_attendance a
  join public.technician_accounts ta on ta.technician_id=a.technician_id
  join public.profiles p on p.user_id=ta.user_id and p.role='technician' and p.active
  where a.session_id=p_session_id and a.time_in is not null
    and a.removed_at is null and a.verification_status <> 'rejected'
  union
  select a.user_id
  from public.training_guest_attendance a
  join public.profiles p on p.user_id=a.user_id
  join auth.users u on u.id=a.user_id
  where a.session_id=p_session_id and a.time_in is not null
    and a.removed_at is null and a.verification_status <> 'rejected'
    and u.email_confirmed_at is not null and nullif(u.encrypted_password,'') is not null
    and (p.role='viewer' or (p.role='technician' and p.active))
$$;
revoke all on function training_exam_internal.eligible(uuid) from public,anon,authenticated;

create or replace function training_exam_internal.sync(p_session_id uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare inserted_count integer;
begin
  -- Serialize with the existing check-in and TDO session edit functions.
  perform 1 from public.training_sessions s where s.id=p_session_id and s.archived_at is null for update;
  if not found then return 0; end if;
  insert into public.exam_assignments(exam_id,user_id)
    select l.exam_id,e.user_id
    from public.training_session_exams l
    cross join training_exam_internal.eligible(p_session_id) e
    where l.session_id=p_session_id and l.enabled
    on conflict (exam_id,user_id) do nothing;
  get diagnostics inserted_count = row_count;
  return inserted_count;
end $$;
revoke all on function training_exam_internal.sync(uuid) from public,anon,authenticated;

create or replace function training_exam_internal.on_attendance()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.time_in is not null and new.removed_at is null and new.verification_status <> 'rejected' then
    -- Avoid taking session locks for ordinary attendance when there is no configured exam.
    if exists(select 1 from public.training_session_exams l where l.session_id=new.session_id and l.enabled) then
      perform training_exam_internal.sync(new.session_id);
    end if;
  end if;
  return new;
end $$;
revoke all on function training_exam_internal.on_attendance() from public,anon,authenticated;

drop trigger if exists training_session_exam_assign on public.training_attendance;
create trigger training_session_exam_assign after insert or update of time_in,removed_at,verification_status
on public.training_attendance for each row execute function training_exam_internal.on_attendance();
drop trigger if exists training_session_exam_assign on public.training_guest_attendance;
create trigger training_session_exam_assign after insert or update of time_in,removed_at,verification_status
on public.training_guest_attendance for each row execute function training_exam_internal.on_attendance();

create or replace function public.training_session_exam_status(p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_link public.training_session_exams%rowtype; v_title text; v_active boolean; v_eligible integer; v_assigned integer; v_eligible_attendance integer;
begin
  if auth.uid() is null or not public.exam_is_trainer() then raise exception 'Not allowed'; end if;
  if not exists(select 1 from public.training_sessions s where s.id=p_session_id) then raise exception 'Session not found'; end if;
  select * into v_link from public.training_session_exams where session_id=p_session_id;
  select count(*) into v_eligible from training_exam_internal.eligible(p_session_id);
  select count(*) into v_eligible_attendance from (
    select 1 from public.training_attendance a where a.session_id=p_session_id and a.time_in is not null and a.removed_at is null and a.verification_status<>'rejected'
    union all
    select 1 from public.training_guest_attendance a where a.session_id=p_session_id and a.time_in is not null and a.removed_at is null and a.verification_status<>'rejected'
  ) as a;
  select e.title,e.active into v_title,v_active from public.exams e where e.id=v_link.exam_id;
  select count(*) into v_assigned from training_exam_internal.eligible(p_session_id) e
    join public.exam_assignments x on x.user_id=e.user_id and x.exam_id=v_link.exam_id;
  return jsonb_build_object('exam_id',v_link.exam_id,'exam_title',v_title,'exam_active',v_active,
    'enabled',coalesce(v_link.enabled,false),'eligible_count',v_eligible,'timed_in_count',v_eligible_attendance,'assigned_count',v_assigned);
end $$;

create or replace function public.training_session_exam_set(p_session_id uuid,p_exam_id uuid,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_link public.training_session_exams%rowtype; v_new integer:=0;
begin
  if auth.uid() is null or not public.exam_is_trainer() then raise exception 'Not allowed'; end if;
  if p_enabled is null then raise exception 'Invalid examination action'; end if;
  perform 1 from public.training_sessions s where s.id=p_session_id and s.archived_at is null for update;
  if not found then raise exception 'Training session is unavailable or archived'; end if;
  select * into v_link from public.training_session_exams where session_id=p_session_id;
  if p_enabled then
    if not exists(select 1 from public.exams e where e.id=p_exam_id and e.active) then raise exception 'Select an active examination'; end if;
    if v_link.enabled and v_link.exam_id is distinct from p_exam_id then
      raise exception 'Stop the current automatic assignment before choosing a different examination';
    end if;
    insert into public.training_session_exams(session_id,exam_id,enabled,linked_by)
      values(p_session_id,p_exam_id,true,auth.uid())
    on conflict(session_id) do update set exam_id=excluded.exam_id,enabled=true,linked_by=excluded.linked_by,linked_at=now();
    v_new:=training_exam_internal.sync(p_session_id);
  else
    if v_link.exam_id is distinct from p_exam_id then raise exception 'Examination link has changed; refresh first'; end if;
    update public.training_session_exams set enabled=false where session_id=p_session_id;
  end if;
  return public.training_session_exam_status(p_session_id)||jsonb_build_object('new_assignments',v_new);
end $$;
revoke all on function public.training_session_exam_status(uuid), public.training_session_exam_set(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.training_session_exam_status(uuid), public.training_session_exam_set(uuid,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
