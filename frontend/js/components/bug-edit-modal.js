// 修改禅道 Bug 弹窗（2026-12-29，weave.css R38 .ze-*，其余沿用新建弹窗 R29 的 .zb-*）
// 字段、选项、必填项都取自禅道「编辑 Bug」页面（GET /zentao/bugs/{id}/edit-form，每次打开实时读取）；
// 保存只提交改动过的字段（POST /zentao/bugs/{id}/edit），后端以禅道最新内容打底，同一字段被别人改过时返回 409。
//   window.OmniQABugEdit.open(zentaoBugId)
// 保存成功后在 document 上派发 zentao-bug-updated { bugId, status }，预览弹窗与各工作台据此刷新。
import { api } from '../api.js';
import { escapeHtml } from '../utils.js';
import { createPicker } from './zt-picker.js?v=20261130-zb-1';
import { createRichEditor } from './rich-editor.js?v=20261230-be-1';
import { confirmDialog, promptDialog } from './dialog.js?v=20261130-bv-1';

const MODAL_ID = 'zentaoBugEditModal';
const MAX_FILES = 20;
const MAX_TOTAL = 100 * 1024 * 1024;
const STATUS = { active: '激活', resolved: '已解决', closed: '已关闭' };
const COLORS = ['', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed'];
const SEGS = {
  severity: [['1', '致命'], ['2', '严重'], ['3', '一般'], ['4', '轻微']],
  pri: [['1', '紧急'], ['2', '高'], ['3', '中'], ['4', '低']],
};
// 选择器字段 → 占位文字；标签、单选 / 多选由禅道表单决定
const PICKERS = {
  product: '选择产品', branch: '选择平台 / 分支', project: '未选择项目', execution: '未选择执行（迭代）', module: '未选择模块',
  openedBuild: '选择影响版本，可多选', type: 'Bug 类型', assignedTo: '未指派', mailto: '抄送给，可多选',
  resolution: '未解决', resolvedBy: '未填写', resolvedBuild: '未填写', duplicateBug: '输入编号或标题搜索', closedBy: '未填写',
  story: '未关联需求', task: '未关联任务', case: '输入用例编号或标题搜索', plan: '未选择计划', testtask: '未关联测试单',
  os: '操作系统，可多选', browser: '浏览器，可多选', injection: '未选择', identify: '未选择',
};
const MULTI = new Set(['openedBuild', 'mailto', 'os', 'browser']);
const WIDE = new Set(['story', 'task', 'case', 'openedBuild', 'resolvedBuild', 'plan', 'execution', 'duplicateBug', 'testtask']);
const PEOPLE_ALL = 'mailto'; // 抄送名单是全部人员
const DATETIMES = ['resolvedDate', 'closedDate'];
const TEXTS = ['keywords', 'feedbackBy', 'notifyEmail'];
const RESOLVE_FIELDS = ['resolution', 'duplicateBug', 'resolvedBy', 'resolvedDate', 'resolvedBuild', 'closedBy', 'closedDate'];
const LINK_FIELDS = ['story', 'task', 'case', 'plan', 'testtask', 'os', 'browser', 'injection', 'identify', 'keywords', 'feedbackBy', 'notifyEmail'];
const SCOPE = ['product', 'project', 'execution'];
const SCOPED = ['branch', 'module', 'plan', 'openedBuild', 'resolvedBuild', 'story', 'task', 'testtask', 'assignedTo'];

const S = {
  id: 0, form: null, base: null, pickers: {}, editor: null, seq: 0, scopeSeq: 0, scope: null, scopeLoading: false, saving: false,
  files: [], removed: new Set(), renamed: new Map(), allUsers: false, color: '', assignees: [], danger: new Set(),
  lockedScroll: false, stale: false, lastFocus: null, urls: [],
};

const root = () => document.getElementById(MODAL_ID);
const $ = (sel) => root().querySelector(sel);
const wrapOf = (name) => $(`[data-field="${name}"]`);
const isOpen = () => !!root() && !root().hidden;
const same = (a, b) => (Array.isArray(a) ? a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n') : a === b);
const labelOf = (name) => (name === 'title' ? 'Bug 标题' : name === 'steps' ? '重现步骤' : name === 'color' ? '标题颜色' : S.form?.fields[name]?.label || TEXT_LABELS[name] || name);
const TEXT_LABELS = { keywords: '关键词', feedbackBy: '反馈者', notifyEmail: '通知邮箱' };
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

// ── 结构 ─────────────────────────────────────────────────────────────────────
const label = (name, tools = '') => `<div class="zb-label"><span data-label="${name}">${escapeHtml(TEXT_LABELS[name] || '')}</span><em class="zb-req" hidden>*</em>${tools}</div>`;
const pickField = (name) => `<div class="zb-field" data-field="${name}">${label(name, name === 'assignedTo' ? '<button type="button" class="zb-mini" data-act="all-users" title="切换产品成员 / 全部人员">全部人员</button>' : '')}<div class="zb-pick" data-picker="${name}"></div></div>`;
const inputField = (name, type = 'text') => `<div class="zb-field" data-field="${name}">${label(name)}<input class="zb-input" data-input="${name}" type="${type}" ${type === 'datetime-local' ? 'step="1"' : 'maxlength="255" autocomplete="off"'}></div>`;
const segField = (name) => `<div class="zb-field" data-field="${name}">${label(name)}<div class="zb-seg zb-seg--${name}" role="radiogroup">${SEGS[name].map(([v, t]) => `<button type="button" role="radio" data-seg="${name}" data-v="${v}" aria-checked="false"><b>${v}</b><span>${t}</span></button>`).join('')}</div></div>`;
const anyField = (name) => (DATETIMES.includes(name) ? inputField(name, 'datetime-local') : TEXTS.includes(name) ? inputField(name) : pickField(name));

function build() {
  if (root()) return;
  const modal = document.createElement('div');
  modal.id = MODAL_ID;
  modal.className = 'zb-modal ze-modal';
  modal.hidden = true;
  modal.innerHTML = `
  <div class="zb-panel" role="dialog" aria-modal="true" aria-labelledby="zeHeading" tabindex="-1">
    <header class="zb-head">
      <span class="zb-head-ic" aria-hidden="true"><svg class="ui-ic"><use href="#i-edit"/></svg></span>
      <div class="zb-head-text"><h3 id="zeHeading">修改 Bug</h3><p class="zb-crumb" data-role="crumb"></p></div>
      <button type="button" class="zb-icon-btn" data-act="reload" title="重新读取禅道内容（保留已做的修改）" aria-label="重新读取禅道内容"><svg class="ui-ic"><use href="#i-refresh"/></svg></button>
      <button type="button" class="zb-x" data-act="close" aria-label="关闭" title="关闭（Esc）">×</button>
    </header>
    <div class="zb-banner" data-role="banner" role="alert" hidden></div>
    <div class="ze-state" data-role="state"></div>
    <div class="zb-body" data-role="body" hidden>
      <section class="zb-main">
        <div class="zb-field zb-field--title" data-field="title">
          <div class="zb-label"><label for="zeTitle">Bug 标题</label><em class="zb-req">*</em><small data-role="titleCount"></small></div>
          <div class="zb-title-row">
            <span class="zb-color" data-field="color">
              <button type="button" class="zb-color-btn" data-act="color" title="标题颜色" aria-label="标题颜色"><i></i></button>
              <span class="zb-color-pop" hidden>${COLORS.map((c) => `<button type="button" data-color="${c}" title="${c || '默认'}" style="${c ? `--c:${c}` : ''}">${c ? '' : '∅'}</button>`).join('')}</span>
            </span>
            <input id="zeTitle" maxlength="255" autocomplete="off">
          </div>
        </div>
        <div class="zb-field zb-field--steps" data-field="steps">
          <div class="zb-label"><span>重现步骤</span><em class="zb-req" hidden>*</em></div>
          <div class="zb-editor" data-role="editor"></div>
          <p class="ze-note" data-role="videoNote" hidden>正文里的视频会原样保留，可在 Bug 预览里播放。</p>
          <p class="ze-note" data-role="imgNote" hidden>有图片暂时读取不到，保存时会原样保留。</p>
        </div>
        <div class="zb-field" data-field="files">
          <div class="zb-label"><span>附件</span><small>合计不超过 100 MB</small><span class="zb-label-tools">${window.OmniQAShareCode?.pickButton('#zeFileInput') || ''}</span></div>
          <ul class="zb-files ze-files" data-role="oldFiles"></ul>
          <div class="zb-drop" data-role="drop" tabindex="0" role="button" aria-label="添加附件">
            <svg class="ui-ic" aria-hidden="true"><use href="#i-upload"/></svg><span>拖拽文件到这里，或 <u>点击选择</u></span>
            <input type="file" multiple hidden id="zeFileInput">
          </div>
          <ul class="zb-files" data-role="newFiles"></ul>
        </div>
        <div class="zb-field" data-field="comment">
          <div class="zb-label"><label for="zeComment">备注</label><small>随本次修改写入历史记录，可不填</small></div>
          <textarea id="zeComment" class="ze-comment" rows="3" maxlength="20000" placeholder="说明为什么修改，方便其他人了解"></textarea>
        </div>
      </section>
      <aside class="zb-side">
        <div class="zb-group"><h4>归属</h4>${['product', 'branch', 'project', 'execution', 'module', 'openedBuild'].map(pickField).join('')}</div>
        <div class="zb-group"><h4>分类与优先级</h4>${pickField('type')}${segField('severity')}${segField('pri')}</div>
        <div class="zb-group"><h4>指派与时间</h4>
          ${pickField('assignedTo')}<p class="ze-note" data-role="assignNote" hidden>已关闭的 Bug 不能改指派人，请先重新激活。</p>
          <div class="zb-field" data-field="deadline">${label('deadline')}<input class="zb-date" data-input="deadline" type="date"></div>
          ${pickField('mailto')}
        </div>
        <details class="zb-group zb-more" data-role="resolve"><summary><h4>解决与关闭</h4><span class="zb-more-count" data-role="resolveCount"></span></summary>
          <p class="ze-note">改动这里可能让 Bug 变为已解决、已关闭或重新激活，以禅道保存结果为准。</p>
          ${RESOLVE_FIELDS.map(anyField).join('')}</details>
        <details class="zb-group zb-more" data-role="links"><summary><h4>关联与环境</h4><span class="zb-more-count" data-role="linksCount"></span></summary>
          ${LINK_FIELDS.map(anyField).join('')}</details>
      </aside>
    </div>
    <footer class="zb-foot">
      <div class="zb-err" data-role="error" role="alert" hidden></div>
      <span class="zb-foot-hint" data-role="hint" aria-live="polite"></span>
      <button type="button" class="secondary" data-act="close">取消</button>
      <button type="button" class="zb-submit" data-act="save" title="Ctrl + Enter" disabled>保存到禅道</button>
    </footer>
  </div>`;
  document.body.appendChild(modal);
  modal.querySelectorAll('[data-picker]').forEach((host) => {
    const name = host.dataset.picker;
    S.pickers[name] = createPicker(host, {
      multiple: MULTI.has(name), placeholder: PICKERS[name], clearable: !['product', 'type'].includes(name),
      popWidth: WIDE.has(name) ? 380 : 260, remote: { case: searchCases, duplicateBug: searchBugs }[name],
      onChange: () => onPick(name),
    });
  });
  S.editor = createRichEditor($('[data-role="editor"]'), {
    keepFormat: true, placeholder: '可直接 Ctrl+V 粘贴截图，或把图片拖进来', uploadImage, onFiles: addFiles, onChange: () => { clearInvalid('steps'); touch(); },
  });
  wire(modal);
}

function wire(modal) {
  let downOnMask = false;
  modal.addEventListener('mousedown', (e) => { downOnMask = e.target === modal; });
  modal.addEventListener('click', (e) => { if (e.target === modal && downOnMask) requestClose(); else onClick(e); });
  modal.addEventListener('input', (e) => {
    const name = e.target.id === 'zeTitle' ? 'title' : e.target.dataset?.input;
    if (name) clearInvalid(name);
    if (name === 'title') updateTitleCount();
    if (name || e.target.id === 'zeComment') touch();
  });
  const drop = $('[data-role="drop"]');
  const input = $('#zeFileInput');
  drop.addEventListener('click', (e) => { if (e.target !== input) input.click(); });
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('is-over'); addFiles([...(e.dataTransfer?.files || [])]); });
  // 捕获阶段处理：弹窗常叠在 Bug 预览之上，Esc 只关最上面这一层。选择器、对话框、分享码、图片查看器自己处理 Esc
  window.addEventListener('keydown', (e) => {
    if (!isOpen() || document.querySelector('.ztp-pop, #taskOpDialog:not(.hidden), #shareCodeDialog, #entityImageViewer:not([hidden])')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (S.editor.isFullscreen()) S.editor.setFullscreen(false);
      else requestClose();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      save();
    }
  }, true);
}

