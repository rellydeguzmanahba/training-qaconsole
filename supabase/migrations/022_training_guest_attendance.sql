-- 022: QR participants do not need an employee account link or TDO enrollment approval.
-- Apply after 021. Existing employee records and role permissions are unchanged.
begin;
create table if not exists public.training_guest_attendance (
 session_id uuid not null references public.training_sessions(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 first_name text not null check (length(trim(first_name)) between 1 and 80),
 last_name text check (last_name is null or length(last_name) <= 80),
 time_in timestamptz, time_out timestamptz,
 evidence_path text, time_out_evidence_path text,
 verification_status text not null default 'pending' check (verification_status in ('pending','approved','rejected')),
 reviewed_by uuid references auth.users(id) on delete set null, reviewed_at timestamptz, review_note text,
 created_at timestamptz not null default now(),
 primary key (session_id,user_id)
);
alter table public.training_guest_attendance enable row level security;
revoke all on public.training_guest_attendance from public,anon,authenticated;

-- Viewer status alone never grants staff access. Inactive viewers may attend only via a valid QR.
create or replace function public.guest_training_eligible()
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p join auth.users u on u.id=p.user_id
 where p.user_id=auth.uid() and p.role='viewer' and u.email_confirmed_at is not null
 and not exists(select 1 from public.technician_accounts ta where ta.user_id=p.user_id));
$$;
create or replace function public.guest_training_join(p_token uuid,p_first_name text,p_last_name text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare s public.training_sessions%rowtype;
begin
 if not public.guest_training_eligible() then raise exception 'Verified unlinked participant account required'; end if;
 if coalesce(length(trim(p_first_name)),0) not between 1 and 80 or coalesce(length(trim(p_last_name)),0)>80 then raise exception 'Enter a valid first name (and optional last name)'; end if;
 select * into s from public.training_sessions where qr_token=p_token for update;
 if not found or s.archived_at is not null then raise exception 'Training session unavailable'; end if;
 if exists(select 1 from public.training_guest_attendance a where a.session_id=s.id and a.user_id=auth.uid()) then return s.id; end if;
 if now()>s.checkin_closes_at then raise exception 'Registration has closed'; end if;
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
 'open',now()<=s.checkin_closes_at) into result
 from public.training_sessions s where s.qr_token=p_token and s.archived_at is null;
 if result is null then raise exception 'Training session unavailable'; end if;
 return result;
