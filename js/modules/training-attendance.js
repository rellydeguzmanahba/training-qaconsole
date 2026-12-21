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
   ctx.sb.rpc('attendance_admin_sessions_v2').then(r=>r.error?ctx.sb.rpc('attendance_admin_sessions'):r),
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
      el('p',{class:'muted small'},'Create sessions, assign employees, and verify photo evidence without leaving this page.')),toggle),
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
   const reviewHost=el('div',{class:'stack'});
   const verified=el('span',{class:'attendance-verified'},s.verified_count==null?'Verified attendance: migration 021 required':'Verified attendance: '+s.verified_count);
   async function refreshVerified(){
    const {data,error}=await ctx.sb.rpc('attendance_verified_count',{p_session_id:s.id});
    verified.textContent=error?'Verified attendance: migration 021 required':'Verified attendance: '+data;
   }
   const reviews=el('button',{class:'btn btn--primary btn--sm',type:'button',onclick:async()=>{
     reviewHost.replaceChildren(el('p',{class:'muted'},'Loading attendance evidence…'));
     const {data,error}=await ctx.sb.rpc('attendance_review_queue_v2',{p_session_id:s.id});
     if(error){reviewHost.replaceChildren(el('p',{class:'muted'},'Attendance review unavailable. Apply migration 021 in Supabase.'));return;}
     reviewHost.replaceChildren(el('h3',{},'Attendance validation'));
     const ended=Date.now()>=Date.parse(s.ends_at);
     if(!ended)reviewHost.append(el('p',{class:'small muted'},'Final validation opens after '+dateLocal(s.ends_at)+'.'));
     for(const row of data||[]){
       const both=!!(row.time_in&&row.time_out&&row.evidence_path&&row.time_out_evidence_path);
       const completed=!!(row.time_in&&row.time_out);
       const status=row.verification_status==='approved'&&both?'Attended':row.verification_status==='rejected'?'Rejected':completed&&!both?'Incomplete':completed?'For validation':row.time_in?'Timed in':'Registered';
       const duration=completed?Math.floor((Date.parse(row.time_out)-Date.parse(row.time_in))/60000):null;
       const line=el('article',{class:'attendance-review-card'},el('div',{class:'attendance-session-header'},el('strong',{},row.employee_name),el('span',{class:'badge badge--'+(status==='Attended'?'green':status==='Rejected'||status==='Incomplete'?'red':'amber')},status)),
         duration!==null?el('p',{class:'small muted'},'Attendance duration: '+Math.floor(duration/60)+'h '+duration%60+'m'):null);
       const photos=el('div',{class:'attendance-review-photos'});
       let imagesReady=both, loaded=0, approve=null;
       for(const [label,path,time] of [['Time in',row.evidence_path,row.time_in],['Time out',row.time_out_evidence_path,row.time_out]]){
         const slot=el('div',{class:'attendance-review-photo'},el('strong',{},label),el('span',{class:'small muted'},time?dateLocal(time):'Not recorded'));
         if(path){
           const {data:link,error:le}=await ctx.sb.storage.from('training-attendance').createSignedUrl(path,600);
           if(!le&&link?.signedUrl){
             const img=el('img',{src:link.signedUrl,alt:label+' evidence',loading:'eager',onload:()=>{loaded++;if(approve&&loaded===2&&imagesReady)approve.disabled=false;},onerror:()=>{imagesReady=false;if(approve)approve.disabled=true;slot.append(el('p',{class:'small muted'},'Photo failed to load. Refresh review.'));}});
             slot.append(el('a',{href:link.signedUrl,target:'_blank',rel:'noopener noreferrer'},img));
           }else{imagesReady=false;slot.append(el('p',{class:'small muted'},'Photo unavailable.'));}
         }else slot.append(el('p',{class:'small muted'},'No photo submitted.'));
         photos.append(slot);
       }
       line.append(photos);
       if(row.reviewed_at)line.append(el('p',{class:'small muted'},'Reviewed '+dateLocal(row.reviewed_at)),row.review_note?el('p',{},row.review_note):null);
       if(row.verification_status==='pending'&&ended&&completed&&!s.archived_at){
         const reason=el('textarea',{class:'input',rows:'2',placeholder:'Reason required for rejection','aria-label':'Rejection reason'});
         const reject=el('button',{class:'btn btn--sm btn--danger',type:'button',onclick:()=>decide(false)},'Reject attendance');
         approve=el('button',{class:'btn btn--primary',type:'button',disabled:!(imagesReady&&loaded===2),onclick:()=>decide(true)},'Verify as attended');
         async function decide(approved){
           const note=reason.value.trim();
           if(!approved&&!note)return ctx.toast('Enter a rejection reason.','error');
           approve.disabled=true;reject.disabled=true;
           const {error:e}=await ctx.sb.rpc('attendance_review',{p_session_id:s.id,p_technician_id:row.technician_id,p_approved:approved,p_note:note||null});
           if(e){ctx.toast(friendlyError(e),'error');approve.disabled=!(imagesReady&&loaded===2);reject.disabled=false;return;}
           ctx.toast(approved?'Verified as attended.':'Attendance rejected.','success');await refreshVerified();reviews.click();
         }
         line.append(reason,el('div',{class:'attendance-review-actions'},approve,reject));
       }
       reviewHost.append(line);
     }
     if(!data?.length)reviewHost.append(el('p',{class:'muted'},'No employees assigned.'));
   }},'View Attendance & Photos');
   const actions=el('div',{class:'attendance-manage-actions'});
   const editor=el('div',{class:'attendance-form-grid'});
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
    actions,editor,el('div',{class:'row'},employee,assign,qrButton,copy,requestButton,reviews),qrHost,requestHost,reviewHost));
  }
  if(!(sessions.data||[]).some(x=>showArchived?!!x.archived_at:!x.archived_at))body.append(el('div',{class:'card portal-card'},showArchived?'No archived sessions.':'No active sessions. Click + New Training Session to get started.'));
 }
 await draw();
}

