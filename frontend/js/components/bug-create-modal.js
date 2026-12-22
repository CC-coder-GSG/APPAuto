// 新建禅道 Bug 弹窗 v2（2026-11-30，适配禅道 IPD 5.6 + v2 接口）
// 字段 / 必填 / 选项以禅道建单页为准（后端 GET /zentao/bugs/create-meta 解析表单返回 form schema）；
// 提交走 v2 POST /bugs（后端 POST /zentao/bugs），附件在建单成功后走 v2 POST /files（POST /zentao/bugs/{id}/files）。
// 体验：富文本重现步骤（粘贴截图 / 拖图 / 粘贴网页清洗）、草稿自动保存、提单查重、按产品记住常用字段、
// 提交后继续新建、Ctrl+Enter 提交。样式 weave.css R29 .zb-*；结构由本模块生成到 #s5CreateZentaoBugModal。
import { api } from '../api.js';
import { escapeHtml } from '../utils.js';
import { createPicker } from './zt-picker.js?v=20261130-zb-1';
import { createRichEditor } from './rich-editor.js?v=20261130-bv-1';

const MODAL_ID = 's5CreateZentaoBugModal';
const DRAFT_KEY = 'omniqa.bugCreate.draft.v1';
const PREFS_KEY = 'omniqa.bugCreate.prefs.v1';
const UI_KEY = 'omniqa.bugCreate.ui.v1';
const REMEMBER = ['module', 'assignedTo', 'type', 'severity', 'pri', 'os', 'browser', 'mailto', 'identify', 'injection'];
const SEVERITY = [['1', '致命'], ['2', '严重'], ['3', '一般'], ['4', '轻微']];
const PRI = [['1', '紧急'], ['2', '高'], ['3', '中'], ['4', '低']];
const TITLE_COLORS = ['', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed'];
const BLANK2 = '<p><br></p><p><br></p>';
const DEFAULT_STEPS = `<p>[步骤]</p>${BLANK2}<p>[结果]</p>${BLANK2}<p>[期望]</p>${BLANK2}`;
// 禅道默认模板（[步骤]/[结果]/[期望]）统一换成带空行的版本；管理员自定义模板只把空段落补成可见空行
function stepsTemplate() {
  const t = S.form?.steps_template || '';
  if (!t || (t.includes('[步骤]') && t.includes('[结果]') && t.includes('[期望]'))) return DEFAULT_STEPS;
  return t.replace(/<p>\s*<\/p>/g, '<p><br></p>');
}
// 编辑器里只有模板骨架（没写任何内容）
function stepsUntouched() {
  if (!S.editor) return true;
  if (S.editor.area.querySelector('img')) return false;
  return !(S.editor.area.textContent || '').replace(/\s|\[步骤]|\[结果]|\[期望]/g, '');
}
// 打开弹窗时锁住背后页面滚动（滚轮 / 触控板不再带动工作台）
function lockPageScroll(on) {
  const root = document.documentElement;
  if (on) {
    if (root.classList.contains('zb-scroll-lock')) return;
    const gap = window.innerWidth - root.clientWidth;
    root.style.setProperty('--zb-scrollbar-gap', `${Math.max(0, gap)}px`);
    root.classList.add('zb-scroll-lock');
  } else {
    root.classList.remove('zb-scroll-lock');
    root.style.removeProperty('--zb-scrollbar-gap');
  }
}
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 侧栏字段：[name, 分组, 占位]
const SIDE_FIELDS = [
  ['product', 'scope', '选择产品'],
  ['project', 'scope', '选择项目'],
  ['execution', 'scope', '选择执行（迭代）'],
  ['module', 'scope', '选择模块'],
  ['openedBuild', 'scope', '选择影响版本，可多选'],
  ['type', 'class', 'Bug 类型'],
  ['assignedTo', 'people', '指派给'],
  ['mailto', 'people', '抄送给，可多选'],
  ['story', 'more', '相关需求'],
  ['task', 'more', '相关任务'],
  ['case', 'more', '输入用例编号或标题搜索'],
  ['plan', 'more', '所属计划'],
  ['os', 'more', '操作系统，可多选'],
  ['browser', 'more', '浏览器，可多选'],
  ['injection', 'more', '注入环节'],
  ['identify', 'more', '发现环节'],
];
const MULTI = new Set(['openedBuild', 'mailto', 'os', 'browser']);
const LABELS = {
  product: '所属产品', project: '所属项目', execution: '所属执行', module: '所属模块', openedBuild: '影响版本',
  type: 'Bug 类型', severity: '严重程度', pri: '优先级', assignedTo: '指派给', mailto: '抄送给', deadline: '截止日期',
  story: '相关需求', task: '相关任务', case: '来源用例', plan: '所属计划', os: '操作系统', browser: '浏览器',
  injection: '注入环节', identify: '发现环节', keywords: '关键词', title: 'Bug 标题', steps: '重现步骤',
};

const S = {
  built: false, pickers: {}, editor: null, form: null, meta: null, files: [],
  majorId: 0, minorId: 0, seq: 0, submitting: false, onCreated: null, allUsers: false,
  color: '', draftTimer: 0, similarTimer: 0, similarSeq: 0, restoring: false, maxFileSize: 100 * 1024 * 1024,
  danger: new Set('php,php3,php4,phtml,php5,jsp,py,rb,asp,aspx,ashx,asa,cer,cdx,aspl,shtm,shtml,html,htm'.split(',')),
};

const $ = (sel) => document.querySelector(`#${MODAL_ID} ${sel}`);
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || '') ?? d; } catch { return d; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存储满时忽略 */ } };
const ui = () => readJSON(UI_KEY, {});
const setUi = (patch) => writeJSON(UI_KEY, { ...ui(), ...patch });

