import { api } from '../api.js';
import { escapeHtml } from '../utils.js';

// 预览弹窗里的「添加备注」（2026-12-23，weave.css R36 .epc-*）：写进禅道 Bug / 任务的历史记录，可带附件。
// 草稿按对象保存在内存里：弹窗重新渲染、关闭再打开、提交失败都不丢；提交中关掉弹窗会继续在后台完成。
//   mountComment(host, { kind, id, label, onSaved })   渲染到 host；onSaved(result) 在禅道保存成功后调用
//   openComment(kind, id)                               展开并聚焦
//   commentActive(kind, id)                             正在写 / 正在提交（此时不要重渲染弹窗）

const MAX_TOTAL = 100 * 1024 * 1024;
const MAX_FILES = 20;
const DANGER = new Set('php,php3,php4,phtml,php5,jsp,py,rb,asp,aspx,ashx,asa,cer,cdx,aspl,shtm,shtml,html,htm'.split(','));
const PATHS = { bug: 'bugs', task: 'tasks' };
const _drafts = new Map(); // `${kind}:${id}` → { text, files, open, busy, error }
let _mounted = null;       // { host, kind, id, label, onSaved }

const keyOf = (kind, id) => `${kind}:${Number(id)}`;
function draftOf(kind, id) {
  const key = keyOf(kind, id);
  if (!_drafts.has(key)) _drafts.set(key, { text: '', files: [], open: false, busy: false, error: '' });
  return _drafts.get(key);
}
const isMounted = (kind, id) => _mounted?.host.isConnected && keyOf(_mounted.kind, _mounted.id) === keyOf(kind, id);

export function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function commentActive(kind, id) {
  const draft = _drafts.get(keyOf(kind, id));
  return !!draft && (draft.open || draft.busy);
}

export function openComment(kind, id) {
  draftOf(kind, id).open = true;
  if (!isMounted(kind, id)) return;
  render();
  _mounted.host.scrollIntoView({ block: 'center' });
  _mounted.host.querySelector('textarea')?.focus({ preventScroll: true });
}

export function mountComment(host, options) {
  _mounted = { host, ...options };
  render();
}

// 截图粘贴进来都叫 image.png，换成带时间的名字，多张也分得清
function pastedName(file, index) {
  const d = new Date();
  const p = (v) => String(v).padStart(2, '0');
  const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9].*$/, '');
  return `截图_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${index ? `_${index + 1}` : ''}.${ext}`;
}

function addFiles(draft, files) {
  const bad = [];
  let total = draft.files.reduce((sum, f) => sum + f.size, 0);
  for (const f of files) {
    const ext = f.name.includes('.') ? f.name.split('.').pop().toLowerCase() : '';
    if (DANGER.has(ext)) bad.push(`${f.name}（禅道不允许上传该类型）`);
    else if (!f.size) bad.push(`${f.name}（空文件）`);
    else if (draft.files.some((x) => x.name === f.name && x.size === f.size)) continue;
    else if (draft.files.length >= MAX_FILES) bad.push(`${f.name}（最多 ${MAX_FILES} 个附件）`);
    else if (total + f.size > MAX_TOTAL) bad.push(`${f.name}（附件合计不能超过 100 MB）`);
    else { draft.files.push(f); total += f.size; }
  }
  draft.error = bad.length ? `未添加：${bad.join('；')}` : '';
}

