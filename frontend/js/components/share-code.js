import { escapeHtml } from '../utils.js';

// 码上分享（2026-12-22，weave.css R35 .sc-*，外壳复用 R16 .atl-*）。
//   附件 → 分享码：<button data-sc-share="下载地址" data-sc-name="文件名">，手机测量大师「码上来」输码或扫码即可导入；
//   分享码 → 文件：<button data-sc-pick="#文件输入框">，取到的文件放进该输入框并触发 change，
//                  各处原有的类型 / 大小校验与上传流程不变。
// 按钮由 shareButton() / pickButton() 生成，点击在 document 捕获阶段统一处理，所以重渲染后不用重新绑定，
// 放在链接、可点击卡片里也不会误触发外层动作。一行只有一个文件时用 shareButton()，文件并排时用 shareGroup()。普通脚本用 window.OmniQAShareCode。

const API = '/api/share-code/shares';
const QR_LIB = '/static/vendor/qrcode.js?v=2.0.4';
const ICON = '<svg class="sc-ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM21 14v.01M17.5 21H14v-.5M21 17.5V21"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', '3gp': 'video/3gpp',
  pdf: 'application/pdf', json: 'application/json', csv: 'text/csv', txt: 'text/plain', zip: 'application/zip',
};
const MAX_BYTES = 200 * 1000 * 1000; // 云端单文件上限，后端另有校验；这里先拦住，免得白下载一遍
const REUSE_MARGIN_MS = 10 * 60 * 1000;

const shared = new Map(); // 下载地址 → 分享结果；有效期内再点直接给同一个码，不重复上传
let active = null;        // { root, abort, prevFocus }
let qrReady = null;