function fmtSize(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
function isoDate(d) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
function parseSize(text) {
  const m = String(text || '').match(/([\d.]+)\s*([KMG]?)/i);
  if (!m) return 100 * 1024 * 1024;
  return Number(m[1]) * ({ K: 1024, M: 1048576, G: 1073741824 }[m[2].toUpperCase()] || 1);
}

function fieldHtml(name, placeholder) {
  return `<div class="zb-field" data-field="${name}">
      <div class="zb-label"><span>${LABELS[name]}</span><em class="zb-req" hidden>*</em>${name === 'assignedTo' ? '<button type="button" class="zb-mini" data-act="all-users" title="切换产品成员 / 全部人员">全部人员</button>' : ''}</div>
      <div class="zb-pick" data-picker="${name}" data-ph="${escapeHtml(placeholder)}"></div>
    </div>`;
}

function segHtml(name, options) {
  return `<div class="zb-field" data-field="${name}">
      <div class="zb-label"><span>${LABELS[name]}</span></div>
      <div class="zb-seg zb-seg--${name}" role="radiogroup" aria-label="${LABELS[name]}">
        ${options.map(([v, t]) => `<button type="button" role="radio" data-seg="${name}" data-v="${v}" aria-checked="false"><b>${v}</b><span>${t}</span></button>`).join('')}
      </div>
    </div>`;
}

function build() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal || S.built) return modal;
  S.built = true;
  if (modal.parentElement !== document.body) document.body.appendChild(modal);
  modal.className = 'hidden zb-modal';
  modal.setAttribute('onclick', '');
  modal.innerHTML = `
  <div class="zb-panel" role="dialog" aria-modal="true" aria-labelledby="zbTitleH">
    <header class="zb-head">
      <span class="zb-head-ic" aria-hidden="true"><svg class="ui-ic"><use href="#i-bug"/></svg></span>
      <div class="zb-head-text">
        <h3 id="zbTitleH">新建禅道 Bug</h3>
        <p class="zb-crumb" id="zbCrumb">正在读取禅道提单表单…</p>
      </div>
      <span class="zb-draft-state" id="zbDraftState" aria-live="polite"></span>
      <button type="button" class="zb-icon-btn" data-act="reload" title="重新读取禅道表单（选项有更新时）"><svg class="ui-ic"><use href="#i-refresh"/></svg></button>
      <button type="button" class="zb-x" data-act="close" aria-label="关闭" title="关闭（Esc），内容会自动存为草稿">×</button>
    </header>
    <div class="zb-banner" id="zbBanner" hidden></div>
    <div class="zb-body">
      <section class="zb-main">
        <div class="zb-field zb-field--title" data-field="title">
          <label class="zb-label" for="s5CreateBugTitle"><span>Bug 标题</span><em class="zb-req">*</em><small id="zbTitleCount">0/255</small></label>
          <div class="zb-title-row">
            <span class="zb-color">
              <button type="button" class="zb-color-btn" data-act="color" title="标题颜色" aria-label="标题颜色"><i></i></button>
              <span class="zb-color-pop" hidden>${TITLE_COLORS.map((c) => `<button type="button" data-color="${c}" title="${c || '默认'}" style="${c ? `--c:${c}` : ''}">${c ? '' : '∅'}</button>`).join('')}</span>
            </span>
            <input id="s5CreateBugTitle" maxlength="255" autocomplete="off" placeholder="一句话描述问题：在什么场景下出现了什么现象">
          </div>
          <div class="zb-similar" id="zbSimilar" hidden></div>
        </div>
        <div class="zb-field zb-field--steps" data-field="steps">
          <div class="zb-label"><span>重现步骤</span><em class="zb-req" hidden>*</em>
            <span class="zb-label-tools">
              <button type="button" class="zb-mini" data-act="tpl">插入模板</button>
              <button type="button" class="zb-mini" data-act="env">插入环境信息</button>
            </span>
          </div>
          <div id="s5CreateBugSteps" class="zb-editor"></div>
        </div>
        <div class="zb-field" data-field="files">
          <div class="zb-label"><span>附件</span><small id="zbFileHint">拖拽或点击添加，单个不超过 100MB</small>
            <span class="zb-label-tools">${window.OmniQAShareCode?.pickButton('#zbFileInput') || ''}</span></div>
          <div class="zb-drop" id="zbDrop" tabindex="0" role="button" aria-label="添加附件">
            <svg class="ui-ic" aria-hidden="true"><use href="#i-upload"/></svg>
            <span>拖拽文件到这里，或 <u>点击选择</u>（日志、录屏、配置文件等）</span>
            <input type="file" multiple hidden id="zbFileInput">
          </div>
          <ul class="zb-files" id="zbFiles"></ul>
        </div>
      </section>
      <aside class="zb-side">
        <div class="zb-group">
          <h4>归属</h4>
          ${SIDE_FIELDS.filter((f) => f[1] === 'scope').map((f) => fieldHtml(f[0], f[2])).join('')}
        </div>
        <div class="zb-group">
          <h4>分类与优先级</h4>
          ${fieldHtml('type', 'Bug 类型')}
          ${segHtml('severity', SEVERITY)}
          ${segHtml('pri', PRI)}
        </div>
        <div class="zb-group">
          <h4>指派与时间</h4>
          ${fieldHtml('assignedTo', '指派给')}
          <div class="zb-field" data-field="deadline">
            <label class="zb-label" for="s5CreateBugDeadline"><span>截止日期</span><em class="zb-req" hidden>*</em><small id="zbWeekday"></small></label>
            <input type="date" id="s5CreateBugDeadline" class="zb-date">
            <div class="zb-chips">
              <button type="button" data-days="0">今天</button><button type="button" data-days="1">明天</button>
              <button type="button" data-days="3">3 天后</button><button type="button" data-days="7">1 周后</button><button type="button" data-days="14">2 周后</button>
            </div>
          </div>
          ${fieldHtml('mailto', '抄送给，可多选')}
        </div>
        <details class="zb-group zb-more" id="zbMore">
          <summary><h4>关联与环境</h4><span class="zb-more-count" id="zbMoreCount"></span></summary>
          ${SIDE_FIELDS.filter((f) => f[1] === 'more').map((f) => fieldHtml(f[0], f[2])).join('')}
          <div class="zb-field" data-field="keywords">
            <label class="zb-label" for="zbKeywords"><span>关键词</span></label>
            <input id="zbKeywords" class="zb-input" maxlength="255" placeholder="多个关键词用逗号分隔">
          </div>
        </details>
      </aside>
    </div>
    <footer class="zb-foot">
      <div class="zb-err" id="s5CreateBugErrorMsg" role="alert" hidden></div>
      <span class="zb-foot-hint" id="s5CreateBugMetaHint"></span>
      <label class="zb-keep"><input type="checkbox" id="zbKeepOpen"> 提交后继续新建</label>
      <button type="button" class="secondary" data-act="close">取消</button>
      <button type="button" id="s5CreateBugSubmitBtn" class="zb-submit" data-act="submit" title="Ctrl + Enter">提交到禅道</button>
    </footer>
  </div>`;

  // 选择器
  modal.querySelectorAll('[data-picker]').forEach((host) => {
    const name = host.dataset.picker;
    S.pickers[name] = createPicker(host, {
      multiple: MULTI.has(name),
      placeholder: host.dataset.ph,
      clearable: !['product', 'project', 'type'].includes(name),
      popWidth: ['story', 'task', 'case', 'openedBuild', 'plan', 'execution'].includes(name) ? 380 : 260,
      remote: name === 'case' ? searchCases : undefined,
      onChange: () => onFieldChange(name),
    });
  });
  S.editor = createRichEditor($('#s5CreateBugSteps'), {
    placeholder: '按 [步骤] / [结果] / [期望] 填写；可直接 Ctrl+V 粘贴截图，或把图片拖进来',
    uploadImage,
    onFiles: addFiles,
    onChange: scheduleDraft,
  });

  const panel = modal.querySelector('.zb-panel');
  modal.addEventListener('mousedown', (ev) => { modal.dataset.downOnMask = ev.target === modal ? '1' : ''; });
  modal.addEventListener('click', (ev) => { if (ev.target === modal && modal.dataset.downOnMask) closeBugCreateModal(); });
  panel.addEventListener('click', onPanelClick);
  $('#s5CreateBugTitle').addEventListener('input', () => { updateTitleCount(); scheduleSimilar(); scheduleDraft(); clearInvalid('title'); });
  $('#s5CreateBugDeadline').addEventListener('input', () => { updateWeekday(); scheduleDraft(); clearInvalid('deadline'); });
  $('#zbKeywords').addEventListener('input', scheduleDraft);
  $('#zbKeepOpen').checked = !!ui().keepOpen;
  $('#zbKeepOpen').addEventListener('change', (ev) => setUi({ keepOpen: ev.target.checked }));
  const more = $('#zbMore');
  more.open = !!ui().moreOpen;
  more.addEventListener('toggle', () => setUi({ moreOpen: more.open }));
  const drop = $('#zbDrop');
  const input = $('#zbFileInput');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { addFiles([...(input.files || [])]); input.value = ''; });
  drop.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (ev) => { ev.preventDefault(); drop.classList.remove('is-over'); addFiles([...(ev.dataTransfer?.files || [])]); });
  return modal;
}

