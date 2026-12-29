import { el } from '../utils/dom.js';
import { friendlyError } from '../utils/errors.js';
import { renderRequestQueue } from '../portal/training-registration.js?v=20261221attendance2';
const dateLocal=(v)=>new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(new Date(v));
const iso=(v)=>new Date(v).toISOString();
let qrLoader;
function loadQr() {
 if(window.QRCode) return Promise.resolve();
 if(!qrLoader) qrLoader=new Promise((resolve,reject)=>{
   const s=document.createElement('script');
   s.src='js/vendor/qrcode.min.js';
   s.onload=()=>window.QRCode?resolve():reject(new Error('QR generator did not initialize. Please reload the page.'));
   s.onerror=()=>{qrLoader=null;reject(new Error('QR generator failed to load. Please refresh and try again.'));};
   document.head.append(s);
 });
 return qrLoader;
}
export async function renderAttendanceAdmin(root,ctx) {
 const body=el('div',{class:'stack'});root.append(body);
 let showArchived=false;
 async function draw(){
  const [sessions,types,techs]=await Promise.all([
   ctx.sb.rpc('attendance_admin_sessions_v3').then(r=>r.error?.code==='PGRST202'?ctx.sb.rpc('attendance_admin_sessions_v2').then(x=>x.error?.code==='PGRST202'?ctx.sb.rpc('attendance_admin_sessions'):x):r),
   ctx.sb.from('training_types').select('id,name').eq('active',true).order('name'),
   ctx.sb.from('technicians').select('id,first_name,surname').order('surname').limit(1000)
  ]);
  if(sessions.error){body.replaceChildren(el('p',{class:'muted'},'Attendance is not enabled. Apply migration 014 in Supabase SQL Editor.'));return;}
  const type=el('select',{class:'input','aria-label':'Training type'},(types.data||[]).map(t=>el('option',{value:t.id},t.name)));
  const title=el('input',{class:'input',placeholder:'Session title','aria-label':'Session title'});
  const venue=el('input',{class:'input',placeholder:'Venue / location','aria-label':'Venue'});
  const start=el('input',{class:'input',type:'datetime-local','aria-label':'Start time'});
  const end=el('input',{class:'input',type:'datetime-local','aria-label':'End time'});
  const create=el('button',{class:'btn btn--primary',type:'button',onclick:async()=>{
   if(!title.value.trim()||!start.value||!end.value) return ctx.toast('Complete title, start and end.','error');
   const {error}=await ctx.sb.rpc('attendance_create_session',{p_training_type_id:type.value,p_title:title.value.trim(),p_starts_at:iso(start.value),p_ends_at:iso(end.value),p_venue:venue.value,p_grace_minutes:15});
   if(error)return ctx.toast(friendlyError(error),'error');
   ctx.toast('Session created. Assign employees below.','success');await draw();
  }},'Create session');
  const today=new Date(),later=new Date(today.getTime()+60*60*1000);
  const localValue=d=>{const z=new Date(d.getTime()-d.getTimezoneOffset()*60000);return z.toISOString().slice(0,16);};
  start.value=localValue(today);end.value=localValue(later);
  const form=el('div',{class:'attendance-form-grid'},el('label',{},'Training type',type),
    el('label',{},'Session title',title),el('label',{},'Venue / location',venue),
    el('label',{},'Starts',start),el('label',{},'Ends',end),create);
  const toggle=el('button',{class:'btn btn--primary',type:'button',onclick:()=>{
    form.hidden=!form.hidden;toggle.textContent=form.hidden?'+ New Training Session':'Close Session Form';
  }},'+ New Training Session');
  form.hidden=true;
  const cards=(sessions.data||[]).filter(x=>!x.archived_at);
  const now=Date.now();
  const live=cards.filter(x=>new Date(x.starts_at).getTime()<=now&&new Date(x.ends_at).getTime()>=now).length;
  const totalPending=cards.reduce((sum,x)=>sum+Math.max(0,Number(x.participants)-Number(x.checked_in)),0);
  body.replaceChildren(
    el('div',{class:'attendance-hero'},el('div',{},el('h3',{},'Attendance Command Center'),
      el('p',{class:'muted small'},'Create sessions, generate registration QR codes and manage the employee roster.')),toggle),
    el('div',{class:'attendance-stats'},
      el('div',{class:'card attendance-stat'},el('strong',{},String(cards.length)),el('span',{},'Total sessions')),
      el('div',{class:'card attendance-stat'},el('strong',{},String(live)),el('span',{},'In progress')),
      el('div',{class:'card attendance-stat'},el('strong',{},String(totalPending)),el('span',{},'Not yet checked in'))),
    el('section',{class:'card portal-card attendance-create'},form),
    el('div',{class:'attendance-list-heading'},el('h3',{},showArchived?'Archived Training Sessions':'Training Sessions'),
      el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{showArchived=!showArchived;await draw();}},showArchived?'Show Active Sessions':'View Archived Sessions')));
  for(const s of (sessions.data||[]).filter(x=>showArchived?!!x.archived_at:!x.archived_at)){
   const employee=el('select',{class:'input','aria-label':'Assign employee'},(techs.data||[]).map(t=>el('option',{value:t.id},t.first_name+' '+t.surname)));
   const assign=el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{
    const {error}=await ctx.sb.rpc('attendance_assign',{p_session_id:s.id,p_technician_id:employee.value});
    if(error)return ctx.toast(friendlyError(error),'error');
    ctx.toast('Employee assigned.','success');await draw();
   }},'Assign');
   const link=new URL(window.location.href);link.search='';link.hash='/training?attendance='+s.qr_token;
   const qrHost=el('div',{class:'attendance-qr'});
   const qrButton=el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{
    try{await loadQr();qrHost.replaceChildren();new window.QRCode(qrHost,{text:link.href,width:180,height:180});}
    catch(e){ctx.toast(e.message,'error');}
   }},'Show QR');
   const copy=el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{
    try{await navigator.clipboard.writeText(link.href);ctx.toast('Attendance link copied.','success');}
    catch{ctx.toast('Could not copy link.','error');}
   }},'Copy Link');
   const requestHost=el('div',{class:'stack'});
   const requestButton=el('button',{class:'btn btn--sm',type:'button',onclick:()=>renderRequestQueue(requestHost,ctx,s,draw)},'Training Requests');
   const verified=el('span',{class:'attendance-verified'},s.verified_count==null?'Verified attendance: migration 021 required':'Verified attendance: '+s.verified_count);
   const reviewLink=el('a',{class:'btn btn--sm',href:'#/attendance-validation/'+s.id},'Attendance Validation');
   const actions=el('div',{class:'attendance-manage-actions'});
   const editor=el('div',{class:'attendance-form-grid'});
   const bypassSupported=Object.hasOwn(s,'attendance_override_until');
   const bypassActive=Date.parse(s.attendance_override_until)>Date.now();
   const bypassPanel=el('div',{class:'stack',hidden:true});
   if(!s.archived_at&&bypassSupported){
     const duration=el('select',{class:'input','aria-label':'Bypass duration'},[15,30,60,120].map(n=>el('option',{value:n},n+' minutes')));duration.value='60';
     const reason=el('input',{class:'input',placeholder:'e.g. Previous QR registration test failed',maxlength:240,'aria-label':'Reason for bypass'});
     const activate=el('button',{class:'btn btn--primary',type:'button',onclick:async()=>{
       if(!reason.value.trim())return ctx.toast('Enter the reason for reopening this session.','error');
       activate.disabled=true;
       try{const {error}=await ctx.sb.rpc('attendance_set_temporary_bypass',{p_session_id:s.id,p_minutes:Number(duration.value),p_reason:reason.value.trim()});
       if(error)throw error;ctx.toast('Temporary bypass opened. Participants may rescan the same QR.','success');await draw();}
       catch(e){ctx.toast(friendlyError(e),'error');activate.disabled=false;}
     }},bypassActive?'Renew bypass':'Open bypass');
     bypassPanel.append(el('p',{class:'small muted'},'Reopen registration and both photo attendance steps for this session only. Actual timestamps, original schedule and final TDO validation remain unchanged.'),el('label',{},'Duration',duration),el('label',{},'Reason',reason),activate);
     actions.append(el('button',{class:'btn btn--sm',type:'button',onclick:()=>{bypassPanel.hidden=!bypassPanel.hidden;}},'Temporary bypass'));
     if(bypassActive)actions.append(el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{
       const {error}=await ctx.sb.rpc('attendance_set_temporary_bypass',{p_session_id:s.id,p_minutes:0,p_reason:'Closed manually by TDO'});
       if(error)return ctx.toast(friendlyError(error),'error');ctx.toast('Bypass closed. Normal timing rules restored.','success');await draw();
     }},'Close bypass'));
   }else if(!s.archived_at)actions.append(el('span',{class:'small muted'},'Temporary bypass requires migration 024.'));

   const editType=el('select',{class:'input','aria-label':'Edit training type'},(types.data||[]).map(t=>el('option',{value:t.id},t.name)));
   editType.value=String(s.training_type_id||'');
   const editTitle=el('input',{class:'input',value:s.title,'aria-label':'Edit title'});
   const editVenue=el('input',{class:'input',value:s.venue||'','aria-label':'Edit venue'});
   const editStart=el('input',{class:'input',type:'datetime-local',value:localValue(new Date(s.starts_at)),'aria-label':'Edit start'});
   const editEnd=el('input',{class:'input',type:'datetime-local',value:localValue(new Date(s.ends_at)),'aria-label':'Edit end'});
   const save=el('button',{class:'btn btn--primary',type:'button',onclick:async()=>{
     if(!editTitle.value.trim()||!editStart.value||!editEnd.value)return ctx.toast('Complete the required session fields.','error');
     if(new Date(editEnd.value)<=new Date(editStart.value))return ctx.toast('End time must be after start time.','error');
     save.disabled=true;
     const {error}=await ctx.sb.rpc('attendance_update_session',{p_session_id:s.id,p_training_type_id:Number(editType.value),
       p_title:editTitle.value.trim(),p_starts_at:iso(editStart.value),p_ends_at:iso(editEnd.value),p_venue:editVenue.value});
     save.disabled=false;
     if(error)return ctx.toast(friendlyError(error),'error');
     ctx.toast('Session updated.','success');await draw();
   }},'Save Changes');
   editor.append(el('label',{},'Training type',editType),el('label',{},'Session title',editTitle),
     el('label',{},'Venue / location',editVenue),el('label',{},'Starts',editStart),
     el('label',{},'Ends',editEnd),save);
   editor.hidden=true;
   actions.append(el('button',{class:'btn btn--sm',type:'button',onclick:()=>{
     editor.hidden=!editor.hidden;
   }},'Edit Session'));
   actions.append(el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{
     const archive=!s.archived_at;
     if(archive&&!window.confirm('Archive "'+s.title+'"? Attendance records will be preserved.'))return;
     const {error}=await ctx.sb.rpc('attendance_set_archived',{p_session_id:s.id,p_archived:archive});
     if(error)return ctx.toast(friendlyError(error),'error');
     ctx.toast(archive?'Session archived.':'Session restored.','success');await draw();
   }},s.archived_at?'Restore Session':'Archive Session'));
   if(ctx.role==='admin')actions.append(el('button',{class:'btn btn--sm btn--danger',type:'button',onclick:async()=>{
     const warning='PERMANENT DELETE: "'+s.title+'" has '+s.participants+' assigned employees and '+s.checked_in+' check-ins. This permanently removes the session, employee assignments, and attendance timestamps. This cannot be undone. Type DELETE to confirm.';
     if(window.prompt(warning)!=='DELETE')return;
     const {error}=await ctx.sb.rpc('attendance_delete_session',{p_session_id:s.id});
     if(error)return ctx.toast(friendlyError(error),'error');
     ctx.toast('Session permanently deleted.','success');await draw();
   }},'Permanently Delete'));
   body.append(el('section',{class:'card portal-card attendance-session-card'},el('h3',{},s.title),
    el('p',{class:'small muted'},dateLocal(s.starts_at)+' – '+dateLocal(s.ends_at)+' · '+(s.venue||'No venue')),
    el('div',{class:'attendance-counts'},el('p',{class:'small'},s.checked_in+' checked in / '+s.participants+' assigned'),verified),
    bypassActive?el('p',{class:'badge badge--amber'},'Temporary bypass open until '+dateLocal(s.attendance_override_until)+' · PHT'):null,actions,editor,bypassPanel,el('div',{class:'row'},employee,assign,qrButton,copy,requestButton,reviewLink),qrHost,requestHost));
  }
  if(!(sessions.data||[]).some(x=>showArchived?!!x.archived_at:!x.archived_at))body.append(el('div',{class:'card portal-card'},showArchived?'No archived sessions.':'No active sessions. Click + New Training Session to get started.'));
 }
 await draw();
}