const call = (url, options) => window.OmniQAApi.api(url, options);
const extOf = (name) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; };

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (v) => String(v).padStart(2, '0');
  const day = d.toDateString() === new Date().toDateString() ? '今天' : `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${day} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function shareButton(url, name = '', { label = '分享码', className = '' } = {}) {
  return `<button type="button" class="sc-btn ${className}" data-sc-share="${escapeHtml(url)}" data-sc-name="${escapeHtml(name)}" title="为「${escapeHtml(name || '该文件')}」生成分享码，手机测量大师「码上来」直接导入" aria-label="为 ${escapeHtml(name || '该文件')} 生成分享码">${ICON}${label ? `<span>${escapeHtml(label)}</span>` : ''}</button>`;
}

// 多个文件并排时用：文件入口（一个元素）和它的分享按钮合成一个带共同边框的整体，避免看错归属
export function shareGroup(fileHtml, url, name = '', options) {
  return `<span class="sc-group">${fileHtml}${shareButton(url, name, options)}</span>`;
}

export function pickButton(selector, { label = '用分享码获取', className = '' } = {}) {
  return `<button type="button" class="sc-btn sc-btn--pick ${className}" data-sc-pick="${escapeHtml(selector)}" title="输入手机「码上分享」给出的分享码，直接取回文件">${ICON}<span>${escapeHtml(label)}</span></button>`;
}

// ── 对话框外壳 ───────────────────────────────────────────────
function close() {
  if (!active) return;
  const { root, abort, prevFocus } = active;
  active = null;
  abort.abort();
  root.remove();
  if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
}

function open(title, sub = '') {
  close();
  const root = document.createElement('div');
  root.id = 'shareCodeDialog';
  root.className = 'atl-root sc-root';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'shareCodeTitle');
  root.innerHTML = `
    <div class="atl-card atl-card--sm sc-card">
      <header class="atl-head">
        <span class="atl-icon" aria-hidden="true">${ICON}</span>
        <div class="atl-head-text"><h3 id="shareCodeTitle">${escapeHtml(title)}</h3>
          <div class="atl-sub"><span class="atl-target" data-sc-sub title="${escapeHtml(sub)}">${escapeHtml(sub)}</span></div></div>
        <button type="button" class="atl-close" data-sc-close aria-label="关闭" title="关闭（Esc）">${CLOSE}</button>
      </header>
      <div class="atl-body atl-body--form sc-body" aria-live="polite"></div>
      <footer class="atl-foot"></footer>
    </div>`;
  root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });
  root.addEventListener('click', (e) => { if (e.target.closest('[data-sc-close]')) close(); });
  const prevFocus = document.activeElement;
  document.body.appendChild(root);
  const dialog = { root, prevFocus, abort: new AbortController(), body: root.querySelector('.sc-body'), foot: root.querySelector('.atl-foot') };
  active = dialog;
  return dialog;
}

const isOpen = (dialog) => active === dialog;
const busyHtml = (text) => `<div class="sc-busy" role="status"><span class="sc-spin" aria-hidden="true"></span>${escapeHtml(text)}</div>`;

// 只作用于本对话框的键盘处理，不波及下层弹窗 / 抽屉
window.addEventListener('keydown', (e) => {
  if (!active) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  } else if (e.key === 'Enter' && !e.isComposing && e.target?.tagName === 'INPUT' && active.root.contains(e.target)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    active.foot.querySelector('[data-sc-ok]:not(:disabled)')?.click();
  }
}, true);

// ── 附件 → 分享码 ─────────────────────────────────────────────
function loadQr() {
  if (window.qrcode) return Promise.resolve();
  qrReady ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = QR_LIB;
    s.onload = resolve;
    s.onerror = () => { qrReady = null; s.remove(); reject(new Error('二维码组件加载失败')); };
    document.head.appendChild(s);
  });
  return qrReady;
}

async function drawQr(host, text) {
  try {
    await loadQr();
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    host.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
  } catch {
    host.innerHTML = '<span class="sc-hint">二维码加载失败，请直接输入分享码</span>';
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 内网 http 访问时没有 clipboard 权限，退回旧方法
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    (active?.root || document.body).appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function nameFromResponse(response) {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(response.headers.get('Content-Disposition') || '');
  try { return m ? decodeURIComponent(m[1]) : ''; } catch { return m[1]; }
}

function renderShare(dialog, url, name, r) {
  const sub = dialog.root.querySelector('[data-sc-sub]');
  sub.textContent = `${r.filename} · ${fmtSize(r.size)}`;
  sub.title = r.filename;
  dialog.body.innerHTML = `
    <div class="sc-result">
      <div class="sc-qr" role="img" aria-label="分享二维码"></div>
      <div class="sc-main">
        <span class="sc-cap">分享码</span>
        <div class="sc-code" data-sc-code>${escapeHtml(r.code)}</div>
        <span class="sc-hint">${escapeHtml(fmtTime(r.expires_at))} 前有效</span>
      </div>
    </div>
    <p class="sc-hint">手机打开测量大师「码上来」，输入分享码或扫描二维码即可导入。有效期内拿到码的人都能下载，请勿外传。</p>`;
  dialog.foot.innerHTML = `
    <button type="button" class="secondary" data-sc-redo>重新生成</button>
    <button type="button" data-sc-copy>复制分享码</button>`;
  drawQr(dialog.body.querySelector('.sc-qr'), r.qr_text);
  const copy = dialog.foot.querySelector('[data-sc-copy]');
  copy.onclick = async () => { copy.textContent = (await copyText(r.code)) ? '已复制' : '复制失败，请手动输入'; };
  dialog.foot.querySelector('[data-sc-redo]').onclick = () => { shared.delete(url); shareFile(url, name); };
  copy.focus();
}

export async function shareFile(url, name = '') {
  const dialog = open('码上分享', name);
  const hit = shared.get(url);
  if (hit && new Date(hit.expires_at).getTime() - Date.now() > REUSE_MARGIN_MS) {
    renderShare(dialog, url, name, hit);
    return;
  }
  const signal = dialog.abort.signal;
  dialog.foot.innerHTML = '<button type="button" class="secondary" data-sc-close>取消</button>';
  try {
    dialog.body.innerHTML = busyHtml('正在读取文件…');
    const response = await call(url, { signal });
    const tooBig = (n) => { if (Number(n) > MAX_BYTES) throw new Error('文件超过 200 MB，码上分享不支持'); };
    tooBig(response.headers.get('Content-Length'));
    const blob = await response.blob();
    tooBig(blob.size);
    if (!isOpen(dialog)) return;
    dialog.body.innerHTML = busyHtml(`正在上传并生成分享码（${fmtSize(blob.size)}）…`);
    const form = new FormData();
    form.append('file', blob, name || nameFromResponse(response) || 'file');
    const result = await (await call(API, { method: 'POST', body: form, signal })).json();
    shared.set(url, result);
    if (isOpen(dialog)) renderShare(dialog, url, name, result);
  } catch (err) {
    if (!isOpen(dialog)) return;
    dialog.body.innerHTML = `<p class="tod-err" role="alert">生成分享码失败：${escapeHtml(err?.message || '未知错误')}</p>`;
    dialog.foot.innerHTML = '<button type="button" class="secondary" data-sc-close>关闭</button><button type="button" data-sc-retry>重试</button>';
    dialog.foot.querySelector('[data-sc-retry]').onclick = () => shareFile(url, name);
  }
}

// ── 分享码 → 文件 ─────────────────────────────────────────────
// 允许直接粘贴二维码里的下载地址
export function parseCode(text) {
  const raw = String(text || '').trim();
  const m = /[?&]code=([0-9A-Za-z]+)/.exec(raw);
  return m ? m[1] : raw.replace(/\s+/g, '');
}

export function matchesAccept(name, accept) {
  const rules = String(accept || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (!rules.length) return true;
  const ext = extOf(name);
  const mime = MIME[ext] || '';
  return rules.some((r) => (r.startsWith('.') ? r === `.${ext}` : r.endsWith('/*') ? mime.startsWith(r.slice(0, -1)) : r === mime));
}

export function checkName(name, accept) {
  if (!name) return '请填写文件名';
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return '文件名不能包含 \\ / : * ? " < > |';
  if (!matchesAccept(name, accept)) {
    const exts = accept.split(',').map((s) => s.trim()).filter((s) => s.startsWith('.'));
    return `这里不支持该类型${exts.length ? `，可用：${exts.join(' ')}` : accept.startsWith('image') ? '，请选择图片' : '，请选择视频'}`;
  }
  return '';
}

function putIntoInput(input, file) {
  const transfer = new DataTransfer();
  if (input.multiple) [...input.files].forEach((f) => transfer.items.add(f));
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

const fieldHtml = (id, label, value, attrs = '', hint = '') => `
  <div class="tod-hours">
    <label class="tod-label" for="${id}">${label}</label>
    <div class="tod-text"><input id="${id}" type="text" autocomplete="off" spellcheck="false" value="${escapeHtml(value)}" ${attrs}></div>
    ${hint ? `<p class="tod-hint">${hint}</p>` : ''}
    <p class="tod-err" role="alert" hidden></p>
  </div>`;

export function pickFile(selector) {
  const input = document.querySelector(selector);
  if (!input || input.disabled) {
    window.showMessage?.('当前不能添加文件，请稍后再试', 'error');
    return;
  }
  const accept = input.getAttribute('accept') || '';
  const dialog = open('用分享码获取文件', '来自手机测量大师「码上分享」');
  const signal = dialog.abort.signal;
  const showErr = (text) => {
    const err = dialog.body.querySelector('.tod-err');
    if (!err) return;
    err.textContent = text;
    err.hidden = !text;
    dialog.body.querySelector('.tod-text').classList.toggle('is-invalid', !!text);
  };
  const setBusy = (button, text) => { button.disabled = !!text; button.textContent = text || button.dataset.label; };

  function askCode(value = '') {
    dialog.body.innerHTML = fieldHtml('shareCodeInput', '分享码', value, 'inputmode="text" maxlength="300" class="sc-code-input" placeholder="例如 0551"', '也可以粘贴分享二维码里的链接');
    dialog.foot.innerHTML = '<button type="button" class="secondary" data-sc-close>取消</button><button type="button" data-sc-ok data-label="查找文件">查找文件</button>';
    const field = dialog.body.querySelector('input');
    const ok = dialog.foot.querySelector('[data-sc-ok]');
    field.oninput = () => showErr('');
    ok.onclick = async () => {
      const code = parseCode(field.value);
      if (!/^[0-9A-Za-z]{4,12}$/.test(code)) { showErr('分享码应为 4 位以上的数字或字母'); field.focus(); return; }
      setBusy(ok, '查找中…');
      try {
        const info = await (await call(`${API}/${encodeURIComponent(code)}`, { signal })).json();
        if (isOpen(dialog)) confirmFile(info);
      } catch (err) {
        if (!isOpen(dialog)) return;
        setBusy(ok, '');
        showErr(err?.message || '查找失败');
        field.select();
      }
    };
    field.focus();
  }

  function confirmFile(info) {
    const cleaned = info.cloud_name && info.cloud_name !== info.filename;
    dialog.body.innerHTML = `${fieldHtml('shareCodeName', '保存为', info.filename, 'maxlength="200"', cleaned ? '已去掉手机分享时自动加的前缀，可以继续修改' : '可以修改文件名')}
      <dl class="tod-facts"><div><dt>大小</dt><dd>${fmtSize(info.size)}</dd></div>${fmtTime(info.expires_at) ? `<div><dt>有效期至</dt><dd>${escapeHtml(fmtTime(info.expires_at))}</dd></div>` : ''}</dl>`;
    dialog.foot.innerHTML = '<button type="button" class="secondary" data-sc-back>换一个码</button><button type="button" data-sc-ok data-label="获取并添加">获取并添加</button>';
    const field = dialog.body.querySelector('input');
    const ok = dialog.foot.querySelector('[data-sc-ok]');
    const validate = () => { const problem = checkName(field.value.trim(), accept); showErr(problem); return !problem; };
    field.oninput = validate;
    dialog.foot.querySelector('[data-sc-back]').onclick = () => askCode();
    ok.onclick = async () => {
      if (!validate()) { field.focus(); return; }
      const name = field.value.trim();
      setBusy(ok, '正在获取…');
      field.disabled = true;
      try {
        const blob = await (await call(`${API}/${encodeURIComponent(info.code)}/download`, { signal })).blob();
        if (!isOpen(dialog)) return;
        if (info.size && blob.size !== info.size) throw new Error('文件没有下载完整，请重试');
        // 取文件期间页面可能已重渲染，按选择器重新找一次
        const target = document.querySelector(selector);
        if (!target || target.disabled) throw new Error('上传位置已关闭，请重新打开后再试');
        close();
        putIntoInput(target, new File([blob], name, { type: MIME[extOf(name)] || 'application/octet-stream' }));
      } catch (err) {
        if (!isOpen(dialog)) return;
        setBusy(ok, '');
        field.disabled = false;
        showErr(err?.message || '获取失败');
      }
    };
    // 只选中主文件名，改名时不容易误删后缀
    field.focus();
    const dot = info.filename.lastIndexOf('.');
    field.setSelectionRange(0, dot > 0 ? dot : info.filename.length);
    validate();
  }

  askCode();
}

if (!window.OmniQAShareCode) {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-sc-share], [data-sc-pick]');
    if (!btn || btn.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    if (btn.dataset.scShare) shareFile(btn.dataset.scShare, btn.dataset.scName || '');
    else pickFile(btn.dataset.scPick);
  }, true);
  window.OmniQAShareCode = { shareButton, shareGroup, pickButton, shareFile, pickFile, parseCode, matchesAccept, checkName };
}