// ── 打开 / 关闭 ──────────────────────────────────────────────────────────────
let escHandler = null;

// prefill：{ title, stepsHtml } —— 从待验证清单「未通过」带过来的标题与步骤（此时不提示恢复草稿）
export async function openBugCreateModal({ majorId = 0, minorId = 0, onCreated = null, prefill = null } = {}) {
  const modal = build();
  if (!modal) return;
  S.majorId = Number(majorId) || 0;
  S.minorId = Number(minorId) || 0;
  S.onCreated = onCreated;
  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  lockPageScroll(true);
  if (!escHandler) {
    escHandler = (ev) => {
      if (modal.style.display === 'none') return;
      if (ev.key === 'Escape' && !document.querySelector('.ztp-pop, #taskOpDialog:not(.hidden), #entityImageViewer:not([hidden])')) {
        ev.preventDefault();
        closeBugCreateModal();
      } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        submitBugCreate();
      }
    };
    document.addEventListener('keydown', escHandler);
  }
  hideError();
  hideBanner();
  S.touched = false;
  const draft = readJSON(DRAFT_KEY, null);
  Object.entries(S.pickers).forEach(([n, p]) => { if (!['product', 'project', 'execution'].includes(n)) p.setValue(MULTI.has(n) ? [] : ''); });
  resetContent();
  if (prefill) {
    if (prefill.title) { $('#s5CreateBugTitle').value = String(prefill.title).slice(0, 255); updateTitleCount(); }
    if (prefill.stepsHtml) S.editor.setHTML(prefill.stepsHtml);
  }
  await loadMeta({});
  if (!prefill && draft && (draft.title || draft.stepsText)) showDraftBanner(draft);
  setTimeout(() => $('#s5CreateBugTitle')?.focus(), 30);
}

export function closeBugCreateModal() {
  const modal = document.getElementById(MODAL_ID);
  if (!modal || modal.style.display === 'none') return;
  saveDraftNow();
  Object.values(S.pickers).forEach((p) => p.close());
  if (S.editor?.isFullscreen()) S.editor.setFullscreen(false);
  modal.classList.add('hidden');
  modal.style.display = 'none';
  lockPageScroll(false);
  S.seq += 1;
  if (escHandler) { document.removeEventListener('keydown', escHandler); escHandler = null; }
}

function resetContent({ keepScope = false } = {}) {
  $('#s5CreateBugTitle').value = '';
  setTitleColor('');
  updateTitleCount();
  S.editor.setHTML(stepsTemplate());
  S.files = [];
  renderFiles();
  $('#zbSimilar').hidden = true;
  $('#zbSimilar').innerHTML = '';
  if (!keepScope) {
    $('#s5CreateBugDeadline').value = '';
    $('#zbKeywords').value = '';
    updateWeekday();
  }
  document.querySelectorAll(`#${MODAL_ID} .is-invalid`).forEach((n) => n.classList.remove('is-invalid'));
  setDraftState('');
}

