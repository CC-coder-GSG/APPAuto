import { api } from '../api.js';
import { escapeHtml } from '../utils.js';

// 视频附件在线播放（2026-12-24，weave.css R37 .vp-*）。
//   播放入口：<button data-video-play="附件下载地址" data-video-name="文件名">，由 playButton() 生成，
//   点击在 document 捕获阶段统一处理，重渲染后不用重新绑定；普通脚本用 window.OmniQAVideo。
//   播放地址：POST /api/media/play 用下载地址换带时限的取流地址，支持拖动进度，不整段下载到浏览器。

// 浏览器有可能解码的格式，与后端 media_service.VIDEO_MIME 保持一致；avi / wmv / flv 浏览器一律放不了，仍走下载
const PLAYABLE = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv', 'ogg', 'mkv', '3gp']);
const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICON = {
  play: svg('<path d="M7 4.5v15l12-7.5z"/>'),
  down: svg('<path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/>'),
  close: svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
};

let active = null; // { root, abort, prevFocus }

export function isVideo(name) {
  const m = /\.([0-9a-z]+)$/i.exec(String(name || '').trim());
  return !!m && PLAYABLE.has(m[1].toLowerCase());
}

/** 播放按钮；label 传空串时只有图标 */
export function playButton(url, name, { label = '播放', className = 'vp-btn' } = {}) {
  return `<button type="button" class="${className}" data-video-play="${escapeHtml(url)}" data-video-name="${escapeHtml(name)}" title="在线播放：${escapeHtml(name)}" aria-label="在线播放 ${escapeHtml(name)}">${ICON.play}${label ? `<span>${escapeHtml(label)}</span>` : ''}</button>`;
}

/** 附件画廊里的视频封面：与图片缩略图同尺寸，点击播放 */
export function videoTile(url, name, note = '') {
  return `<button type="button" class="vp-tile" data-video-play="${escapeHtml(url)}" data-video-name="${escapeHtml(name)}" title="在线播放：${escapeHtml(name)}" aria-label="在线播放 ${escapeHtml(name)}"><i>${ICON.play}</i>${note ? `<small>${escapeHtml(note)}</small>` : ''}</button>`;
}

export function closeVideo() {
  if (!active) return;
  const { root, abort, prevFocus } = active;
  active = null;
  abort.abort();
  const video = root.querySelector('video');
  if (video) { video.pause(); video.removeAttribute('src'); video.load(); } // 立即断开取流连接
  root.remove();
  if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
}