// ── 打开 / 关闭 ───────────────────────────────────────────────────────────────
export function openBugEditModal(zentaoBugId) {
  const id = Number(String(zentaoBugId ?? '').replace(/\D/g, ''));
  if (!id) return;
  if (isOpen()) return;
  build();
  S.id = id;
  S.lastFocus = document.activeElement;
  root().hidden = false;
  const html = document.documentElement;
  S.lockedScroll = !html.classList.contains('zb-scroll-lock'); // 新建弹窗已锁过时由它负责解锁
  if (S.lockedScroll) {
    html.style.setProperty('--zb-scrollbar-gap', `${Math.max(0, window.innerWidth - html.clientWidth)}px`);
    html.classList.add('zb-scroll-lock');
  }
  $('.zb-panel').focus({ preventScroll: true });
  load();
}

function closeNow() {
  if (!isOpen()) return;
  S.seq += 1;
  S.scopeSeq += 1;
  Object.values(S.pickers).forEach((p) => p.close());
  if (S.editor.isFullscreen()) S.editor.setFullscreen(false);
  root().hidden = true;
  S.form = null;
  S.editor.setHTML('');
  S.urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  if (S.lockedScroll) {
    document.documentElement.classList.remove('zb-scroll-lock');
    document.documentElement.style.removeProperty('--zb-scrollbar-gap');
  }
  if (S.lastFocus?.isConnected) S.lastFocus.focus({ preventScroll: true });
}