// ── 表单元数据 ────────────────────────────────────────────────────────────────
// 悬停「新建禅道 Bug」按钮时预取（首次要登录禅道网页 + 读建单页，约 3~4 秒）
const PREFETCH_TTL = 60 * 1000;
let prefetched = null;

function metaQuery({ majorId, minorId, productId = '', projectId = '', executionId = '', fresh = false }) {
  const qs = new URLSearchParams();
  if (majorId) qs.set('major_version_id', majorId);
  if (minorId) qs.set('minor_version_id', minorId);
  if (productId) qs.set('product_id', productId);
  if (projectId) qs.set('project_id', projectId);
  if (executionId) qs.set('execution_id', executionId);
  if (fresh) qs.set('fresh', '1');
  return qs.toString();
}

export function prefetchBugCreateMeta({ majorId = 0, minorId = 0 } = {}) {
  const qs = metaQuery({ majorId: Number(majorId) || 0, minorId: Number(minorId) || 0 });
  if (prefetched && prefetched.qs === qs && Date.now() - prefetched.at < PREFETCH_TTL) return;
  const promise = api(`/zentao/bugs/create-meta?${qs}`).then((r) => r.json());
  promise.catch(() => { if (prefetched?.promise === promise) prefetched = null; });
  prefetched = { qs, at: Date.now(), promise };
}

async function loadMeta({ productId = '', projectId = '', executionId = '', fresh = false } = {}) {
  const seq = ++S.seq;
  const scopeNames = ['product', 'project', 'execution', 'module', 'openedBuild', 'story', 'task', 'plan'];
  scopeNames.forEach((n) => S.pickers[n]?.setLoading(true));
  setSubmitEnabled(false);
  $('#s5CreateBugMetaHint').textContent = '正在读取禅道提单表单…';
  const qs = metaQuery({ majorId: S.majorId, minorId: S.minorId, productId, projectId, executionId, fresh });
  let meta;
  try {
    const hit = prefetched && prefetched.qs === qs && Date.now() - prefetched.at < PREFETCH_TTL ? prefetched.promise : null;
    prefetched = null;
    meta = hit ? await hit : await (await api(`/zentao/bugs/create-meta?${qs}`)).json();
  } catch (err) {
    if (seq !== S.seq) return;
    scopeNames.forEach((n) => S.pickers[n]?.setLoading(false));
    showBanner('error', `读取禅道提单表单失败：${err.message || err}`, true);
    $('#s5CreateBugMetaHint').textContent = '';
    return;
  }
  if (seq !== S.seq) return;
  scopeNames.forEach((n) => S.pickers[n]?.setLoading(false));
  S.meta = meta;
  applyMeta(meta);
}

function legacyForm(meta) {
  // 后端回落到旧页面 JSON 时，把旧字段拼成同样的 schema
  const items = (obj) => Object.entries(obj || {}).map(([value, text]) => ({ value, text }));
  return {
    required: ['title', 'openedBuild', 'deadline'],
    steps_template: DEFAULT_STEPS,
    max_upload_size: '100M',
    fields: {
      product: { items: items(meta.products), default: String(meta.selected_product_id || '') },
      project: { items: items(meta.projects), default: String(meta.selected_project_id || '') },
      execution: { items: items(meta.executions), default: String(meta.selected_execution_id || '') },
      module: { items: items(meta.modules) },
      openedBuild: { items: items(meta.builds).reverse(), multiple: true },
      assignedTo: { items: items(meta.users) },
      mailto: { items: items(meta.users), multiple: true },
      story: { items: items(meta.stories) },
      type: { items: Object.keys(meta.bug_types || {}).length ? items(meta.bug_types) : [{ value: 'codeerror', text: '代码错误' }], default: 'codeerror' },
      severity: { default: '3' }, pri: { default: '3' },
    },
  };
}

function applyMeta(meta) {
  const access = meta.create_access || {};
  if (meta.binding_status === 'missing') {
    showBanner('error', '当前账号还没有绑定禅道。请先在右上角「禅道账号绑定」保存账号密码后再提 Bug。', false);
  } else if (access.ok === false) {
    showBanner('error', access.message || '当前禅道账号无法在该产品下提 Bug', true);
  } else {
    hideBanner('error');
  }
  const form = meta.form || legacyForm(meta);
  S.form = form;
  const fields = form.fields || {};
  const required = new Set(form.required || []);
  S.maxFileSize = parseSize(fields.files?.max_file_size || form.max_upload_size);
  if (fields.files?.danger_types) S.danger = new Set(String(fields.files.danger_types).split(',').filter(Boolean));
  $('#zbFileHint').textContent = `拖拽或点击添加，单个不超过 ${fields.files?.max_file_size || form.max_upload_size || '100MB'}`;

  const current = collectValues();
  const prefs = (readJSON(PREFS_KEY, {}) || {})[String(meta.selected_product_id || '')] || {};
  const isFirst = !S.restoring && !current.__touched;
  for (const [name] of SIDE_FIELDS) {
    const p = S.pickers[name];
    const f = fields[name];
    const wrap = $(`[data-field="${name}"]`);
    if (!p || !wrap) continue;
    wrap.hidden = !f;
    if (!f) continue;
    let items = f.items || [];
    if (name === 'assignedTo') items = S.allUsers ? (fields.mailto?.items || items) : items;
    p.setItems(items);
    wrap.querySelector('.zb-req').hidden = !required.has(name);
    let value;
    if (name === 'product') value = String(meta.selected_product_id || f.default || '');
    else if (name === 'project') value = String(meta.selected_project_id || f.default || '');
    else if (name === 'execution') value = String(meta.selected_execution_id || f.default || '');
    else if (current[name] && (Array.isArray(current[name]) ? current[name].length : true)) value = current[name];
    else if (name === 'openedBuild' && meta.suggested?.openedBuild?.length) value = meta.suggested.openedBuild;
    else if (isFirst && prefs[name] !== undefined) value = prefs[name];
    else value = f.default || (MULTI.has(name) ? [] : '');
    if (name === 'assignedTo' && value && !items.some((i) => i.value === String(value)) && fields.mailto?.items?.some((i) => i.value === String(value))) {
      // 记住的指派人不在产品成员里 → 自动展开全部人员
      S.allUsers = true;
      p.setItems(fields.mailto.items);
      $('[data-act="all-users"]').classList.add('is-on');
    }
    p.setValue(value);
  }
  ['severity', 'pri'].forEach((name) => {
    const v = current[name] || (isFirst && prefs[name]) || fields[name]?.default || '3';
    setSeg(name, String(v));
  });
  ['title', 'steps', 'deadline'].forEach((name) => {
    const req = $(`[data-field="${name}"] .zb-req`);
    if (req) req.hidden = !required.has(name);
  });
  $('[data-field="keywords"]').hidden = !fields.keywords && !!meta.form;
  if (S.editor && stepsUntouched()) {
    S.editor.setHTML(stepsTemplate());
  }
  updateCrumb();
  updateMoreCount();
  const scope = meta.meta_scope === 'form' ? '已按禅道建单页加载字段' : '已加载禅道元数据（兼容模式）';
  $('#s5CreateBugMetaHint').textContent = access.ok === false ? '' : scope;
  setSubmitEnabled(access.ok !== false && meta.binding_status !== 'missing');
  if (S.restoring) S.restoring = false;
}

