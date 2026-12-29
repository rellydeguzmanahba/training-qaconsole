-- 024: temporary, per-session attendance bypass for controlled testing or late attendance.
-- Apply after 023. No existing schedules, timestamps or photo reviews are changed.
begin;
alter table public.training_sessions add column if not exists attendance_override_until timestamptz;
alter table public.training_attendance add column if not exists time_in_override boolean not null default false;
alter table public.training_attendance add column if not exists time_out_override boolean not null default false;
alter table public.training_guest_attendance add column if not exists time_in_override boolean not null default false;
alter table public.training_guest_attendance add column if not exists time_out_override boolean not null default false;
create table if not exists public.attendance_override_events (
 id bigint generated always as identity primary key,
 session_id uuid not null references public.training_sessions(id) on delete cascade,
 actor_id uuid references auth.users(id) on delete set null,
 happened_at timestamptz not null default now(),
 previous_until timestamptz, new_until timestamptz, reason text not null
);
alter table public.attendance_override_events enable row level security;
revoke all on public.attendance_override_events from public,anon,authenticated;
create or replace function public.attendance_set_temporary_bypass(p_session_id uuid,p_minutes integer,p_reason text)
returns timestamptz language plpgsql security definer set search_path='' as $$
declare s public.training_sessions%rowtype; v_until timestamptz;
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 if p_minutes is null or (p_minutes<>0 and p_minutes not between 15 and 120) then raise exception 'Choose 15 to 120 minutes, or 0 to close'; end if;
 if coalesce(length(trim(p_reason)),0) not between 1 and 240 then raise exception 'Reason required (up to 240 characters)'; end if;
 select * into s from public.training_sessions where id=p_session_id for update;
 if not found or s.archived_at is not null then raise exception 'Session unavailable'; end if;
 v_until:=case when p_minutes=0 then null else clock_timestamp()+make_interval(mins=>p_minutes) end;
 update public.training_sessions set attendance_override_until=v_until where id=p_session_id;
 insert into public.attendance_override_events(session_id,actor_id,previous_until,new_until,reason)
 values(p_session_id,auth.uid(),s.attendance_override_until,v_until,trim(p_reason));
 return v_until;
end $$;

