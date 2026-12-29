import { el } from '../utils/dom.js';
import { guarded } from '../utils/submit.js';

const brand = () => el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'A');

function logoScene() {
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
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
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
  let registering=false;
  const first=el('input',{id:'first-name',class:'input',autocomplete:'given-name',maxlength:80,placeholder:'First name'});
  const last=el('input',{id:'last-name',class:'input',autocomplete:'family-name',maxlength:80,placeholder:'Last name (optional)'});
  const nameFields=el('div',{class:'stack',hidden:true},el('div',{class:'field'},el('label',{for:'first-name'},'First name (required)'),first),el('div',{class:'field'},el('label',{for:'last-name'},'Last name (optional)'),last));
  const info=el('p',{class:'muted small',role:'status',hidden:true});
  const switchMode=onRegister?el('button',{type:'button',class:'btn login-submit',onclick:()=>{registering=!registering;nameFields.hidden=!registering;first.required=registering;btn.textContent=registering?'Register for training':'Sign in';pass.autocomplete=registering?'new-password':'current-password';switchMode.textContent=registering?'Back to sign in':'New participant? Register';err.hidden=true;info.hidden=true;}},'New participant? Register'):null;
  const form = el('form', { novalidate: true, class: 'login-form' },
    err,nameFields,
    el('div', { class: 'field' }, el('label', { for: 'email' }, 'Email address'), email),
    el('div', { class: 'field' }, el('label', { for: 'password' }, 'Password'), pass),
    btn,switchMode,info);
  form.addEventListener('submit', (e) => {
    e.preventDefault(); err.hidden = true;
    if (!email.value.trim() || !pass.value) { err.textContent = 'Enter your email and password.'; err.hidden = false; return; }
    guarded(btn, async () => {
      if(registering){if(!first.value.trim()||first.value.trim().length>80){err.textContent='Enter your first name.';err.hidden=false;first.focus();return;}if(pass.value.length<12){err.textContent='Choose a password of at least 12 characters.';err.hidden=false;return;}const result=await onRegister(email.value.trim(),pass.value,first.value.trim(),last.value.trim());pass.value='';if(result.error){err.textContent=result.error;err.hidden=false;}else{info.textContent=result.message;info.hidden=false;switchMode.click();info.hidden=false;}return;}
      const msg = await onSubmit(email.value.trim(), pass.value);
      if (msg) { err.textContent = msg; err.hidden = false; pass.value = ''; pass.focus(); }
    });
  });
  const scene = logoScene();
  const visual = el('div', { class: 'login-visual' }, el('p', { class: 'login-visual-note' }, 'Training • Quality Assurance • Continuous Improvement'));
  const intro = el('div', { class: 'login-intro', role: 'presentation' }, scene);
  // The intro is decorative: never delay access to the form beyond the short reveal.
  root.replaceChildren(el('section', { class: 'login-shell' },
    visual,
    el('div', { class: 'login-panel' },
      el('div', { class: 'login-panel-inner' },
        el('div', { class: 'login-eyebrow' }, 'AHBA DEVELOPMENT'),
        el('h1', { class: 'login-heading' }, 'Welcome back'),
        el('p', { class: 'login-description' }, 'Sign in to your Training & QA workspace.'),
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
    email.focus();
  };
  if (reduced) finish();
  else window.setTimeout(finish, 2900);
}


export function renderNotice(root, { title, message, actions = [] }) {
  root.replaceChildren(el('div', { class: 'auth-card' },
    brand(), el('h2', {}, title), el('p', { class: 'muted', style: 'margin:8px 0 20px' }, message),
    el('div', { class: 'row' }, actions.map((a) => el('button', { class: `btn ${a.class || ''}`, type: 'button', onclick: a.onClick }, a.label)))));
}

