import { el } from '../utils/dom.js';
import { friendlyError } from '../utils/errors.js';
import { attendanceCard } from './attendance.js?v=20261221registration1';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function scannedToken(){
 const t=new URLSearchParams(location.hash.split('?')[1]||'').get('attendance')||new URLSearchParams(location.search).get('attendance');
 return uuid.test(t||'')?t:null;
}
const fmt=v=>new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(new Date(v));
const labels={pending:'Awaiting TDO approval',approved:'Approved — attendance enabled',declined:'Declined',not_requested:'Registration available'};
function details(r){return el('div',{class:'stack'},el('h3',{},r.title),el('p',{class:'small muted'},fmt(r.starts_at)+' – '+fmt(r.ends_at)+' · '+(r.venue||'Venue to be announced')),el('span',{class:'badge '+(r.status==='approved'?'badge--green':r.status==='declined'?'badge--red':'badge--amber')},r.archived?'Archived':labels[r.status]||r.status),r.decision_note?el('p',{},'TDO response: '+r.decision_note):null);}
export async function renderRegistration(root,ctx){
 const token=scannedToken();
 const host=el('section',{class:'card portal-card stack'},el('h3',{},'Training registration'),el('p',{class:'muted'},'Loading training requests…'));root.append(host);
 async function draw(){
  const [mine,scan]=await Promise.all([ctx.sb.rpc('training_registration_my_requests'),token?ctx.sb.rpc('training_registration_preview',{p_token:token}):Promise.resolve({data:null})]);
  host.replaceChildren(el('div',{class:'row',style:'justify-content:space-between'},el('h3',{},'Training registration'),el('button',{class:'btn btn--sm',type:'button',onclick:draw},'Refresh requests')));
  if(mine.error){host.append(el('p',{class:'muted'},'Training registration is unavailable. Ask an administrator to apply migration 020 and verify your employee account.'));if(token)host.append(await attendanceCard(ctx,null,true));return;}
  if(scan.error)host.append(el('p',{class:'alert alert--error'},friendlyError(scan.error)));
  const r=scan.data;
  if(r){
   const section=el('div',{class:'stack'},details(r));host.append(section);
   if(r.status==='not_requested'&&r.open){
    const req=el('button',{class:'btn btn--primary',type:'button',onclick:async()=>{
     req.disabled=true;try{const {error}=await ctx.sb.rpc('training_registration_request',{p_token:token});if(error)throw error; ctx.toast('Request submitted to TDO.','success');await draw();}catch(e){ctx.toast(friendlyError(e),'error');req.disabled=false;}
    }},'Request to join training');section.append(req);
   }else if(r.status==='pending'){section.append(el('p',{class:'muted'},'Wait for the TDO to approve your request. Refresh requests to check for a response. No attendance has been recorded.'));}
   else if(r.status==='not_requested')section.append(el('p',{class:'muted'},'Registration is closed.'));
   if(r.assigned) section.append(await attendanceCard(ctx,r.id));
  }else if(!token)host.append(el('p',{class:'muted'},'Scan a training QR code to view the schedule and request a place.'));
  const previous=(Array.isArray(mine.data)?mine.data:[]).filter(x=>x.id!==r?.id);
  if(previous.length){host.append(el('h3',{},'My training requests'),previous.map(x=>el('div',{class:'attendance-session'},details(x),x.assigned&&!x.archived?el('a',{href:'#/dashboard',class:'btn btn--sm'},'Open assigned attendance'):null)));}
  if(!r&&!previous.length)host.append(el('p',{class:'small muted'},'No requests yet.'));
 }
 await draw();
}
export async function renderRequestQueue(host,ctx,session,onChanged){
 host.replaceChildren(el('p',{class:'muted'},'Loading requests…'));
 const {data,error}=await ctx.sb.rpc('training_registration_queue',{p_session_id:session.id});
 host.replaceChildren(el('h3',{},'Training requests'));
 if(error){host.append(el('p',{class:'muted'},'Request queue unavailable. Apply migration 020 in Supabase.'));return;}
 const rows=Array.isArray(data)?data:[];
 host.append(el('p',{class:'small muted'},rows.filter(r=>r.status==='pending').length+' pending request(s)'));
 if(!rows.length)host.append(el('p',{class:'muted'},'No training requests.'));
 for(const row of rows){
  const line=el('div',{class:'attendance-session'},el('strong',{},row.employee_name),el('p',{class:'small muted'},'Requested '+fmt(row.requested_at)),el('span',{class:'badge '+(row.status==='approved'?'badge--green':row.status==='declined'?'badge--red':'badge--amber')},labels[row.status]),row.decision_note?el('p',{},row.decision_note):null);
  if(row.status==='pending'&&!session.archived_at){
   const reason=el('input',{class:'input',placeholder:'Reason required for decline','aria-label':'Decline reason'});
   const buttons=el('div',{class:'row'});
   async function decide(approved){const note=reason.value.trim();if(!approved&&!note){ctx.toast('Enter a decline reason.','error');return;}for(const b of buttons.querySelectorAll('button'))b.disabled=true;
    try{const {error}=await ctx.sb.rpc('training_registration_decide',{p_session_id:session.id,p_technician_id:row.technician_id,p_approved:approved,p_note:note||null});if(error)throw error;ctx.toast(approved?'Approved and assigned to attendance.':'Request declined.','success');await onChanged();}catch(e){ctx.toast(friendlyError(e),'error');for(const b of buttons.querySelectorAll('button'))b.disabled=false;}}
   buttons.append(el('button',{class:'btn btn--primary btn--sm',type:'button',onclick:()=>decide(true)},'Approve & assign'),el('button',{class:'btn btn--sm',type:'button',onclick:()=>decide(false)},'Decline'));line.append(reason,buttons);
  }host.append(line);
 }
}
