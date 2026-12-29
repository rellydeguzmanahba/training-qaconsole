// QR training passwordless login; never grants roles or bypasses email confirmation.
const messages = {
  signup_disabled: 'New account registration is disabled in Supabase.',
  email_provider_disabled: 'Email authentication is disabled in Supabase.',
  otp_disabled: 'Magic links are disabled in Supabase.',
  email_address_not_authorized: 'The email service does not deliver to this address. Ask your TDO to configure custom SMTP.',
  over_email_send_rate_limit: 'The training project email limit has been reached. If you already have a password, choose Sign in with password instead. New participants: ask the TDO to configure custom SMTP.',
  over_request_rate_limit: 'Too many requests. Please wait before trying again.',
  email_address_invalid: 'Enter a valid email address.',
  validation_failed: 'Check your email and name, then try again.',
  unexpected_failure: 'The authentication service could not send the link. Ask your TDO to check Auth logs and SMTP.'
};
export async function requestTrainingMagicLink(sb, token, email, first, last, pageUrl) {
  if (!first.trim() || first.trim().length > 80 || last.trim().length > 80) return {error:'Enter a valid first name and optional last name.'};
  const url = new URL(pageUrl);
  url.search = ''; url.hash = '';
  url.searchParams.set('attendance', token);
  try {
    const {error} = await sb.auth.signInWithOtp({
      email:email.trim(),
      options:{shouldCreateUser:true,emailRedirectTo:url.href,data:{
        full_name:[first.trim(),last.trim()].filter(Boolean).join(' '),
        training_first_name:first.trim(),training_last_name:last.trim()
      }}
    });
    if(error){
      const code=typeof error.code==='string' && /^[a-z0-9_]{1,80}$/.test(error.code) ? error.code : null;
      return {error:messages[code] || ('Could not send the magic link.'+(code?' Error: '+code+'.':'')+' Contact your TDO.')};
    }
    return {message:'Check your email and spam folder. Open the magic link to sign in and continue to training attendance. Do not share the link.'};
  } catch {
    return {error:'Could not connect to the authentication service. Check your connection and try again.'};
  }
}
