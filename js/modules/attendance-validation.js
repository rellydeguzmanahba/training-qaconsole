import { el } from '../utils/dom.js';
import { friendlyError } from '../utils/errors.js';

const fmt=v=>v?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(new Date(v)):'Not recorded';
const both=r=>Boolean(r.time_in&&r.time_out&&r.evidence_path&&r.time_out_evidence_path&&r.evidence_path!==r.time_out_evidence_path);
export function reviewStatus(r,s,now=Date.now()){
 if(r.verification_status==='rejected')return 'Rejected';
 if(r.verification_status==='approved'&&both(r))return 'Attended';
 if(r.time_out)return both(r)?'For validation':'Incomplete';
 const bypass=Date.parse(s.attendance_override_until)>now;
 if(r.time_in)return !bypass&&now>Date.parse(s.ends_at)+4*3600000?'Incomplete':'Timed in';
 return !bypass&&now>Date.parse(s.ends_at)?'Absent':'Registered';
}
const tone=x=>x==='Attended'?'green':['Rejected','Incomplete','Absent'].includes(x)?'red':x==='For validation'?'amber':'blue';
const badge=x=>el('span',{class:'badge badge--'+tone(x)},x);

export async function render(root,ctx){
 if(!['admin','trainer'].includes(ctx.role))return root.append(el('p',{},'TDO or administrator access required.'));
 const all=await ctx.sb.rpc('attendance_admin_sessions_v3').then(r=>r.error?.code==='PGRST202'?ctx.sb.rpc('attendance_admin_sessions_v2'):r);
 root.append(el('div',{class:'attendance-hero'},el('div',{},el('h3',{},'Attendance Validation'),el('p',{class:'muted small'},'Review participant time-in and time-out evidence, then verify attendance.')),el('a',{class:'btn',href:'#/attendance'},'Manage sessions')));
 if(all.error){root.append(el('section',{class:'card'},el('p',{class:'muted'},'Attendance validation is unavailable. Apply migration 021 in the Training & QA database, then refresh.'),el('button',{class:'btn',type:'button',onclick:()=>location.reload()},'Refresh')));return;}
 const sessions=all.data||[];
 if(!sessions.length){root.append(el('section',{class:'card'},'No training sessions yet.'));return;}
 const selection=el('select',{class:'input','aria-label':'Training session'},sessions.map(s=>el('option',{value:s.id},s.title+' · '+fmt(s.starts_at)+(s.archived_at?' · Archived':''))));
 selection.value=sessions.find(s=>s.id===ctx.params?.[0])?.id||sessions.find(s=>!s.archived_at&&Date.parse(s.ends_at)<=Date.now())?.id||sessions[0].id;
 const filter=el('select',{class:'input','aria-label':'Attendance status'},['All statuses','For validation','Timed in','Registered','Attended','Incomplete','Absent','Rejected'].map(x=>el('option',{value:x},x)));
 const search=el('input',{class:'input',type:'search',placeholder:'Find participant','aria-label':'Find participant'});
 const summary=el('div',{class:'attendance-validation-stats'});
 const details=el('div',{class:'stack'});
 const roster=el('div',{class:'stack'});
 let rows=[],session=null,version=0,loadedSession=null;
 const refresh=el('button',{class:'btn btn--primary',type:'button',onclick:()=>load()},'Refresh');
 root.append(el('section',{class:'card attendance-validation-controls'},el('label',{},'Training session',selection),
   el('label',{},'Participant',search),el('label',{},'Status',filter),refresh),details,summary,roster);
 async function load(){
  const ticket=++version;
  session=sessions.find(s=>s.id===selection.value);rows=[];loadedSession=null;
  refresh.disabled=true;summary.replaceChildren();roster.replaceChildren(el('p',{class:'muted'},'Loading attendance…'));
  details.replaceChildren(el('section',{class:'card'},el('h3',{},session.title),el('p',{class:'small muted'},fmt(session.starts_at)+' – '+fmt(session.ends_at)+' · PHT'),el('p',{class:'small muted'},session.venue||'Venue not specified'),el('p',{class:'small muted'},session.archived_at?'Archived — review is read-only.':Date.now()<Date.parse(session.ends_at)?'Final validation opens after '+fmt(session.ends_at)+'.':'Training ended. Review submitted evidence.')));
  try{
   let result=await ctx.sb.rpc('attendance_review_queue_v4',{p_session_id:session.id});
   if(result.error?.code==='PGRST202')result=await ctx.sb.rpc('attendance_review_queue_v3',{p_session_id:session.id});
   if(result.error?.code==='PGRST202'){result=await ctx.sb.rpc('attendance_review_queue_v2',{p_session_id:session.id});details.append(el('p',{class:'alert alert--error'},'Unlinked QR participants require migration 022.'));}
   const {data,error}=result;
   if(ticket!==version)return;
   if(error)throw error;
   rows=data||[];loadedSession=session.id;draw();
  }catch(e){if(ticket===version)roster.replaceChildren(el('p',{class:'muted'},friendlyError(e)));}
  finally{if(ticket===version)refresh.disabled=false;}
 }
 function draw(){
  if(!session||loadedSession!==session.id)return;
  const s=session;
  const statusRows=rows.map(row=>({row,status:reviewStatus(row,s)}));
  const counts=[['Assigned',rows.length],['For validation',statusRows.filter(x=>x.status==='For validation').length],['Verified attended',statusRows.filter(x=>x.status==='Attended').length],['Incomplete / absent',statusRows.filter(x=>['Incomplete','Absent'].includes(x.status)).length]];
  summary.replaceChildren(...counts.map(([label,n])=>el('div',{class:'card attendance-stat'},el('strong',{},String(n)),el('span',{},label))));
  const query=search.value.trim().toLowerCase(),f=filter.value;
  const visible=statusRows.filter(x=>(f==='All statuses'||x.status===f)&&(!query||[x.row.employee_name,x.row.participant_email].filter(Boolean).join(' ').toLowerCase().includes(query)));
  roster.replaceChildren(el('p',{class:'small muted'},visible.length+' of '+rows.length+' participants'));
  if(!visible.length)roster.append(el('section',{class:'card'},'No participants match this filter.'));
  for(const {row,status} of visible){
   const duration=row.time_in&&row.time_out?Math.floor((Date.parse(row.time_out)-Date.parse(row.time_in))/60000):null;
   const host=el('div',{class:'stack'});
   const open=el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{
    if(!host.hidden&&host.childNodes.length){host.hidden=true;open.textContent='Review photos';return;}
    host.hidden=false;open.textContent='Hide photos';await photoReview(host,row,s);
   }},'Review photos');
   host.hidden=true;
   roster.append(el('article',{class:'card attendance-review-card'},el('div',{class:'attendance-session-header'},el('h3',{},row.employee_name),badge(status)),row.participant_kind==='participant'?el('p',{class:'small muted'},'QR participant · '+(row.participant_email||'')):null,row.temporary_bypass?el('p',{class:'badge badge--amber'},'Recorded outside normal timing · TDO bypass'):null,el('div',{class:'attendance-review-times'},el('p',{},el('strong',{},'Time in'),el('span',{class:'small muted'},fmt(row.time_in))),el('p',{},el('strong',{},'Time out'),el('span',{class:'small muted'},fmt(row.time_out)))),duration!==null?el('p',{class:'small muted'},'Attendance duration: '+Math.floor(duration/60)+'h '+duration%60+'m'):null,row.reviewed_at?el('p',{class:'small muted'},'Reviewed '+fmt(row.reviewed_at)):null,row.review_note?el('p',{},'Review note: '+row.review_note):null,open,host));
  }
 }
 async function photoReview(host,row,s){
  host.replaceChildren(el('p',{class:'muted'},'Loading private photos…'));
  const photos=el('div',{class:'attendance-review-photos'});
  let loaded=0,imagesReady=both(row),approve=null;
  for(const [label,path,time] of [['Time in',row.evidence_path,row.time_in],['Time out',row.time_out_evidence_path,row.time_out]]){
   const slot=el('div',{class:'attendance-review-photo'},el('strong',{},label),el('span',{class:'small muted'},fmt(time)));
   if(path){
    try{
     const {data,error}=await ctx.sb.storage.from('training-attendance').createSignedUrl(path,600);
     if(error||!data?.signedUrl)throw error||new Error('Missing photo');
     const img=el('img',{alt:label+' evidence',onload:()=>{loaded++;if(approve&&imagesReady&&loaded===2)approve.disabled=false;},onerror:()=>{imagesReady=false;if(approve)approve.disabled=true;slot.append(el('p',{class:'small muted'},'Photo could not load. Refresh the review.'));}});
     img.src=data.signedUrl;slot.append(el('a',{href:data.signedUrl,target:'_blank',rel:'noopener noreferrer'},img));
    }catch{imagesReady=false;slot.append(el('p',{class:'small muted'},'Photo unavailable.'));}
   }else slot.append(el('p',{class:'small muted'},'No photo submitted.'));
   photos.append(slot);
  }
  host.replaceChildren(photos);
  const ended=Date.now()>=Date.parse(s.ends_at);
  if(s.archived_at||!ended||row.verification_status!=='pending'||!row.time_in||!row.time_out)return;
  const reason=el('textarea',{class:'input',rows:'2',placeholder:'Reason required for rejection','aria-label':'Rejection reason'});
  approve=el('button',{class:'btn btn--primary',type:'button',disabled:!(imagesReady&&loaded===2),onclick:()=>decide(true)},'Verify as attended');
  const reject=el('button',{class:'btn btn--danger',type:'button',onclick:()=>decide(false)},'Reject attendance');
  async function decide(approved){
   const note=reason.value.trim();
   if(approved&&!(imagesReady&&loaded===2))return;
   if(!approved&&!note)return ctx.toast('Enter a rejection reason.','error');
   approve.disabled=true;reject.disabled=true;
   try{
    const {error}=await ctx.sb.rpc(row.participant_kind==='participant'?'guest_attendance_review':'attendance_review',{p_session_id:s.id,p_technician_id:row.technician_id,p_approved:approved,p_note:note||null});
    if(error)throw error;
    ctx.toast(approved?'Verified as attended.':'Attendance rejected.','success');
    if(selection.value===s.id)await load();
   }catch(e){ctx.toast(friendlyError(e),'error');approve.disabled=!(imagesReady&&loaded===2);reject.disabled=false;}
  }
  host.append(reason,el('div',{class:'attendance-review-actions'},approve,reject));
 }
 selection.addEventListener('change',load);search.addEventListener('input',draw);filter.addEventListener('change',draw);
 await load();
}

