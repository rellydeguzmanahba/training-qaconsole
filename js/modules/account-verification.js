import { el } from '../utils/dom.js';
import { dataTable } from '../ui/table.js';
import { formModal } from '../ui/form.js';
import { badge } from '../ui/badge.js';
import { fmtDateTime } from '../utils/dates.js';
import { friendlyError } from '../utils/errors.js';
import { errorState } from '../ui/states.js';

export async function render(host, ctx) {
  const { data: designation, error: designationError } = await ctx.sb.from('tdo_verifiers')
    .select('user_id').eq('user_id', ctx.profile.user_id).eq('active', true).maybeSingle();
  if (designationError) throw designationError;
  if (!designation) {
    host.replaceChildren(el('div', { class: 'alert alert--info' }, 'This account is not currently designated as a TDO verifier. Ask an administrator to assign TDO verification access.'));
    return;
  }
  const reload = async () => { const h = el('div'); await render(h, ctx); host.replaceChildren(...h.childNodes); };
  const [{ data: requests, error }, { data: employees, error: employeeError }] = await Promise.all([
    ctx.sb.from('account_verification_requests').select('*').order('requested_at', { ascending: false }),
    ctx.sb.from('technicians').select('id,first_name,surname,email,employment_status').not('employment_status','in','("Resigned","Terminated")').order('surname')
  ]);
  if (error) throw error;
  if (employeeError) throw employeeError;
  const userIds = [...new Set((requests || []).map(r => r.user_id))];
  let profiles = [];
  if (userIds.length) {
    const p = await ctx.sb.from('profiles').select('user_id,full_name,role,active').in('user_id', userIds);
    if (p.error) throw p.error;
    profiles = p.data || [];
  }
  const profileMap = new Map(profiles.map(p => [p.user_id, p]));
  const pending = (requests || []).filter(r => r.status === 'pending');
  const review = async (request, decision) => {
    const profile = profileMap.get(request.user_id);
    const fields = [];
    if (decision === 'approved') fields.push({ name: 'technician_id', label: 'Match employee record', type: 'select', required: true,
      options: employees.map(t => ({ value: t.id, label: `${t.surname}, ${t.first_name}${t.email ? ` · ${t.email}` : ''}` })) });
    fields.push({ name: 'note', label: decision === 'approved' ? 'Verification notes (optional)' : 'Reason for rejection', type: 'textarea', required: decision === 'rejected', maxlength: 1000 });
    const result = await formModal({
      title: decision === 'approved' ? 'Verify and approve account' : 'Reject account request',
      submitText: decision === 'approved' ? 'Verify & activate' : 'Reject request',
      intro: el('div', { class: 'alert alert--info' },
        `Applicant: ${profile?.full_name || 'Unknown'} · ${request.account_email || 'Email unavailable'}. Approval links the account to the selected employee and activates the Employee portal. Verify the identity and employee match before proceeding.`),
      fields,
      onSubmit: async values => {
        const { error: rpcError } = await ctx.sb.rpc('tdo_review_account_request', {
          p_request_id: request.id, p_status: decision, p_note: values.note || null,
          p_technician_id: values.technician_id || null
        });
        if (rpcError) throw rpcError;
      }
    });
    if (result) { ctx.toast(decision === 'approved' ? 'Account verified, linked and activated.' : 'Account request rejected.', 'success'); await reload(); }
  };
  const table = dataTable({ rows: requests || [], pageSize: 20, initialSort: { key: 'requested_at', direction: 'desc' }, label: 'Account verification requests',
    columns: [
      { key: 'account_email', label: 'Account email' },
      { key: 'user_id', label: 'Applicant', render: r => profileMap.get(r.user_id)?.full_name || '—' },
      { key: 'requested_at', label: 'Requested', render: r => fmtDateTime(r.requested_at) },
      { key: 'status', label: 'Status', render: r => badge(r.status === 'approved' ? 'Verified' : r.status === 'rejected' ? 'Rejected' : 'Pending', r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber') },
      { key: 'reviewed_at', label: 'Reviewed', render: r => fmtDateTime(r.reviewed_at) },
      { key: 'review_note', label: 'Notes' },
      { key: 'actions', label: '', nosort: true, render: r => r.status === 'pending' ? el('div', { class: 'cell-actions' },
        el('button', { class: 'btn btn--sm btn--primary', type: 'button', onclick: () => review(r, 'approved') }, 'Verify'),
        el('button', { class: 'btn btn--sm btn--danger', type: 'button', onclick: () => review(r, 'rejected') }, 'Reject')) : '—' }
    ]});
  host.replaceChildren(
    el('div', { class: 'page-head' }, el('div', {}, el('h2', {}, 'Account Verification'),
      el('p', { class: 'muted small' }, 'Review new employee accounts, confirm the person against the employee masterlist, then approve or reject.'))),
    el('div', { class: 'stats-grid' },
      el('div', { class: 'stat-card' }, el('span', { class: 'stat-card__label' }, 'Awaiting verification'), el('strong', { class: 'stat-card__value' }, String(pending.length))),
      el('div', { class: 'stat-card' }, el('span', { class: 'stat-card__label' }, 'Reviewed'), el('strong', { class: 'stat-card__value' }, String((requests || []).length - pending.length)))),
    pending.length ? el('div', { class: 'alert alert--warning' }, `${pending.length} account ${pending.length === 1 ? 'is' : 'are'} waiting for your verification.`) : el('div', { class: 'alert alert--success' }, 'No account verification requests are waiting.'),
    el('div', { class: 'card card--flush' }, table)
  );
}