function render() {
  const { host, kind, id, label } = _mounted;
  const draft = draftOf(kind, id);
  host.hidden = !draft.open;
  if (!draft.open) { host.innerHTML = ''; return; }
  const locked = draft.busy ? 'disabled' : '';
  host.innerHTML = `
    <div class="epc-box${draft.busy ? ' is-busy' : ''}">
      <textarea id="epvCommentText" rows="3" maxlength="20000" aria-label="备注内容" placeholder="写给禅道${escapeHtml(label)}的备注，可直接粘贴截图或拖入文件" ${locked}></textarea>
      <ul class="epc-files"${draft.files.length ? '' : ' hidden'}>${draft.files.map((f, i) => `
        <li><span title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span><small>${fmtSize(f.size)}</small>
          <button type="button" data-epc-remove="${i}" aria-label="移除 ${escapeHtml(f.name)}" title="移除" ${locked}>×</button></li>`).join('')}</ul>
      <p class="epc-error" role="alert"${draft.error ? '' : ' hidden'}>${escapeHtml(draft.error)}</p>
      <div class="epc-bar">
        <button type="button" class="secondary epc-add" data-epc-pick ${locked}>添加文件</button>
        <input type="file" id="epvCommentFiles" multiple hidden ${locked}>
        ${draft.busy ? '' : window.OmniQAShareCode?.pickButton('#epvCommentFiles') || ''}
        <span class="epc-hint">附件合计不超过 100 MB</span>
        <button type="button" class="secondary" data-epc-cancel ${locked}>取消</button>
        <button type="button" class="epc-submit" data-epc-submit ${locked}>${draft.busy ? '正在提交…' : '提交备注'}</button>
      </div>
    </div>`;
  const text = host.querySelector('textarea');
  const input = host.querySelector('input[type=file]');
  const box = host.querySelector('.epc-box');
  const refresh = () => { const at = text.selectionStart; render(); const next = _mounted.host.querySelector('textarea'); next?.focus({ preventScroll: true }); next?.setSelectionRange(at, at); };
  text.value = draft.text;
  text.oninput = () => { draft.text = text.value; };
  text.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(kind, id); } };
  text.onpaste = (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length || e.clipboardData.getData('text/plain')) return; // Office 复制文字时会附带一张图，按文字处理
    e.preventDefault();
    addFiles(draft, files.map((f, i) => (/^image\.\w+$/i.test(f.name) ? new File([f], pastedName(f, i), { type: f.type }) : f)));
    refresh();
  };
  input.onchange = () => { addFiles(draft, [...input.files]); refresh(); };
  box.ondragover = (e) => { e.preventDefault(); if (!draft.busy) box.classList.add('is-over'); };
  box.ondragleave = (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('is-over'); };
  box.ondrop = (e) => {
    e.preventDefault();
    box.classList.remove('is-over');
    if (draft.busy || !e.dataTransfer?.files.length) return;
    addFiles(draft, [...e.dataTransfer.files]);
    refresh();
  };
  box.onclick = (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.dataset.epcRemove) { draft.files.splice(Number(btn.dataset.epcRemove), 1); draft.error = ''; refresh(); }
    else if ('epcPick' in btn.dataset) input.click();
    else if ('epcCancel' in btn.dataset) { _drafts.delete(keyOf(kind, id)); render(); }
    else if ('epcSubmit' in btn.dataset) submit(kind, id);
  };
}

async function submit(kind, id) {
  const draft = draftOf(kind, id);
  if (draft.busy) return;
  const { onSaved, label } = _mounted;
  if (!draft.text.trim() && !draft.files.length) {
    draft.error = '请填写备注内容或添加附件';
    render();
    _mounted.host.querySelector('textarea').focus();
    return;
  }
  draft.busy = true;
  draft.error = '';
  render();
  const form = new FormData();
  form.append('comment', draft.text);
  draft.files.forEach((f) => form.append('files', f, f.name));
  try {
    const result = await (await api(`/zentao/${PATHS[kind]}/${Number(id)}/comments`, { method: 'POST', body: form })).json();
    _drafts.delete(keyOf(kind, id));
    window.showMessage?.(result.message, result.warning ? 'warning' : 'success');
    if (isMounted(kind, id)) render(); // 即使随后的刷新失败，也不会留下可再次提交的旧内容
    onSaved(result);
  } catch (err) {
    draft.busy = false;
    // 没拿到明确答复时可能已经保存，提示先核对，避免重复备注
    const unsure = !err?.status || (err.status >= 500 && !err.operationOutcome);
    draft.error = unsure ? '没有收到明确的保存结果，请先重新打开预览核对历史记录，不要直接重复提交' : err.message;
    if (isMounted(kind, id)) render();
    else window.showMessage?.(`${label} #${id} 备注提交失败：${draft.error}`, 'error');
  }
}
