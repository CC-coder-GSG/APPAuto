// 模拟接收机 ·「运行监控」分区（2026-12-23，从笔记本 GUI 移植）
// 链路和视频诊断由接收机状态推算；通信日志按序号增量读取，只在本页打开时读。
import { keepFocusHtml } from './simulator-dom.js?v=20261223-2';

const LOG_MS = 1000;
const KEEP = 2000;       // 页面里最多保留的行数
const NOT_TRUTH = '—';

export function createMonitor(ctx) {
  const { S, esc, query, currentReceiver, getPath, setHtml } = ctx;
  const $ = (id) => document.getElementById(id);
  const F = { receiver: true, software: true, mine: true, time: true, follow: true, text: '' };
  let rows = []; let last = 0; let device = null; let loading = false; let askedAt = 0; let error = ''; let clearedAt = 0; let revision = 0;

  function html() {
    const check = (name, label) => `<label class="sim-check"><input type="checkbox" data-sim-mon="${name}" ${F[name] ? 'checked' : ''}>${label}</label>`;
    return `<div class="sim-cards">
      <section class="sim-card sim-group"><header class="sim-group-head"><h3>链路状态</h3></header><dl class="sim-kv" id="simMonLinks"></dl></section>
      <section class="sim-card sim-group"><header class="sim-group-head"><h3>视频诊断</h3></header><div id="simMonVideo"></div></section>
      <section class="sim-card sim-group sim-group--wide"><header class="sim-group-head"><h3>通信日志</h3><div class="sim-head-tools">
        <input type="text" class="sim-search" id="simMonSearch" placeholder="筛选内容" autocomplete="off" value="${esc(F.text)}"><button type="button" class="secondary" data-sim-monop="clear">清空显示</button></div></header>
        <div class="sim-logbar">${check('receiver', '接收机')}${check('software', '软件')}${check('mine', '只看这台接收机')}${check('time', '显示时间')}${check('follow', '自动滚动')}<span class="sim-hint" id="simMonCount"></span></div>
        <div class="sim-commlog" id="simMonLog" tabindex="0" role="log" aria-live="off" aria-label="通信日志"></div></section></div>`;
  }

  function links(r) {
    const connections = r.connections || [];
    const link = (role) => {
      const peers = connections.filter((c) => c.role === role);
      if (r.enabled === false) return ['已停用', 'warn'];
      if (!peers.length) return ['等待连接', 'muted'];
      return [`已连接 ${[...new Set(peers.map((c) => c.host + (c.port != null ? `:${c.port}` : '')))].join('、')}`, 'ok'];
    };
    const camera = (name) => { const s = link(`camera-${name}`); return s[1] === 'ok' && !(r.cameras || {})[`${name}_enabled`] ? ['已连接，视觉未开启', 'warn'] : s; };
    const active = Object.entries(r.capture || {}).filter(([, s]) => s.connected).map(([name, s]) => `${name === 'bottom' ? '底部' : '侧面'}：${s.peer || '手机'}，${s.active ? '实时' : '等待视频'}`);
    const capture = r.enabled !== false && active.length ? [active.join('；'), 'ok'] : link('capture');
    const c = r.coordinate || {};
    const fixed = (v, n) => (typeof v === 'number' ? v.toFixed(n) : NOT_TRUTH);
    const type = (getPath(S.schema, 'readouts') || []).find((x) => x.state === 'coordinate.position_type');
    return [['主连接', ...link('main')], ['底部相机', ...camera('bottom')], ['侧面相机', ...camera('side')], ['手机采集', ...capture],
      ['当前坐标', `${fixed(c.latitude, 9)}°，${fixed(c.longitude, 9)}°，正常高 ${fixed(c.ellipsoid_height - c.undulation, 3)} m`, ''],
      ['解类型', (type && type.map && type.map[String(c.position_type)]) || String(c.position_type ?? NOT_TRUTH), '']];
  }

  // 与 GUI 同一判据：实时画面优先（允许借用另一路），其次文件，再次等待
  function videoRow(r, name) {
    const video = getPath(r, 'configuration.video') || {};
    const sources = r.video_sources || r.capture || {};
    const other = name === 'bottom' ? 'side' : 'bottom';
    const borrowed = video.share_live_video && !(sources[name] || {}).active && (sources[other] || {}).active;
    const from = borrowed ? other : name;
    const live = sources[from] || {};
    const connected = (r.connections || []).some((c) => c.role === `camera-${name}`);
    const enabled = !!(r.cameras || {})[`${name}_enabled`] && r.enabled !== false;
    if (connected && enabled && live.active) {
      const host = live.platform === 'host';
      const rotation = host ? 0 : (video.live_rotations || {})[from === 'bottom' ? 1 : 2] || 0;
      return [`${host ? '笔记本摄像头' : '手机采集'}${borrowed ? `（借用${other === 'bottom' ? '底部' : '侧面'}画面）` : ''}`, `${live.width}×${live.height}，${live.fps} fps`, `${rotation}°`, '已就绪'];
    }
    if (connected && enabled && video[name]) return ['视频文件', '本地 H.264', `${video[name].rotation}°`, '本地码流'];
    const text = r.enabled === false ? '已停用' : connected && enabled ? '没有可用画面' : connected ? '等待开启相机' : '等待连接';
    return [text, NOT_TRUTH, NOT_TRUTH, NOT_TRUTH];
  }

  function update() {
    const r = currentReceiver();
    if (!$('simMonLog') || !r) return;
    setHtml($('simMonLinks'), links(r).map(([k, v, tone]) => `<dt>${k}</dt><dd class="${tone ? `is-${tone}` : ''}">${esc(v)}</dd>`).join(''));
    keepFocusHtml($('simMonVideo'), `<div class="sim-tablewrap"><table class="sim-table"><thead><tr><th>相机</th><th>画面来源</th><th>画面参数</th><th>旋转</th><th>关键帧</th></tr></thead><tbody>${[['bottom', '底部'], ['side', '侧面']].map(([name, label]) => `<tr><th>${label}</th>${videoRow(r, name).map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    poll();
    renderLog();
  }

  function poll() {
    if (device !== S.deviceId) { device = S.deviceId; rows = []; last = 0; error = ''; askedAt = 0; revision += 1; }
    if (loading || Date.now() - askedAt < LOG_MS) return;
    const from = device;
    loading = true; askedAt = Date.now();
    query('service_log', { after: last, limit: 1000 }).then((res) => {
      if (from !== S.deviceId) return;
      error = res.ok ? '' : res.error;
      if (res.ok) {
        // 服务重启后序号从头开始：把旧内容留着，从新序号继续
        last = res.data.last;
        if (res.data.lines.length) { rows = [...rows, ...res.data.lines].slice(-KEEP); revision += 1; }
      }
    }).finally(() => { loading = false; renderLog(); });
  }

  let drawn = '';
  function renderLog() {
    const box = $('simMonLog');
    if (!box) return;
    const key = [revision, S.receiverId, JSON.stringify(F), clearedAt, error].join('|');
    if (box.childElementCount && drawn === key) return;
    // 正在选中日志文字（准备复制）时先不重画
    const picked = window.getSelection();
    if (box.childElementCount && picked && !picked.isCollapsed && box.contains(picked.anchorNode)) return;
    drawn = key;
    const words = F.text.trim().toLowerCase();
    const scope = /^\[([A-Za-z0-9_-]+)\] (?=\[)/;
    const shown = rows.filter((row) => {
      if (row.at <= clearedAt || !F[row.source === 'software' ? 'software' : 'receiver']) return false;
      const owner = scope.exec(row.text);
      return !(F.mine && owner && owner[1] !== S.receiverId) && (!words || row.text.toLowerCase().includes(words));
    });
    const stamp = (at) => { const d = new Date(at * 1000); return `${d.toLocaleTimeString('zh-CN', { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`; };
    const top = box.scrollTop;
    box.innerHTML = shown.map((row) => `<div class="${row.source === 'software' ? 'is-software' : ''}">${F.time ? `<time>${stamp(row.at)}</time>` : ''}<b>${row.source === 'software' ? '软件' : '接收机'}</b><span>${esc(row.text)}</span></div>`).join('')
      || `<p class="sim-hint">${esc(error || (rows.length ? '没有符合条件的日志' : '还没有日志'))}</p>`;
    box.scrollTop = F.follow ? box.scrollHeight : top;
    $('simMonCount').textContent = error ? `读取失败：${error}` : `显示 ${shown.length} 行`;
  }

  function onClick(e) {
    if (!e.target.closest('[data-sim-monop="clear"]')) return false;
    clearedAt = rows.length ? rows[rows.length - 1].at : 0;
    renderLog();
    return true;
  }
  function onInput(e) {
    if (e.target.id !== 'simMonSearch') return false;
    F.text = e.target.value; renderLog();
    return true;
  }
  function onChange(e) {
    if (e.target.id === 'simMonSearch') return true;
    const name = e.target.dataset.simMon;
    if (!name) return false;
    F[name] = e.target.checked; renderLog();
    return true;
  }

  return { html, update, onClick, onInput, onChange };
}
