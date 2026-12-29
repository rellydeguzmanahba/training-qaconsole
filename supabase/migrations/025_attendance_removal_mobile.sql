-- 025: reversible removal from attendance validation, with an audit trail.
-- Apply after 024. Never deletes profiles, attendance history or photos.
begin;
alter table public.training_attendance add column if not exists removed_at timestamptz;
alter table public.training_attendance add column if not exists removed_by uuid references auth.users(id) on delete set null;
alter table public.training_attendance add column if not exists removal_reason text;
alter table public.training_guest_attendance add column if not exists removed_at timestamptz;
alter table public.training_guest_attendance add column if not exists removed_by uuid references auth.users(id) on delete set null;
alter table public.training_guest_attendance add column if not exists removal_reason text;
create table if not exists public.attendance_removal_events (
 id bigint generated always as identity primary key,
 session_id uuid not null references public.training_sessions(id) on delete cascade,
 participant_id uuid not null,
 participant_kind text not null check(participant_kind in ('employee','participant')),
 actor_id uuid references auth.users(id) on delete set null,
 removed boolean not null, reason text not null, happened_at timestamptz not null default now()
);
alter table public.attendance_removal_events enable row level security;
revoke all on public.attendance_removal_events from public,anon,authenticated;

create or replace function public.attendance_set_removed(p_session_id uuid,p_participant_id uuid,p_kind text,p_removed boolean,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
declare s public.training_sessions%rowtype; v_old timestamptz;
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 if p_kind is null or p_kind not in ('employee','participant') or p_removed is null then raise exception 'Invalid attendance action'; end if;
 if coalesce(length(trim(p_reason)),0) not between 1 and 240 then raise exception 'Reason required (up to 240 characters)'; end if;
 select * into s from public.training_sessions where id=p_session_id for update;
 if not found or s.archived_at is not null then raise exception 'Session unavailable or archived'; end if;
 if p_kind='employee' then
  select a.removed_at into v_old from public.training_attendance a where a.session_id=p_session_id and a.technician_id=p_participant_id for update;
 else
  select a.removed_at into v_old from public.training_guest_attendance a where a.session_id=p_session_id and a.user_id=p_participant_id for update;
 end if;
 if not found then raise exception 'Attendance record not found'; end if;
 if (v_old is not null)=p_removed then return; end if;
 if p_kind='employee' then
  update public.training_attendance set removed_at=case when p_removed then now() else null end,
   removed_by=case when p_removed then auth.uid() else null end,removal_reason=case when p_removed then trim(p_reason) else null end
   where session_id=p_session_id and technician_id=p_participant_id;
 else
  update public.training_guest_attendance set removed_at=case when p_removed then now() else null end,
   removed_by=case when p_removed then auth.uid() else null end,removal_reason=case when p_removed then trim(p_reason) else null end
   where session_id=p_session_id and user_id=p_participant_id;
 end if;
 insert into public.attendance_removal_events(session_id,participant_id,participant_kind,actor_id,removed,reason)
 values(p_session_id,p_participant_id,p_kind,auth.uid(),p_removed,trim(p_reason));
end $$;
create or replace function public.guest_training_can_upload(p_name text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.guest_training_eligible() and exists (
 select 1 from public.training_guest_attendance a join public.training_sessions s on s.id=a.session_id
 where a.user_id=auth.uid() and s.archived_at is null and a.time_out is null and a.removed_at is null
 and ( (a.time_in is null and (now() between s.checkin_opens_at and s.checkin_closes_at or coalesce(now()<=s.attendance_override_until,false)))
 or (a.time_in is not null and (now()<=s.ends_at+interval '4 hours' or coalesce(now()<=s.attendance_override_until,false))))
 and p_name ~ ('^'||auth.uid()::text||'/'||s.id::text||'/[0-9a-f-]{36}[.](jpg|png|webp)$'));
$$;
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
 if v_row.removed_at is not null then raise exception 'Attendance was removed by TDO'; end if;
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
 if v_row.removed_at is not null then raise exception 'Attendance was removed by TDO'; end if;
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
create or replace function public.attendance_review(p_session_id uuid,p_technician_id uuid,p_approved boolean,p_note text default null)
returns void language plpgsql security definer set search_path='' as $$
declare v_session public.training_sessions%rowtype; v_row public.training_attendance%rowtype;
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 if p_approved is null then raise exception 'Decision required'; end if;
 select * into v_session from public.training_sessions where id=p_session_id for update;
 if not found or v_session.archived_at is not null then raise exception 'Session unavailable'; end if;
 if now()<v_session.ends_at then raise exception 'Review opens after training ends'; end if;
 select * into v_row from public.training_attendance where session_id=p_session_id and technician_id=p_technician_id for update;
 if not found or v_row.removed_at is not null or v_row.time_out is null or v_row.time_in is null or v_row.verification_status<>'pending' then raise exception 'No completed pending attendance to review'; end if;
 if p_approved and (v_row.evidence_path is null or v_row.time_out_evidence_path is null or v_row.evidence_path=v_row.time_out_evidence_path
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.evidence_path)
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.time_out_evidence_path))
 then raise exception 'Both separate photos must exist'; end if;
 if not p_approved and nullif(trim(coalesce(p_note,'')),'') is null then raise exception 'Rejection reason required'; end if;
 update public.training_attendance set verification_status=case when p_approved then 'approved' else 'rejected' end,
 reviewed_by=auth.uid(),reviewed_at=now(),review_note=left(nullif(trim(coalesce(p_note,'')),''),500)
 where session_id=p_session_id and technician_id=p_technician_id;
