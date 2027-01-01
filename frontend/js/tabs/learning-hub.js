// 学习中心的分页：学习内容（所有人）、学习安排、书籍、内容复核与 AI 出题（仅管理员，服务端同样校验）。
// 面板显隐由 learning.js 的 showLearningPanel 统一处理，这里只管分页、页头按钮和角标。
const PANEL = { steer: 'learningSteerView', review: 'learningReviewView', quiz: 'learningQuizAiView', books: 'learningBooksView' };
const TAB = { steer: 'OmniQALearningSteerTab', review: 'OmniQAContentReviewTab', quiz: 'OmniQALearningQuizAiTab', books: 'OmniQALearningBooksTab' };
const KEEP = ['learningContentForm', 'quizEditor', 'quizTakePanel']; // 正在填写，点当前分页时不离开
const st = { panel: 'learningHome', last: 'learningHome', counts: {} };
const $ = (id) => document.getElementById(id);
const isAdmin = () => window.currentUser?.role === 'admin';
const viewOf = (panel) => Object.keys(PANEL).find((k) => PANEL[k] === panel) || 'home';

/** showLearningPanel 切换面板后回调。 */
function sync(panel) {
  st.panel = panel;
  const view = viewOf(panel);
  if (view === 'home') st.last = panel;
  $('learningTabs')?.classList.toggle('hidden', !isAdmin());
  document.querySelectorAll('#learningTabs [data-hub]').forEach((b) => { const on = b.dataset.hub === view; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  document.querySelectorAll('#tab-learning [data-hub-only]').forEach((b) => b.classList.toggle('hidden', b.dataset.hubOnly !== view));
}
/** view 省略时停在原来的分页，只刷新数据。 */
function show(view = viewOf(st.panel)) {
  if (!isAdmin()) view = 'home';
  const from = viewOf(st.panel);
  if (view !== 'home') {
    if (from !== view) window.showLearningPanel(PANEL[view]);
    return window[TAB[view]]?.activate();
  }
  if (from !== 'home') window.showLearningPanel(st.last); // 回到离开时的位置，没填完的内容还在
  else if (!KEEP.includes(st.panel) && st.panel !== 'learningHome') window.backToLearningHome?.();
  sync(st.panel);
}
function refresh() {
  if (viewOf(st.panel) !== 'home') return show();
  window.loadLearningCenter?.(); window.OmniQADailyArticles?.loadHome();
}
/** 侧栏角标是未读文章与待复核译文之和，悬停可看明细。 */
function count(kind, n) {
  st.counts[kind] = Number(n) || 0;
  const { unread = 0, review = 0 } = st.counts, el = $('tabLearningBadge'), sum = unread + review;
  if (!el) return;
  el.textContent = sum > 99 ? '99+' : sum || ''; el.classList.toggle('hidden', !sum);
  el.title = [unread && `${unread} 篇文章未读`, review && `${review} 篇译文待复核`].filter(Boolean).join('，');
}
$('learningTabs')?.addEventListener('click', (e) => { const b = e.target.closest('[data-hub]'); if (b) show(b.dataset.hub); });
$('learningTabs')?.addEventListener('keydown', (e) => {
  const all = [...document.querySelectorAll('#learningTabs [data-hub]')], i = all.indexOf(e.target), j = { ArrowRight: i + 1, ArrowLeft: i - 1 }[e.key];
  if (i < 0 || j === undefined) return;
  e.preventDefault(); const b = all[(j + all.length) % all.length]; b.focus(); show(b.dataset.hub);
});
window.OmniQALearningHub = { show, sync, refresh, count, isOpen: (view) => Boolean($('tab-learning') && !$('tab-learning').classList.contains('hidden') && viewOf(st.panel) === view) };
