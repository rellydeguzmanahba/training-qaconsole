// Only the verified user's own Auth session can set its password.
export async function setTrainingPassword(sb, userId, password, confirmation) {
 if(password.length<12||new TextEncoder().encode(password).length>72) return {error:'Use a password of 12 characters or more, up to 72 bytes.'};
 if(password!==confirmation) return {error:'The passwords do not match.'};
 try {
  const session=await sb.auth.getSession();
  if(session.error||session.data?.session?.user?.id!==userId) return {error:'Your session has expired. Sign in using a new verification code.'};
  const status=await sb.rpc('guest_training_password_status');
  if(status.error) return {error:'Could not check your account. Ask your TDO to check migration 023.'};
  if(status.data==='ready')return {ok:true}; // Another tab already completed setup. Never overwrite it.
  if(status.data!=='required')return {error:'Password setup is not available for this account. Sign in again.'};
  const {error}=await sb.auth.updateUser({password});
  if(error){
   if(error.code==='weak_password')return {error:'Choose a stronger password.'};
   if(error.code==='reauthentication_needed'||error.code==='session_not_found')return {error:'Sign out and request a new verification code to continue.'};
   return {error:'Could not create your password. Please try again or contact your TDO.'};
  }
  return {ok:true};
 } catch {return {error:'Could not connect. Check your connection and try again.'};}
}