async function requestClose() {
  if (S.saving) { window.showMessage?.('正在保存到禅道，请稍候', 'info'); return; }
  if (S.form && dirtyLabels().length) {
    const ok = await confirmDialog({ title: '放弃修改？', sub: `禅道 Bug #${S.id}`, message: `以下内容还没有保存：${dirtyLabels().join('、')}`, okText: '放弃修改', danger: true });
    if (!ok) return;
  }
  closeNow();
}

// ── 读取 ─────────────────────────────────────────────────────────────────────
async function load({ keep = false } = {}) {
  const seq = ++S.seq;
  const id = S.id;
  const keeping = keep && !!S.form;
  if (!keeping) {
    S.form = null;
    S.files = [];
    S.removed.clear();
    S.renamed.clear();
    $('#zeComment').value = '';
    $('[data-role="body"]').hidden = true;
    $('[data-role="crumb"]').innerHTML = `<span>禅道 Bug #${id}</span>`;
    setState('<span class="bv-spin" aria-hidden="true"></span>正在读取禅道编辑页…');
  }
  hideBanner();
  setError('');
  S.stale = true; // 读到最新内容前不允许保存
  touch();
  let form;
  try {
    form = await (await api(`/zentao/bugs/${id}/edit-form`)).json();
  } catch (err) {
    if (seq !== S.seq) return;
    if (keeping) banner(`读取禅道最新内容失败：${err.message || err}`, [['reload', '重试']]);
    else setState(`<span class="ze-state-err">${escapeHtml(err.message || '读取失败')}</span><button type="button" class="secondary" data-act="reload">重试</button>`);
    return;
  }
  if (seq !== S.seq) return;
  const mine = keeping ? changes() : null; // 读取期间继续做的修改也要保留
  render(form);
  if (mine) {
    const alive = new Set(form.files.map((f) => f.id));
    [...S.removed].forEach((i) => alive.has(i) || S.removed.delete(i));
    [...S.renamed.keys()].forEach((i) => alive.has(i) || S.renamed.delete(i));
    renderFiles();
    if (SCOPE.some((n) => n in mine)) {
      SCOPE.forEach((n) => { if (n in mine) setWithItem(n, mine[n], S.pickers[n]); });
      await loadScope({ exact: true });
      if (seq !== S.seq) return;
    }
    Object.entries(mine).forEach(([n, v]) => setField(n, v));
  }
  S.stale = false;
  touch();
}

