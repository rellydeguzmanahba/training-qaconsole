import { ensureCss } from '../utils/styles.js';
import { el } from '../utils/dom.js';
import { renderExamGenerator } from './training-exam-generator.js?v=20261231floatingclock1';
export function render(root, ctx) {
 ensureCss('css/exam-workspace.css?v=20261031exam11');
 root.append(el('header',{class:'page-head'},el('div',{},el('h2',{},['admin','trainer'].includes(ctx.role)?'Examination Management':'My Examinations'),el('p',{class:'muted small'},['admin','trainer'].includes(ctx.role)?'Question bank, secure randomized assessments, assignments and grading.':'Open your assigned examinations.'))));
 renderExamGenerator(root,ctx);
}