end $$;
create or replace function public.guest_attendance_review(p_session_id uuid,p_technician_id uuid,p_approved boolean,p_note text default null)
returns void language plpgsql security definer set search_path='' as $$
declare v_session public.training_sessions%rowtype; v_row public.training_guest_attendance%rowtype;
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 if p_approved is null then raise exception 'Decision required'; end if;
 select * into v_session from public.training_sessions where id=p_session_id for update;
 if not found or v_session.archived_at is not null then raise exception 'Session unavailable'; end if;
 if now()<v_session.ends_at then raise exception 'Review opens after training ends'; end if;
 select * into v_row from public.training_guest_attendance where session_id=p_session_id and user_id=p_technician_id for update;
 if not found or v_row.removed_at is not null or v_row.time_out is null or v_row.time_in is null or v_row.verification_status<>'pending' then raise exception 'No completed pending attendance to review'; end if;
 if p_approved and (v_row.evidence_path is null or v_row.time_out_evidence_path is null or v_row.evidence_path=v_row.time_out_evidence_path
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.evidence_path)
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.time_out_evidence_path))
 then raise exception 'Both separate photos must exist'; end if;
 if not p_approved and nullif(trim(coalesce(p_note,'')),'') is null then raise exception 'Rejection reason required'; end if;
 update public.training_guest_attendance set verification_status=case when p_approved then 'approved' else 'rejected' end,
 reviewed_by=auth.uid(),reviewed_at=now(),review_note=left(nullif(trim(coalesce(p_note,'')),''),500)
 where session_id=p_session_id and user_id=p_technician_id;
end $$;
create or replace view public.v_my_training_sessions with (security_barrier=true) as
select s.id,s.title,s.venue,s.starts_at,s.ends_at,s.checkin_opens_at,s.checkin_closes_at,
 a.time_in,a.time_out,
 case when a.removed_at is not null then 'Removed'
 when a.verification_status='approved' and a.evidence_path is not null and a.time_out_evidence_path is not null and a.time_out is not null then 'Attended'
 when a.verification_status='rejected' then 'Rejected'
 when a.time_out is not null and (a.evidence_path is null or a.time_out_evidence_path is null) then 'Incomplete'
 when a.time_out is not null then 'For validation'
 when a.time_in is not null and now()>s.ends_at+interval '4 hours' and not coalesce(now()<=s.attendance_override_until,false) then 'Incomplete'
 when a.time_in is not null then 'Timed in'
 when now()>s.checkin_closes_at and not coalesce(now()<=s.attendance_override_until,false) then 'Absent' else 'Registered' end as attendance_status,
 a.verification_status,
 a.evidence_path is not null as has_time_in_photo,
 a.time_out_evidence_path is not null as has_time_out_photo,
 a.review_note, a.reviewed_at, s.attendance_override_until, a.time_in_override, a.time_out_override, a.removed_at
from public.training_attendance a join public.training_sessions s on s.id=a.session_id
where a.technician_id=public.my_technician_id() and s.archived_at is null;
create or replace function public.guest_training_sessions()
returns setof public.v_my_training_sessions
language sql stable security definer set search_path='' as $$
select s.id,s.title,s.venue,s.starts_at,s.ends_at,s.checkin_opens_at,s.checkin_closes_at,
 a.time_in,a.time_out,
 case when a.removed_at is not null then 'Removed'
 when a.verification_status='approved' and a.evidence_path is not null and a.time_out_evidence_path is not null and a.time_out is not null then 'Attended'
 when a.verification_status='rejected' then 'Rejected'
 when a.time_out is not null and (a.evidence_path is null or a.time_out_evidence_path is null) then 'Incomplete'
 when a.time_out is not null then 'For validation'
 when a.time_in is not null and now()>s.ends_at+interval '4 hours' and not coalesce(now()<=s.attendance_override_until,false) then 'Incomplete'
 when a.time_in is not null then 'Timed in'
 when now()>s.checkin_closes_at and not coalesce(now()<=s.attendance_override_until,false) then 'Absent' else 'Registered' end as attendance_status,
 a.verification_status,
 a.evidence_path is not null as has_time_in_photo,
 a.time_out_evidence_path is not null as has_time_out_photo,
 a.review_note, a.reviewed_at, s.attendance_override_until, a.time_in_override, a.time_out_override, a.removed_at