function render(form) {
  S.form = form;
  S.danger = new Set(String(form.danger_types || '').split(',').filter(Boolean));
  S.scope = Object.fromEntries(SCOPE.map((n) => [n, form.values[n] || '']));
  S.allUsers = false;
  $('[data-act="all-users"]').classList.remove('is-on');
  const required = new Set(form.required);
  for (const name of [...Object.keys(PICKERS), ...Object.keys(SEGS), ...DATETIMES, ...TEXTS, 'deadline', 'title', 'steps', 'color']) {
    const wrap = wrapOf(name);
    wrap.hidden = !(name in form.values);
    wrap.classList.remove('is-invalid');
    const text = wrap.querySelector(`[data-label="${name}"]`);
    if (text) text.textContent = labelOf(name);
    (wrap.querySelector('input[data-input], [role="radiogroup"], .ztp-box'))?.setAttribute('aria-label', labelOf(name));
    const req = wrap.querySelector('.zb-req');
    if (req) req.hidden = !required.has(name);
    if (name in PICKERS && !wrap.hidden) {
      S.pickers[name].setItems(withCurrent(form.fields[name]?.items, form.values[name], name));
      S.pickers[name].setDisabled(!!form.fields[name]?.disabled);
    }
    if (!wrap.hidden) setField(name, form.values[name]);
  }
  toggleDuplicate();
  S.assignees = S.pickers.assignedTo.getItems();
  $('[data-act="all-users"]').hidden = !!form.fields.assignedTo?.disabled;
  $('[data-role="assignNote"]').hidden = !(form.fields.assignedTo?.disabled);
  $('[data-role="resolve"]').open = form.status !== 'active';
  $('[data-role="links"]').open = false;
  const who = [form.last_edited_by, form.last_edited_date.slice(0, 16)].filter(Boolean).join(' ');
  $('[data-role="crumb"]').innerHTML = `<span>禅道 Bug #${S.id}</span><em class="zb-st zb-st--${escapeHtml(form.status)}">${escapeHtml(STATUS[form.status] || form.status)}</em>${who ? `<span>最后修改：${escapeHtml(who)}</span>` : ''}`;
  renderFiles();
  setState('');
  $('[data-role="body"]').hidden = false;
  S.base = collect(); // 以界面回填后的结果为基准，浏览器对内容的规整不算改动
}

