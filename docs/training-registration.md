# QR training registration and TDO approval

Deploy the app together with `supabase/migrations/020_training_registration.sql`. Run that migration in the existing Training & QA Supabase SQL Editor after migrations 010b, 014, 015 and 017. Migration 020 is additive and does not change existing attendance. Do not run it on a different Supabase project.

TDO uses the existing **trainer** role (admin can also approve). Employees must have the existing active technician account link. Public QR URLs contain a random session token, never an employee ID. The authenticated employee must explicitly request to join. A staff approval inserts the attendance roster entry atomically; request submission never creates attendance or timestamps. Declines require a reason, duplicate requests are ignored, and ended/archived sessions cannot accept new requests. The request window ends when check-in closes.

## New employee account
The QR login shows an opt-in registration button. If Supabase email signups are disabled (the original deployment intentionally disables them), new employees should ask the administrator to provision an account. For self-registration, an authorized admin must enable email signup with email confirmation and suitable rate limiting/CAPTCHA and permit the site URL redirect carrying the attendance query. The existing new-user trigger must keep new profiles inactive, and administrators must verify and link the technician via Settings → Technician accounts. Do not bypass this identity-linking step. New users should reopen the QR code after account activation if needed.

## Acceptance checklist
1. Create a separate test training session; leave the employee unassigned.
2. Scan QR while signed out: sign in, confirm the selected session is shown in My Training.
3. Request to join twice: exactly one pending request; no entry in attendance roster.
4. From a separate unauthorized account, verify RPC access to another employee's request is denied; employee cannot approve or list staff queue; anon cannot call these RPCs.
5. Log in as trainer or administrator, Attendance → Training Requests, approve the test request; one employee in attendance roster, no check-in time until employee acts.
6. As employee refresh My Training: Approved; check in using QR within the check-in window, or use existing manual photo verification. Test time-out separately.
7. Decline a separate request with a reason: employee sees reason, no attendance assignment.
8. Scan an expired or archived token: no new registration. New account verification/linking must not automatically assign or impersonate an employee.
9. Confirm existing pre-assigned attendees can still check in. Keep original data and archive the test session afterward.

SQL and JavaScript are not proof of production operation until this checklist passes.
