import { el } from '../utils/dom.js';
import { friendlyError } from '../utils/errors.js';
import { loadPrivateEvidence } from '../portal/private-evidence.js?v=20261229photo1';
let activeCleanup=null;
export function destroy(){activeCleanup?.();activeCleanup=null;}

const fmt=v=>v?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(new Date(v)):'Not recorded';
const both=r=>Boolean(r.time_in&&r.time_out&&r.evidence_path&&r.time_out_evidence_path&&r.evidence_path!==r.time_out_evidence_path);
export function reviewStatus(r,s,now=Date.now()){
 if(r.removed_at)return 'Removed';
 if(r.verification_status==='rejected')return 'Rejected';
 if(r.verification_status==='approved'&&both(r))return 'Attended';
 if(r.time_out)return both(r)?'For validation':'Incomplete';
 const bypass=Date.parse(s.attendance_override_until)>now;
 if(r.time_in)return !bypass&&now>Date.parse(s.ends_at)+4*3600000?'Incomplete':'Timed in';
 return !bypass&&now>Date.parse(s.ends_at)?'Absent':'Registered';
}
const tone=x=>x==='Attended'?'green':['Rejected','Incomplete','Absent','Removed'].includes(x)?'red':x==='For validation'?'amber':'blue';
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
 const filter=el('select',{class:'input','aria-label':'Attendance status'},['All statuses','For validation','Timed in','Registered','Attended','Incomplete','Absent','Rejected','Removed'].map(x=>el('option',{value:x},x)));
 const search=el('input',{class:'input',type:'search',placeholder:'Find participant','aria-label':'Find participant'});
 const summary=el('div',{class:'attendance-validation-stats'});
 const details=el('div',{class:'stack'});
 const examPanel=el('section',{class:'card stack'});
 const roster=el('div',{class:'stack'});
 let rows=[],session=null,version=0,loadedSession=null,removalAvailable=false;
 const photoUrls=new Map(),photoRequests=new Map(),dialogs=new Set();
 function releaseHost(host){photoRequests.delete(host);for(const url of photoUrls.get(host)||[])URL.revokeObjectURL(url);photoUrls.delete(host);}
 function clearEvidence(){for(const dialog of dialogs){dialog.remove();}dialogs.clear();for(const host of Array.from(photoRequests.keys()))releaseHost(host);for(const host of Array.from(photoUrls.keys()))releaseHost(host);}
 activeCleanup=clearEvidence;
 const refresh=el('button',{class:'btn btn--primary',type:'button',onclick:()=>load()},'Refresh');
 root.append(el('section',{class:'card attendance-validation-controls'},el('label',{},'Training session',selection),
   el('label',{},'Participant',search),el('label',{},'Status',filter),refresh),details,examPanel,summary,roster);
 async function load(){
  clearEvidence();
  const ticket=++version;
  session=sessions.find(s=>s.id===selection.value);rows=[];loadedSession=null;removalAvailable=false;
  refresh.disabled=true;summary.replaceChildren();roster.replaceChildren(el('p',{class:'muted'},'Loading attendance…'));
  details.replaceChildren(el('section',{class:'card'},el('h3',{},session.title),el('p',{class:'small muted'},fmt(session.starts_at)+' – '+fmt(session.ends_at)+' · PHT'),el('p',{class:'small muted'},session.venue||'Venue not specified'),el('p',{class:'small muted'},session.archived_at?'Archived — review is read-only.':Date.now()<Date.parse(session.ends_at)?'Final validation opens after '+fmt(session.ends_at)+'.':'Training ended. Review submitted evidence.')));
  void loadExam(session,ticket);
  try{
   let result=await ctx.sb.rpc('attendance_review_queue_v5',{p_session_id:session.id});
   const hasRemovalApi=!result.error;
   if(result.error?.code==='PGRST202'){result=await ctx.sb.rpc('attendance_review_queue_v4',{p_session_id:session.id});details.append(el('p',{class:'small muted'},'Remove is unavailable: the database API has not loaded migration 025. Reload the Supabase schema and refresh.'));}
   if(result.error?.code==='PGRST202')result=await ctx.sb.rpc('attendance_review_queue_v3',{p_session_id:session.id});
   if(result.error?.code==='PGRST202'){result=await ctx.sb.rpc('attendance_review_queue_v2',{p_session_id:session.id});details.append(el('p',{class:'alert alert--error'},'Unlinked QR participants require migration 022.'));}
   const {data,error}=result;
   if(ticket!==version)return;
   if(error)throw error;
   rows=data||[];removalAvailable=hasRemovalApi;loadedSession=session.id;
   details.append(el('p',{class:'small muted'},session.archived_at?'Removal unavailable: restore the archived session in Attendance first.':removalAvailable?'Remove attendance is available. Removed entries are retained and can be restored.':'Removal unavailable: migration 025 API not detected.'));
   draw();
  }catch(e){if(ticket===version)roster.replaceChildren(el('p',{class:'muted'},friendlyError(e)));}
  finally{if(ticket===version)refresh.disabled=false;}
 }
 async function loadExam(s,ticket){
  const current=()=>ticket===version&&selection.value===s.id&&examPanel.isConnected;
  const title=()=>el('h3',{},'Session Examination');
  examPanel.replaceChildren(title(),el('p',{class:'muted small'},'Loading examination settings…'));
  try{
   const [status,exams]=await Promise.all([
    ctx.sb.rpc('training_session_exam_status',{p_session_id:s.id}),
    ctx.sb.from('exams').select('id,title,active,question_count,duration_minutes').eq('active',true).order('title')
   ]);
   if(!current())return;
   if(status.error)throw status.error;
   if(exams.error)throw exams.error;
   const info=status.data||{}, available=exams.data||[];
   const options=[el('option',{value:''},'Select an active examination'),...available.map(e=>el('option',{value:e.id},e.title+' · '+e.question_count+' questions · '+e.duration_minutes+' min'))];
   if(info.exam_id&&!available.some(e=>e.id===info.exam_id))options.push(el('option',{value:info.exam_id,disabled:true},(info.exam_title||'Linked examination')+' (inactive)'));
   const choose=el('select',{class:'input','aria-label':'Session examination'},options);
   choose.value=info.exam_id||'';
   choose.disabled=Boolean(info.enabled||info.alternative_exam_id||s.archived_at);
   const activeChoice=()=>available.find(e=>e.id===choose.value);
   const alternative=el('select',{class:'input','aria-label':'Alternative examination language'},[el('option',{value:''},'Choose another active examination'),...available.filter(e=>e.id!==info.exam_id).map(e=>el('option',{value:e.id},e.title+' · '+e.question_count+' questions'))]);
   const addAlternative=el('button',{class:'btn btn--primary',type:'button',disabled:true},'Enable language choice');
   alternative.addEventListener('change',()=>{addAlternative.disabled=!alternative.value;});
   addAlternative.onclick=async()=>{
    if(!current()||s.archived_at||!alternative.value)return;
    if(!confirm('Offer both examination versions? Once a participant starts either version, the other language will be locked. This configuration cannot be changed for this session.'))return;
    addAlternative.disabled=true;alternative.disabled=true;
    try{
     const {data,error}=await ctx.sb.rpc('training_session_exam_set_alternative',{p_session_id:s.id,p_exam_id:alternative.value});
     if(error)throw error;
     ctx.toast('Language choice enabled. '+(data?.new_assignments??0)+' new assignment(s).','success');
     if(current())await loadExam(s,ticket);
    }catch(e){ctx.toast(friendlyError(e),'error');if(current()){alternative.disabled=false;addAlternative.disabled=!alternative.value;}}
   };
   const action=el('button',{class:'btn btn--primary',type:'button'},info.enabled?'Sync assignments':'Assign exam automatically');
   const stop=el('button',{class:'btn',type:'button'},'Stop auto-assignment');
   const updateButtons=()=>{action.disabled=Boolean(s.archived_at||!activeChoice());stop.disabled=Boolean(s.archived_at||!info.enabled);};
   choose.addEventListener('change',updateButtons);updateButtons();
   async function apply(enabled){
    if(!current()||s.archived_at)return;
    const selected=enabled?activeChoice():null;
    if(enabled&&!selected)return;
    if(!enabled&&!info.enabled)return;
    if(!enabled&&!confirm('Stop future automatic examination assignments? Existing assignments and attempts will remain.'))return;
    if(enabled&&!info.enabled&&!confirm('Assign "'+selected.title+'" to eligible timed-in attendees of "'+s.title+'", including future time-ins?'))return;
    action.disabled=true;stop.disabled=true;choose.disabled=true;
    try{
     const {data,error}=await ctx.sb.rpc('training_session_exam_set',{p_session_id:s.id,p_exam_id:enabled?selected.id:info.exam_id,p_enabled:enabled});
     if(error)throw error;
     ctx.toast(enabled?'Examination linked. '+(data?.new_assignments??0)+' new assignment(s).':'Automatic assignment stopped.','success');
     if(current())await loadExam(s,ticket);
    }catch(e){ctx.toast(friendlyError(e),'error');if(current()){choose.disabled=Boolean(info.enabled||info.alternative_exam_id||s.archived_at);updateButtons();}}
   }
   action.onclick=()=>apply(true);stop.onclick=()=>apply(false);
   const count=(label,value)=>el('div',{class:'attendance-stat'},el('strong',{},String(value??0)),el('span',{},label));
   examPanel.replaceChildren(title(),
    el('p',{class:'small muted'},'Assign an active examination to participants who have recorded time-in, including later arrivals. Employees receive it in My Examinations; photo validation remains separate.'),
    el('div',{class:'attendance-session-header'},el('strong',{},info.exam_title||'No examination linked'),el('span',{class:'badge badge--'+(info.enabled&&info.exam_active?'green':'amber')},info.enabled?(info.exam_active?'Auto-assignment on':'Linked exam inactive'):'Auto-assignment off')),
    el('div',{class:'attendance-validation-stats'},count('Time-in entries',info.timed_in_count),count('Eligible accounts',info.eligible_count),count('Assigned exam',info.assigned_count)),
    Number(info.timed_in_count)>Number(info.eligible_count)?el('p',{class:'small muted'},'Some time-in entries do not have a distinct eligible account yet. Sync after account setup.'):null,
    el('label',{},'Examination',choose),
    el('div',{class:'attendance-row-actions'},action,info.enabled?stop:null),
    info.alternative_exam_id?el('div',{class:'card stack'},el('h4',{},'Language choice enabled'),el('p',{},info.exam_title+' / '+info.alternative_exam_title),el('p',{class:'small muted'},'Participants complete only one version. Starting one locks the other. '+(info.alternative_assigned_count??0)+' eligible accounts have the alternative assignment.'),!info.alternative_exam_active?el('p',{class:'small muted'},'Alternative examination is currently inactive.'):null):info.enabled&&!s.archived_at?el('div',{class:'stack'},el('label',{},'Optional alternative language examination',alternative),addAlternative,el('p',{class:'small muted'},'Both versions will be offered; starting either locks the other.')):null,
    !available.length?el('p',{class:'small muted'},'Activate an examination in Examination Management first.'):null,
    s.archived_at?el('p',{class:'small muted'},'Archived session — examination settings are read-only.'):null,
    el('p',{class:'small muted'},'Stopping auto-assignment or removing attendance does not revoke exams already assigned.')
   );
  }catch(e){if(current())examPanel.replaceChildren(title(),el('p',{class:'muted small'},'Examination settings unavailable: '+friendlyError(e)),el('button',{class:'btn',type:'button',onclick:()=>loadExam(s,ticket)},'Retry examination settings'));}
 }
 function draw(){
  if(!session||loadedSession!==session.id)return;
  clearEvidence();
  const s=session;
  const statusRows=rows.map(row=>({row,status:reviewStatus(row,s)}));
  const counts=[['Assigned',rows.filter(r=>!r.removed_at).length],['For validation',statusRows.filter(x=>x.status==='For validation').length],['Verified attended',statusRows.filter(x=>x.status==='Attended').length],['Incomplete / absent',statusRows.filter(x=>['Incomplete','Absent'].includes(x.status)).length]];
  summary.replaceChildren(...counts.map(([label,n])=>el('div',{class:'card attendance-stat'},el('strong',{},String(n)),el('span',{},label))));
  const query=search.value.trim().toLowerCase(),f=filter.value;
  const visible=statusRows.filter(x=>(f==='All statuses'?x.status!=='Removed':x.status===f)&&(!query||[x.row.employee_name,x.row.participant_email].filter(Boolean).join(' ').toLowerCase().includes(query)));
  roster.replaceChildren(el('p',{class:'small muted'},visible.length+' shown · '+rows.filter(r=>!r.removed_at).length+' active · '+rows.filter(r=>r.removed_at).length+' removed'));
  if(!visible.length)roster.append(el('section',{class:'card'},'No participants match this filter.'));
  for(const {row,status} of visible){
   const duration=row.time_in&&row.time_out?Math.floor((Date.parse(row.time_out)-Date.parse(row.time_in))/60000):null;
   const host=el('div',{class:'stack'});
   const open=el('button',{class:'btn btn--sm',type:'button',onclick:async()=>{
    if(!host.hidden&&host.childNodes.length){host.hidden=true;releaseHost(host);host.replaceChildren();open.textContent='Review photos';return;}
    host.hidden=false;open.textContent='Hide photos';await photoReview(host,row,s);
   }},'Review photos');
   host.hidden=true;
   const actions=el('div',{class:'attendance-row-actions'},open);
   const removalPanel=el('div',{class:'stack attendance-removal-panel',hidden:true});
   const canRemove=removalAvailable&&!s.archived_at&&['employee','participant'].includes(row.participant_kind);
   if(canRemove){
    const removing=!row.removed_at;
    const toggle=el('button',{class:'btn btn--sm '+(removing?'btn--danger':''),type:'button',onclick:()=>{removalPanel.hidden=!removalPanel.hidden;}},removing?'Remove attendance':'Restore attendance');
    actions.append(toggle);
    const reason=el('input',{class:'input',maxlength:240,placeholder:removing?'Reason for removal':'Reason for restoring','aria-label':removing?'Reason for removal':'Reason for restoring'});
    const apply=el('button',{class:'btn '+(removing?'btn--danger':'btn--primary'),type:'button',onclick:async()=>{
     if(!reason.value.trim())return ctx.toast('Enter the reason.','error');
     apply.disabled=true;toggle.disabled=true;
     try{const {error}=await ctx.sb.rpc('attendance_set_removed',{p_session_id:s.id,p_participant_id:row.technician_id,p_kind:row.participant_kind,p_removed:removing,p_reason:reason.value.trim()});if(error)throw error;ctx.toast(removing?'Attendance removed from totals.':'Attendance restored.','success');if(selection.value===s.id)await load();}
     catch(e){ctx.toast(friendlyError(e),'error');apply.disabled=false;toggle.disabled=false;}
    }},removing?'Confirm removal':'Confirm restore');
    removalPanel.append(el('p',{class:'small muted'},removing?'Exclude this entry from attendance. Its photos and prior review history are kept.':'Restore this entry and its previous attendance status.'),reason,el('div',{class:'attendance-row-actions'},apply,el('button',{class:'btn',type:'button',onclick:()=>{removalPanel.hidden=true;}},'Cancel')));
   }else{
    actions.append(el('button',{class:'btn btn--sm btn--danger',type:'button',disabled:true,title:s.archived_at?'Restore archived session first':'Migration 025 API not available'},'Remove attendance'));
    actions.append(el('p',{class:'small muted'},s.archived_at?'Archived session — restore it in Attendance to make changes.':'Remove unavailable — check migration 025 and refresh.'));
   }
   roster.append(el('article',{class:'card attendance-review-card'},el('div',{class:'attendance-session-header'},el('h3',{},row.employee_name),badge(status)),row.participant_kind==='participant'?el('p',{class:'small muted'},'QR participant · '+(row.participant_email||'')):null,row.temporary_bypass?el('p',{class:'badge badge--amber'},'Recorded outside normal timing · TDO bypass'):null,el('div',{class:'attendance-review-times'},el('p',{},el('strong',{},'Time in'),el('span',{class:'small muted'},fmt(row.time_in))),el('p',{},el('strong',{},'Time out'),el('span',{class:'small muted'},fmt(row.time_out)))),duration!==null?el('p',{class:'small muted'},'Attendance duration: '+Math.floor(duration/60)+'h '+duration%60+'m'):null,row.reviewed_at?el('p',{class:'small muted'},'Reviewed '+fmt(row.reviewed_at)):null,row.review_note?el('p',{},'Review note: '+row.review_note):null,row.removed_at?el('p',{class:'small muted'},'Removed '+fmt(row.removed_at)+' · '+(row.removal_reason||'')):null,actions,removalPanel,host));
  }
 }
 function showPhoto(label,url,isBlob,path){
   const dialog=el('dialog',{class:'attendance-photo-dialog','aria-label':label+' photo preview'});
   const close=el('button',{class:'btn btn--primary',type:'button',onclick:()=>typeof dialog.close==='function'?dialog.close():dialog.remove()},'Close preview');
   const image=el('img',{src:url,alt:label+' evidence'});
   const original=el('a',{class:'btn',href:url,target:isBlob?null:'_blank',rel:'noopener noreferrer',download:isBlob?label.toLowerCase().replace(' ','-')+'-evidence.'+(/\.png$/i.test(path)?'png':/\.webp$/i.test(path)?'webp':'jpg'):null},isBlob?'Download original':'Open original');
   dialog.append(el('div',{class:'attendance-photo-dialog-header'},el('strong',{},label+' photo'),close),el('div',{class:'attendance-photo-dialog-image'},image),original);
   document.body.append(dialog);dialogs.add(dialog);
   dialog.addEventListener('close',()=>{dialogs.delete(dialog);dialog.remove();},{once:true});
   if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');
 }
 async function photoReview(host,row,s){
  releaseHost(host);
  const request=Symbol();photoRequests.set(host,request);
  const current=()=>photoRequests.get(host)===request&&host.isConnected&&!host.hidden;
  host.replaceChildren(el('p',{class:'muted'},'Loading private photos…'));
  const photos=el('div',{class:'attendance-review-photos'});
  const loaded=new Set();
  const expected=both(row);
  let approve=null;
  const ready=()=>expected&&loaded.size===2;
  const refreshApproval=()=>{if(approve)approve.disabled=!ready();};
  const items=[['Time in',row.evidence_path,row.time_in],['Time out',row.time_out_evidence_path,row.time_out]];
  for(const [label,path,time] of items){
   const slot=el('div',{class:'attendance-review-photo'},el('strong',{},label),el('span',{class:'small muted'},fmt(time)));
   if(path){
    const result=await loadPrivateEvidence(ctx.sb,path);
    if(!current())return;
    if(result.error){
     slot.append(el('p',{class:'small muted'},result.error),el('button',{class:'btn btn--sm',type:'button',onclick:()=>photoReview(host,row,s)},'Retry photo'));
    }else{
     const isBlob=Boolean(result.blob);
     const url=isBlob?URL.createObjectURL(result.blob):result.signedUrl;
     if(isBlob){if(!photoUrls.has(host))photoUrls.set(host,new Set());photoUrls.get(host).add(url);}
     const failure=el('p',{class:'small muted',hidden:true},'Photo received but the browser could not display it. Retry or open the original.');
     const img=el('img',{alt:label+' evidence',onload:()=>{if(!current())return;loaded.add(label);failure.hidden=true;refreshApproval();},onerror:()=>{if(!current())return;loaded.delete(label);failure.hidden=false;refreshApproval();}});
     img.src=url;
     const imageButton=el('button',{class:'attendance-photo-open',type:'button','aria-label':'View full '+label+' photo',onclick:()=>showPhoto(label,url,isBlob,path)},img);
     slot.append(imageButton,failure,el('div',{class:'attendance-row-actions'},el('button',{class:'btn btn--sm',type:'button',onclick:()=>showPhoto(label,url,isBlob,path)},'View full photo'),el('button',{class:'btn btn--sm',type:'button',onclick:()=>photoReview(host,row,s)},'Retry photo')));
    }
   }else slot.append(el('p',{class:'small muted'},'No photo submitted.'));
   photos.append(slot);
  }
  if(!current())return;
  host.replaceChildren(photos);
  const ended=Date.now()>=Date.parse(s.ends_at);
  if(s.archived_at||row.removed_at||!ended||row.verification_status!=='pending'||!row.time_in||!row.time_out)return;
  const reason=el('textarea',{class:'input',rows:'2',placeholder:'Reason required for rejection','aria-label':'Rejection reason'});
  approve=el('button',{class:'btn btn--primary',type:'button',disabled:!ready(),onclick:()=>decide(true)},'Verify as attended');
  const reject=el('button',{class:'btn btn--danger',type:'button',onclick:()=>decide(false)},'Reject attendance');
  async function decide(approved){
   const note=reason.value.trim();
   if(approved&&!ready())return;
   if(!approved&&!note)return ctx.toast('Enter a rejection reason.','error');
   approve.disabled=true;reject.disabled=true;
   try{
    const {error}=await ctx.sb.rpc(row.participant_kind==='participant'?'guest_attendance_review':'attendance_review',{p_session_id:s.id,p_technician_id:row.technician_id,p_approved:approved,p_note:note||null});
    if(error)throw error;
    ctx.toast(approved?'Verified as attended.':'Attendance rejected.','success');
    if(selection.value===s.id)await load();
   }catch(e){ctx.toast(friendlyError(e),'error');approve.disabled=!ready();reject.disabled=false;}
  }
  host.append(reason,el('div',{class:'attendance-review-actions'},approve,reject));
 }
 selection.addEventListener('change',load);search.addEventListener('input',draw);filter.addEventListener('change',draw);
 await load();
}

