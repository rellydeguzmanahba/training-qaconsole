import { el } from '../utils/dom.js';

// No AI APIs. All persisted records are stored in Supabase with RLS.
export function renderExamGenerator(root, ctx) {
 const sb=ctx.sb, trainer=['admin','trainer'].includes(ctx.role);
 const status=el('p',{class:'muted small',role:'status'});
 const panel=el('div',{class:'stack'});
 const tabs=el('div',{class:'row'});
 const btn=(label,fn)=>el('button',{class:'btn',type:'button',onclick:fn},label);
 const field=(label,node)=>el('label',{class:'stack small'},label,node);
 const input=(placeholder,type='text')=>el('input',{class:'input',type,placeholder});
 const info=(message)=>{status.textContent=message;};
 const err=(e)=>info('Error: '+String(e.message||e));
 async function rows(table,query){const {data,error}=await query(sb.from(table));if(error)throw error;return data||[];}
 async function questions(){
  panel.replaceChildren();
  const [qs,linked,examRecords]=await Promise.all([rows('exam_questions',t=>t.select('*').order('created_at',{ascending:false}).limit(1000)),rows('exam_pool',t=>t.select('exam_id,question_id').limit(10000)),rows('exams',t=>t.select('id,title,created_at').order('created_at',{ascending:false}).limit(1000))]);
  const topic=input('Topic / Category'),question=el('textarea',{class:'input',rows:'3',placeholder:'Question (English / Filipino)'});
  const choices=Array.from({length:4},(_,i)=>input('Choice '+String.fromCharCode(65+i)));
  const correct=el('select',{class:'input'},...[0,1,2,3].map(i=>el('option',{value:i},'Correct answer: '+String.fromCharCode(65+i))));
  const difficulty=el('select',{class:'input'},...['easy','medium','hard'].map(s=>el('option',{value:s},s)));
  const save=btn('Save question',async()=>{
   try{
    if(!question.value.trim()||choices.some(c=>!c.value.trim()))throw Error('Enter the question and all four choices.');
    const {error}=await sb.from('exam_questions').insert({topic:topic.value.trim()||'General',question:question.value.trim(),choices:choices.map(c=>c.value.trim()),correct_index:Number(correct.value),difficulty:difficulty.value});
    if(error)throw error;info('Question saved.');await questions();
   }catch(e){err(e);}
  });
  const editor=el('div',{class:'card stack'},el('h3',{},'Add a question'),field('Topic',topic),field('Question',question),...choices.map((c,i)=>field('Answer '+String.fromCharCode(65+i),c)),field('Answer key',correct),field('Difficulty',difficulty),save);
  const file=el('input',{type:'file',accept:'.pdf,.xlsx,.xls,.csv,.json,application/pdf,application/json,text/csv',style:'display:none'});
  const importer=el('button',{class:'btn btn--primary exam-import__button',type:'button',onclick:()=>file.click(),'aria-label':'Upload examination PDF or Excel file'},el('span',{class:'exam-import__icon','aria-hidden':'true'},'↑'),el('span',{},'Upload Examination'),el('span',{class:'exam-import__arrow','aria-hidden':'true'},'→'));
  const importCard=el('section',{class:'card exam-import__card stack'},el('div',{class:'exam-import__header'},el('div',{},el('span',{class:'exam-import__eyebrow'},'IMPORT EXAMINATION'),el('h3',{},'Upload an existing examination'),el('p',{class:'muted small'},'Bring your existing questions into the Question Bank. No AI generation.')),el('span',{class:'exam-import__badge'},'PDF · XLSX · XLS · CSV')),el('div',{class:'exam-import__actions'},importer,el('span',{class:'muted small'},'Maximum file size: 8 MB')),file);
  const review=el('div',{class:'stack exam-review__questions'});
  const modalStatus=el('p',{class:'muted small',role:'status'});
  const closeModal=el('button',{class:'btn',type:'button'},'Close');
  const modal=el('dialog',{class:'exam-review__dialog','aria-label':'Review imported examination'});
  const modalTitle=el('h2',{},'Review imported examination');
  const modalHeader=el('div',{class:'exam-review__header'},el('div',{},el('span',{class:'exam-import__eyebrow'},'IMPORT REVIEW'),modalTitle,el('p',{class:'muted small'},'Verify all questions and correct answers before saving.')),closeModal);
  const modalBody=el('div',{class:'exam-review__body'},modalStatus,review);
  const modalFooter=el('div',{class:'exam-review__footer'});
  modal.append(modalHeader,modalBody,modalFooter);
  const openModal=()=>{if(!modal.open)modal.showModal();};
  closeModal.addEventListener('click',()=>modal.close());
  modal.addEventListener('click',event=>{if(event.target===modal)modal.close();});
  modal.addEventListener('close',()=>importer.focus());
  const importHelp=el('p',{class:'muted small'},'Import existing questions without AI. Review each question and set its correct answer before saving. Scanned PDFs require a text-based copy.');
  const loadScript=async(url,key)=>{
    if(window[key])return window[key];
    await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=url;s.onload=resolve;s.onerror=()=>reject(Error('Could not load document reader.'));document.head.append(s);});
    if(!window[key])throw Error('Document reader unavailable.');return window[key];
  };
  const parseRows=(rows)=>{
    const clean=s=>String(s??'').trim();
    const norm=s=>clean(s).toLowerCase().replace(/[^a-z0-9]/g,'');
    const headers=rows[0].map(norm);
    const index=(...names)=>headers.findIndex(h=>names.includes(h));
    const qi=index('question','questiontext','tanong'),a=index('a','optiona','choicea','answera'),b=index('b','optionb','choiceb','answerb'),c=index('c','optionc','choicec','answerc'),d=index('d','optiond','choiced','answerd'),key=index('correctanswer','correct','answerkey','correctindex'),topic=index('topic','category'),diff=index('difficulty');
    if([qi,a,b,c,d].some(i=>i<0))throw Error('Spreadsheet headers required: Question, A, B, C, D. Optional: Correct Answer, Topic, Difficulty.');
    return rows.slice(1).filter(r=>clean(r[qi])).map(r=>{
      const raw=clean(r[key]),letters=['A','B','C','D'];
      let answer=/^[A-D]$/i.test(raw)?letters.indexOf(raw.toUpperCase()):/^[0-3]$/.test(raw)?Number(raw):null;
      return {question:clean(r[qi]),choices:[a,b,c,d].map(i=>clean(r[i])),correct_index:answer,topic:clean(r[topic])||'General',difficulty:clean(r[diff])||'medium'};
    });
  };
  const parsePdf=(lines)=>{
    const questions=[];let q=null;let choice=-1;
    const flush=()=>{if(q&&q.question&&q.choices.every(Boolean))questions.push(q);q=null;choice=-1;};
    for(const original of lines){
      const line=original.trim();if(!line)continue;
      const start=line.match(/^(?:Question\s*)?(\d{1,3})\s*[.)-]\s+(.+)/i);
      const option=line.match(/^([A-D])\s*[.)-]\s+(.+)/i);
      if(start){flush();q={question:start[2],choices:['','','',''],correct_index:null,topic:'Imported PDF',difficulty:'medium'};}
      else if(option&&q){choice=option[1].toUpperCase().charCodeAt(0)-65;q.choices[choice]=option[2];}
      else if(q){if(choice>=0)q.choices[choice]+=' '+line;else q.question+=' '+line;}
    }
    flush();return questions;
  };
  const readFile=async f=>{
    const ext=f.name.split('.').pop().toLowerCase();
    if(ext==='json'){const p=JSON.parse(await f.text());return Array.isArray(p)?p:p.questions;}
    if(['xlsx','xls','csv'].includes(ext)){
      const XLSX=await loadScript('https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js','XLSX');
      const book=XLSX.read(await f.arrayBuffer(),{type:'array'});return parseRows(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1,defval:''}));
    }
    if(ext==='pdf'){
      const pdfjs=await loadScript('https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js','pdfjsLib');
      pdfjs.GlobalWorkerOptions.workerSrc='https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
      const pdf=await pdfjs.getDocument({data:await f.arrayBuffer(),disableWorker:true}).promise;
      if(pdf.numPages>80)throw Error('PDF exceeds 80 pages.');
      const lines=[];
      for(let p=1;p<=pdf.numPages;p++){
        const page=await pdf.getPage(p),data=await page.getTextContent();
        const groups=new Map();
        for(const item of data.items){const y=Math.round(item.transform?.[5]||0);if(!groups.has(y))groups.set(y,[]);groups.get(y).push(item);}
        for(const [,items] of [...groups].sort((a,b)=>b[0]-a[0]))lines.push(items.sort((a,b)=>(a.transform?.[4]||0)-(b.transform?.[4]||0)).map(x=>x.str).join(' ').trim());
      }
      return parsePdf(lines);
    }
    throw Error('Unsupported file type.');
  };
  file.onchange=async()=>{
    try{
      const f=file.files?.[0];if(!f)return;if(f.size>8*1024*1024)throw Error('File exceeds 8 MB.');
      info('Reading '+f.name+'…');modalStatus.textContent='Reading '+f.name+'…';review.replaceChildren();
      const imported=await readFile(f);
      if(!Array.isArray(imported)||!imported.length||imported.length>500)throw Error('No complete four-choice questions found. For PDF, use numbered questions with A–D choices. Check the original formatting.');
      const drafts=imported.map(q=>({question:String(q.question||''),choices:Array.isArray(q.choices)?q.choices.map(String).slice(0,4):[],topic:String(q.topic||'General'),difficulty:['easy','medium','hard'].includes(q.difficulty)?q.difficulty:'medium',correct_index:Number.isInteger(q.correct_index)&&q.correct_index>=0&&q.correct_index<=3?q.correct_index:null}));
      const editors=drafts.map((q,i)=>{
        const text=el('textarea',{class:'input',rows:'2'});text.value=q.question;
        const opts=Array.from({length:4},(_,j)=>{const v=input('Choice '+String.fromCharCode(65+j));v.value=q.choices[j]||'';return v;});
        const answer=el('select',{class:'input'},el('option',{value:''},'Select verified correct answer'),...[0,1,2,3].map(j=>el('option',{value:j},String.fromCharCode(65+j))));
        answer.value=q.correct_index===null?'':String(q.correct_index);
        const category=input('Topic (optional)');category.value=q.topic;
        return {text,opts,answer,category,card:el('article',{class:'card stack exam-review__question-card'},el('div',{class:'exam-review__question-heading'},el('span',{class:'exam-review__question-number'},'QUESTION '+String(i+1).padStart(2,'0')),el('span',{class:'exam-review__question-tag'},'Review required')),el('div',{class:'exam-review__question-content'},field('Question text',text),el('div',{class:'exam-review__choices'},...opts.map((o,j)=>field('Choice '+String.fromCharCode(65+j),o))),el('div',{class:'exam-review__answer-area'},field('✓ Correct answer (required)',answer),field('Topic / Category',category))))};
      });
      const batchName=input('Question Bank folder / upload category');
      batchName.value=f.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ').trim();
      const examName=input('Examination title');
      examName.value=f.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ').trim();
      const examPassing=input('Passing score (%)','number');examPassing.value='80';
      const examDuration=input('Duration (minutes)','number');examDuration.value='60';
      const examAttempts=input('Allowed attempts','number');examAttempts.value='1';
      const settings=el('section',{class:'card stack exam-review__settings'},el('h3',{},'Examination draft details'),field('Question Bank category (file name)',batchName),field('Examination title',examName),el('div',{class:'exam-review__settings-grid'},field('Passing score (%)',examPassing),field('Duration (minutes)',examDuration),field('Allowed attempts',examAttempts)),el('p',{class:'muted small'},'Importing creates one draft examination. You can assign technicians and activate it afterward.'));
      const save=btn('Import Examination',async()=>{
        try{
          const payload=editors.map(x=>({question:x.text.value.trim(),choices:x.opts.map(o=>o.value.trim()),correct_index:x.answer.value===''?null:Number(x.answer.value),topic:x.category.value.trim()||'General',difficulty:'medium'}));
          const bad=payload.findIndex(q=>!q.question||q.choices.length!==4||q.choices.some(x=>!x)||q.correct_index===null);
          if(bad>=0){editors[bad].card.scrollIntoView({behavior:'smooth',block:'start'});editors[bad].card.classList.add('exam-review__invalid');editors[bad].answer.focus({preventScroll:true});throw Error('Review question '+(bad+1)+': all choices and a verified correct answer are required.');}
          const batch=batchName.value.trim();if(!batch||batch.length>120)throw Error('Enter a Question Bank category (maximum 120 characters).');
          payload.forEach(q=>q.topic=batch);
          const title=examName.value.trim(),passing=Number(examPassing.value),duration=Number(examDuration.value),attempts=Number(examAttempts.value);
          if(!title||title.length>160)throw Error('Enter an examination title (maximum 160 characters).');
          if(!Number.isFinite(passing)||passing<1||passing>100)throw Error('Passing score must be 1–100%.');
          if(!Number.isInteger(duration)||duration<1||duration>480)throw Error('Duration must be 1–480 minutes.');
          if(!Number.isInteger(attempts)||attempts<1||attempts>20)throw Error('Allowed attempts must be 1–20.');
          if(!confirm('Create draft examination "'+title+'" with '+payload.length+' verified questions?'))return;
          save.disabled=true;save.textContent='Creating examination…';
          try{
            const {data:inserted,error:questionError}=await sb.from('exam_questions').insert(payload).select('id');
            if(questionError)throw questionError;
            if(!inserted||inserted.length!==payload.length)throw Error('Could not verify imported question IDs. No exam draft was created.');
            const {data:exam,error:examError}=await sb.from('exams').insert({title,question_count:payload.length,passing_percent:passing,duration_minutes:duration,max_attempts:attempts,active:false}).select('id').single();
            if(examError)throw Error('Questions imported, but examination draft creation failed: '+examError.message);
            const {error:poolError}=await sb.from('exam_pool').insert(inserted.map(q=>({exam_id:exam.id,question_id:q.id})));
            if(poolError)throw Error('Draft created, but attaching questions failed: '+poolError.message+'. Check this draft before activating.');
            modal.close();info('Created draft examination "'+title+'" with '+payload.length+' questions. Open Examinations to assign and activate it.');
            show('Examinations',exams);
          }finally{save.disabled=false;save.textContent='Import Examination';}
        }catch(e){modalStatus.textContent='Error: '+String(e.message||e);err(e);}
      });
      save.textContent='Import Examination';
      save.classList.add('exam-review__import-button');
      const cancel=btn('Cancel',()=>modal.close());
      modalFooter.replaceChildren(el('span',{class:'exam-review__footer-note'},'✓ '+editors.length+' questions ready for review'),el('div',{class:'exam-review__footer-actions'},cancel,save));
      review.append(settings,...editors.map(x=>x.card));
      modalTitle.textContent='Review '+editors.length+' imported questions';
      modalStatus.textContent=f.name+' · '+editors.length+' questions extracted. Verify every answer before saving.';
      info('Imported '+editors.length+' questions from '+f.name+'. Review in the popup.');
      openModal();
    }catch(e){err(e);}finally{file.value='';}
  };
  const list=el('section',{class:'card stack exam-bank'});
  const search=input('Search question content','search');
  search.setAttribute('aria-label','Search Question Bank');
  const count=el('p',{class:'muted small'});
  const folders=el('div',{class:'stack exam-bank__folders'});
  const linkMap=new Map();
  linked.forEach(x=>{if(!linkMap.has(x.question_id))linkMap.set(x.question_id,new Set());linkMap.get(x.question_id).add(x.exam_id);});
  const linkedExam=new Map(examRecords.map(x=>[x.id,x]));
  const categoryFor=q=>{
    const names=[...(linkMap.get(q.id)||[])].map(id=>linkedExam.get(id)?.title).filter(Boolean);
    if(q.topic&&q.topic!=='General'&&q.topic!=='Imported PDF')return q.topic;
    return names[0]||'Uncategorized / Manual Questions';
  };
  const draw=()=>{
    const term=search.value.trim().toLowerCase(),batches=new Map();
    qs.forEach(q=>{
      const name=categoryFor(q);
      if(term&&![name,q.question,...q.choices].some(v=>String(v).toLowerCase().includes(term)))return;
      if(!batches.has(name))batches.set(name,[]);
      batches.get(name).push(q);
    });
    folders.replaceChildren();
    const matched=[...batches.values()].reduce((n,items)=>n+items.length,0);
    count.textContent=batches.size+' categories · '+matched+' questions';
    if(!batches.size){folders.append(el('p',{class:'muted'},'No matching categories or questions.'));return;}
    [...batches.entries()].sort((a,b)=>a[0].localeCompare(b[0])).forEach(([name,items])=>{
      const body=el('div',{class:'stack exam-bank__folder-body'});
      items.forEach((q,i)=>{
        const remove=btn('Delete question',async event=>{
          event?.stopPropagation?.();
          try{
            const associations=linkMap.get(q.id);
            if(associations?.size)throw Error('This question belongs to an examination. Delete its draft examination first, then remove the question from the Question Bank.');
            if(!confirm('Permanently delete this question from "'+name+'"?'))return;
            const {error}=await sb.from('exam_questions').delete().eq('id',q.id);
            if(error)throw error;
            info('Question deleted.');await questions();
          }catch(e){err(e);}
        });
        remove.classList.add('exam-delete__button');
        const details=el('details',{class:'exam-bank__question'},
          el('summary',{},el('span',{class:'exam-bank__index'},String(i+1).padStart(2,'0')),el('span',{class:'exam-bank__question-text'},q.question)),
          el('div',{class:'exam-bank__question-body'},el('ol',{},q.choices.map((c,j)=>el('li',{class:j===q.correct_index?'exam-bank__correct':''},c+(j===q.correct_index?' ✓':'')))),el('div',{class:'row'},remove)));
        body.append(details);
      });
      const batchExams=examRecords.filter(e=>e.title===name);
      const actions=el('div',{class:'exam-bank__folder-actions'});
      const unlinkable=items.every(q=>!linkMap.get(q.id)?.size);
      if(unlinkable){
        const deleteBatch=btn('Delete category and '+items.length+' questions',async()=>{
          try{
            if(!confirm('Permanently delete "'+name+'" and all '+items.length+' questions? This cannot be undone.'))return;
            const ids=items.map(q=>q.id);
            const {error}=await sb.from('exam_questions').delete().in('id',ids);
            if(error)throw error;
            info('Deleted category "'+name+'".');await questions();
          }catch(e){err(e);}
        });
        deleteBatch.classList.add('exam-delete__button');actions.append(deleteBatch);
      }else{
        actions.append(el('p',{class:'muted small'},'Contains questions linked to examinations. Delete the associated draft in Examinations before deleting these questions.'));
      }
      const folder=el('details',{class:'exam-bank__folder'},el('summary',{},el('span',{class:'exam-bank__folder-icon'},'▣'),el('span',{class:'exam-bank__folder-title'},name),el('span',{class:'exam-bank__folder-count'},items.length+' questions')),body,actions);
      folders.append(folder);
    });
  };
  search.addEventListener('input',draw);
  list.append(el('div',{class:'exam-bank__heading'},el('h3',{},'Question Bank Categories'),el('p',{class:'muted small'},'Each imported file creates a named category. Open a folder to view its questions and answers.')),search,count,folders);
  draw();
  const manual=el('details',{class:'card exam-manual'},el('summary',{},'＋ Add a question manually'),editor);
  panel.append(importCard,modal,list,manual);
 }
 async function exams(){
  panel.replaceChildren();
  const [qs,ex]=await Promise.all([rows('exam_questions',t=>t.select('id,topic,active').eq('active',true).limit(1000)),rows('exams',t=>t.select('*').order('created_at',{ascending:false}))]);
  const title=input('Examination title'),count=input('Questions per attempt','number'),passing=input('Passing percentage','number'),duration=input('Minutes','number'),attempts=input('Maximum attempts','number');
  count.value='50';passing.value='80';duration.value='60';attempts.value='1';
  const pool=el('div',{class:'stack'},el('p',{class:'muted small'},'Select topics to include in the examination pool.'));
  const topics=[...new Set(qs.map(q=>q.topic))];
  const checks=topics.map(t=>{const box=el('input',{type:'checkbox',checked:true});pool.append(field(t+' ('+qs.filter(q=>q.topic===t).length+')',box));return {topic:t,box};});
  const create=btn('Create draft examination',async()=>{
   try{
    const selected=qs.filter(q=>checks.some(x=>x.topic===q.topic&&x.box.checked));
    const n=Number(count.value);if(!title.value.trim()||!Number.isInteger(n)||n<1||n>200||selected.length<n)throw Error('Enter a title and select at least '+n+' active questions.');
    const {data,error}=await sb.from('exams').insert({title:title.value.trim(),question_count:n,passing_percent:Number(passing.value),duration_minutes:Number(duration.value),max_attempts:Number(attempts.value),active:false}).select('id').single();if(error)throw error;
    const {error:poolError}=await sb.from('exam_pool').insert(selected.map(q=>({exam_id:data.id,question_id:q.id})));
    if(poolError)throw Error('Exam created, but question pool failed: '+poolError.message);
    info('Draft exam created. Assign technicians and activate it when ready.');await exams();
   }catch(e){err(e);}
  });
  const manualDraft=el('details',{class:'card exam-manual'},el('summary',{},'＋ Advanced: Build an examination from existing questions'),el('div',{class:'stack'},el('h3',{},'Optional: Build examination from existing Question Bank'),el('p',{class:'muted small'},'Only use this if you want to combine previously saved questions. Uploaded files already create a draft automatically.'),field('Title',title),field('Questions per attempt',count),field('Passing score (%)',passing),field('Duration (minutes)',duration),field('Allowed attempts',attempts),pool,create));
  const listing=el('div',{class:'stack'},el('h3',{},'Saved examinations'));
  let employees=[];
  try{
    const roster=await sb.rpc('exam_eligible_learners');
    if(roster.error){
      if(roster.error.code!=='PGRST202')throw roster.error;
      employees=await rows('profiles',t=>t.select('user_id,full_name,role,active').in('role',['technician','viewer']).eq('active',true).order('full_name').limit(1000));
      info('Apply the learner access migration to include verified QR attendees who are not marked active.');
    }else employees=roster.data||[];
  }
  catch(e){info('Could not load employee directory: '+String(e.message||e));}
  const employeeList=el('datalist',{id:'exam-employee-lookup'});
  employees.forEach(p=>employeeList.append(el('option',{value:p.full_name})));
  listing.append(employeeList);
  ex.forEach(e=>{
   const search=input('Search employee name','search');
   search.setAttribute('list','exam-employee-lookup');
   search.setAttribute('aria-label','Search active employee by name');
   const assign=btn('Assign employee',async()=>{try{
    const term=search.value.trim();
    const matches=employees.filter(p=>p.full_name.toLowerCase()===term.toLowerCase());
    if(matches.length>1)throw Error('Multiple employees share this name. Please contact an administrator to distinguish their accounts.');
    const match=matches[0];
    if(!match)throw Error('Select an active employee from the suggestions. If missing, confirm their portal account is active.');
    const {error}=await sb.from('exam_assignments').upsert({exam_id:e.id,user_id:match.user_id});if(error)throw error;
    info('Assigned '+match.full_name+' to '+e.title+'.');
   }catch(x){err(x);}});
   const toggle=btn(e.active?'Pause examination':'Activate examination',async()=>{try{const {error}=await sb.from('exams').update({active:!e.active}).eq('id',e.id);if(error)throw error;await exams();}catch(x){err(x);}});
   const remove=btn('Delete draft',async()=>{try{
    if(e.active)throw Error('Pause this examination before deleting it.');
    const {data:attempts,error:checkError}=await sb.from('exam_attempts').select('id').eq('exam_id',e.id).limit(1);
    if(checkError)throw checkError;
    if(attempts.length)throw Error('This examination has attempt history and cannot be deleted. Keep it paused to preserve results.');
    if(!confirm('Permanently delete draft "'+e.title+'"? This removes the draft and its assignments, but keeps shared Question Bank questions.'))return;
    const {data,error}=await sb.from('exams').delete().eq('id',e.id).eq('active',false).select('id');
    if(error)throw error;if(!data?.length)throw Error('Could not delete the draft.');
    info('Deleted draft "'+e.title+'".');await exams();
   }catch(x){err(x);}});
   remove.classList.add('exam-delete__button');
   const card=el('article',{class:'card stack exam-saved__card'},
    el('div',{class:'exam-saved__heading'},el('div',{},el('strong',{},e.title),el('p',{class:'muted small'},e.question_count+' questions · '+e.passing_percent+'% passing · '+e.duration_minutes+' min · '+(e.active?'Active':'Draft')))),
    field('Assign an existing employee',search),
    el('p',{class:'muted small'},employees.length?'Start typing a name and choose an employee from the suggestions.':'No eligible employee or training participant accounts available.'),
    el('div',{class:'row'},assign,toggle,...(e.active?[]:[remove])));
   listing.append(card);
  });
  panel.append(listing,manualDraft);
 }
 async function take(){
  panel.replaceChildren();
  const [assigned,ownAttempts]=await Promise.all([rows('exam_assignments',t=>t.select('exam_id,exams(id,title,question_count,duration_minutes,active,max_attempts)').eq('user_id',ctx.profile.user_id).limit(100)),rows('exam_attempts',t=>t.select('exam_id,attempt_number,submitted_at').eq('user_id',ctx.profile.user_id).limit(1000))]);
  const attemptCounts=new Map();ownAttempts.forEach(a=>attemptCounts.set(a.exam_id,(attemptCounts.get(a.exam_id)||0)+1));
  const {data:languageChoices,error:choiceError}=await sb.rpc('training_exam_language_choices');
  if(choiceError&&choiceError.code!=='PGRST202')throw choiceError;
  const groups=languageChoices||[];
  for(const x of assigned){
   const e=x.exams;if(!e?.active)continue;
   const pairs=groups.filter(g=>[g.primary_exam_id,g.alternative_exam_id].includes(e.id));
   if(pairs.some(g=>g.chosen_exam_id&&g.chosen_exam_id!==e.id))continue;
   const choice=pairs.find(g=>!g.chosen_exam_id);
   const paired=pairs[0];
   panel.append(el('div',{class:'card stack'},el('strong',{},e.title),el('p',{class:'muted small'},e.question_count+' questions · '+e.duration_minutes+' minutes'),el('p',{class:'exam-attempt-usage','aria-live':'polite'},'Attempts used: '+(attemptCounts.get(e.id)||0)+' of '+(e.max_attempts??1)+' · Remaining: '+Math.max(0,(e.max_attempts??1)-(attemptCounts.get(e.id)||0))),paired?el('p',{class:'muted small'},paired.session_title+' · '+(choice?'Choose one language only.':'Your selected examination language is locked.')):null,btn(choice?'Choose & start':'Start / Resume',async()=>{
    if(choice&&!confirm('Start "'+e.title+'"? Once you start, you cannot switch to the other language version.'))return;
    try{
     const {data,error}=await sb.rpc('exam_start',{p_exam_id:e.id});if(error)throw error;
     const answers={},area=el('div',{class:'stack'}),deadline=new Date(data.deadline).getTime();
     const startedAt=data.started_at?new Date(data.started_at):new Date();
     const startLabel=startedAt.toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
     const timer=el('p',{class:'exam-floating-clock__remaining'});
     const floatingClock=el('aside',{class:'exam-floating-clock','aria-label':'Examination time information'},
      el('span',{class:'exam-floating-clock__label'},'EXAM TIME'),
      el('span',{class:'exam-floating-clock__started'},'Started '+startLabel),timer);
     let done=false;
     floatingClock.style.cssText='position:fixed;right:14px;bottom:14px;z-index:9999;display:flex;flex-direction:column;gap:3px;width:max-content;max-width:calc(100vw - 28px);padding:9px 12px;border:1px solid var(--border-color,#d7dce5);border-radius:12px;background:var(--surface,#fff);color:var(--text,#182230);box-shadow:0 4px 18px rgba(0,0,0,.14);pointer-events:none;font-size:11px;line-height:1.3;';
     const submit=async()=>{if(done)return;done=true;clearInterval(interval);
      try{const {data:result,error:failure}=await sb.rpc('exam_submit',{p_attempt_id:data.attempt_id,p_answers:answers});if(failure)throw failure;panel.replaceChildren(el('div',{class:'card'},'Score: '+result.score+'/'+result.total+' — '+(result.passed?'PASSED':'FAILED')));}
      catch(z){done=false;err(z);}
     };
     data.questions.forEach(q=>{
      const card=el('div',{class:'card stack'},el('strong',{},q.position+'. '+q.question));
      q.choices.forEach((choice,i)=>{const radio=el('input',{type:'radio',name:'exam-'+data.attempt_id+'-'+q.position,value:i});radio.onchange=()=>{answers[q.position]=i;};card.append(el('label',{class:'exam-choice'},radio,el('span',{},String.fromCharCode(65+i)+'. '+choice)));});
      area.append(card);
     });
     const updateClock=()=>{const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));timer.textContent='Remaining '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0');if(left===0){clearInterval(interval);submit();}};
     const interval=setInterval(updateClock,1000);updateClock();
     panel.replaceChildren(floatingClock,area,btn('Submit examination',()=>{if(confirm('Submit your examination now?'))submit();}));
    }catch(z){err(z);}
   })));
  }
  if(!panel.childElementCount)panel.append(el('div',{class:'card'},'No active examinations assigned to your account.'));
  panel.append(btn('Refresh assigned exams',()=>selectTab('Take Exam')));
 }
 async function results(){
  panel.replaceChildren();
  const [attempts,profiles,examRows]=await Promise.all([
   rows('exam_attempts',t=>t.select('exam_id,user_id,attempt_number,score,total,passed,submitted_at,started_at').order('started_at',{ascending:false}).limit(5000)),
   rows('profiles',t=>t.select('user_id,full_name').limit(5000)),
   rows('exams',t=>t.select('id,title,max_attempts').order('created_at',{ascending:false}).limit(1000))
  ]);
  const names=new Map(profiles.map(p=>[p.user_id,String(p.full_name||'').trim()]));
  const titles=new Map(examRows.map(e=>[e.id,e.title]));
  const examFilter=el('select',{class:'input','aria-label':'Filter results by examination'},el('option',{value:''},'All examinations'),...examRows.map(e=>el('option',{value:e.id},e.title)));
  const exportBtn=btn('Export Excel (.xlsx)',async()=>{
   try{
    if(!window.ExcelJS){
     await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';s.onload=resolve;s.onerror=()=>reject(Error('Excel export library could not be loaded.'));document.head.append(s);});
    }
    const chosen=examFilter.value;
    const selected=attempts.filter(a=>!chosen||a.exam_id===chosen);
    if(!selected.length)throw Error('There are no examination attempts to export for this selection.');
    exportBtn.disabled=true;exportBtn.textContent='Preparing workbook…';
    const workbook=new window.ExcelJS.Workbook();
    workbook.creator='AHBA Development';workbook.subject='Training and QA examination results';workbook.title='AHBA Examination Results';
    workbook.created=new Date();
    const sheet=workbook.addWorksheet('Exam Results',{views:[{state:'frozen',ySplit:7}]});
    sheet.columns=[
     {header:'No.',key:'no',width:8},{header:'Examinee Name',key:'name',width:30},{header:'Examination',key:'exam',width:34},
     {header:'Attempt No.',key:'attempt',width:14},{header:'Score',key:'score',width:12},{header:'Total Items',key:'total',width:13},
     {header:'Percentage',key:'percentage',width:15},{header:'Result',key:'result',width:16},{header:'Started At',key:'started',width:23},{header:'Submitted At',key:'submitted',width:23}
    ];
    sheet.mergeCells('A1:J1');sheet.mergeCells('A2:J2');sheet.mergeCells('A3:J3');
    sheet.getCell('A1').value='AHBA DEVELOPMENT';
    sheet.getCell('A2').value='TRAINING & QUALITY ASSURANCE';
    sheet.getCell('A3').value=(chosen?titles.get(chosen):'ALL EXAMINATIONS')+'  |  OFFICIAL EXAMINATION RESULTS';
    sheet.getRow(1).height=27;sheet.getRow(2).height=22;sheet.getRow(3).height=24;
    sheet.getCell('A1').font={name:'Aptos Display',size:20,bold:true,color:{argb:'FFFFFFFF'}};
    sheet.getCell('A2').font={name:'Aptos',size:11,bold:true,color:{argb:'FFB8E5D0'}};
    sheet.getCell('A3').font={name:'Aptos',size:11,bold:true,color:{argb:'FFFFFFFF'}};
    for(let r=1;r<=3;r++){sheet.getRow(r).eachCell({includeEmpty:true},cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:r===2?'FF123F56':'FF075B4B'}};cell.alignment={vertical:'middle',horizontal:'left'};});}
    try{
     const response=await fetch('assets/ahba-training-qa-favicon.svg');if(!response.ok)throw Error('Logo unavailable');
     const svg=await response.text(),blob=new Blob([svg],{type:'image/svg+xml'}),url=URL.createObjectURL(blob);
     const img=new Image();img.src=url;await img.decode();
     const canvas=document.createElement('canvas');canvas.width=128;canvas.height=80;
     const context=canvas.getContext('2d');context.drawImage(img,0,0,128,80);URL.revokeObjectURL(url);
     const imageId=workbook.addImage({base64:canvas.toDataURL('image/png').split(',')[1],extension:'png'});
     sheet.addImage(imageId,{tl:{col:8.55,row:0.12},ext:{width:90,height:56}});
    }catch(logoError){console.warn('AHBA logo could not be embedded in workbook:',logoError);}
    sheet.mergeCells('A4:J4');sheet.getCell('A4').value='Generated: '+new Date().toLocaleString('en-PH',{timeZone:'Asia/Manila'})+'  •  Confidential training record';
    sheet.getCell('A4').font={italic:true,size:9,color:{argb:'FF64748B'}};
    const passed=selected.filter(a=>a.passed===true).length,failed=selected.filter(a=>a.passed===false).length,pending=selected.filter(a=>a.passed===null).length;
    sheet.mergeCells('A5:C5');sheet.mergeCells('D5:F5');sheet.mergeCells('G5:J5');
    [['A5','TOTAL ATTEMPTS: '+selected.length],['D5','PASSED: '+passed],['G5','FAILED: '+failed+'  |  IN PROGRESS: '+pending]].forEach(([cell,value])=>{const x=sheet.getCell(cell);x.value=value;x.font={bold:true,color:{argb:'FF123F56'}};x.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFE8F3EF'}};x.alignment={vertical:'middle',horizontal:'center'};});
    sheet.getRow(5).height=25;
    sheet.mergeCells('A6:J6');sheet.getCell('A6').value='RESULTS REGISTER';
    sheet.getCell('A6').font={bold:true,color:{argb:'FFFFFFFF'},size:11};
    sheet.getCell('A6').fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF087E67'}};
    const header=sheet.getRow(7);header.values=sheet.columns.map(col=>col.header);
    header.height=30;header.eachCell(cell=>{cell.font={bold:true,color:{argb:'FFFFFFFF'},size:10};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF123F56'}};cell.alignment={vertical:'middle',horizontal:'center',wrapText:true};cell.border={bottom:{style:'medium',color:{argb:'FF18A77B'}}};});
    selected.forEach((a,i)=>{
     const percent=a.total?Math.round(Number(a.score||0)/Number(a.total)*100):null;
     const row=sheet.addRow([i+1,names.get(a.user_id)||'Name unavailable',titles.get(a.exam_id)||'Examination',a.attempt_number??'',a.score??'',a.total??'',percent===null?'':percent/100,a.passed===null?'In Progress':a.passed?'PASSED':'FAILED',a.started_at?new Date(a.started_at):'',a.submitted_at?new Date(a.submitted_at):'']);
     row.height=22;row.eachCell(cell=>{cell.font={size:10,color:{argb:'FF243447'}};cell.alignment={vertical:'middle',wrapText:true};cell.border={bottom:{style:'hair',color:{argb:'FFE2E8F0'}}};});
     row.getCell(7).numFmt='0%';row.getCell(9).numFmt='dd mmm yyyy, hh:mm';row.getCell(10).numFmt='dd mmm yyyy, hh:mm';
     const resultCell=row.getCell(8);resultCell.font={bold:true,color:{argb:a.passed===true?'FF087443':a.passed===false?'FFB42318':'FF9A6700'}};
     if(i%2===1)row.eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF5F8FA'}};});
    });
    sheet.autoFilter={from:'A7',to:'J'+Math.max(7,7+selected.length)};
    sheet.pageSetup={orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0,paperSize:9};
    sheet.headerFooter.oddFooter='AHBA DEVELOPMENT  •  CONFIDENTIAL  •  Page &P of &N';
    const buffer=await workbook.xlsx.writeBuffer();
    const blob=new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url=URL.createObjectURL(blob),anchor=el('a',{href:url,download:'AHBA-Exam-Results-'+new Date().toISOString().slice(0,10)+'.xlsx'});
    document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
    info('Excel report exported with '+selected.length+' attempt records.');
   }catch(e){err(e);}finally{exportBtn.disabled=false;exportBtn.textContent='Export Excel (.xlsx)';}
  });
  const listing=el('div',{class:'stack'},el('h3',{},'Recent examination attempts'));
  const draw=()=>{
   const selected=attempts.filter(a=>!examFilter.value||a.exam_id===examFilter.value);
   listing.replaceChildren(el('h3',{},'Recent examination attempts'),el('p',{class:'muted small'},selected.length+' attempt record'+(selected.length===1?'':'s')+' · '+(examFilter.value?titles.get(examFilter.value):'All examinations')),
    ...selected.map(a=>{
     const name=names.get(a.user_id)||'Name unavailable';
     const result=a.passed===null?'In progress':a.passed?'Passed':'Failed';
     const when=a.submitted_at||a.started_at;
     return el('article',{class:'card stack'},
      el('div',{class:'row',style:'justify-content:space-between;align-items:center;flex-wrap:wrap'},
       el('strong',{},name),
       el('span',{class:'badge '+(a.passed===true?'badge--green':a.passed===false?'badge--red':'badge--amber')},result)),
      el('p',{class:'small muted'},titles.get(a.exam_id)||'Examination'),
      el('p',{},'Score: '+(a.score??'Pending')+'/'+(a.total??'—')+' · Attempt '+(a.attempt_number??'—')),
      el('p',{class:'small muted'},when?new Date(when).toLocaleString('en-PH',{timeZone:'Asia/Manila'}):'Date unavailable'));
    }));
  };
  examFilter.addEventListener('change',draw);
  const toolbar=el('div',{class:'row',style:'flex-wrap:wrap;align-items:center'},examFilter,exportBtn);
  panel.append(toolbar,listing);draw();
  if(!attempts.length)panel.append(el('p',{class:'muted'},'No examination attempts yet.'));
 }
 const tabButtons=new Map();
 const heading=el('div',{class:'exam-hub__intro'},el('div',{},el('span',{class:'exam-hub__eyebrow'},'AHBA • TRAINING & QUALITY'),el('h3',{},trainer?'Examination Workspace':'My Examinations'),el('p',{class:'muted small'},trainer?'Upload and organize assessments, assign employees, and monitor examination results.':'View and take your assigned examinations.')));
 const summary=el('div',{class:'exam-hub__metrics'});
 const sectionHead=el('div',{class:'exam-hub__section-head'});
 const sectionTitle=el('h3',{},'');
 const sectionHelp=el('p',{class:'muted small'});
 sectionHead.append(sectionTitle,sectionHelp);
 const descriptions={
  'Question Bank':['Question Bank','Organize uploaded examinations into named folders. Expand a folder to review or delete questions.'],
  'Examinations':['Manage Examinations','Manage saved drafts, assign employees by name, and activate or pause assessments.'],
  'Results':['Examination Results','Review scores and completed examination attempts.'],
  'Take Exam':['My Examinations','Open an assigned assessment and complete it within the allotted time.']
 };
 async function refreshSummary(){
  if(!trainer)return;
  try{
   const [questionsCount,examRows,attemptsCount]=await Promise.all([
    sb.from('exam_questions').select('id',{count:'exact',head:true}),
    sb.from('exams').select('id,active').limit(1000),
    sb.from('exam_attempts').select('id',{count:'exact',head:true})
   ]);
   if(questionsCount.error||examRows.error||attemptsCount.error)return;
   const metrics=[
    ['Questions',questionsCount.count??0,'Question Bank'],
    ['Drafts',examRows.data.filter(e=>!e.active).length,'Examinations'],
    ['Active exams',examRows.data.filter(e=>e.active).length,'Examinations'],
    ['Attempts',attemptsCount.count??0,'Results']
   ];
   summary.replaceChildren(...metrics.map(([label,value,target])=>{
    const card=el('button',{class:'exam-hub__metric',type:'button',onclick:()=>selectTab(target)},el('span',{class:'exam-hub__metric-label'},label),el('strong',{},String(value)),el('span',{class:'exam-hub__metric-link'},'View details →'));
    return card;
   }));
  }catch(e){/* Summary is optional; keep the workspace usable. */}
 }
 function selectTab(label){
  const fn={ 'Question Bank':questions,'Examinations':exams,'Results':results,'Take Exam':take }[label];
  if(!fn||(!trainer&&label!=='Take Exam'))return;
  for(const [name,button] of tabButtons){const active=name===label;button.classList.toggle('is-active',active);button.setAttribute('aria-selected',String(active));}
  const [title,help]=descriptions[label];sectionTitle.textContent=title;sectionHelp.textContent=help;
  status.textContent='';panel.replaceChildren(el('div',{class:'exam-hub__loading'},'Loading '+title+'…'));
  fn().then(()=>refreshSummary()).catch(e=>{panel.replaceChildren();err(e);});
 }
 function show(label,fn){selectTab(label);}
 const navItems=trainer?[
  ['Question Bank','▤','Organize files'],
  ['Examinations','▣','Drafts & assignments'],
  ['Results','▥','Scores & attempts'],
  ['Take Exam','▶','Preview employee view']
 ]:[['Take Exam','▶','My assigned exams']];
 for(const [label,icon,sub] of navItems){
  const button=el('button',{class:'exam-hub__tab',type:'button',role:'tab','aria-selected':'false',onclick:()=>selectTab(label)},el('span',{class:'exam-hub__tab-icon'},icon),el('span',{class:'exam-hub__tab-label'},el('strong',{},label),el('small',{},sub)));
  tabButtons.set(label,button);tabs.append(button);
 }
 tabs.classList.add('exam-hub__tabs');tabs.setAttribute('role','tablist');
 root.append(el('div',{class:'stack exam-workspace exam-hub'},heading,...(trainer?[summary]:[]),tabs,sectionHead,status,panel));
 selectTab(trainer?'Question Bank':'Take Exam');
}
