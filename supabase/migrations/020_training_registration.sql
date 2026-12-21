-- 020_training_registration.sql
-- Requires 010b, 014, 015 and 017. No existing attendance records are modified.
begin;
create table if not exists public.training_join_requests (
 session_id uuid not null references public.training_sessions(id) on delete cascade,
 technician_id uuid not null references public.technicians(id),
 requested_at timestamptz not null default now(),
 status text not null default 'pending' check(status in ('pending','approved','declined')),
 decided_at timestamptz,
 decided_by uuid references auth.users(id),
 decision_note text,
 primary key(session_id,technician_id)
);
alter table public.training_join_requests enable row level security;
revoke all on public.training_join_requests from public,anon,authenticated;

-- Only linked active employees may preview the scanned session, never other employees.
create or replace function public.training_registration_preview(p_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_tech uuid; v_result jsonb;
begin
 v_tech:=public.my_technician_id();
 if auth.uid() is null or v_tech is null then raise exception 'Active linked employee required'; end if;
 select jsonb_build_object('id',s.id,'title',s.title,'venue',s.venue,'starts_at',s.starts_at,'ends_at',s.ends_at,
 'open',s.archived_at is null and now()<=s.checkin_closes_at,
 'assigned',a.technician_id is not null,'status',case when a.technician_id is not null then 'approved' else coalesce(r.status,'not_requested') end,
 'decision_note',r.decision_note,'time_in',a.time_in,'time_out',a.time_out)
 into v_result from public.training_sessions s
 left join public.training_join_requests r on r.session_id=s.id and r.technician_id=v_tech
 left join public.training_attendance a on a.session_id=s.id and a.technician_id=v_tech
 where s.qr_token=p_token and s.archived_at is null;
 if v_result is null then raise exception 'Session not found or archived'; end if;
 return v_result;
end $$;

create or replace function public.training_registration_my_requests()
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_tech uuid; v_result jsonb;
begin
 v_tech:=public.my_technician_id();
 if auth.uid() is null or v_tech is null then raise exception 'Active linked employee required'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'venue',s.venue,
 'starts_at',s.starts_at,'ends_at',s.ends_at,'status',case when a.technician_id is not null then 'approved' else r.status end,
 'decision_note',r.decision_note,'archived',s.archived_at is not null,'assigned',a.technician_id is not null) order by r.requested_at desc),'[]'::jsonb)
 into v_result from public.training_join_requests r join public.training_sessions s on s.id=r.session_id
 left join public.training_attendance a on a.session_id=s.id and a.technician_id=v_tech
 where r.technician_id=v_tech;
 return v_result;
end $$;

create or replace function public.training_registration_request(p_token uuid)
returns void language plpgsql security definer set search_path='' as $$
declare v_tech uuid; v_session public.training_sessions%rowtype;
begin
 v_tech:=public.my_technician_id();
 if auth.uid() is null or v_tech is null then raise exception 'Active linked employee required'; end if;
 select * into v_session from public.training_sessions where qr_token=p_token for update;
 if not found or v_session.archived_at is not null or now()>v_session.checkin_closes_at then raise exception 'Registration closed or session unavailable'; end if;
 if exists(select 1 from public.training_attendance where session_id=v_session.id and technician_id=v_tech) then return; end if;
 insert into public.training_join_requests(session_id,technician_id) values(v_session.id,v_tech)
 on conflict (session_id,technician_id) do nothing;
end $$;

create or replace function public.training_registration_queue(p_session_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_result jsonb;
begin
 if auth.uid() is null or not public.has_role(array['admin','trainer']::public.app_role[]) then raise exception 'Not authorized'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('technician_id',r.technician_id,'employee_name',concat_ws(' ',t.first_name,t.surname),
 'status',case when a.technician_id is not null then 'approved' else r.status end,'requested_at',r.requested_at,
 'decision_note',r.decision_note) order by r.requested_at),'[]'::jsonb) into v_result
 from public.training_join_requests r join public.technicians t on t.id=r.technician_id
 left join public.training_attendance a on a.session_id=r.session_id and a.technician_id=r.technician_id
 where r.session_id=p_session_id;
 return v_result;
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
   if now()>v_session.checkin_closes_at then raise exception 'Attendance window has closed'; end if;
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
revoke all on function public.training_registration_preview(uuid),public.training_registration_my_requests(),
 public.training_registration_request(uuid),public.training_registration_queue(uuid),public.training_registration_decide(uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.training_registration_preview(uuid),public.training_registration_my_requests(),
 public.training_registration_request(uuid),public.training_registration_queue(uuid),public.training_registration_decide(uuid,uuid,boolean,text) to authenticated;
notify pgrst, 'reload schema';
commit;