export function openVideo(url, name = '视频') {
  closeVideo();
  const root = document.createElement('div');
  root.id = 'omniqaVideoPlayer';
  root.className = 'vp-root';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', `播放视频 ${name}`);
  root.innerHTML = `
    <header class="vp-bar">
      <span class="vp-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
      <a class="vp-act" data-vp-download hidden>${ICON.down}<span>下载</span></a>
      <button type="button" class="vp-act" data-vp-close aria-label="关闭播放" title="关闭（Esc）">${ICON.close}</button>
    </header>
    <div class="vp-stage">
      <video controls playsinline preload="metadata" hidden></video>
      <div class="vp-state" role="status"></div>
    </div>`;
  const session = { root, abort: new AbortController(), prevFocus: document.activeElement };
  active = session;
  document.body.appendChild(root);
  const video = root.querySelector('video');
  const state = root.querySelector('.vp-state');
  const download = root.querySelector('[data-vp-download]');
  const live = () => active === session;
  let resumeAt = 0;
  let pressedOn = null;
  let pressing = false;

  const showState = (html) => { state.innerHTML = html; state.hidden = !html; };
  const fail = (title, detail, retry = true) => {
    if (!live()) return;
    if (video.currentTime) resumeAt = video.currentTime;
    video.pause();
    video.hidden = true;
    showState(`<strong>${escapeHtml(title)}</strong><p>${escapeHtml(detail)}</p>${retry ? '<button type="button" data-vp-retry>重试</button>' : ''}`);
    state.setAttribute('role', 'alert');
    state.querySelector('[data-vp-retry]')?.addEventListener('click', start);
  };
  const undecodable = () => fail('浏览器无法解码这个视频', '可能是当前浏览器不支持它的编码（常见于 H.265），也可能是文件不完整。请下载后用本地播放器打开。', false);

  async function start() {
    state.setAttribute('role', 'status');
    showState('<span class="vp-spin" aria-hidden="true"></span><p>正在准备视频…</p>');
    root.querySelector('[data-vp-close]').focus({ preventScroll: true });
    try {
      const res = await api('/api/media/play', { method: 'POST', body: { url, name }, signal: session.abort.signal });
      const src = (await res.json()).url;
      if (!live()) return;
      download.href = `${src}?download=1`;
      download.hidden = false;
      video.src = src;
    } catch (err) {
      fail('视频打开失败', err?.message || '未知错误');
    }
  }

  // 浏览器录屏生成的 webm 没写时长，进度条拖不动：先跳到末尾让浏览器算出时长，再回到原位置
  const measure = () => new Promise((resolve) => {
    if (video.duration !== Infinity) { resolve(); return; }
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      video.currentTime = 0;
      resolve();
    };
    const timer = setTimeout(done, 8000); // 算不出来也照常播放
    video.addEventListener('seeked', done);
    video.currentTime = 1e9;
  });

  video.addEventListener('loadedmetadata', async () => {
    if (!live()) return;
    if (!video.videoWidth) { undecodable(); return; } // 只有声音没有画面：画面编码不支持
    await measure();
    if (!live() || video.error) return;
    if (resumeAt) video.currentTime = resumeAt;
    showState('');
    video.hidden = false;
    video.focus({ preventScroll: true }); // 空格播放 / 暂停、方向键快进快退由浏览器处理
    video.play().catch(() => {});         // 不允许自动播放时停在首帧，等用户点
  });
  video.addEventListener('error', () => {
    if (!live() || !video.getAttribute('src')) return;
    const code = video.error?.code;
    // 3 = 解码失败；4 = 地址或格式不支持，也可能是票据失效 / 缓存已清理，用一次小请求区分
    if (code === 3) { undecodable(); return; }
    fetch(video.src, { headers: { Range: 'bytes=0-0' }, signal: session.abort.signal }).then(async (r) => {
      if (r.ok) undecodable();
      else fail('视频播放中断', (await r.json().catch(() => ({}))).detail || `读取失败（HTTP ${r.status}）`);
    }).catch(() => fail('视频播放中断', '网络连接中断，请重试'));
  });
  // 残缺文件（只有文件头）读完也不报错：读取已停而仍没有画面信息，按无法播放处理
  video.addEventListener('suspend', () => setTimeout(() => {
    if (live() && video.getAttribute('src') && video.readyState === 0 && video.networkState === HTMLMediaElement.NETWORK_IDLE) undecodable();
  }, 1500));
  root.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
  // 拖进度条时在画面外松手，click 会落在空白处：按下和松开都在空白处才算点空白关闭
  root.addEventListener('pointerdown', (e) => { pressedOn = e.target; pressing = true; });
  // 点过进度条、播放、音量后，焦点停在浏览器自带控件内部，按键不会传给页面，Esc 关不掉：操作完把焦点还给视频
  const refocus = () => { if (live() && !pressing && !video.hidden && document.activeElement === video) video.focus({ preventScroll: true }); };
  ['pointerup', 'pointercancel'].forEach((type) => window.addEventListener(type, () => { pressing = false; }, { capture: true, signal: session.abort.signal }));
  ['seeked', 'play', 'pause', 'volumechange', 'ratechange'].forEach((type) => video.addEventListener(type, () => setTimeout(refocus)));
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-vp-close]') || (e.target.classList.contains('vp-stage') && pressedOn === e.target)) closeVideo();
  });
  start();
}

// 键盘只作用于播放器，不波及下层预览弹窗 / 抽屉
window.addEventListener('keydown', (e) => {
  if (!active) return;
  if (e.key === 'Escape') {
    if (document.fullscreenElement) return; // 先退出全屏
    e.preventDefault();
    e.stopImmediatePropagation();
    closeVideo();
  } else if (e.key === 'Tab') {
    const items = [...active.root.querySelectorAll('a[href], button, video')].filter((el) => el.getClientRects().length);
    const next = items.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1);
    if (next >= 0 && next < items.length) return;
    e.preventDefault();
    items[next < 0 ? items.length - 1 : 0]?.focus();
  }
}, true);

if (!window.OmniQAVideo) {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-video-play]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    openVideo(btn.dataset.videoPlay, btn.dataset.videoName || undefined);
  }, true);
  window.OmniQAVideo = { isVideo, playButton, videoTile, openVideo, closeVideo };
}