end $$;
create or replace function public.guest_training_can_upload(p_name text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.guest_training_eligible() and exists (
 select 1 from public.training_guest_attendance a join public.training_sessions s on s.id=a.session_id
 where a.user_id=auth.uid() and s.archived_at is null and a.time_out is null
 and ( (a.time_in is null and now() between s.checkin_opens_at and s.checkin_closes_at)
 or (a.time_in is not null and now()<=s.ends_at+interval '4 hours'))
 and p_name ~ ('^'||auth.uid()::text||'/'||s.id::text||'/[0-9a-f-]{36}[.](jpg|png|webp)$'));
$$;
drop policy if exists attendance_guest_upload on storage.objects;
create policy attendance_guest_upload on storage.objects for insert to authenticated
with check(bucket_id='training-attendance' and public.guest_training_can_upload(name));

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
  if v_at not between v_session.checkin_opens_at and v_session.checkin_closes_at then raise exception 'Check-in window is closed'; end if;
  update public.training_guest_attendance set time_in=v_at,evidence_path=p_evidence_path,verification_status='pending'
   where session_id=p_session_id and user_id=auth.uid();
 else
  if v_row.time_in is null or v_row.time_out is not null then raise exception 'Time-in required or time-out already recorded'; end if;
  if p_evidence_path=v_row.evidence_path then raise exception 'A separate time-out photo is required'; end if;
  if v_at>v_session.ends_at+interval '4 hours' then raise exception 'Check-out window is closed'; end if;
  update public.training_guest_attendance set time_out=v_at,time_out_evidence_path=p_evidence_path,
   verification_status='pending',reviewed_by=null,reviewed_at=null,review_note=null
   where session_id=p_session_id and user_id=auth.uid();
 end if;
 return v_at;
end $$;
create or replace function public.guest_training_sessions()
returns setof public.v_my_training_sessions
language sql stable security definer set search_path='' as $$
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
from public.training_guest_attendance a join public.training_sessions s on s.id=a.session_id
where a.user_id=auth.uid() and public.guest_training_eligible() and s.archived_at is null order by s.starts_at desc limit 50;
$$;
create or replace function public.attendance_review_queue_v3(p_session_id uuid)
returns table(technician_id uuid,employee_name text,time_in timestamptz,time_out timestamptz,
 evidence_path text,time_out_evidence_path text,verification_status text,review_note text,reviewed_at timestamptz,reviewed_by uuid,
 participant_kind text, participant_email text)
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 return query select q.*, 'employee'::text, null::text from public.attendance_review_queue_v2(p_session_id) q
 union all select a.user_id,concat_ws(' ',a.first_name,a.last_name),a.time_in,a.time_out,a.evidence_path,a.time_out_evidence_path,
 a.verification_status,a.review_note,a.reviewed_at,a.reviewed_by,'participant'::text,u.email::text
 from public.training_guest_attendance a join auth.users u on u.id=a.user_id where a.session_id=p_session_id;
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
 if not found or v_row.time_out is null or v_row.time_in is null or v_row.verification_status<>'pending' then raise exception 'No completed pending attendance to review'; end if;
 if p_approved and (v_row.evidence_path is null or v_row.time_out_evidence_path is null or v_row.evidence_path=v_row.time_out_evidence_path
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.evidence_path)
 or not exists(select 1 from storage.objects where bucket_id='training-attendance' and name=v_row.time_out_evidence_path))
 then raise exception 'Both separate photos must exist'; end if;
 if not p_approved and nullif(trim(coalesce(p_note,'')),'') is null then raise exception 'Rejection reason required'; end if;
 update public.training_guest_attendance set verification_status=case when p_approved then 'approved' else 'rejected' end,
 reviewed_by=auth.uid(),reviewed_at=now(),review_note=left(nullif(trim(coalesce(p_note,'')),''),500)
 where session_id=p_session_id and user_id=p_technician_id;
end $$;

create or replace function public.attendance_verified_count(p_session_id uuid)
returns bigint language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 return (select count(*) from (select session_id,verification_status,time_in,time_out,evidence_path,time_out_evidence_path from public.training_attendance union all select session_id,verification_status,time_in,time_out,evidence_path,time_out_evidence_path from public.training_guest_attendance) a where a.session_id=p_session_id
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
 from public.training_sessions s left join (select session_id,technician_id,time_in,time_out,verification_status,evidence_path,time_out_evidence_path from public.training_attendance union all select session_id,user_id,time_in,time_out,verification_status,evidence_path,time_out_evidence_path from public.training_guest_attendance) a on a.session_id=s.id
 group by s.id order by s.starts_at desc limit 200;
end $$;
revoke all on function public.guest_training_eligible(),public.guest_training_join(uuid,text,text),public.guest_training_preview(uuid),public.guest_training_can_upload(text),public.guest_training_sessions(),public.guest_attendance_submit_photo(uuid,text,text),public.attendance_review_queue_v3(uuid),public.guest_attendance_review(uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.guest_training_eligible(),public.guest_training_join(uuid,text,text),public.guest_training_preview(uuid),public.guest_training_can_upload(text),public.guest_training_sessions(),public.guest_attendance_submit_photo(uuid,text,text),public.attendance_review_queue_v3(uuid),public.guest_attendance_review(uuid,uuid,boolean,text) to authenticated;
notify pgrst,'reload schema';
commit;
