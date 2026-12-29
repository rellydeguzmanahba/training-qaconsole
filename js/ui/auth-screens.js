import { el } from '../utils/dom.js';
import { guarded } from '../utils/submit.js';

const brand = () => el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'A');

function logoScene(compact=false) {
  const stage = el('div', { class: 'login-logo-stage' });
  const canvas = el('canvas', { class: 'login-three-canvas', 'aria-hidden': 'true' });
  const fallback = el('img', { src: 'assets/images/ahba-training-qa-official.png', alt: 'AHBA Development — Training & QA', class: 'login-logo-fallback-image', draggable: 'false', hidden: true });
  const subtitle = el('div', { class: 'login-qa-subtitle' });
  'Training & QA'.split('').forEach((letter, index) => {
    const span = el('span', { class: 'login-qa-letter' }, letter === ' ' ? '\u00a0' : letter);
    span.style.setProperty('--letter', index);
    subtitle.append(span);
  });
  stage.append(canvas, fallback, subtitle);
  const showFallback = () => { canvas.hidden = true; subtitle.hidden = true; fallback.hidden = false; };
  if (compact || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    showFallback();
  } else {
    const load = () => import('../login/corporate-3d.js').then(({ startCorporateLogo }) => {
      if (!stage.isConnected) return;
      startCorporateLogo(canvas);
    }).catch(error => { console.warn('Corporate 3D unavailable:', error); showFallback(); });
    if (window.THREE) load();
    else {
      const library = document.createElement('script');
      library.src = 'https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js';
      library.onload = load;
      library.onerror = showFallback;
      document.head.append(library);
    }
  }
  return stage;
}

export function renderLogin(root, { onSubmit, onRegister }) {
  const err = el('div', { class: 'alert alert--error', role: 'alert', hidden: true });
  const email = el('input', { id: 'email', class: 'input', type: 'email', autocomplete: 'username', required: true, maxlength: 254, placeholder: 'you@company.com' });
  const pass = el('input', { id: 'password', class: 'input', type: 'password', autocomplete: 'current-password', required: true, maxlength: 128, placeholder: 'Enter your password' });
  const btn = el('button', { class: 'btn btn--primary login-submit', type: 'submit' }, 'Sign in');
  let registering=Boolean(onRegister);
  const first=el('input',{id:'first-name',class:'input',autocomplete:'given-name',maxlength:80,placeholder:'First name',required:registering});
  const last=el('input',{id:'last-name',class:'input',autocomplete:'family-name',maxlength:80,placeholder:'Last name (optional)'});
  const nameFields=el('div',{class:'stack',hidden:!registering},el('div',{class:'field'},el('label',{for:'first-name'},'First name (required)'),first),el('div',{class:'field'},el('label',{for:'last-name'},'Last name (optional)'),last));
  const passwordField=el('div',{class:'field',hidden:registering},el('label',{for:'password'},'Password'),pass);
  pass.required=!registering;pass.disabled=registering;
  const info=el('p',{class:'muted small',role:'status',hidden:true});
  const heading=el('h1',{class:'login-heading'},registering?'Training registration':'Welcome back');
  const description=el('p',{class:'login-description'},registering?'Enter your name and email. We will email you a secure sign-in link.':'Sign in to your Training & QA workspace.');
  btn.textContent=registering?'Send magic link':'Sign in';
  const switchMode=onRegister?el('button',{type:'button',class:'btn login-submit',onclick:()=>{
    registering=!registering;nameFields.hidden=!registering;first.required=registering;
    passwordField.hidden=registering;pass.required=!registering;pass.disabled=registering;pass.value='';
    btn.textContent=registering?'Send magic link':'Sign in';switchMode.textContent=registering?'Sign in with password instead':'Use training magic link';
    heading.textContent=registering?'Training registration':'Welcome back';description.textContent=registering?'Enter your name and email. We will email you a secure sign-in link.':'Sign in to your Training & QA workspace.';
    err.hidden=true;info.hidden=true;
  }},'Sign in with password instead'):null;
  const form=el('form',{novalidate:true,class:'login-form'},err,nameFields,
    el('div',{class:'field'},el('label',{for:'email'},'Email address'),email),passwordField,btn,switchMode,info);
  form.addEventListener('submit',(e)=>{
    e.preventDefault();err.hidden=true;info.hidden=true;
    if(!email.value.trim()||!email.checkValidity()){err.textContent='Enter a valid email address.';err.hidden=false;return;}
    if(!registering&&!pass.value){err.textContent='Enter your password.';err.hidden=false;return;}
    guarded(btn,async()=>{
      if(registering){
        if(!first.value.trim()||first.value.trim().length>80){err.textContent='Enter your first name.';err.hidden=false;first.focus();return;}
        if(switchMode)switchMode.disabled=true;
        try{
          const result=await onRegister(email.value.trim(),first.value.trim(),last.value.trim());
          if(result.error){err.textContent=result.error;err.hidden=false;}
          else{info.textContent=result.message;info.hidden=false;}
        }finally{if(switchMode)switchMode.disabled=false;}
        return;
      }
      const msg=await onSubmit(email.value.trim(),pass.value);
      if(msg){err.textContent=msg;err.hidden=false;pass.value='';pass.focus();}
    });
  });
  const compact=Boolean(onRegister)&&window.matchMedia('(max-width: 800px)').matches;
  const scene = logoScene(compact);
  const visual = el('div', { class: 'login-visual' }, el('p', { class: 'login-visual-note' }, 'Training • Quality Assurance • Continuous Improvement'));
  const intro = el('div', { class: 'login-intro', role: 'presentation' }, scene);
  // The intro is decorative: never delay access to the form beyond the short reveal.
  root.replaceChildren(el('section', { class: 'login-shell'+(compact?' login-shell--compact':'') },
    visual,
    el('div', { class: 'login-panel' },
      el('div', { class: 'login-panel-inner' },
        el('div', { class: 'login-eyebrow' }, 'AHBA DEVELOPMENT'),
        heading,description,
        form,
        el('p', { class: 'login-help' }, onRegister?'Training participants may register with their name and verified email.':'Authorized personnel only. Contact your administrator if you need access.')
      )
    )
  ), intro);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finish = () => {
    if (!intro.isConnected) return;
    visual.prepend(scene);
    intro.remove();
    root.querySelector('.login-shell')?.classList.add('login-ready');
    if(!compact)(registering?first:email).focus();
  };
  if (reduced||compact) finish();
  else window.setTimeout(finish, 2900);
}


