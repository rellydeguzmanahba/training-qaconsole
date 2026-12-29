import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

if (!window.supabase?.createClient) {
  throw new Error('Supabase library failed to load (check network / content blockers).');
}

// Only process actual Auth callbacks; normal app routes still use the hash router.
const callbackHash=new URLSearchParams(location.hash.slice(1));
const callbackQuery=new URLSearchParams(location.search);
const isAuthCallback=callbackHash.has('access_token')||callbackHash.has('error_code')||callbackHash.has('error')||callbackQuery.has('code')||callbackQuery.has('error_code');
export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: isAuthCallback },
});