function collectValues() {
  const v = {};
  Object.entries(S.pickers).forEach(([name, p]) => { v[name] = p.getValue(); });
  v.severity = $('[data-seg="severity"][aria-checked="true"]')?.dataset.v || '';
  v.pri = $('[data-seg="pri"][aria-checked="true"]')?.dataset.v || '';
  v.__touched = !!S.touched;
  return v;
}

function onFieldChange(name) {
  clearInvalid(name);
  S.touched = true;
  const v = (n) => S.pickers[n].getValue();
  if (name === 'product') loadMeta({ productId: v('product') });
  else if (name === 'project') loadMeta({ productId: v('product'), projectId: v('project') });
  else if (name === 'execution') loadMeta({ productId: v('product'), projectId: v('project'), executionId: v('execution') });
  if (['product', 'project', 'execution'].includes(name)) updateCrumb();
  if (name === 'story' || name === 'task' || name === 'case' || name === 'plan' || name === 'os' || name === 'browser' || name === 'injection' || name === 'identify') updateMoreCount();
  scheduleDraft();
}

function updateCrumb() {
  const parts = ['product', 'project', 'execution'].map((n) => S.pickers[n]?.getLabel()).filter(Boolean);
  $('#zbCrumb').innerHTML = parts.length
    ? parts.map((p) => `<span>${escapeHtml(p)}</span>`).join('<i aria-hidden="true">›</i>')
    : '请选择产品与项目';
}

function updateMoreCount() {
  const names = ['story', 'task', 'case', 'plan', 'os', 'browser', 'injection', 'identify'];
  let n = names.filter((k) => { const x = S.pickers[k]?.getValue(); return Array.isArray(x) ? x.length : !!x; }).length;
  if ($('#zbKeywords')?.value.trim()) n += 1;
  $('#zbMoreCount').textContent = n ? `已填 ${n} 项` : '需求、用例、环境等';
}

function setSeg(name, value) {
  document.querySelectorAll(`#${MODAL_ID} [data-seg="${name}"]`).forEach((b) => b.setAttribute('aria-checked', b.dataset.v === value ? 'true' : 'false'));
}

function setTitleColor(c) {
  S.color = c || '';
  const btn = $('.zb-color-btn i');
  if (btn) btn.style.background = S.color || '';
  $('.zb-color-btn')?.classList.toggle('has-color', !!S.color);
  const input = $('#s5CreateBugTitle');
  if (input) {
    if (S.color) input.style.setProperty('color', S.color, 'important');
    else input.style.removeProperty('color');
  }
}
function updateTitleCount() {
  const n = ($('#s5CreateBugTitle')?.value || '').length;
  $('#zbTitleCount').textContent = `${n}/255`;
}
function updateWeekday() {
  const v = $('#s5CreateBugDeadline')?.value;
  const el = $('#zbWeekday');
  if (!el) return;
  if (!v) { el.textContent = ''; return; }
  const d = new Date(`${v}T00:00:00`);
  const days = Math.round((d - new Date(new Date().toDateString())) / 86400000);
  el.textContent = Number.isNaN(days) ? '' : `${WEEK[d.getDay()]} · ${days === 0 ? '今天' : days > 0 ? `${days} 天后` : `已过 ${-days} 天`}`;
}

