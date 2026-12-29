-- Restrict Viewer accounts to the learner portal without deleting or re-linking accounts.
-- Requires 010b, 022, 023 and 20261031_exam_management.
begin;

-- Existing staff-wide SELECT policies and evidence storage call this helper.
create or replace function public.is_active_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.active
      and p.role in ('admin','qa','trainer','supervisor')
  )
$$;

-- The penalty reference policy explicitly listed Viewer rather than using the helper.
do $$
begin
  if to_regclass('public.qa_penalty_reference') is not null then
    execute 'drop policy if exists qa_penalty_reference_read on public.qa_penalty_reference';
    execute 'create policy qa_penalty_reference_read on public.qa_penalty_reference for select to authenticated using (public.is_active_user())';
  end if;
end $$;

-- TDO-only examination roster: verified, password-ready QR attendees and active linked technicians.
create or replace function public.exam_eligible_learners()
returns table(user_id uuid, full_name text, role public.app_role)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.exam_is_trainer() then
    raise exception 'Not allowed';
  end if;
  return query
    select p.user_id, p.full_name, p.role
    from public.profiles p
    join auth.users u on u.id=p.user_id
    where (p.role='technician' and p.active)
       or (p.role='viewer' and u.email_confirmed_at is not null
           and nullif(u.encrypted_password,'') is not null
           and not exists(select 1 from public.technician_accounts ta where ta.user_id=p.user_id)
           and (p.active or exists(select 1 from public.training_guest_attendance a where a.user_id=p.user_id)))
    order by p.full_name, p.user_id;
end $$;
revoke all on function public.exam_eligible_learners() from public, anon, authenticated;
grant execute on function public.exam_eligible_learners() to authenticated;
notify pgrst,'reload schema';
commit;
