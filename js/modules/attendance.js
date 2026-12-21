import { el } from '../utils/dom.js';
import { renderAttendanceAdmin } from './training-attendance.js?v=20261221validation3';
export async function render(root,ctx){
 root.append(el('div',{class:'page-head'},el('div',{},el('h2',{},'Training Attendance'),el('p',{class:'muted small'},'Manage schedules, registration QR codes and employee assignments.'))));
 await renderAttendanceAdmin(root,ctx);
}