// 当前值可能已不在禅道给的选项里（停用的账号、旧版本），补上才能原样显示和保存
function withCurrent(items = [], value, name) {
  const known = new Set(items.map((i) => String(i.value)));
  const people = S.form.fields[PEOPLE_ALL]?.items || [];
  const extra = (Array.isArray(value) ? value : [value]).filter((v) => v && !known.has(String(v))).map((v) => {
    const user = ['assignedTo', 'resolvedBy', 'closedBy', 'mailto'].includes(name) && people.find((p) => p.value === v);
    return { value: v, text: user ? user.text : v === 'closed' ? 'Closed' : String(v) };
  });
  return [...extra, ...items];
}
function setWithItem(name, value, picker) {
  picker.setItems(withCurrent(picker.getItems(), value, name));
  picker.setValue(value);
}

// 步骤里的图片 / 视频是禅道地址，浏览器未必登录了禅道：换成平台代理取回的内容，保存时还原
function loadSteps(html) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  doc.querySelectorAll('img[src], video[src], source[src]').forEach((el) => {
    const src = el.getAttribute('src');
    const id = src.match(/\/file-read-(\d+)|\/zentao\/files\/(\d+)/);
    if (!id) return;
    el.setAttribute('data-submit-src', src);
    if (el.tagName !== 'IMG') { el.removeAttribute('src'); return; }
    el.setAttribute('data-file-id', id[1] || id[2]);
    el.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
  });
  S.editor.setHTML(doc.body.innerHTML);
  $('[data-role="videoNote"]').hidden = !doc.querySelector('video');
  $('[data-role="imgNote"]').hidden = true;
  S.editor.area.querySelectorAll('img[data-file-id]').forEach(async (img) => {
    try {
      const url = URL.createObjectURL(await (await api(`/zentao/files/${Number(img.dataset.fileId)}`)).blob());
      S.urls.push(url);
      img.src = url;
    } catch { // 只加样式类（取值时会去掉），不能写进正文属性，否则会被当成用户的修改
      if (!img.isConnected) return;
      img.classList.add('ze-img-fail');
      $('[data-role="imgNote"]').hidden = false;
    }
  });
}

// ── 取值 ─────────────────────────────────────────────────────────────────────
function setField(name, value) {
  if (!(name in S.form.values)) return;
  if (name in PICKERS) setWithItem(name, value, S.pickers[name]);
  else if (name in SEGS) root().querySelectorAll(`[data-seg="${name}"]`).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === value)));
  else if (name === 'title') { $('#zeTitle').value = value; updateTitleCount(); }
  else if (name === 'steps') loadSteps(value);
  else if (name === 'color') setColor(value);
  else $(`[data-input="${name}"]`).value = DATETIMES.includes(name) ? value.replace(' ', 'T') : value;
  if (name === 'resolution') toggleDuplicate();
}

function collect() {
  const out = {};
  for (const name of Object.keys(S.form.values)) {
    if (name in PICKERS) out[name] = S.pickers[name].getValue();
    else if (name in SEGS) out[name] = $(`[data-seg="${name}"][aria-checked="true"]`)?.dataset.v || '';
    else if (name === 'title') out[name] = $('#zeTitle').value.trim();
    else if (name === 'steps') out[name] = S.editor.getHTML();
    else if (name === 'color') out[name] = S.color;
    else if (DATETIMES.includes(name)) out[name] = $(`[data-input="${name}"]`).value.replace('T', ' ').replace(/^(\S+ \d\d:\d\d)$/, '$1:00');
    else if ($(`[data-input="${name}"]`)) out[name] = $(`[data-input="${name}"]`).value.trim();
  }
  return out;
}

function changes() {
  const now = collect();
  return Object.fromEntries(Object.entries(now).filter(([n, v]) => !same(v, S.base[n])));
}
function dirtyLabels() {
  if (!S.form) return [];
  const out = Object.keys(changes()).map(labelOf);
  if (S.files.length || S.removed.size || S.renamed.size) out.push('附件');
  if ($('#zeComment').value.trim()) out.push('备注');
  return out;
}

