-- Apply after 020. Existing attendance and review history are preserved.
begin;
alter table public.training_attendance add column if not exists time_out_evidence_path text;

-- No legacy QR or photo-free checkout may bypass the new workflow.
create or replace function public.attendance_time_in(p_session_id uuid default null,p_qr_token uuid default null)
returns timestamptz language plpgsql security invoker set search_path='' as $$
begin raise exception 'A time-in photo is required. Refresh the app and use My Training.'; end $$;
create or replace function public.attendance_time_out(p_session_id uuid)
returns timestamptz language plpgsql security invoker set search_path='' as $$
begin raise exception 'A time-out photo is required. Refresh the app and use My Training.'; end $$;

-- A single locked transaction records each step, after checking private object ownership.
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
  if v_at not between v_session.checkin_opens_at and v_session.checkin_closes_at then raise exception 'Check-in window is closed'; end if;
  update public.training_attendance set time_in=v_at,checked_in_via='button',evidence_path=p_evidence_path,verification_status='pending'
   where session_id=p_session_id and technician_id=v_tech;
 else
  if v_row.time_in is null or v_row.time_out is not null then raise exception 'Time-in required or time-out already recorded'; end if;
  if p_evidence_path=v_row.evidence_path then raise exception 'A separate time-out photo is required'; end if;
  if v_at>v_session.ends_at+interval '4 hours' then raise exception 'Check-out window is closed'; end if;
  update public.training_attendance set time_out=v_at,time_out_evidence_path=p_evidence_path,
   verification_status='pending',reviewed_by=null,reviewed_at=null,review_note=null
   where session_id=p_session_id and technician_id=v_tech;
 end if;
 return v_at;
end $$;
-- Keep legacy photo time-in clients compatible (same enforced rules).
create or replace function public.attendance_photo_time_in(p_session_id uuid,p_evidence_path text)
returns timestamptz language sql security invoker set search_path='' as $$
 select public.attendance_submit_photo(p_session_id,p_evidence_path,'in');
$$;

create or replace view public.v_my_training_sessions with (security_barrier=true) as
select s.id,s.title,s.venue,s.starts_at,s.ends_at,s.checkin_opens_at,s.checkin_closes_at,
 a.time_in,a.time_out,
 case when a.verification_status='approved' and a.evidence_path is not null and a.time_out_evidence_path is not null and a.time_out is not null then 'Attended'
 when a.verification_status='rejected' then 'Rejected'
 when a.time_out is not null and (a.evidence_path is null or a.time_out_evidence_path is null) then 'Incomplete'
 when a.time_out is not null then 'For validation'
 when a.time_in is not null and now()>s.ends_at+interval '4 hours' then 'Incomplete'
 when a.time_in is not null then 'Timed in'
 when now()>s.checkin_closes_at then 'Absent' else 'Registered' end as attendance_status,
 a.verification_status,
 a.evidence_path is not null as has_time_in_photo,
 a.time_out_evidence_path is not null as has_time_out_photo,
 a.review_note, a.reviewed_at
from public.training_attendance a join public.training_sessions s on s.id=a.session_id
where a.technician_id=public.my_technician_id() and s.archived_at is null;
revoke all on public.v_my_training_sessions from public,anon,authenticated;
grant select on public.v_my_training_sessions to authenticated;

-- New queue includes both images and reviewer audit information.
create or replace function public.attendance_review_queue_v2(p_session_id uuid)
returns table(technician_id uuid,employee_name text,time_in timestamptz,time_out timestamptz,
 evidence_path text,time_out_evidence_path text,verification_status text,review_note text,reviewed_at timestamptz,reviewed_by uuid)
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 return query select a.technician_id,concat_ws(' ',t.first_name,t.surname),a.time_in,a.time_out,
 a.evidence_path,a.time_out_evidence_path,a.verification_status,a.review_note,a.reviewed_at,a.reviewed_by
 from public.training_attendance a join public.technicians t on t.id=a.technician_id
 where a.session_id=p_session_id order by t.surname,t.first_name;
end $$;

-- All callers, including old cached pages, must satisfy final review rules.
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
 if not found or v_row.time_out is null or v_row.time_in is null or v_row.verification_status<>'pending' then raise exception 'No completed pending attendance to review'; end if;
 if p_approved and (v_row.evidence_path is null or v_row.time_out_evidence_path is null or v_row.evidence_path=v_row.time_out_evidence_path
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.evidence_path)
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.time_out_evidence_path))
 then raise exception 'Both separate photos must exist'; end if;
 if not p_approved and nullif(trim(coalesce(p_note,'')),'') is null then raise exception 'Rejection reason required'; end if;
 update public.training_attendance set verification_status=case when p_approved then 'approved' else 'rejected' end,
 reviewed_by=auth.uid(),reviewed_at=now(),review_note=left(nullif(trim(coalesce(p_note,'')),''),500)
 where session_id=p_session_id and technician_id=p_technician_id;
end $$;

-- Distinguish presence evidence from validated attendance; legacy approvals remain in history.
create or replace function public.attendance_verified_count(p_session_id uuid)
returns bigint language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 return (select count(*) from public.training_attendance a where a.session_id=p_session_id
 and a.verification_status='approved' and a.time_in is not null and a.time_out is not null
 and a.evidence_path is not null and a.time_out_evidence_path is not null);
end $$;
-- One roster query supplies all verified counts for the admin session list.
create or replace function public.attendance_admin_sessions_v2()
returns table(id uuid,title text,venue text,starts_at timestamptz,ends_at timestamptz,
 qr_token uuid,participants bigint,checked_in bigint,training_type_id integer,archived_at timestamptz,verified_count bigint)
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 return query select s.id,s.title,s.venue,s.starts_at,s.ends_at,s.qr_token,count(a.technician_id),count(a.time_in),
 s.training_type_id,s.archived_at,count(*) filter(where a.verification_status='approved' and a.time_in is not null and a.time_out is not null
 and a.evidence_path is not null and a.time_out_evidence_path is not null)
 from public.training_sessions s left join public.training_attendance a on a.session_id=s.id
 group by s.id order by s.starts_at desc limit 200;
end $$;
revoke all on function public.attendance_admin_sessions_v2() from public,anon,authenticated;
grant execute on function public.attendance_admin_sessions_v2() to authenticated;
revoke all on function public.attendance_submit_photo(uuid,text,text),public.attendance_photo_time_in(uuid,text),
 public.attendance_review_queue_v2(uuid),public.attendance_review(uuid,uuid,boolean,text),public.attendance_verified_count(uuid),
 public.attendance_time_in(uuid,uuid),public.attendance_time_out(uuid) from public,anon,authenticated;
grant execute on function public.attendance_submit_photo(uuid,text,text),public.attendance_photo_time_in(uuid,text),
 public.attendance_review_queue_v2(uuid),public.attendance_review(uuid,uuid,boolean,text),public.attendance_verified_count(uuid),
 public.attendance_time_in(uuid,uuid),public.attendance_time_out(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
