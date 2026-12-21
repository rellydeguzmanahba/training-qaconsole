# Dual photo attendance / TDO validation
Apply `supabase/migrations/021_attendance_dual_evidence.sql` to the existing Training & QA Supabase project after 020. Do not apply to the Warehouse project. This additive migration preserves existing rows and review records. Historical approvals lacking two photos are not counted in the new verified total. The QR opens registration; it no longer bypasses photo evidence. The employee must be assigned, check in during the original window, and check out within four hours of the scheduled end. Early departure can be recorded accurately; the TDO evaluates duration. Attendance is not training completion or exam credit.

## Acceptance checks
- Employee approved registration shows time-in photo input; submit is disabled before photo selection.
- Missing, oversized or unsupported photos rejected. Attempt legacy no-photo RPCs: rejected.
- Separate private upload for checkout. Duplicate timestamp and repeated path rejected.
- Before session end, staff review cannot approve. After end, both actual photo objects and both timestamps required.
- TDO can view both evidence photos, duration and decision time. Reject requires reason. Nonstaff cannot review.
- Counts distinguish checked-in and verified. Refresh employee page after approval.
- Verify an actual phone camera and gallery on iOS/Android; the browser capture hint is not proof that an image is live. TDO must inspect both photos.
- Verify old records remain available; archive and delete workflows unchanged.

## Dedicated review workspace
Admin and Trainer (TDO) use the separate **Attendance Validation** sidebar tab. Select a training session, filter by employee/status, open private photos for the employee, and verify or reject after training has ended. Attendance retains QR registration, scheduling and roster management plus a link to the selected session's validation page. No additional migration is required beyond 021.