let touchTimer = 0;
function touch() {
  clearTimeout(touchTimer);
  touchTimer = setTimeout(refreshFoot, 60);
}
function refreshFoot() {
  if (!isOpen()) return;
  const btn = $('[data-act="save"]');
  btn.classList.toggle('is-busy', S.saving);
  btn.textContent = S.saving ? '正在保存…' : '保存到禅道';
  if (!S.form) { btn.disabled = true; $('[data-role="hint"]').textContent = ''; return; }
  const dirty = dirtyLabels();
  btn.disabled = S.saving || S.stale || S.scopeLoading || !dirty.length;
  $('[data-role="hint"]').textContent = S.scopeLoading ? '正在读取该归属下的选项…' : dirty.length ? `已修改：${dirty.join('、')}` : '还没有修改';
  const filled = (names) => names.filter((n) => { const v = collectOne(n); return Array.isArray(v) ? v.length : v; }).length;
  $('[data-role="resolveCount"]').textContent = filled(RESOLVE_FIELDS) ? `已填 ${filled(RESOLVE_FIELDS)} 项` : '未填写';
  $('[data-role="linksCount"]').textContent = filled(LINK_FIELDS) ? `已填 ${filled(LINK_FIELDS)} 项` : '需求、用例、环境等';
}
const collectOne = (name) => (!(name in S.form.values) ? '' : name in PICKERS ? S.pickers[name].getValue() : $(`[data-input="${name}"]`).value);

// ── 归属联动 ──────────────────────────────────────────────────────────────────
function onPick(name) {
  clearInvalid(name);
  if (name === 'resolution') toggleDuplicate();
  if (SCOPE.includes(name)) loadScope();
  touch();
}

// 换产品 / 项目 / 执行后，按新归属重新取模块、版本、需求等选项；同产品内仍有效的取值保留
async function loadScope({ exact = false } = {}) {
  const seq = ++S.scopeSeq;
  const before = S.scope;
  const orig = S.form.values;
  const next = Object.fromEntries(SCOPE.map((n) => [n, S.pickers[n].getValue()]));
  if (exact) { /* 恢复用户已选好的归属，不清下级 */ } else if (next.product !== before.product) {
    const home = next.product === orig.product; // 换回原产品：连同原来的项目、执行一起恢复
    next.project = home ? orig.project || '' : '';
    next.execution = home ? orig.execution || '' : '';
  } else if (next.project !== before.project) next.execution = next.product === orig.product && next.project === orig.project ? orig.execution || '' : '';
  const back = SCOPE.every((n) => next[n] === (orig[n] || ''));
  const sameProduct = next.product === orig.product;
  let fields = S.form.fields;
  const names = [...SCOPE, ...SCOPED].filter((n) => n in orig);
  if (!back) {
    S.scopeLoading = true;
    names.forEach((n) => S.pickers[n].setLoading(true));
    refreshFoot();
    let failed = '';
    try {
      const qs = new URLSearchParams({ product_id: next.product });
      if (next.project) qs.set('project_id', next.project);
      if (next.execution) qs.set('execution_id', next.execution);
      const meta = await (await api(`/zentao/bugs/create-meta?${qs}`)).json();
      fields = meta.form?.fields;
      if (!fields) failed = meta.create_access?.message || '禅道没有返回该归属的选项';
    } catch (err) { failed = err.message || '网络异常'; }
    if (seq !== S.scopeSeq || !S.form) return;
    S.scopeLoading = false;
    names.forEach((n) => S.pickers[n].setLoading(false));
    if (failed) {
      SCOPE.forEach((n) => n in orig && setWithItem(n, before[n], S.pickers[n]));
      window.showMessage?.(`无法切换归属：${failed}`, 'error');
      touch();
      return;
    }
  }
  const productMoved = next.product !== before.product;
  S.scope = next;
  for (const name of names) {
    const picker = S.pickers[name];
    const keep = SCOPE.includes(name) ? next[name] : picker.getValue();
    const labels = new Map(picker.getItems().map((i) => [i.value, i]));
    let items = fields[name]?.items || [];
    if (name === 'resolvedBuild' && !back) items = sameProduct ? S.form.fields[name].items : fields.openedBuild?.items || [];
    if (name === 'testtask' && !back) items = sameProduct ? S.form.fields[name].items : [];
    // 任务只属于某个执行；其余取值在同一产品内仍然有效
    if (SCOPE.includes(name) || (!productMoved && !(name === 'task' && !back))) {
      const have = new Set(items.map((i) => String(i.value)));
      const wanted = [].concat(keep).filter((v) => v && !have.has(v));
      items = [...wanted.map((v) => labels.get(v) || { value: v, text: v }), ...items];
    }
    if (back) items = withCurrent(items, orig[name], name);
    picker.setItems(items);
    picker.setValue(keep);
    if (back && !picker.getValue().length) picker.setValue(orig[name]);
  }
  S.assignees = S.pickers.assignedTo.getItems();
  S.allUsers = false;
  $('[data-act="all-users"]').classList.remove('is-on');
  if (productMoved && 'case' in orig) { // 用例属于产品
    S.pickers.case.setItems(back ? withCurrent(S.form.fields.case?.items, orig.case, 'case') : []);
    S.pickers.case.setValue(back ? orig.case : '');
  }
  touch();
}