// ── 交互 ──────────────────────────────────────────────────────────────────────
function onPanelClick(ev) {
  const act = ev.target.closest('[data-act]')?.dataset.act;
  if (act === 'close') { closeBugCreateModal(); return; }
  if (act === 'submit') { submitBugCreate(); return; }
  if (act === 'reload') {
    const v = (n) => S.pickers[n].getValue();
    loadMeta({ productId: v('product'), projectId: v('project'), executionId: v('execution'), fresh: true });
    return;
  }
  if (act === 'all-users') {
    S.allUsers = !S.allUsers;
    ev.target.closest('[data-act]').classList.toggle('is-on', S.allUsers);
    const f = S.form?.fields || {};
    const keep = S.pickers.assignedTo.getValue();
    S.pickers.assignedTo.setItems(S.allUsers ? (f.mailto?.items || f.assignedTo?.items || []) : (f.assignedTo?.items || []));
    S.pickers.assignedTo.setValue(keep);
    S.pickers.assignedTo.open();
    return;
  }
  if (act === 'color') { const pop = $('.zb-color-pop'); pop.hidden = !pop.hidden; return; }
  if (act === 'tpl') {
    // 只剩骨架时直接重置，避免叠出两份；有内容时追加到末尾
    S.editor.setHTML(stepsUntouched() ? stepsTemplate() : `${S.editor.getHTML({ forDraft: true })}${stepsTemplate()}`);
    S.editor.focus();
    return;
  }
  if (act === 'env') { insertEnvInfo(); return; }
  if (act === 'draft-restore') { restoreDraft(); return; }
  if (act === 'draft-drop') { localStorage.removeItem(DRAFT_KEY); hideBanner('draft'); return; }
  const color = ev.target.closest('[data-color]');
  if (color) { setTitleColor(color.dataset.color); $('.zb-color-pop').hidden = true; scheduleDraft(); return; }
  if (!ev.target.closest('.zb-color')) { const pop = $('.zb-color-pop'); if (pop) pop.hidden = true; }
  const seg = ev.target.closest('[data-seg]');
  if (seg) { setSeg(seg.dataset.seg, seg.dataset.v); S.touched = true; scheduleDraft(); return; }
  const days = ev.target.closest('[data-days]');
  if (days) {
    const d = new Date();
    d.setDate(d.getDate() + Number(days.dataset.days));
    $('#s5CreateBugDeadline').value = isoDate(d);
    updateWeekday();
    clearInvalid('deadline');
    scheduleDraft();
    return;
  }
  const rm = ev.target.closest('[data-rm-file]');
  if (rm) { S.files.splice(Number(rm.dataset.rmFile), 1); renderFiles(); scheduleDraft(); return; }
  const sim = ev.target.closest('[data-sim]');
  if (sim) { window.OmniQAPreview?.openBug?.(Number(sim.dataset.sim)); }
}

function insertEnvInfo() {
  const builds = S.pickers.openedBuild.getLabel();
  const lines = [
    builds.length ? `版本：${builds.join('、')}` : '版本：',
    `系统：${S.pickers.os.getLabel().join('、') || ''}`,
    '设备型号：',
    '复现概率：必现 / 偶现（ / 次）',
  ];
  S.editor.focus();
  document.execCommand('insertHTML', false, `<p>[环境]</p>${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('')}`);
}

// ── 附件 ──────────────────────────────────────────────────────────────────────
function addFiles(files) {
  const bad = [];
  for (const f of files || []) {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (f.name.includes('.') && S.danger.has(ext)) { bad.push(`${f.name}（禅道不允许该类型）`); continue; }
    if (f.size > S.maxFileSize) { bad.push(`${f.name}（超过大小限制）`); continue; }
    if (!f.size) { bad.push(`${f.name}（空文件）`); continue; }
    if (S.files.some((x) => x.name === f.name && x.size === f.size)) continue;
    S.files.push(f);
  }
  renderFiles();
  if (bad.length) window.showMessage?.(`以下文件未添加：${bad.join('；')}`, 'error');
}

function renderFiles() {
  const ul = $('#zbFiles');
  if (!ul) return;
  ul.innerHTML = S.files.map((f, i) => {
    const isImg = (f.type || '').startsWith('image/');
    return `<li><span class="zb-file-ic" aria-hidden="true">${isImg ? '🖼' : '📄'}</span><span class="zb-file-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span><small>${fmtSize(f.size)}</small><button type="button" data-rm-file="${i}" aria-label="移除 ${escapeHtml(f.name)}" title="移除">×</button></li>`;
  }).join('');
  ul.hidden = !S.files.length;
}

async function uploadImage(file) {
  const form = new FormData();
  form.append('file', file, file.name || `paste-${Date.now()}.png`);
  const info = await (await api('/zentao/bugs/upload-inline-image', { method: 'POST', body: form })).json();
  return { submitSrc: info.zentao_url || info.proxy_url || '', fileId: info.file_id || 0 };
}

async function searchCases(q) {
  const product = S.pickers.product?.getValue();
  if (!product) return [];
  const data = await (await api(`/zentao/bugs/create-cases?product_id=${encodeURIComponent(product)}&q=${encodeURIComponent(q || '')}`)).json();
  return data.items || [];
}

// ── 查重 ──────────────────────────────────────────────────────────────────────
function scheduleSimilar() {
  clearTimeout(S.similarTimer);
  S.similarTimer = setTimeout(runSimilar, 450);
}
async function runSimilar() {
  const title = ($('#s5CreateBugTitle')?.value || '').trim();
  const box = $('#zbSimilar');
  const seq = ++S.similarSeq;
  if (title.replace(/\s/g, '').length < 4) { box.hidden = true; return; }
  const qs = new URLSearchParams({ title, limit: '5' });
  if (S.majorId) qs.set('major_version_id', S.majorId);
  else if (S.pickers.product.getValue()) qs.set('product_id', S.pickers.product.getValue());
  try {
    const data = await (await api(`/zentao/bugs/similar?${qs}`)).json();
    if (seq !== S.similarSeq) return;
    const items = data.items || [];
    box.hidden = !items.length;
    box.innerHTML = items.length ? `<div class="zb-similar-h"><svg class="ui-ic" aria-hidden="true"><use href="#i-alert"/></svg>可能已有相同问题，提交前确认一下：</div>
      ${items.map((it) => `<button type="button" class="zb-similar-item" data-sim="${escapeHtml(it.zentao_bug_id)}" title="预览 Bug #${escapeHtml(it.zentao_bug_id)}">
        <b>#${escapeHtml(it.zentao_bug_id)}</b><span>${escapeHtml(it.title)}</span>${it.status ? `<em class="zb-st zb-st--${escapeHtml(it.status)}">${escapeHtml({ active: '激活', resolved: '已解决', closed: '已关闭' }[it.status] || it.status)}</em>` : ''}
      </button>`).join('')}` : '';
  } catch { box.hidden = true; }
}

