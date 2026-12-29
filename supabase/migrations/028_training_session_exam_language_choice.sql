begin;
alter table public.training_session_exams add column if not exists alternative_exam_id uuid references public.exams(id) on delete restrict;
create table if not exists training_exam_internal.choice_members (
 session_id uuid not null references public.training_sessions(id) on delete restrict,
 user_id uuid not null references auth.users(id) on delete cascade,
 primary_exam_id uuid not null references public.exams(id) on delete restrict,
 alternative_exam_id uuid not null references public.exams(id) on delete restrict,
 primary key(session_id,user_id),
 check(primary_exam_id<>alternative_exam_id)
);
alter table training_exam_internal.choice_members enable row level security;
revoke all on training_exam_internal.choice_members from public,anon,authenticated;
create index if not exists choice_members_user_idx on training_exam_internal.choice_members(user_id);
create or replace function training_exam_internal.sync(p_session_id uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare inserted_count integer; secondary_count integer;
begin
 perform 1 from public.training_sessions s where s.id=p_session_id and s.archived_at is null for update;
 if not found then return 0; end if;
 insert into training_exam_internal.choice_members(session_id,user_id,primary_exam_id,alternative_exam_id)
 select l.session_id,e.user_id,l.exam_id,l.alternative_exam_id
 from public.training_session_exams l cross join training_exam_internal.eligible(p_session_id) e
 where l.session_id=p_session_id and l.enabled and l.alternative_exam_id is not null
 on conflict(session_id,user_id) do nothing;
 insert into public.exam_assignments(exam_id,user_id)
 select l.exam_id,e.user_id from public.training_session_exams l
 cross join training_exam_internal.eligible(p_session_id) e
 where l.session_id=p_session_id and l.enabled
 and not exists(select 1 from public.exam_attempts a where a.user_id=e.user_id and a.exam_id=l.alternative_exam_id)
 on conflict(exam_id,user_id) do nothing;
 get diagnostics inserted_count=row_count;
 insert into public.exam_assignments(exam_id,user_id)
 select l.alternative_exam_id,e.user_id from public.training_session_exams l
 cross join training_exam_internal.eligible(p_session_id) e
 where l.session_id=p_session_id and l.enabled and l.alternative_exam_id is not null
 and not exists(select 1 from public.exam_attempts a where a.user_id=e.user_id and a.exam_id=l.exam_id)
 on conflict(exam_id,user_id) do nothing;
 get diagnostics secondary_count=row_count;
 return inserted_count+secondary_count;
end $$;
CREATE OR REPLACE FUNCTION public.training_session_exam_set(p_session_id uuid, p_exam_id uuid, p_enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_link public.training_session_exams%rowtype; v_new integer:=0;
begin
  if auth.uid() is null or not public.exam_is_trainer() then raise exception 'Not allowed'; end if;
  if p_enabled is null then raise exception 'Invalid examination action'; end if;
  perform 1 from public.training_sessions s where s.id=p_session_id and s.archived_at is null for update;
  if not found then raise exception 'Training session is unavailable or archived'; end if;
  select * into v_link from public.training_session_exams where session_id=p_session_id;
  if v_link.alternative_exam_id is not null and v_link.exam_id is distinct from p_exam_id then
    raise exception 'This session has a permanent language choice; create a new session to change examination versions';
  end if;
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
end $function$
;
CREATE OR REPLACE FUNCTION public.training_session_exam_status(p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    'alternative_exam_id',v_link.alternative_exam_id,
    'alternative_exam_title',(select title from public.exams where id=v_link.alternative_exam_id),
    'alternative_exam_active',(select active from public.exams where id=v_link.alternative_exam_id),
    'alternative_assigned_count',(select count(*) from training_exam_internal.eligible(p_session_id) e join public.exam_assignments x on x.user_id=e.user_id and x.exam_id=v_link.alternative_exam_id),
    'enabled',coalesce(v_link.enabled,false),'eligible_count',v_eligible,'timed_in_count',v_eligible_attendance,'assigned_count',v_assigned);
end $function$
;
create or replace function public.training_session_exam_set_alternative(p_session_id uuid,p_exam_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare l public.training_session_exams%rowtype; n integer;
begin
 if auth.uid() is null or not public.exam_is_trainer() then raise exception 'Not allowed'; end if;
 perform 1 from public.training_sessions s where s.id=p_session_id and s.archived_at is null for update;
 if not found then raise exception 'Session unavailable'; end if;
 select * into l from public.training_session_exams where session_id=p_session_id;
 if not found or not l.enabled then raise exception 'Enable the primary examination first'; end if;
 if p_exam_id=l.exam_id or not exists(select 1 from public.exams where id=p_exam_id and active) then raise exception 'Choose a different active examination'; end if;
 if l.alternative_exam_id is not null and l.alternative_exam_id<>p_exam_id then raise exception 'Language choices cannot be changed after configuration'; end if;
 if exists(select 1 from training_exam_internal.eligible(p_session_id) x where
   exists(select 1 from public.exam_attempts a where a.user_id=x.user_id and a.exam_id=l.exam_id)
   and exists(select 1 from public.exam_attempts a where a.user_id=x.user_id and a.exam_id=p_exam_id)) then
   raise exception 'An attendee already attempted both versions; review the existing results first';
 end if;
 update public.training_session_exams set alternative_exam_id=p_exam_id where session_id=p_session_id;
 n:=training_exam_internal.sync(p_session_id);
 return public.training_session_exam_status(p_session_id)||jsonb_build_object('new_assignments',n);
end $$;
create or replace function public.training_exam_language_choices()
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('session_id',m.session_id,'session_title',s.title,
  'primary_exam_id',m.primary_exam_id,'alternative_exam_id',m.alternative_exam_id,
  'chosen_exam_id',(select a.exam_id from public.exam_attempts a where a.user_id=m.user_id and a.exam_id in(m.primary_exam_id,m.alternative_exam_id) order by a.started_at,a.id limit 1))), '[]'::jsonb)
 from training_exam_internal.choice_members m join public.training_sessions s on s.id=m.session_id
 where auth.uid() is not null and m.user_id=auth.uid()
$$;
CREATE OR REPLACE FUNCTION public.exam_start(p_exam_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare e public.exams%rowtype; a public.exam_attempts%rowtype; n integer; q record; k integer:=0; ord jsonb;
begin
 if auth.uid() is null then raise exception 'Sign in required'; end if;
 select * into e from public.exams where id=p_exam_id and active=true and (starts_at is null or starts_at<=now()) and (ends_at is null or ends_at>=now());
 if not found then raise exception 'Exam is not open'; end if;
 if not exists(select 1 from public.exam_assignments where exam_id=e.id and user_id=auth.uid()) then raise exception 'Exam is not assigned to you'; end if;
 -- Serialize language choice across both examination IDs for the same learner.
 perform pg_advisory_xact_lock(hashtextextended('training-exam-choice:' || auth.uid()::text,0));
 if exists(
   select 1 from training_exam_internal.choice_members m
   join public.exam_attempts prior on prior.user_id=m.user_id
     and prior.exam_id=case when m.primary_exam_id=e.id then m.alternative_exam_id else m.primary_exam_id end
   where m.user_id=auth.uid() and e.id in (m.primary_exam_id,m.alternative_exam_id)
 ) and not exists(select 1 from public.exam_attempts where user_id=auth.uid() and exam_id=e.id) then
   raise exception 'You already started the other language version. Continue that examination instead.';
 end if;
 perform pg_advisory_xact_lock(hashtext(e.id::text || auth.uid()::text));
 select * into a from public.exam_attempts where exam_id=e.id and user_id=auth.uid() and submitted_at is null order by started_at desc limit 1;
 if not found then
   select count(*) into n from public.exam_attempts where exam_id=e.id and user_id=auth.uid();
   if n>=e.max_attempts then raise exception 'Attempt limit reached'; end if;
   if (select count(*) from public.exam_pool ep join public.exam_questions eq on eq.id=ep.question_id where ep.exam_id=e.id and eq.active)>=e.question_count then
     insert into public.exam_attempts(exam_id,user_id,attempt_number) values(e.id,auth.uid(),n+1) returning * into a;
     for q in select eq.id from public.exam_pool ep join public.exam_questions eq on eq.id=ep.question_id where ep.exam_id=e.id and eq.active
       order by (select count(*) from public.exam_attempt_items ai join public.exam_attempts at on at.id=ai.attempt_id where at.user_id=auth.uid() and ai.question_id=eq.id),random() limit e.question_count
     loop
       k:=k+1;
       select jsonb_agg(x.i order by x.r) into ord from (select i,random() r from generate_series(0,3) i) x;
       insert into public.exam_attempt_items(attempt_id,position,question_id,choice_order) values(a.id,k,q.id,ord);
     end loop;
   else raise exception 'Question pool is smaller than exam size'; end if;
 end if;
 if now()>a.started_at+make_interval(mins=>e.duration_minutes) or (e.ends_at is not null and now()>e.ends_at) then raise exception 'Exam time has expired'; end if;
 return jsonb_build_object('attempt_id',a.id,'deadline',least(a.started_at+make_interval(mins=>e.duration_minutes),coalesce(e.ends_at,'infinity'::timestamptz)),
 'questions',(select coalesce(jsonb_agg(jsonb_build_object('position',ai.position,'question',eq.question,'choices',(select jsonb_agg(eq.choices->(v.value::int) order by v.ordinality) from jsonb_array_elements_text(ai.choice_order) with ordinality v(value,ordinality))) order by ai.position),'[]'::jsonb)
 from public.exam_attempt_items ai join public.exam_questions eq on eq.id=ai.question_id where ai.attempt_id=a.id));
end $function$
;
revoke all on function public.training_session_exam_set_alternative(uuid,uuid),public.training_exam_language_choices() from public,anon,authenticated;
grant execute on function public.training_session_exam_set_alternative(uuid,uuid),public.training_exam_language_choices() to authenticated;
notify pgrst,'reload schema';
commit;