from public.training_guest_attendance a join public.training_sessions s on s.id=a.session_id
where a.user_id=auth.uid() and public.guest_training_eligible() and s.archived_at is null order by s.starts_at desc limit 50;
$$;
create or replace function public.attendance_verified_count(p_session_id uuid)
returns bigint language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 return (select count(*) from (select session_id,verification_status,time_in,time_out,evidence_path,time_out_evidence_path from public.training_attendance where removed_at is null union all select session_id,verification_status,time_in,time_out,evidence_path,time_out_evidence_path from public.training_guest_attendance where removed_at is null) a where a.session_id=p_session_id
 and a.verification_status='approved' and a.time_in is not null and a.time_out is not null
 and a.evidence_path is not null and a.time_out_evidence_path is not null);
end $$;
create or replace function public.attendance_admin_sessions_v2()
returns table(id uuid,title text,venue text,starts_at timestamptz,ends_at timestamptz,
 qr_token uuid,participants bigint,checked_in bigint,training_type_id integer,archived_at timestamptz,verified_count bigint)
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 return query select s.id,s.title,s.venue,s.starts_at,s.ends_at,s.qr_token,count(a.technician_id),count(a.time_in),
 s.training_type_id,s.archived_at,count(*) filter(where a.verification_status='approved' and a.time_in is not null and a.time_out is not null
 and a.evidence_path is not null and a.time_out_evidence_path is not null)
 from public.training_sessions s left join (select session_id,technician_id,time_in,time_out,verification_status,evidence_path,time_out_evidence_path from public.training_attendance where removed_at is null union all select session_id,user_id,time_in,time_out,verification_status,evidence_path,time_out_evidence_path from public.training_guest_attendance where removed_at is null) a on a.session_id=s.id
 group by s.id order by s.starts_at desc limit 200;
end $$;
-- Review history remains available, while the current roster can filter removed entries.
create or replace function public.attendance_review_queue_v5(p_session_id uuid)
returns table(technician_id uuid,employee_name text,time_in timestamptz,time_out timestamptz,
 evidence_path text,time_out_evidence_path text,verification_status text,review_note text,reviewed_at timestamptz,reviewed_by uuid,
 participant_kind text,participant_email text,temporary_bypass boolean,removed_at timestamptz,removal_reason text)
language sql security definer set search_path='' as $$
 select q.*,coalesce(e.removed_at,g.removed_at),coalesce(e.removal_reason,g.removal_reason)
 from public.attendance_review_queue_v4(p_session_id) q
 left join public.training_attendance e on q.participant_kind='employee' and e.session_id=p_session_id and e.technician_id=q.technician_id
 left join public.training_guest_attendance g on q.participant_kind='participant' and g.session_id=p_session_id and g.user_id=q.technician_id;
$$;
revoke all on function public.attendance_set_removed(uuid,uuid,text,boolean,text),public.attendance_review_queue_v5(uuid) from public,anon,authenticated;
grant execute on function public.attendance_set_removed(uuid,uuid,text,boolean,text),public.attendance_review_queue_v5(uuid) to authenticated;
create or replace function public.guest_training_preview(p_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if not public.guest_training_eligible() then raise exception 'Verified unlinked participant account required'; end if;
 select jsonb_build_object('id',s.id,'title',s.title,'venue',s.venue,'starts_at',s.starts_at,'ends_at',s.ends_at,
 'assigned',exists(select 1 from public.training_guest_attendance a where a.session_id=s.id and a.user_id=auth.uid()),
 'removed',exists(select 1 from public.training_guest_attendance a where a.session_id=s.id and a.user_id=auth.uid() and a.removed_at is not null),
 'open',(now()<=s.checkin_closes_at or coalesce(now()<=s.attendance_override_until,false))) into result
 from public.training_sessions s where s.qr_token=p_token and s.archived_at is null;
 if result is null then raise exception 'Training session unavailable'; end if;
 return result;
end $$;

notify pgrst,'reload schema';
commit;