// ── 草稿 ──────────────────────────────────────────────────────────────────────
function scheduleDraft() {
  clearTimeout(S.draftTimer);
  S.draftTimer = setTimeout(saveDraftNow, 700);
}
function saveDraftNow() {
  clearTimeout(S.draftTimer);
  if (!S.editor) return;
  const title = ($('#s5CreateBugTitle')?.value || '').trim();
  const steps = S.editor.getHTML({ forDraft: true });
  const tpl = stepsTemplate();
  const stepsText = steps === tpl ? '' : (S.editor.area.textContent || '').replace(/\s|\[步骤]|\[结果]|\[期望]/g, '') || (steps.includes('<img') ? 'img' : '');
  if (!title && !stepsText) { setDraftState(''); return; }
  const values = collectValues();
  delete values.__touched;
  values.caseLabel = S.pickers.case?.getLabel() || '';
  writeJSON(DRAFT_KEY, {
    savedAt: Date.now(), majorId: S.majorId, title, color: S.color, steps, stepsText,
    deadline: $('#s5CreateBugDeadline')?.value || '', keywords: $('#zbKeywords')?.value || '', values,
  });
  const t = new Date();
  setDraftState(`草稿已保存 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`);
}
function setDraftState(text) { const el = $('#zbDraftState'); if (el) el.textContent = text; }

function showDraftBanner(draft) {
  const when = new Date(draft.savedAt || Date.now());
  const label = `${when.getMonth() + 1}-${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
  showBanner('draft', `<span>发现 ${label} 未提交的草稿${draft.title ? `：<b>${escapeHtml(draft.title.slice(0, 40))}</b>` : ''}</span>
    <button type="button" class="zb-mini is-primary" data-act="draft-restore">恢复草稿</button>
    <button type="button" class="zb-mini" data-act="draft-drop">丢弃</button>`, false, true);
}

async function restoreDraft() {
  const d = readJSON(DRAFT_KEY, null);
  hideBanner('draft');
  if (!d) return;
  const v = d.values || {};
  if (v.product && (v.product !== S.pickers.product.getValue() || v.execution !== S.pickers.execution.getValue())) {
    S.restoring = true;
    await loadMeta({ productId: v.product, projectId: v.project, executionId: v.execution });
  }
  if (v.case && v.caseLabel) S.pickers.case.setItems([{ value: v.case, text: v.caseLabel }]);
  Object.entries(S.pickers).forEach(([name, p]) => {
    if (['product', 'project', 'execution'].includes(name)) return;
    if (v[name] !== undefined && (Array.isArray(v[name]) ? v[name].length : v[name])) p.setValue(v[name]);
  });
  if (v.severity) setSeg('severity', v.severity);
  if (v.pri) setSeg('pri', v.pri);
  $('#s5CreateBugTitle').value = d.title || '';
  setTitleColor(d.color || '');
  updateTitleCount();
  $('#s5CreateBugDeadline').value = d.deadline || '';
  updateWeekday();
  $('#zbKeywords').value = d.keywords || '';
  S.editor.setHTML(d.steps || stepsTemplate());
  hydrateImages(S.editor.area);
  updateMoreCount();
  updateCrumb();
  S.touched = true;
  runSimilar();
}

// 草稿里的图片地址是禅道地址（浏览器未必登录禅道），用平台代理取一份显示
function hydrateImages(root) {
  root.querySelectorAll('img[data-file-id]').forEach(async (img) => {
    const id = Number(img.dataset.fileId);
    if (!id) return;
    try {
      const blob = await (await api(`/zentao/files/${id}`)).blob();
      img.src = URL.createObjectURL(blob);
    } catch { /* 保留原地址 */ }
  });
}

// ── 提示条 / 错误 ─────────────────────────────────────────────────────────────
function showBanner(kind, html, isError = false, raw = false) {
  const el = $('#zbBanner');
  el.hidden = false;
  el.dataset.kind = kind;
  el.className = `zb-banner zb-banner--${isError || kind === 'error' ? 'error' : 'info'}`;
  el.innerHTML = raw ? html : `<svg class="ui-ic" aria-hidden="true"><use href="#i-alert"/></svg><span>${escapeHtml(html)}</span>`;
}
function hideBanner(kind) {
  const el = $('#zbBanner');
  if (el && (!kind || el.dataset.kind === kind)) { el.hidden = true; el.innerHTML = ''; }
}
function showError(msg) { const el = $('#s5CreateBugErrorMsg'); el.textContent = msg; el.hidden = false; }
function hideError() { const el = $('#s5CreateBugErrorMsg'); if (el) { el.hidden = true; el.textContent = ''; } }
function clearInvalid(name) {
  $(`[data-field="${name}"]`)?.classList.remove('is-invalid');
  if (!document.querySelector(`#${MODAL_ID} .is-invalid`)) hideError();
}
function setSubmitEnabled(on) {
  const b = $('#s5CreateBugSubmitBtn');
  if (b && !S.submitting) b.disabled = !on;
}