function toggleDuplicate() {
  if ('duplicateBug' in S.form.values) wrapOf('duplicateBug').hidden = S.pickers.resolution.getValue() !== 'duplicate';
}

// ── 交互 ─────────────────────────────────────────────────────────────────────
function onClick(e) {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act !== 'color' && !e.target.closest('.zb-color-pop')) $('.zb-color-pop').hidden = true;
  if (act === 'close') { requestClose(); return; }
  if (act === 'save') { save(); return; }
  if (act === 'reload') { if (!S.saving) load({ keep: true }); return; }
  if (act === 'discard') { load(); return; }
  if (act === 'color') { const pop = $('.zb-color-pop'); pop.hidden = !pop.hidden; return; }
  if (act === 'all-users') {
    S.allUsers = !S.allUsers;
    e.target.closest('[data-act]').classList.toggle('is-on', S.allUsers);
    const picker = S.pickers.assignedTo;
    const value = picker.getValue();
    picker.setItems(withCurrent(S.allUsers ? S.form.fields[PEOPLE_ALL]?.items : S.assignees, value, 'assignedTo'));
    picker.setValue(value);
    picker.open();
    return;
  }
  const color = e.target.closest('[data-color]');
  if (color) { setColor(color.dataset.color); $('.zb-color-pop').hidden = true; touch(); return; }
  const seg = e.target.closest('[data-seg]');
  if (seg) { setField(seg.dataset.seg, seg.dataset.v); touch(); return; }
  const file = e.target.closest('[data-file-act]');
  if (file) onFileAction(file.dataset.fileAct, Number(file.dataset.id));
}

function setColor(c) {
  S.color = c || '';
  $('.zb-color-btn').classList.toggle('has-color', !!S.color);
  $('.zb-color-btn i').style.background = S.color;
  if (S.color) $('#zeTitle').style.setProperty('color', S.color, 'important'); else $('#zeTitle').style.removeProperty('color');
}
function updateTitleCount() { $('[data-role="titleCount"]').textContent = `${$('#zeTitle').value.length}/255`; }
function setState(html) { const el = $('[data-role="state"]'); el.innerHTML = html; el.hidden = !html; }
function setError(text) { const el = $('[data-role="error"]'); el.textContent = text; el.hidden = !text; }
function hideBanner() { const el = $('[data-role="banner"]'); el.hidden = true; el.innerHTML = ''; }
function banner(text, buttons = []) {
  const el = $('[data-role="banner"]');
  el.className = 'zb-banner zb-banner--error';
  el.innerHTML = `<svg class="ui-ic" aria-hidden="true"><use href="#i-alert"/></svg><span>${escapeHtml(text)}</span>${buttons.map(([act, t], i) => `<button type="button" class="zb-mini${i ? '' : ' is-primary'}" data-act="${act}">${t}</button>`).join('')}`;
  el.hidden = false;
}
function clearInvalid(name) {
  wrapOf(name)?.classList.remove('is-invalid');
  if (!root().querySelector('.is-invalid')) setError('');
}

// ── 附件 ─────────────────────────────────────────────────────────────────────
function addFiles(list) {
  const bad = [];
  let total = S.files.reduce((sum, f) => sum + f.size, 0);
  for (const f of list) {
    const ext = f.name.includes('.') ? f.name.split('.').pop().toLowerCase() : '';
    if (S.danger.has(ext)) bad.push(`${f.name}（禅道不允许该类型）`);
    else if (!f.size) bad.push(`${f.name}（空文件）`);
    else if (S.files.some((x) => x.name === f.name && x.size === f.size)) continue;
    else if (S.files.length >= MAX_FILES) bad.push(`${f.name}（一次最多 ${MAX_FILES} 个）`);
    else if (total + f.size > MAX_TOTAL) bad.push(`${f.name}（合计超过 100 MB）`);
    else { S.files.push(f); total += f.size; }
  }
  renderFiles();
  touch();
  if (bad.length) window.showMessage?.(`以下文件未添加：${bad.join('；')}`, 'error');
}

function renderFiles() {
  const old = S.form.files;
  $('[data-role="oldFiles"]').hidden = !old.length;
  $('[data-role="oldFiles"]').innerHTML = old.map((f) => {
    const gone = S.removed.has(f.id);
    const name = S.renamed.get(f.id) || f.title;
    const btn = (act, text) => `<button type="button" data-file-act="${act}" data-id="${f.id}" aria-label="${text} ${escapeHtml(name)}">${text}</button>`;
    return `<li class="${gone ? 'is-removed' : S.renamed.has(f.id) ? 'is-renamed' : ''}"><span class="zb-file-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span><small>${gone ? '保存后删除' : fmtSize(f.size)}</small>${gone ? btn('undo', '撤销') : btn('rename', '改名') + btn('delete', '删除')}</li>`;
  }).join('');
  $('[data-role="newFiles"]').hidden = !S.files.length;
  $('[data-role="newFiles"]').innerHTML = S.files.map((f, i) => `<li class="is-new"><span class="zb-file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span><small>${fmtSize(f.size)}</small><button type="button" data-file-act="drop" data-id="${i}" aria-label="移除 ${escapeHtml(f.name)}" title="移除">×</button></li>`).join('');
}

