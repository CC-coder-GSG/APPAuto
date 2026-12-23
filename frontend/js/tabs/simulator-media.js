// 模拟接收机 ·「素材与视频」分区（2026-12-23，从笔记本 GUI 移植）
// 坐标素材 / 相机文件只能从笔记本 media 目录里选；本机摄像头由笔记本检测。启动参数（监听地址等）仍在笔记本上改。
import { keepFocusHtml } from './simulator-dom.js?v=20261223-2';

const ROTATIONS = [[0, '不旋转'], [90, '顺时针 90°'], [180, '旋转 180°'], [270, '逆时针 90°']];
const STREAMS = [['bottom', '底部相机', 1, 270], ['side', '侧面相机', 2, 0]]; // 名称、实时流编号、文件默认方向（与 GUI 相同）

export function createMedia(ctx) {
  const { S, esc, toast, send, query, confirmDialog, currentReceiver, getPath } = ctx;
  const $ = (id) => document.getElementById(id);
  let files = null; let filesDevice = null; let folder = ''; let filesError = ''; let filesAt = 0; let loading = false;
  let cameras = null; let scan = 0; let scanning = false; let scanNote = '';
  const V = {};
  function reset() { Object.assign(V, { position: '', camera: {}, host: null, hostDevice: '', errors: {}, busy: '' }); }
  reset();

  const config = () => getPath(currentReceiver(), 'configuration') || {};
  const base = (path) => String(path || '').split(/[\\/]/).pop();
  const same = (a, b) => String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase();
  const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const error = (name) => (V.errors[name] ? `<p class="sim-group-error" role="alert">${esc(V.errors[name])}</p>` : '');

  function html() {
    return `<div class="sim-cards">
      <section class="sim-card sim-group" id="simMdPosition"></section>
      <section class="sim-card sim-group" id="simMdVideo"></section>
      <section class="sim-card sim-group" id="simMdHost"></section>
      <section class="sim-card sim-group" id="simMdRotation"></section></div>`;
  }

  function loadFiles(force = false) {
    if (filesDevice !== S.deviceId) { files = null; cameras = null; scan += 1; scanning = false; scanNote = ''; filesDevice = S.deviceId; filesAt = 0; }
    if (loading || (!force && Date.now() - filesAt < (files ? 15000 : 3000))) return;
    const device = S.deviceId;
    loading = true; filesAt = Date.now();
    query('media_files').then((res) => {
      if (device !== S.deviceId) return;
      if (res.ok) { files = res.data.files; folder = res.data.folder; filesError = ''; } else filesError = res.error;
      if (force) toast(res.ok ? '文件列表已刷新' : res.error, res.ok ? 'success' : 'error');
    }).finally(() => { loading = false; update(); });
  }

  function fileOptions(kind, selected, placeholder) {
    const rows = (files || []).filter((f) => f.kind === kind);
    const known = !selected || rows.some((f) => same(f.path, selected));
    return `<option value="">${placeholder}</option>${known ? '' : `<option value="${esc(selected)}" selected>${esc(base(selected))}</option>`}${rows.map((f) => `<option value="${esc(f.path)}" ${same(f.path, selected) ? 'selected' : ''}>${esc(f.name)}（${f.folder ? `${esc(f.folder)}，` : ''}${size(f.size)}）</option>`).join('')}`;
  }
  const rotationOptions = (value) => ROTATIONS.map(([v, label]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${label}</option>`).join('');
  const field = (id, label, control, wide = true) => `<div class="sim-field ${wide ? 'is-wide' : ''}"><label class="sim-field-top" for="${id}"><span class="sim-field-label">${label}</span></label>${control}</div>`;
  const selectOf = (id, options, extra = '') => `<select id="${id}" data-sim-k="${id}" ${extra}>${options}</select>`;

  function update() {
    if (!$('simMdPosition') || !currentReceiver()) return;
    loadFiles();
    const video = config().video || {};
    renderPosition();
    renderVideo(video);
    renderHost(video);
    renderRotation(video);
  }

  function renderPosition() {
    const c = config();
    const replay = c.replay || {};
    const now = replay.pure ? `文件纯回放：${base(replay.source)}` : c.position_override ? '手动坐标' : replay.source ? `按素材输出：${base(replay.source)}` : '没有素材，使用合成坐标';
    const chosen = V.position;
    const busy = V.busy === 'position' ? 'disabled' : '';
    keepFocusHtml($('simMdPosition'), `<header class="sim-group-head"><h3>坐标素材</h3><button type="button" class="sim-linkbtn" data-sim-md="refresh">刷新文件列表</button></header>
      <p class="sim-upgrade-text">当前：${esc(now)}</p>
      <p class="sim-hint ${filesError ? 'is-bad' : ''}">${filesError ? esc(filesError) : files ? `可选的是笔记本 ${esc(folder)} 目录里的 SMTR、CNB 和 H.264 文件，把新文件放进去再刷新即可。` : '正在读取文件列表…'}</p>
      <div class="sim-fields">${field('simMdPos', 'SMTR / CNB 文件', selectOf('simMdPos', fileOptions('position', chosen, '请选择文件')))}</div>
      ${error('position')}
      <div class="sim-actions"><div class="sim-actions-btns">
        <button type="button" data-sim-md="source" ${chosen ? busy : 'disabled'}>作为坐标来源</button>
        <button type="button" class="secondary" data-sim-md="replay" ${chosen ? busy : 'disabled'}>纯回放</button>
        <button type="button" class="secondary" data-sim-md="handshake" ${/\.smtr$/i.test(chosen) ? busy : 'disabled title="需要选择 SMTR 文件"'}>作为抓包身份</button></div></div>
      <p class="sim-hint sim-idgap">作为坐标来源：按文件里的轨迹输出坐标，其他设置照常生效。纯回放：原样回放文件，并清掉手动设置的坐标、差分和姿态；之后应用一次坐标即可退出。</p>`);
  }

  const cameraDraft = (name, video) => V.camera[name] || { path: video[name] ? video[name].path : '', rotation: video[name] ? video[name].rotation : STREAMS.find((s) => s[0] === name)[3] };
  function renderVideo(video) {
    const fps = V.camera.fps != null ? V.camera.fps : ((video.bottom || video.side || {}).fps || getPath(config(), 'args.fps') || 30);
    const dirty = !!Object.keys(V.camera).length;
    keepFocusHtml($('simMdVideo'), `<header class="sim-group-head"><h3>相机视频文件</h3></header>
      <p class="sim-hint">没有手机采集或本机摄像头画面时，向测量大师播放这里选的 H.264 文件。</p>
      <div class="sim-fields">${STREAMS.map(([name, label]) => { const d = cameraDraft(name, video); return field(`simMd-${name}`, label, selectOf(`simMd-${name}`, fileOptions('video', d.path, '不使用文件'), `data-sim-mdcam="${name}:path"`)) + field(`simMd-${name}-rot`, `${label}文件方向`, selectOf(`simMd-${name}-rot`, rotationOptions(d.rotation), `data-sim-mdcam="${name}:rotation"`), false); }).join('')}
        ${field('simMd-fps', '视频帧率', `<input type="number" min="1" max="60" step="1" id="simMd-fps" data-sim-k="simMd-fps" data-sim-mdcam="fps" value="${esc(fps)}">`, false)}</div>
      ${error('video')}
      <div class="sim-applybar ${dirty ? 'is-dirty' : ''}"><span class="sim-applybar-tip">有未应用的修改</span><button type="button" class="secondary" data-sim-md="video-revert">放弃修改</button><button type="button" data-sim-md="video-apply" ${V.busy === 'video' ? 'disabled' : ''}>应用</button></div>`);
  }

  const cameraKey = (c) => (c ? JSON.stringify([c.backend, c.identifier]) : '');
  function renderHost(video) {
    const current = video.host_camera;
    const host = V.host == null ? !!current : V.host;
    const status = (currentReceiver() || {}).host_camera || {};
    const chosen = V.hostDevice || cameraKey(current) || cameraKey((cameras || [])[0]);
    const all = [...(cameras || [])];
    if (current && !all.some((c) => cameraKey(c) === cameraKey(current))) all.push({ ...current, missing: !!cameras });
    const dirty = host !== !!current || (host && !!current && chosen !== cameraKey(current));
    const radio = (value, label) => `<button type="button" role="radio" aria-checked="${host === value}" data-sim-md="host-mode" data-value="${value ? 1 : ''}">${label}</button>`;
    keepFocusHtml($('simMdHost'), `<header class="sim-group-head"><h3>实时画面来源</h3></header>
      <div class="sim-choice is-segmented" role="radiogroup" aria-label="实时画面来源">${radio(false, '手机采集')}${radio(true, '笔记本摄像头')}</div>
      ${host ? `<div class="sim-fields sim-idgap">${field('simMdCam', '摄像头', selectOf('simMdCam', all.map((c) => `<option value="${esc(cameraKey(c))}" ${cameraKey(c) === chosen ? 'selected' : ''}>${esc(c.name)}${c.missing ? '（未检测到）' : ''}</option>`).join('') || '<option value="">没有可用的摄像头</option>'))}</div>
        <p class="sim-hint sim-idgap">${esc(scanNote || '点「检测摄像头」列出笔记本上的摄像头。')}</p>` : '<p class="sim-hint sim-idgap">由采集手机把画面推送给模拟器。</p>'}
      <p class="sim-hint ${status.state === 'error' ? 'is-bad' : ''}">状态：${esc([status.name, status.detail].filter(Boolean).join(' · ') || '等待开启视觉')}</p>
      ${error('host')}
      <div class="sim-actions"><div class="sim-actions-btns">${host ? `<button type="button" class="secondary" data-sim-md="scan" ${scanning ? 'disabled' : ''}>${scanning ? '正在检测…' : '检测摄像头'}</button>` : ''}<button type="button" data-sim-md="host-apply" ${dirty && V.busy !== 'host' ? '' : 'disabled'}>应用</button></div></div>`);
  }

  function renderRotation(video) {
    const rotations = video.live_rotations || {};
    keepFocusHtml($('simMdRotation'), `<header class="sim-group-head"><h3>手机采集画面方向</h3><span class="sim-mode-tag" title="修改后立即下发到接收机">即时生效</span></header>
      <p class="sim-hint">画面在测量大师里横竖不对时，在这里旋转。笔记本摄像头的画面不受影响。</p>
      <div class="sim-fields">${STREAMS.map(([name, label, id]) => field(`simMd-${name}-live`, label, selectOf(`simMd-${name}-live`, rotationOptions(rotations[id] || 0), `data-sim-mdlive="${name}"`), false)).join('')}</div>${error('rotation')}`);
  }

  async function scanCameras() {
    const token = ++scan;
    const deadline = Date.now() + 30000;
    scanning = true; scanNote = '正在检测笔记本上的摄像头…'; update();
    let res;
    do {
      res = await query('camera_devices');
      if (token !== scan) return;
      if (res.ok && res.data.pending) await new Promise((r) => setTimeout(r, 700));
    } while (token === scan && res.ok && res.data.pending && Date.now() < deadline);
    if (token !== scan) return;
    scanning = false;
    if (res.ok && !res.data.pending) {
      cameras = res.data.cameras;
      scanNote = cameras.length ? `发现 ${cameras.length} 个摄像头，开启视觉时才会真正打开。` : '没有检测到摄像头，接上 USB 摄像头后再检测。';
    } else scanNote = `检测失败：${res.ok ? '超时，请重试' : res.error}`;
    update();
  }

  async function run(name, payload, done) {
    const receiverId = S.receiverId;
    V.busy = name; delete V.errors[name]; update();
    const res = await send(payload, { quiet: true });
    if (receiverId !== S.receiverId) return false;
    V.busy = '';
    if (res.ok === false) V.errors[name] = res.error;
    else toast(res.ok ? done : '已提交，笔记本还在处理');
    update();
    return res.ok !== false;
  }

  async function applyVideo() {
    const video = config().video || {};
    const fps = V.camera.fps != null ? Number(V.camera.fps) : ((video.bottom || video.side || {}).fps || getPath(config(), 'args.fps') || 30);
    if (!Number.isInteger(fps) || fps < 1 || fps > 60) { V.errors.video = '视频帧率请输入 1–60 的整数'; update(); return; }
    const sent = V.camera;
    const next = {};
    STREAMS.forEach(([name]) => {
      const d = cameraDraft(name, video);
      next[name] = d.path ? { path: d.path, message_id: getPath(config(), `profile.protocol.${name}_camera.message_id`), width: 1280, height: 720, fps, loop: true, rotation: d.rotation } : null;
    });
    if (await run('video', { video: next }, '相机文件已应用') && V.camera === sent) V.camera = {};
  }

  async function onClick(e) {
    const el = e.target.closest('[data-sim-md]');
    if (!el) return false;
    const path = V.position;
    switch (el.dataset.simMd) {
      case 'refresh': loadFiles(true); break;
      case 'source': run('position', { position_source_file: path }, '坐标来源已切换'); break;
      case 'replay':
        if (await confirmDialog({ title: '切换到纯回放', message: `将原样回放「${base(path)}」，手动设置的坐标、差分、姿态和卫星会被文件内容代替。确定切换？`, okText: '开始回放' })) run('position', { activate_replay_file: path }, '已开始回放');
        break;
      case 'handshake':
        if (await confirmDialog({ title: '使用抓包身份', message: `接收机会改用「${base(path)}」里的型号、SN 和能力应答，手机可能会断开重连。确定切换？`, okText: '切换' })) run('position', { identity_mode: 'capture', handshake_file: path }, '已切换到抓包身份');
        break;
      case 'video-revert': V.camera = {}; delete V.errors.video; update(); break;
      case 'video-apply': applyVideo(); break;
      case 'host-mode': V.host = !!el.dataset.value; delete V.errors.host; update(); if (V.host && !cameras && !scanning) scanCameras(); break;
      case 'scan': scanCameras(); break;
      case 'host-apply': {
        const current = (config().video || {}).host_camera;
        const host = V.host == null ? !!current : V.host;
        const key = V.hostDevice || cameraKey(current) || cameraKey((cameras || [])[0]);
        const device = [...(cameras || []), current].find((c) => c && cameraKey(c) === key);
        if (host && !device) { V.errors.host = '请先检测并选择一个摄像头'; update(); break; }
        await run('host', { video: { host_camera: host ? { backend: device.backend, identifier: device.identifier, name: device.name } : null } }, '画面来源已切换');
        break;
      }
      default: return false;
    }
    return true;
  }

  function onInput(e) { return !!(e.target.dataset.simMdcam || e.target.dataset.simMdlive || /^simMd/.test(e.target.id)); }

  function onChange(e) {
    const t = e.target;
    if (t.id === 'simMdPos') { V.position = t.value; delete V.errors.position; update(); return true; }
    if (t.id === 'simMdCam') { V.hostDevice = t.value; update(); return true; }
    if (t.dataset.simMdlive) { run('rotation', { [`${t.dataset.simMdlive}_live_rotation`]: Number(t.value) }, '画面方向已修改'); return true; }
    const ref = t.dataset.simMdcam;
    if (!ref) return false;
    const [name, key] = ref.split(':');
    if (name === 'fps') V.camera = { ...V.camera, fps: t.value };
    else V.camera = { ...V.camera, [name]: { ...cameraDraft(name, config().video || {}), [key]: key === 'rotation' ? Number(t.value) : t.value } };
    delete V.errors.video;
    update();
    return true;
  }

  return { html, update, reset, dirtyNames: () => (Object.keys(V.camera).length ? ['相机视频文件'] : []), onClick, onInput, onChange };
}