function markInvalid(name) {
  const wrap = $(`[data-field="${name}"]`);
  if (!wrap) return;
  wrap.classList.add('is-invalid');
  if (wrap.closest('details') && !wrap.closest('details').open) wrap.closest('details').open = true;
  wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// ── 提交 ──────────────────────────────────────────────────────────────────────
export async function submitBugCreate() {
  if (S.submitting) return;
  hideError();
  const title = ($('#s5CreateBugTitle')?.value || '').trim();
  const deadline = $('#s5CreateBugDeadline')?.value || '';
  const v = collectValues();
  const required = new Set(S.form?.required || ['title', 'openedBuild', 'deadline']);
  const missing = [];
  const empty = (x) => (Array.isArray(x) ? !x.length : !x);
  if (!title) missing.push('title');
  for (const name of required) {
    if (name === 'title') continue;
    if (name === 'deadline') { if (!deadline || !$('#s5CreateBugDeadline').checkValidity()) missing.push('deadline'); continue; }
    if (name === 'steps') { if (S.editor.isEmpty()) missing.push('steps'); continue; }
    if (name === 'keywords') { if (!$('#zbKeywords').value.trim()) missing.push('keywords'); continue; }
    if (name in S.pickers && !$(`[data-field="${name}"]`)?.hidden && empty(v[name])) missing.push(name);
  }
  if (!v.product) missing.push('product');
  if (missing.length) {
    [...new Set(missing)].forEach(markInvalid);
    showError(`请填写：${[...new Set(missing)].map((n) => LABELS[n] || n).join('、')}`);
    if (missing[0] === 'title') $('#s5CreateBugTitle').focus();
    return;
  }
  if (S.editor.pendingUploads()) { showError('图片还在上传，请稍候再提交'); return; }
  if (S.meta?.create_access?.ok === false) { showError(S.meta.create_access.message || '当前禅道账号无法在该产品下提 Bug'); return; }

  const body = {
    product_id: Number(v.product),
    project_id: v.project ? Number(v.project) : null,
    execution_id: v.execution ? Number(v.execution) : null,
    title,
    deadline,
    severity: Number(v.severity || 3),
    pri: Number(v.pri || 3),
    steps: S.editor.getHTML(),
    assigned_to: v.assignedTo || '',
    opened_build: v.openedBuild || [],
    bug_type: v.type || 'codeerror',
    module_id: v.module || null,
    story_id: v.story || null,
    task_id: v.task || null,
    case_id: v.case || null,
    plan_id: v.plan || null,
    os: v.os || [],
    browser: v.browser || [],
    mailto: v.mailto || [],
    keywords: $('#zbKeywords').value.trim(),
    injection: v.injection || '',
    identify: v.identify || '',
    color: S.color || '',
    major_version_id: S.majorId || null,
    found_minor_version_id: S.minorId || null,
  };

  const btn = $('#s5CreateBugSubmitBtn');
  S.submitting = true;
  btn.disabled = true;
  btn.classList.add('is-busy');
  btn.textContent = '提交中…';
  let created = null;
  try {
    created = await (await api('/zentao/bugs', { method: 'POST', body })).json();
  } catch (err) {
    S.submitting = false;
    btn.disabled = false;
    btn.classList.remove('is-busy');
    btn.textContent = '提交到禅道';
    showError(err.message || '创建失败，请稍后重试');
    return;
  }

  const ztId = created.zentao_bug_id;
  let fileNote = '';
  if (S.files.length) {
    btn.textContent = `上传附件 0/${S.files.length}…`;
    try {
      const form = new FormData();
      S.files.forEach((f) => form.append('files', f, f.name));
      const res = await (await api(`/zentao/bugs/${ztId}/files`, { method: 'POST', body: form })).json();
      const failed = (res.results || []).filter((r) => !r.ok);
      fileNote = failed.length ? `，${failed.length} 个附件上传失败（${failed.map((r) => `${r.name}：${r.error}`).join('；')}）` : `，已上传 ${res.uploaded} 个附件`;
    } catch (err) {
      fileNote = `，附件上传失败：${err.message || err}（Bug 已创建，可在禅道补传）`;
    }
  }

  rememberPrefs(v);
  localStorage.removeItem(DRAFT_KEY);
  S.submitting = false;
  btn.classList.remove('is-busy');
  btn.textContent = '提交到禅道';
  btn.disabled = false;
  const msg = `禅道 Bug #${ztId} 创建成功${fileNote}${created.warning ? `（${created.warning}）` : ''}`;
  window.showMessage?.(msg, fileNote.includes('失败') || created.warning ? 'warning' : 'success');
  S.onCreated?.(created);
  if ($('#zbKeepOpen')?.checked) {
    resetContent({ keepScope: true });
    showBanner('done', `<svg class="ui-ic" aria-hidden="true"><use href="#i-check"/></svg><span>已创建 <a href="javascript:void(0)" data-sim="${escapeHtml(ztId)}">Bug #${escapeHtml(ztId)}</a>，可以继续提下一条（归属、指派等已保留）</span>`, false, true);
    $('#zbBanner').addEventListener('click', (ev) => {
      const a = ev.target.closest('[data-sim]');
      if (a) window.OmniQAPreview?.openBug?.(Number(a.dataset.sim));
    }, { once: true });
    $('#s5CreateBugTitle').focus();
  } else {
    closeBugCreateModal();
    localStorage.removeItem(DRAFT_KEY);
  }
}

function rememberPrefs(v) {
  const all = readJSON(PREFS_KEY, {}) || {};
  const key = String(v.product || '');
  if (!key) return;
  all[key] = Object.fromEntries(REMEMBER.map((k) => [k, v[k]]));
  writeJSON(PREFS_KEY, all);
}

// ── 各工作台的「新建禅道 Bug」入口（2026-11-30）──────────────────────────────
// 按工作台读取它自己的大版本 / 复测发包作为默认归属与影响版本，建单成功后刷新该工作台。
// 需求 / 复测工作台在「查看全部待测（待复测）」模式下不带大版本，弹窗里自行选择产品与执行。
const SCOPES = {
  demand: {
    major: 'mineMajorSelect', minor: 'mineMinorSelect', mode: 'mineDisplayMode',
    reload: () => (window.OmniQAMineTab?.loadMyWorkbench || window.loadMyWorkbench)?.({ background: true }),
  },
  retest: {
    major: 'retestMajorSelect', minor: 'retestMinorSelect', mode: 'retestDisplayMode',
    reload: () => window.OmniQARetestTab?.loadRetest?.({ background: true }),
  },
};

function scopeContext(name) {
  const sc = SCOPES[name];
  if (!sc) return { majorId: 0, minorId: 0 };
  const byVersion = (document.getElementById(sc.mode)?.value || 'version') === 'version';
  return {
    majorId: byVersion ? Number(document.getElementById(sc.major)?.value || 0) : 0,
    minorId: Number(document.getElementById(sc.minor)?.value || 0),
  };
}

window.OmniQABugCreate = {
  open(name) {
    const sc = SCOPES[name];
    return openBugCreateModal({ ...scopeContext(name), onCreated: () => { try { sc?.reload(); } catch { /* 刷新失败不影响建单结果 */ } } });
  },
  prefetch(name) { prefetchBugCreateMeta(scopeContext(name)); },
};
