-- 023: First-time QR participants set a password after email verification.
-- Apply after 022. Never exposes the password or its hash; no account data is changed.
begin;
create or replace function public.guest_training_password_status()
returns text language sql stable security definer set search_path='' as $$
 select coalesce((
  select case when nullif(u.encrypted_password,'') is null then 'required' else 'ready' end
  from auth.users u join public.profiles p on p.user_id=u.id
  where u.id=auth.uid() and u.email_confirmed_at is not null and p.role='viewer'
  and not exists(select 1 from public.technician_accounts ta where ta.user_id=u.id)
 ),'ineligible');
$$;
revoke all on function public.guest_training_password_status() from public,anon,authenticated;
grant execute on function public.guest_training_password_status() to authenticated;

-- All participant-only attendance RPCs already check guest_training_eligible().
-- Require a password to be set, without changing any staff or linked employee access.
create or replace function public.guest_training_eligible()
returns boolean language sql stable security definer set search_path='' as $$
 select public.guest_training_password_status()='ready';
$$;
revoke all on function public.guest_training_eligible() from public,anon,authenticated;
grant execute on function public.guest_training_eligible() to authenticated;
notify pgrst,'reload schema';
commit;
