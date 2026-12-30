// 富文本编辑器（2026-11-30，新建禅道 Bug 的「重现步骤」）：
// 工具栏（撤销 / 重做、段落 / 标题、加粗 / 斜体 / 下划线 / 删除线、文字色 / 背景色、有序 / 无序列表、
// 引用、代码、链接、插入图片、分隔线、清除格式、全屏）；Ctrl+V 粘贴截图 / 拖入图片自动上传；
// 粘贴网页 / Word 内容时清洗成禅道可接受的简单 HTML；点击图片可调宽度或删除。
// 样式见 weave.css R29 .rte-*。
//
//   const ed = createRichEditor(host, { value, placeholder, uploadImage, onFiles, onChange });
//   uploadImage(file) => Promise<{ src, submitSrc, fileId }>   // src 预览用，submitSrc 提交给禅道
//   onFiles(files)  // 拖进来的非图片文件（交给附件区）
//   keepFormat: true  // 编辑已有内容：保留原有排版（字体、字号、表格、视频），由后端清洗；粘贴进来的仍会清洗
//   ed.getHTML() → 提交用 HTML（图片换成 submitSrc）；ed.setHTML(html)；ed.isEmpty()；ed.pendingUploads()
import { escapeHtml } from '../utils.js';

const COLORS = ['#0f172a', '#64748b', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777'];
const MARKS = ['#fef08a', '#fde68a', '#fecaca', '#bbf7d0', '#bae6fd', '#e9d5ff', 'transparent'];
const ALLOWED = new Set(['P', 'BR', 'DIV', 'SPAN', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'STRIKE', 'DEL', 'SUB', 'SUP',
  'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'A', 'IMG', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD']);
const DROP = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'XML', 'HEAD']);
const KEEP_STYLE = ['color', 'background-color', 'text-align', 'font-weight', 'font-style', 'text-decoration'];