create or replace function public.guest_training_join(p_token uuid,p_first_name text,p_last_name text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare s public.training_sessions%rowtype;
begin
 if not public.guest_training_eligible() then raise exception 'Verified unlinked participant account required'; end if;
 if coalesce(length(trim(p_first_name)),0) not between 1 and 80 or coalesce(length(trim(p_last_name)),0)>80 then raise exception 'Enter a valid first name (and optional last name)'; end if;
 select * into s from public.training_sessions where qr_token=p_token for update;
 if not found or s.archived_at is not null then raise exception 'Training session unavailable'; end if;
 if exists(select 1 from public.training_guest_attendance a where a.session_id=s.id and a.user_id=auth.uid()) then return s.id; end if;
 if now()>s.checkin_closes_at and not coalesce(now()<=s.attendance_override_until,false) then raise exception 'Registration has closed'; end if;
 insert into public.training_guest_attendance(session_id,user_id,first_name,last_name)
 values(s.id,auth.uid(),trim(p_first_name),nullif(trim(p_last_name),''))
 on conflict(session_id,user_id) do nothing;
 return s.id;
end $$;
create or replace function public.guest_training_preview(p_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if not public.guest_training_eligible() then raise exception 'Verified unlinked participant account required'; end if;
 select jsonb_build_object('id',s.id,'title',s.title,'venue',s.venue,'starts_at',s.starts_at,'ends_at',s.ends_at,
 'assigned',exists(select 1 from public.training_guest_attendance a where a.session_id=s.id and a.user_id=auth.uid()),
 'open',(now()<=s.checkin_closes_at or coalesce(now()<=s.attendance_override_until,false))) into result
 from public.training_sessions s where s.qr_token=p_token and s.archived_at is null;
 if result is null then raise exception 'Training session unavailable'; end if;
 return result;
end $$;
create or replace function public.guest_training_can_upload(p_name text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.guest_training_eligible() and exists (
 select 1 from public.training_guest_attendance a join public.training_sessions s on s.id=a.session_id
 where a.user_id=auth.uid() and s.archived_at is null and a.time_out is null
 and ( (a.time_in is null and (now() between s.checkin_opens_at and s.checkin_closes_at or coalesce(now()<=s.attendance_override_until,false)))
 or (a.time_in is not null and (now()<=s.ends_at+interval '4 hours' or coalesce(now()<=s.attendance_override_until,false))))
 and p_name ~ ('^'||auth.uid()::text||'/'||s.id::text||'/[0-9a-f-]{36}[.](jpg|png|webp)$'));
$$;
create or replace function public.training_registration_preview(p_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_tech uuid; v_result jsonb;
begin
 v_tech:=public.my_technician_id();
 if auth.uid() is null or v_tech is null then raise exception 'Active linked employee required'; end if;
 select jsonb_build_object('id',s.id,'title',s.title,'venue',s.venue,'starts_at',s.starts_at,'ends_at',s.ends_at,
 'open',s.archived_at is null and (now()<=s.checkin_closes_at or coalesce(now()<=s.attendance_override_until,false)),
 'assigned',a.technician_id is not null,'status',case when a.technician_id is not null then 'approved' else coalesce(r.status,'not_requested') end,
 'decision_note',r.decision_note,'time_in',a.time_in,'time_out',a.time_out)
 into v_result from public.training_sessions s
 left join public.training_join_requests r on r.session_id=s.id and r.technician_id=v_tech
 left join public.training_attendance a on a.session_id=s.id and a.technician_id=v_tech
 where s.qr_token=p_token and s.archived_at is null;
 if v_result is null then raise exception 'Session not found or archived'; end if;
 return v_result;
end $$;
create or replace function public.training_registration_request(p_token uuid)
returns void language plpgsql security definer set search_path='' as $$
declare v_tech uuid; v_session public.training_sessions%rowtype;
begin
 v_tech:=public.my_technician_id();
 if auth.uid() is null or v_tech is null then raise exception 'Active linked employee required'; end if;
 select * into v_session from public.training_sessions where qr_token=p_token for update;
 if not found or v_session.archived_at is not null or (now()>v_session.checkin_closes_at and not coalesce(now()<=v_session.attendance_override_until,false)) then raise exception 'Registration closed or session unavailable'; end if;
 if exists(select 1 from public.training_attendance where session_id=v_session.id and technician_id=v_tech) then return; end if;
 insert into public.training_join_requests(session_id,technician_id) values(v_session.id,v_tech)
 on conflict (session_id,technician_id) do nothing;
end $$;
create or replace function public.training_registration_decide(p_session_id uuid,p_technician_id uuid,p_approved boolean,p_note text default null)
returns void language plpgsql security definer set search_path='' as $$
declare v_session public.training_sessions%rowtype; v_status text;
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 if p_approved is null then raise exception 'Decision required'; end if;
 select * into v_session from public.training_sessions where id=p_session_id for update;
 if not found or v_session.archived_at is not null then raise exception 'Session unavailable'; end if;
 select status into v_status from public.training_join_requests where session_id=p_session_id and technician_id=p_technician_id for update;
 if not found or v_status<>'pending' then raise exception 'Request already decided or unavailable'; end if;
 if p_approved then
   if (now()>v_session.checkin_closes_at and not coalesce(now()<=v_session.attendance_override_until,false)) then raise exception 'Attendance window has closed'; end if;
   if not exists(select 1 from public.technician_accounts ta join public.profiles p on p.user_id=ta.user_id
     join public.technicians t on t.id=ta.technician_id
     where ta.technician_id=p_technician_id and p.active and p.role='technician' and t.employment_status not in ('Resigned','Terminated'))
   then raise exception 'Employee account is no longer active'; end if;
   insert into public.training_attendance(session_id,technician_id) values(p_session_id,p_technician_id) on conflict do nothing;
 else
   if nullif(trim(coalesce(p_note,'')),'') is null then raise exception 'Decline reason required'; end if;
   if exists(select 1 from public.training_attendance where session_id=p_session_id and technician_id=p_technician_id) then raise exception 'Employee is already assigned'; end if;
 end if;
 update public.training_join_requests set status=case when p_approved then 'approved' else 'declined' end,
 decided_by=auth.uid(),decided_at=now(),decision_note=left(nullif(trim(coalesce(p_note,'')),''),500)
 where session_id=p_session_id and technician_id=p_technician_id;
end $$;
create or replace function public.attendance_submit_photo(p_session_id uuid,p_evidence_path text,p_step text)
returns timestamptz language plpgsql security definer set search_path='' as $$
declare v_tech uuid; v_session public.training_sessions%rowtype; v_row public.training_attendance%rowtype; v_at timestamptz;
begin
 v_tech:=public.my_technician_id();
 if auth.uid() is null or v_tech is null then raise exception 'Active linked employee required'; end if;
 if p_step is null or p_step not in ('in','out') then raise exception 'Invalid attendance step'; end if;
 if p_evidence_path is null or p_evidence_path !~ ('^'||auth.uid()::text||'/'||p_session_id::text||'/[0-9a-f-]{36}[.](jpg|png|webp)$') then raise exception 'Invalid photo path'; end if;
 select * into v_session from public.training_sessions where id=p_session_id for update;
 if not found or v_session.archived_at is not null then raise exception 'Session unavailable'; end if;
 select * into v_row from public.training_attendance where session_id=p_session_id and technician_id=v_tech for update;
 if not found then raise exception 'Training assignment required'; end if;
 if not exists(select 1 from storage.objects where bucket_id='training-attendance'
 and name=p_evidence_path and owner_id=auth.uid()::text
 and (metadata->>'mimetype') in ('image/jpeg','image/png','image/webp')
 and coalesce((metadata->>'size')::bigint,0) between 1 and 5242880)
 then raise exception 'Photo upload not found'; end if;
 v_at:=clock_timestamp();
 if p_step='in' then
  if v_row.time_in is not null then raise exception 'Time-in already recorded'; end if;
  if v_at not between v_session.checkin_opens_at and v_session.checkin_closes_at and not coalesce(v_at<=v_session.attendance_override_until,false) then raise exception 'Check-in window is closed'; end if;
  update public.training_attendance set time_in=v_at,time_in_override=(v_at not between v_session.checkin_opens_at and v_session.checkin_closes_at),checked_in_via='button',evidence_path=p_evidence_path,verification_status='pending'
   where session_id=p_session_id and technician_id=v_tech;
 else
  if v_row.time_in is null or v_row.time_out is not null then raise exception 'Time-in required or time-out already recorded'; end if;
  if p_evidence_path=v_row.evidence_path then raise exception 'A separate time-out photo is required'; end if;
  if v_at>v_session.ends_at+interval '4 hours' and not coalesce(v_at<=v_session.attendance_override_until,false) then raise exception 'Check-out window is closed'; end if;
  update public.training_attendance set time_out=v_at,time_out_override=(v_at>v_session.ends_at+interval '4 hours'),time_out_evidence_path=p_evidence_path,
   verification_status='pending',reviewed_by=null,reviewed_at=null,review_note=null
   where session_id=p_session_id and technician_id=v_tech;
 end if;
 return v_at;
end $$;
create or replace function public.guest_attendance_submit_photo(p_session_id uuid,p_evidence_path text,p_step text)
returns timestamptz language plpgsql security definer set search_path='' as $$
declare v_session public.training_sessions%rowtype; v_row public.training_guest_attendance%rowtype; v_at timestamptz;
begin
 if not public.guest_training_eligible() then raise exception 'Verified unlinked participant account required'; end if;
 if p_step is null or p_step not in ('in','out') then raise exception 'Invalid attendance step'; end if;
 if p_evidence_path is null or p_evidence_path !~ ('^'||auth.uid()::text||'/'||p_session_id::text||'/[0-9a-f-]{36}[.](jpg|png|webp)$') then raise exception 'Invalid photo path'; end if;
 select * into v_session from public.training_sessions where id=p_session_id for update;
 if not found or v_session.archived_at is not null then raise exception 'Session unavailable'; end if;
 select * into v_row from public.training_guest_attendance where session_id=p_session_id and user_id=auth.uid() for update;
 if not found then raise exception 'Training assignment required'; end if;
 if not exists(select 1 from storage.objects where bucket_id='training-attendance'
 and name=p_evidence_path and owner_id=auth.uid()::text
 and (metadata->>'mimetype') in ('image/jpeg','image/png','image/webp')
 and coalesce((metadata->>'size')::bigint,0) between 1 and 5242880)
 then raise exception 'Photo upload not found'; end if;
 v_at:=clock_timestamp();
 if p_step='in' then
  if v_row.time_in is not null then raise exception 'Time-in already recorded'; end if;
  if v_at not between v_session.checkin_opens_at and v_session.checkin_closes_at and not coalesce(v_at<=v_session.attendance_override_until,false) then raise exception 'Check-in window is closed'; end if;
  update public.training_guest_attendance set time_in=v_at,time_in_override=(v_at not between v_session.checkin_opens_at and v_session.checkin_closes_at),evidence_path=p_evidence_path,verification_status='pending'
   where session_id=p_session_id and user_id=auth.uid();
 else
  if v_row.time_in is null or v_row.time_out is not null then raise exception 'Time-in required or time-out already recorded'; end if;
  if p_evidence_path=v_row.evidence_path then raise exception 'A separate time-out photo is required'; end if;
  if v_at>v_session.ends_at+interval '4 hours' and not coalesce(v_at<=v_session.attendance_override_until,false) then raise exception 'Check-out window is closed'; end if;
  update public.training_guest_attendance set time_out=v_at,time_out_override=(v_at>v_session.ends_at+interval '4 hours'),time_out_evidence_path=p_evidence_path,
   verification_status='pending',reviewed_by=null,reviewed_at=null,review_note=null
   where session_id=p_session_id and user_id=auth.uid();
 end if;
 return v_at;
end $$;
create or replace view public.v_my_training_sessions with (security_barrier=true) as
select s.id,s.title,s.venue,s.starts_at,s.ends_at,s.checkin_opens_at,s.checkin_closes_at,
 a.time_in,a.time_out,
 case when a.verification_status='approved' and a.evidence_path is not null and a.time_out_evidence_path is not null and a.time_out is not null then 'Attended'
 when a.verification_status='rejected' then 'Rejected'
 when a.time_out is not null and (a.evidence_path is null or a.time_out_evidence_path is null) then 'Incomplete'
 when a.time_out is not null then 'For validation'
 when a.time_in is not null and now()>s.ends_at+interval '4 hours' and not coalesce(now()<=s.attendance_override_until,false) then 'Incomplete'
 when a.time_in is not null then 'Timed in'
 when now()>s.checkin_closes_at and not coalesce(now()<=s.attendance_override_until,false) then 'Absent' else 'Registered' end as attendance_status,
 a.verification_status,
 a.evidence_path is not null as has_time_in_photo,
 a.time_out_evidence_path is not null as has_time_out_photo,
 a.review_note, a.reviewed_at, s.attendance_override_until, a.time_in_override, a.time_out_override
from public.training_attendance a join public.training_sessions s on s.id=a.session_id
where a.technician_id=public.my_technician_id() and s.archived_at is null;
create or replace function public.guest_training_sessions()
returns setof public.v_my_training_sessions
language sql stable security definer set search_path='' as $$
select s.id,s.title,s.venue,s.starts_at,s.ends_at,s.checkin_opens_at,s.checkin_closes_at,
 a.time_in,a.time_out,
 case when a.verification_status='approved' and a.evidence_path is not null and a.time_out_evidence_path is not null and a.time_out is not null then 'Attended'
 when a.verification_status='rejected' then 'Rejected'
 when a.time_out is not null and (a.evidence_path is null or a.time_out_evidence_path is null) then 'Incomplete'
 when a.time_out is not null then 'For validation'
 when a.time_in is not null and now()>s.ends_at+interval '4 hours' and not coalesce(now()<=s.attendance_override_until,false) then 'Incomplete'
 when a.time_in is not null then 'Timed in'
 when now()>s.checkin_closes_at and not coalesce(now()<=s.attendance_override_until,false) then 'Absent' else 'Registered' end as attendance_status,
 a.verification_status,
 a.evidence_path is not null as has_time_in_photo,
 a.time_out_evidence_path is not null as has_time_out_photo,
 a.review_note, a.reviewed_at, s.attendance_override_until, a.time_in_override, a.time_out_override
from public.training_guest_attendance a join public.training_sessions s on s.id=a.session_id
where a.user_id=auth.uid() and public.guest_training_eligible() and s.archived_at is null order by s.starts_at desc limit 50;
$$;
-- New versions preserve compatibility with already deployed staff pages.
create or replace function public.attendance_admin_sessions_v3()
returns table(id uuid,title text,venue text,starts_at timestamptz,ends_at timestamptz,
 qr_token uuid,participants bigint,checked_in bigint,training_type_id integer,archived_at timestamptz,verified_count bigint,attendance_override_until timestamptz)
language sql security definer set search_path='' as $$
 select q.*,s.attendance_override_until from public.attendance_admin_sessions_v2() q
 join public.training_sessions s on s.id=q.id order by q.starts_at desc;
$$;
create or replace function public.attendance_review_queue_v4(p_session_id uuid)
returns table(technician_id uuid,employee_name text,time_in timestamptz,time_out timestamptz,
 evidence_path text,time_out_evidence_path text,verification_status text,review_note text,reviewed_at timestamptz,reviewed_by uuid,
 participant_kind text,participant_email text,temporary_bypass boolean)
language sql security definer set search_path='' as $$
 select q.*,coalesce(e.time_in_override or e.time_out_override,g.time_in_override or g.time_out_override,false)
 from public.attendance_review_queue_v3(p_session_id) q
 left join public.training_attendance e on q.participant_kind='employee' and e.session_id=p_session_id and e.technician_id=q.technician_id
 left join public.training_guest_attendance g on q.participant_kind='participant' and g.session_id=p_session_id and g.user_id=q.technician_id;
$$;
revoke all on function public.attendance_set_temporary_bypass(uuid,integer,text),public.attendance_admin_sessions_v3(),public.attendance_review_queue_v4(uuid) from public,anon,authenticated;
grant execute on function public.attendance_set_temporary_bypass(uuid,integer,text),public.attendance_admin_sessions_v3(),public.attendance_review_queue_v4(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
