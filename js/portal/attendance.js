import { el } from '../utils/dom.js';
import { friendlyError } from '../utils/errors.js';
import { resetPortalCache } from './data.js';
const fmt=v=>v?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(new Date(v)):'Not recorded';
const validToken=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mime=['image/jpeg','image/png','image/webp'];
const tone=s=>s==='Attended'?'green':['Rejected','Incomplete','Absent','Removed'].includes(s)?'red':s==='For validation'?'amber':'blue';
export async function attendanceCard(ctx,onlySession=null) {
 const body=el('div',{class:'stack'});
 const card=el('section',{class:'card portal-card attendance-mobile',id:'my-attendance'},
   el('div',{class:'attendance-panel-heading'},el('h3',{},'Training attendance'),
     el('button',{class:'btn btn--sm',type:'button',onclick:()=>paint()},'Refresh')),body);
 async function paint(){
  body.replaceChildren(el('p',{class:'muted'},'Loading attendance…'));
  const {data,error}=ctx.role==='participant'?await ctx.sb.rpc('guest_training_sessions'):await ctx.sb.from('v_my_training_sessions').select('*').order('starts_at',{ascending:false}).limit(50);
  if(error){body.replaceChildren(el('p',{class:'muted'},friendlyError(error)));return;}
  const rows=(data||[]).filter(r=>!onlySession||r.id===onlySession);
  body.replaceChildren();
  if(!onlySession){
   const input=el('input',{class:'input',placeholder:'Paste training QR link or code','aria-label':'Training QR link'});
   const open=el('button',{class:'btn btn--sm',type:'button',onclick:()=>{
    const raw=input.value.trim();const token=raw.match(/attendance=([0-9a-f-]{36})/i)?.[1]||raw;
    if(!validToken.test(token))return ctx.toast('Invalid QR link.','error');
    ctx.navigate('training?attendance='+token);
   }},'Open training');
   body.append(el('div',{class:'attendance-qr-entry'},input,open));
  }
  if(!rows.length){body.append(el('p',{class:'muted'},ctx.role==='participant'?'Scan a training QR code to register for attendance.':'No training sessions assigned yet.'));return;}
  for(const r of rows){
   const migrated=Object.hasOwn(r,'has_time_out_photo');
   const status=migrated?r.attendance_status:'Update required';
   const step=r.time_in?'out':'in';
   const locked=!!r.time_out||!!r.removed_at||!migrated;
   const now=Date.now();
   const opens=Date.parse(r.checkin_opens_at),closes=Date.parse(r.checkin_closes_at),ends=Date.parse(r.ends_at);
   const bypassActive=Date.parse(r.attendance_override_until)>now;
   const windowOpen=bypassActive||(step==='in'?now>=opens&&now<=closes:now<=ends+4*3600000);
   const photoInfo=(label,time,photo)=>el('div',{class:'attendance-milestone'},el('span',{class:'attendance-step-indicator '+(time?'is-done':'')},time?'✓':label==='Time in'?'1':'2'),el('div',{},el('strong',{},label),el('span',{class:'small muted'},fmt(time)),time?el('span',{class:'small '+(photo?'attendance-good':'muted')},photo?'Photo received':'Photo missing'):null));
   const third=el('div',{class:'attendance-milestone'},el('span',{class:'attendance-step-indicator '+(status==='Attended'?'is-done':'')},status==='Attended'?'✓':'3'),el('div',{},el('strong',{},'TDO validation'),el('span',{class:'small muted'},status==='Attended'?'Verified attendance':status==='Removed'?'Removed by TDO':status==='Rejected'?'Rejected':r.time_out?'Submitted — awaiting TDO validation after training':'Waiting for time-in and time-out')));
   const section=el('article',{class:'attendance-mobile-session'},el('div',{class:'attendance-session-header'},el('h4',{},r.title),el('span',{class:'badge badge--'+tone(status)},status)),el('p',{class:'small muted'},fmt(r.starts_at)+' – '+fmt(r.ends_at)+' · PHT'),r.venue?el('p',{class:'small muted'},r.venue):null,
    bypassActive?el('p',{class:'badge badge--amber'},'Temporary attendance window open until '+fmt(r.attendance_override_until)+' · PHT'):null,
    r.time_in_override||r.time_out_override?el('p',{class:'small muted'},'Attendance recorded using a temporary timing bypass.'):null,
    el('div',{class:'attendance-milestones'},photoInfo('Time in',r.time_in,r.has_time_in_photo),photoInfo('Time out',r.time_out,r.has_time_out_photo),third),
    r.review_note?el('p',{class:'small'},'TDO note: '+r.review_note):null);
   body.append(section);
   if(!migrated){section.append(el('p',{class:'muted'},'Attendance update required. Ask the administrator to apply migration 021.'));continue;}
   if(r.removed_at){section.append(el('p',{class:'small muted'},'This attendance entry was removed. Contact your TDO to restore it if needed.'));continue;}
   if(locked)continue;
   if(!windowOpen){section.append(el('p',{class:'small muted'},step==='in'&&now<opens?'Time-in opens '+fmt(r.checkin_opens_at)+'.':'Attendance window has closed. Contact your TDO.'));continue;}
   const label=step==='in'?'Time In':'Time Out';
   const camera=el('input',{type:'file',accept:'image/jpeg,image/png,image/webp',capture:'user','aria-label':'Take '+label+' photo',class:'attendance-file'});
   const gallery=el('input',{type:'file',accept:'image/jpeg,image/png,image/webp','aria-label':'Choose '+label+' photo',class:'attendance-file'});
   const preview=el('img',{alt:label+' photo preview',hidden:true,class:'attendance-photo-preview'});
   const selected=el('p',{class:'small muted','aria-live':'polite'},'No photo selected');
   let chosen=null, objectUrl=null;
   const submit=el('button',{class:'btn btn--primary attendance-submit',type:'button',disabled:true,onclick:async()=>{
    if(!chosen)return;
    submit.disabled=true;camera.disabled=true;gallery.disabled=true;submit.textContent='Submitting…';
    try{
     const {data:{user},error:ue}=await ctx.sb.auth.getUser();
     if(ue||!user)throw new Error('Please sign in again.');
     const ext=chosen.type==='image/png'?'png':chosen.type==='image/webp'?'webp':'jpg';
     const path=user.id+'/'+r.id+'/'+crypto.randomUUID()+'.'+ext;
     const {error:up}=await ctx.sb.storage.from('training-attendance').upload(path,chosen,{contentType:chosen.type,upsert:false});
     if(up)throw up;
     const {error:e}=await ctx.sb.rpc(ctx.role==='participant'?'guest_attendance_submit_photo':'attendance_submit_photo',{p_session_id:r.id,p_evidence_path:path,p_step:step});
     if(e)throw e;
     if(objectUrl)URL.revokeObjectURL(objectUrl);
     ctx.toast(step==='in'?'Time-in recorded. Submit a separate photo at time-out.':'Time-out recorded. Await TDO validation.','success');resetPortalCache();await paint();
    }catch(e){ctx.toast(friendlyError(e),'error');submit.disabled=false;camera.disabled=false;gallery.disabled=false;submit.textContent='Submit '+label;}
   }},'Submit '+label);
   for(const control of [camera,gallery])control.addEventListener('change',()=>{
    if(objectUrl)URL.revokeObjectURL(objectUrl);
    chosen=control.files?.[0]||null;
    if(!chosen||!mime.includes(chosen.type)||chosen.size>5242880||!chosen.size){
     chosen=null;preview.hidden=true;submit.disabled=true;selected.textContent='Choose a JPG, PNG or WebP photo (up to 5 MB).';return;
    }
    objectUrl=URL.createObjectURL(chosen);preview.src=objectUrl;preview.hidden=false;submit.disabled=false;selected.textContent='Photo ready · '+Math.ceil(chosen.size/1024)+' KB';
   });
   section.append(el('div',{class:'attendance-photo-panel'},el('h4',{},label+' photo'),el('p',{class:'small muted'},'Take a new photo of yourself at the training. Both photos are required for TDO review.'),
    el('div',{class:'attendance-photo-controls'},el('label',{class:'btn btn--primary attendance-photo-choice'},'Take photo',camera),el('label',{class:'btn attendance-photo-choice'},'Choose photo',gallery)),selected,preview,submit));
  }
 }
 await paint();return card;
}