export function renderNotice(root, { title, message, actions = [] }) {
  root.replaceChildren(el('div', { class: 'auth-card' },
    brand(), el('h2', {}, title), el('p', { class: 'muted', style: 'margin:8px 0 20px' }, message),
    el('div', { class: 'row' }, actions.map((a) => el('button', { class: `btn ${a.class || ''}`, type: 'button', onclick: a.onClick }, a.label)))));
}


export function renderPasswordSetup(root,{onSubmit,onSignOut}){
  const password=el('input',{id:'new-password',class:'input',type:'password',autocomplete:'new-password',required:true,minlength:12,maxlength:72});
  const confirmation=el('input',{id:'confirm-password',class:'input',type:'password',autocomplete:'new-password',required:true,minlength:12,maxlength:72});
  const err=el('div',{class:'alert alert--error',role:'alert',hidden:true});
  const btn=el('button',{class:'btn btn--primary login-submit',type:'submit'},'Create password and continue');
  const out=el('button',{class:'btn login-submit',type:'button',onclick:onSignOut},'Sign out');
  const form=el('form',{class:'login-form',novalidate:true},err,
    el('div',{class:'field'},el('label',{for:'new-password'},'Create password'),password),
    el('div',{class:'field'},el('label',{for:'confirm-password'},'Confirm password'),confirmation),
    btn,out);
  form.addEventListener('submit',e=>{
    e.preventDefault();err.hidden=true;
    if(password.value.length<12||new TextEncoder().encode(password.value).length>72){err.textContent='Use a password of 12 characters or more, up to 72 bytes.';err.hidden=false;return;}
    if(password.value!==confirmation.value){err.textContent='The passwords do not match.';err.hidden=false;return;}
    guarded(btn,async()=>{
      out.disabled=true;
      try{
        const result=await onSubmit(password.value,confirmation.value);
        if(result?.error){err.textContent=result.error;err.hidden=false;}
      }catch{err.textContent='Could not finish password setup. Please try again.';err.hidden=false;}
      finally{password.value='';confirmation.value='';out.disabled=false;}
    });
  });
  root.replaceChildren(el('div',{class:'auth-card'},brand(),el('h2',{},'Create your password'),
    el('p',{class:'muted',style:'margin:8px 0 20px'},'Your email is verified. Create a password once so you can sign in next time without requesting another magic link.'),form));
  password.focus();
}