const I = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7z"/><path d="M7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M19 4h-9M14 20H5M15 4 9 20"/>',
  underline: '<path d="M6 4v6a6 6 0 0 0 12 0V4"/><path d="M4 20h16"/>',
  strike: '<path d="M16 6a4 4 0 0 0-4-2c-3 0-4.5 1.7-4.5 3.5 0 4.5 9 2.5 9 8 0 2-2 3.5-4.5 3.5A5 5 0 0 1 7 17"/><path d="M4 12h16"/>',
  color: '<path d="m5 18 7-14 7 14"/><path d="M8 12h8"/>',
  mark: '<path d="m9 11-6 6v3h3l6-6"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  ol: '<path d="M10 6h11M10 12h11M10 18h11"/><path d="M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
  ul: '<path d="M9 6h12M9 12h12M9 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  quote: '<path d="M3 21c3 0 7-1 7-8V5H3v8h4c0 3-1 5-4 5z"/><path d="M14 21c3 0 7-1 7-8V5h-7v8h4c0 3-1 5-4 5z"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  hr: '<path d="M3 12h18"/>',
  clear: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/><path d="m3 3 18 18"/>',
  full: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  shrink: '<path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"/>',
};
const ic = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[n]}</svg>`;

function cleanNode(node, doc) {
  // 返回清洗后的节点（或其子节点片段）；不在白名单的标签保留文字
  if (node.nodeType === 3) return doc.createTextNode(node.nodeValue);
  if (node.nodeType !== 1) return null;
  const tag = node.tagName.toUpperCase();
  if (DROP.has(tag) || tag.includes(':')) return null;
  const frag = doc.createDocumentFragment();
  const kids = () => [...node.childNodes].forEach((c) => { const n = cleanNode(c, doc); if (n) frag.appendChild(n); });
  if (!ALLOWED.has(tag)) {
    // Word / 网页的 div 结构降级成段落，font / span 等直接展开
    if (tag === 'FONT' && node.getAttribute('color')) {
      const span = doc.createElement('span');
      span.style.color = node.getAttribute('color');
      [...node.childNodes].forEach((c) => { const n = cleanNode(c, doc); if (n) span.appendChild(n); });
      return span;
    }
    kids();
    return frag;
  }
  const el = doc.createElement(tag.toLowerCase());
  if (tag === 'A') {
    const href = node.getAttribute('href') || '';
    if (/^(https?:|mailto:|\/)/i.test(href)) { el.setAttribute('href', href); el.setAttribute('target', '_blank'); }
  }
  if (tag === 'IMG') {
    const src = node.getAttribute('src') || '';
    // 粘贴内容里的外链 / base64 图片不提交（禅道看不到）；截图走剪贴板文件上传
    if (!/^(https?:|\/)/i.test(src)) return null;
    el.setAttribute('src', src);
    ['data-submit-src', 'data-file-id', 'alt'].forEach((a) => node.getAttribute(a) && el.setAttribute(a, node.getAttribute(a)));
    if (node.style?.width) el.style.width = node.style.width;
  }
  if ((tag === 'TD' || tag === 'TH')) {
    ['colspan', 'rowspan'].forEach((a) => node.getAttribute(a) && el.setAttribute(a, node.getAttribute(a)));
  }
  const style = node.style;
  if (style && tag !== 'IMG') {
    KEEP_STYLE.forEach((p) => {
      const v = style.getPropertyValue(p);
      if (v && !/url\(/i.test(v) && !(p === 'color' && /^(rgb\(0, 0, 0\)|#000000|windowtext|black)$/i.test(v))) el.style.setProperty(p, v);
    });
  }
  [...node.childNodes].forEach((c) => { const n = cleanNode(c, doc); if (n) el.appendChild(n); });
  return el;
}

export function sanitizePastedHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const out = document.createElement('div');
  [...doc.body.childNodes].forEach((c) => { const n = cleanNode(c, document); if (n) out.appendChild(n); });
  // 去掉空的 span
  out.querySelectorAll('span:not([style])').forEach((s) => s.replaceWith(...s.childNodes));
  return out.innerHTML;
}

export function createRichEditor(host, opts = {}) {
  const o = { placeholder: '', ...opts };
  let pending = 0;
  let fullscreen = false;
  let selectedImg = null;
  let savedRange = null;

  host.classList.add('rte');
  host.innerHTML = `
    <div class="rte-bar" role="toolbar" aria-label="格式">
      <button type="button" data-cmd="undo" title="撤销 (Ctrl+Z)">${ic('undo')}</button>
      <button type="button" data-cmd="redo" title="重做 (Ctrl+Y)">${ic('redo')}</button>
      <i class="rte-sep"></i>
      <select class="rte-block" title="段落格式" aria-label="段落格式">
        <option value="p">正文</option><option value="h3">标题</option><option value="h4">小标题</option><option value="pre">代码块</option>
      </select>
      <button type="button" data-cmd="bold" title="加粗 (Ctrl+B)">${ic('bold')}</button>
      <button type="button" data-cmd="italic" title="斜体 (Ctrl+I)">${ic('italic')}</button>
      <button type="button" data-cmd="underline" title="下划线 (Ctrl+U)">${ic('underline')}</button>
      <button type="button" data-cmd="strikeThrough" title="删除线">${ic('strike')}</button>
      <span class="rte-drop"><button type="button" data-pop="color" title="文字颜色">${ic('color')}<b class="rte-swatch" style="background:#dc2626"></b></button></span>
      <span class="rte-drop"><button type="button" data-pop="mark" title="背景高亮">${ic('mark')}<b class="rte-swatch" style="background:#fef08a"></b></button></span>
      <i class="rte-sep"></i>
      <button type="button" data-cmd="insertOrderedList" title="有序列表">${ic('ol')}</button>
      <button type="button" data-cmd="insertUnorderedList" title="无序列表">${ic('ul')}</button>
      <button type="button" data-cmd="quote" title="引用">${ic('quote')}</button>
      <button type="button" data-cmd="code" title="行内代码">${ic('code')}</button>
      <i class="rte-sep"></i>
      <button type="button" data-cmd="link" title="插入链接">${ic('link')}</button>
      <button type="button" data-cmd="image" title="插入图片（也可直接 Ctrl+V 粘贴截图）">${ic('image')}</button>
      <button type="button" data-cmd="insertHorizontalRule" title="分隔线">${ic('hr')}</button>
      <button type="button" data-cmd="removeFormat" title="清除格式">${ic('clear')}</button>
      <span class="rte-grow"></span>
      <span class="rte-status" aria-live="polite"></span>
      <button type="button" data-cmd="fullscreen" class="rte-full" title="全屏编辑">${ic('full')}</button>
    </div>
    <div class="rte-area" contenteditable="true" role="textbox" aria-multiline="true" spellcheck="false" data-placeholder="${escapeHtml(o.placeholder)}"></div>
    <div class="rte-imgbar" hidden>
      <button type="button" data-w="30%">小</button><button type="button" data-w="60%">中</button><button type="button" data-w="">原始</button><button type="button" data-w="del" class="rte-imgdel">删除</button>
    </div>
    <input type="file" accept="image/*" multiple hidden class="rte-file">`;
  const bar = host.querySelector('.rte-bar');
  const area = host.querySelector('.rte-area');
  const status = host.querySelector('.rte-status');
  const fileInput = host.querySelector('.rte-file');
  const imgBar = host.querySelector('.rte-imgbar');
  const blockSel = host.querySelector('.rte-block');
  let colorPop = null;

  try { document.execCommand('styleWithCSS', false, true); } catch { /* 旧浏览器忽略 */ }
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* ignore */ }

  function setStatus() {
    status.textContent = pending ? `图片上传中（${pending}）…` : '';
    host.classList.toggle('is-uploading', pending > 0);
  }
  function changed() {
    host.classList.toggle('is-empty', isEmpty());
    o.onChange?.();
  }
  function saveRange() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && area.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
  }
  function restoreRange() {
    area.focus({ preventScroll: true });
    if (!savedRange) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }
  function exec(cmd, val = null) {
    restoreRange();
    document.execCommand(cmd, false, val);
    saveRange();
    changed();
    refreshState();
  }
  function insertHTML(html) {
    restoreRange();
    document.execCommand('insertHTML', false, html);
    saveRange();
    changed();
  }

  function refreshState() {
    ['bold', 'italic', 'underline', 'strikeThrough', 'insertOrderedList', 'insertUnorderedList'].forEach((c) => {
      let on = false;
      try { on = document.queryCommandState(c); } catch { /* ignore */ }
      bar.querySelector(`[data-cmd="${c}"]`)?.classList.toggle('is-on', on);
    });
    let block = '';
    try { block = String(document.queryCommandValue('formatBlock') || '').toLowerCase(); } catch { /* ignore */ }
    blockSel.value = ['h3', 'h4', 'pre'].includes(block) ? block : 'p';
  }

  async function uploadImages(files) {
    const images = [...files].filter((f) => (f.type || '').startsWith('image/'));
    for (const file of images) {
      if (!o.uploadImage) continue;
      const ph = `rte-ph-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const preview = URL.createObjectURL(file);
      insertHTML(`<img src="${preview}" class="rte-uploading" data-ph="${ph}" alt="">`);
      pending += 1;
      setStatus();
      try {
        const info = await o.uploadImage(file);
        const img = area.querySelector(`img[data-ph="${ph}"]`);
        if (img) {
          img.removeAttribute('data-ph');
          img.classList.remove('rte-uploading');
          if (info.submitSrc) img.setAttribute('data-submit-src', info.submitSrc);
          if (info.fileId) img.setAttribute('data-file-id', String(info.fileId));
          img.alt = file.name || 'image';
        }
      } catch (err) {
        const img = area.querySelector(`img[data-ph="${ph}"]`);
        if (img) {
          const span = document.createElement('span');
          span.className = 'rte-upload-fail';
          span.textContent = `[图片上传失败：${err?.message || '未知错误'}]`;
          img.replaceWith(span);
        }
        window.showMessage?.(`图片上传失败：${err?.message || ''}`, 'error');
      } finally {
        pending -= 1;
        setStatus();
        changed();
      }
    }
  }

  function closeColorPop() { colorPop?.remove(); colorPop = null; }
  function openColorPop(btn, kind) {
    closeColorPop();
    saveRange();
    const list = kind === 'color' ? COLORS : MARKS;
    colorPop = document.createElement('div');
    colorPop.className = 'rte-colors';
    colorPop.innerHTML = list.map((c) => `<button type="button" data-c="${c}" title="${c === 'transparent' ? '无背景' : c}" style="--c:${c === 'transparent' ? '#fff' : c}">${c === 'transparent' ? '∅' : ''}</button>`).join('');
    btn.parentElement.appendChild(colorPop);
    colorPop.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      const c = ev.target.closest('[data-c]')?.dataset.c;
      if (!c) return;
      exec(kind === 'color' ? 'foreColor' : 'hiliteColor', c);
      if (c !== 'transparent') btn.querySelector('.rte-swatch').style.background = c;
      closeColorPop();
    });
  }

  bar.addEventListener('mousedown', (ev) => {
    if (ev.target.closest('select')) return;
    if (ev.target.closest('button')) ev.preventDefault(); // 保留编辑区选区
  });
  bar.addEventListener('click', async (ev) => {
    const pop = ev.target.closest('[data-pop]');
    if (pop) { colorPop ? closeColorPop() : openColorPop(pop, pop.dataset.pop); return; }
    const btn = ev.target.closest('[data-cmd]');
    if (!btn) return;
    const cmd = btn.dataset.cmd;
    if (cmd === 'fullscreen') { toggleFullscreen(); return; }
    if (cmd === 'image') { saveRange(); fileInput.click(); return; }
    if (cmd === 'quote') { exec('formatBlock', 'blockquote'); return; }
    if (cmd === 'code') {
      restoreRange();
      const text = String(window.getSelection() || '');
      insertHTML(`<code>${escapeHtml(text || '代码')}</code>&nbsp;`);
      return;
    }
    if (cmd === 'link') {
      saveRange();
      const { promptDialog } = await import('./dialog.js?v=20261130-bv-1');
      const url = await promptDialog({ title: '插入链接', label: '链接地址', value: 'http://', required: true });
      if (!url || !/^(https?:\/\/|mailto:|\/)/i.test(url.trim())) return;
      const text = String(savedRange || '').trim();
      if (text) exec('createLink', url.trim());
      else insertHTML(`<a href="${escapeHtml(url.trim())}" target="_blank">${escapeHtml(url.trim())}</a>&nbsp;`);
      return;
    }
    exec(cmd);
  });
  blockSel.addEventListener('change', () => exec('formatBlock', blockSel.value));
  fileInput.addEventListener('change', () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    restoreRange();
    uploadImages(files);
  });

  area.addEventListener('paste', (ev) => {
    const cd = ev.clipboardData;
    if (!cd) return;
    const files = [...(cd.files || [])];
    const imgs = files.filter((f) => (f.type || '').startsWith('image/'));
    if (imgs.length) {
      ev.preventDefault();
      saveRange();
      uploadImages(imgs);
      return;
    }
    const html = cd.getData('text/html');
    if (html) {
      ev.preventDefault();
      saveRange();
      insertHTML(sanitizePastedHtml(html));
      return;
    }
    const text = cd.getData('text/plain');
    if (text) {
      ev.preventDefault();
      saveRange();
      insertHTML(escapeHtml(text).replace(/\r?\n/g, '<br>'));
    }
  });
  area.addEventListener('dragover', (ev) => {
    if ([...(ev.dataTransfer?.items || [])].some((i) => i.kind === 'file')) { ev.preventDefault(); host.classList.add('is-drop'); }
  });
  area.addEventListener('dragleave', () => host.classList.remove('is-drop'));
  area.addEventListener('drop', (ev) => {
    const files = [...(ev.dataTransfer?.files || [])];
    host.classList.remove('is-drop');
    if (!files.length) return;
    ev.preventDefault();
    // 光标落到放下的位置
    const pos = document.caretRangeFromPoint?.(ev.clientX, ev.clientY);
    if (pos) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(pos); }
    saveRange();
    const imgs = files.filter((f) => (f.type || '').startsWith('image/'));
    const others = files.filter((f) => !(f.type || '').startsWith('image/'));
    if (imgs.length) uploadImages(imgs);
    if (others.length) o.onFiles?.(others);
  });
  area.addEventListener('input', changed);
  area.addEventListener('keyup', () => { saveRange(); refreshState(); });
  area.addEventListener('mouseup', () => { saveRange(); refreshState(); });
  area.addEventListener('blur', saveRange);
  area.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab' && !ev.shiftKey && (document.queryCommandState('insertOrderedList') || document.queryCommandState('insertUnorderedList'))) {
      ev.preventDefault();
      document.execCommand('indent');
    } else if (ev.key === 'Escape' && fullscreen) {
      ev.preventDefault();
      ev.stopPropagation();
      toggleFullscreen();
    }
  });

  // 图片：单击选中 → 调宽度 / 删除；双击用查看器看大图
  area.addEventListener('click', (ev) => {
    const img = ev.target.closest('img');
    area.querySelectorAll('img.is-picked').forEach((n) => n !== img && n.classList.remove('is-picked'));
    selectedImg = img || null;
    if (!img) { imgBar.hidden = true; return; }
    img.classList.add('is-picked');
    placeImgBar();
  });
  function placeImgBar() {
    if (!selectedImg || !selectedImg.isConnected) { imgBar.hidden = true; return; }
    const hr = host.getBoundingClientRect();
    const ar = area.getBoundingClientRect();
    const r = selectedImg.getBoundingClientRect();
    // 图片滚出编辑区就收起
    imgBar.hidden = r.bottom < ar.top + 8 || r.top > ar.bottom - 8;
    imgBar.style.left = `${Math.max(6, r.left - hr.left)}px`;
    imgBar.style.top = `${Math.max(ar.top - hr.top + 4, r.top - hr.top - 34)}px`;
  }
  imgBar.addEventListener('mousedown', (ev) => ev.preventDefault());
  imgBar.addEventListener('click', (ev) => {
    const w = ev.target.closest('[data-w]')?.dataset.w;
    if (w === undefined || !selectedImg) return;
    if (w === 'del') selectedImg.remove();
    else selectedImg.style.width = w;
    imgBar.hidden = true;
    selectedImg?.classList.remove('is-picked');
    selectedImg = null;
    changed();
  });
  area.addEventListener('scroll', () => { if (selectedImg) placeImgBar(); });
  document.addEventListener('mousedown', (ev) => {
    if (colorPop && !colorPop.contains(ev.target) && !ev.target.closest?.('[data-pop]')) closeColorPop();
  });

  function toggleFullscreen(force) {
    fullscreen = force === undefined ? !fullscreen : !!force;
    host.classList.toggle('is-full', fullscreen);
    const btn = bar.querySelector('[data-cmd="fullscreen"]');
    btn.innerHTML = ic(fullscreen ? 'shrink' : 'full');
    btn.title = fullscreen ? '退出全屏 (Esc)' : '全屏编辑';
    area.focus({ preventScroll: true });
  }

  function isEmpty() {
    if (area.querySelector(o.keepFormat ? 'img, video' : 'img')) return false;
    return !area.textContent.replace(/[\s​]/g, '');
  }

  function setHTML(html) {
    area.innerHTML = html || '';
    savedRange = null;
    changed();
  }

  function getHTML({ forDraft = false } = {}) {
    const clone = area.cloneNode(true);
    clone.querySelectorAll('img.rte-uploading').forEach((n) => n.remove());
    clone.querySelectorAll('.rte-upload-fail').forEach((n) => n.remove());
    if (o.keepFormat) {
      clone.querySelectorAll('video[data-submit-src], source[data-submit-src]').forEach((el) => {
        el.setAttribute('src', el.getAttribute('data-submit-src'));
        el.removeAttribute('data-submit-src');
      });
      clone.querySelectorAll('[data-hc-title]').forEach((el) => { // 悬停提示（hover-card.js）会暂时挪走 title
        if (!el.hasAttribute('title')) el.setAttribute('title', el.dataset.hcTitle);
        el.removeAttribute('data-hc-title');
      });
    }
    clone.querySelectorAll('img').forEach((img) => {
      img.classList.remove('is-picked', 'ze-img-fail');
      if (!img.getAttribute('class')) img.removeAttribute('class');
      const submit = img.getAttribute('data-submit-src');
      if (submit) img.setAttribute('src', submit);
      if (!forDraft) { img.removeAttribute('data-submit-src'); img.removeAttribute('data-file-id'); }
      if (/^blob:/.test(img.getAttribute('src') || '')) img.remove();
    });
    if (o.keepFormat) return clone.innerHTML.trim();
    // 浏览器 insertHTML 会把计算样式（letter-spacing 等）写进内联 style，统一再清洗一遍
    return sanitizePastedHtml(clone.innerHTML).trim();
  }

  setHTML(o.value || '');
  return {
    el: host,
    area,
    getHTML,
    setHTML,
    isEmpty,
    pendingUploads: () => pending,
    focus() { area.focus(); },
    setFullscreen: toggleFullscreen,
    isFullscreen: () => fullscreen,
    uploadImages,
  };
}