async function onFileAction(act, id) {
  if (act === 'drop') S.files.splice(id, 1);
  else if (act === 'delete') S.removed.add(id);
  else if (act === 'undo') S.removed.delete(id);
  else {
    const file = S.form.files.find((f) => f.id === id);
    const name = await promptDialog({ title: '附件改名', sub: '保存修改后生效', label: '附件名称', value: S.renamed.get(id) || file.title, maxlength: 200, required: true, okText: '确定' });
    if (name === null || !S.form) return;
    if (name.trim() && name.trim() !== file.title) S.renamed.set(id, name.trim()); else S.renamed.delete(id);
  }
  renderFiles();
  touch();
}

async function uploadImage(file) {
  const form = new FormData();
  form.append('file', file, file.name || `paste-${Date.now()}.png`);
  const info = await (await api('/zentao/bugs/upload-inline-image', { method: 'POST', body: form })).json();
  return { submitSrc: info.zentao_url || info.proxy_url || '', fileId: info.file_id || 0 };
}
async function search(path, q, extra = '') {
  const product = S.pickers.product.getValue();
  if (!product) return [];
  return (await (await api(`/zentao/bugs/${path}?product_id=${encodeURIComponent(product)}&q=${encodeURIComponent(q || '')}${extra}`)).json()).items || [];
}
const searchCases = (q) => search('create-cases', q);
const searchBugs = (q) => search('search-options', q, `&exclude=${S.id}`);

// ── 保存 ─────────────────────────────────────────────────────────────────────
async function save() {
  clearTimeout(touchTimer);
  refreshFoot();
  if ($('[data-act="save"]').disabled) return;
  if (S.editor.pendingUploads()) { setError('图片还在上传，请稍候再保存'); return; }
  const now = collect();
  const missing = S.form.required.filter((n) => n in now && (n === 'steps' ? S.editor.isEmpty() : !now[n].length));
  if (now.resolution === 'duplicate' && !now.duplicateBug) missing.push('duplicateBug');
  const wrong = ['deadline', ...DATETIMES].filter((n) => n in now && $(`[data-input="${n}"]`).validity.badInput);
  if (missing.length || wrong.length) {
    [...missing, ...wrong].forEach((n) => { const w = wrapOf(n); w.classList.add('is-invalid'); if (w.closest('details')) w.closest('details').open = true; });
    wrapOf([...missing, ...wrong][0]).scrollIntoView({ block: 'nearest' });
    setError([missing.length && `请填写：${missing.map(labelOf).join('、')}`, wrong.length && `日期不完整：${wrong.map(labelOf).join('、')}`].filter(Boolean).join('；'));
    return;
  }
  const seq = S.seq;
  const id = S.id;
  const body = new FormData();
  body.append('payload', JSON.stringify({
    changes: changes(), tokens: S.form.tokens, comment: $('#zeComment').value.trim(),
    delete_files: [...S.removed], rename_files: Object.fromEntries([...S.renamed].filter(([i]) => !S.removed.has(i))),
  }));
  S.files.forEach((f) => body.append('files', f, f.name));
  S.saving = true;
  root().classList.add('is-saving');
  hideBanner();
  setError('');
  refreshFoot();
  try {
    const result = await (await api(`/zentao/bugs/${id}/edit`, { method: 'POST', body })).json();
    S.saving = false;
    window.showMessage?.(result.message, result.warning ? 'warning' : 'success');
    if (seq === S.seq) closeNow();
    document.dispatchEvent(new CustomEvent('zentao-bug-updated', { detail: { bugId: id, status: result.status } }));
  } catch (err) {
    S.saving = false;
    if (err.status === 409) {
      S.stale = true;
      banner(err.message, [['reload', '更新到最新并保留我的修改'], ['discard', '放弃我的修改']]);
    } else if (err.operationOutcome === 'unknown' || !err.status) { // 可能已经保存：先核对，避免备注和附件重复提交
      S.stale = true;
      banner(err.status ? err.message : '连接中断，不确定禅道是否已保存，请先核对再决定是否重新提交', [['reload', '读取禅道最新内容核对']]);
      document.dispatchEvent(new CustomEvent('zentao-bug-updated', { detail: { bugId: id, status: '' } }));
    } else setError(err.message || '保存失败，请稍后重试');
  } finally {
    root().classList.remove('is-saving');
    refreshFoot();
  }
}

window.OmniQABugEdit = { open: openBugEditModal };
