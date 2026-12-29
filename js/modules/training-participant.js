import { el } from '../utils/dom.js';
import { friendlyError } from '../utils/errors.js';
import { scannedToken } from '../portal/training-registration.js';
import { attendanceCard } from '../portal/attendance.js?v=20261229mobile1';
const fmt=v=>new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(new Date(v));
export async function render(root,ctx){
 const token=scannedToken();
 if(!token){root.append(await attendanceCard(ctx));return;}
 const host=el('section',{class:'card portal-card stack training-registration-mobile'},el('p',{class:'muted'},'Loading training…'));root.append(host);
 const result=await ctx.sb.rpc('guest_training_preview',{p_token:token});
 if(result.error){host.replaceChildren(el('p',{class:'alert alert--error'},friendlyError(result.error)),el('a',{class:'btn',href:'#/training'},'My Training'));return;}
 const r=result.data;
 host.replaceChildren(el('h3',{},r.title),el('p',{class:'small muted'},fmt(r.starts_at)+' – '+fmt(r.ends_at)+' · '+(r.venue||'Venue to be announced')));
 const panel=el('div',{class:'stack'});host.append(panel);
 const showAttendance=async(id)=>{panel.replaceChildren(el('p',{class:r.removed?'badge badge--red':'badge badge--green'},r.removed?'Attendance removed — contact your TDO':'Registered — attendance enabled'),await attendanceCard(ctx,id));};
 if(r.assigned){await showAttendance(r.id);return;}
 if(!r.open){panel.append(el('p',{class:'muted'},'Registration has closed. Your TDO can open a temporary bypass for this session.'),el('button',{class:'btn btn--primary',type:'button',onclick:()=>location.reload()},'Check again'));return;}
 const first=el('input',{class:'input',id:'participant-first',autocomplete:'given-name',maxlength:80,required:true});
 const last=el('input',{class:'input',id:'participant-last',autocomplete:'family-name',maxlength:80});
 first.value=String(ctx.profile.trainingFirstName||'').slice(0,80);last.value=String(ctx.profile.trainingLastName||'').slice(0,80);
 const err=el('p',{class:'alert alert--error',role:'alert',hidden:true});
 const btn=el('button',{class:'btn btn--primary',type:'submit'},'Continue to attendance');
 const form=el('form',{class:'stack'},el('p',{},'Enter your name to register for this training. No employee account link or approval is needed.'),el('label',{for:'participant-first'},'First name (required)'),first,el('label',{for:'participant-last'},'Last name (optional)'),last,err,btn);
 panel.append(form);
 async function join(){
  if(!first.value.trim()||first.value.trim().length>80){err.textContent='Enter a valid first name.';err.hidden=false;return;}
  btn.disabled=true;err.hidden=true;
  try{const {data,error}=await ctx.sb.rpc('guest_training_join',{p_token:token,p_first_name:first.value.trim(),p_last_name:last.value.trim()||null});if(error)throw error;await showAttendance(data);ctx.toast('Training registration complete.','success');}
  catch(e){err.textContent=friendlyError(e);err.hidden=false;btn.disabled=false;}
 }
 form.addEventListener('submit',e=>{e.preventDefault();void join();});
 if(first.value.trim())await join();
}
