// 模拟接收机 ·「卫星」分区（2026-12-23，从笔记本 GUI 移植）
// 逐星编辑天空图：在本页改成草稿，点「应用到接收机」才整体下发。在线轨道由笔记本联网下载并按接收机坐标计算。
import { keepFocusHtml } from './simulator-dom.js?v=20261223-2';

const SCHEMA = 'surveymaster-satellite-scene/v1';
const SLOTS = [0, 1, 2, 3, 4, 5];
const MAX = 255;
const ONLINE_TIMEOUT_MS = 150000;

export function createSatellites(ctx) {
  const { S, esc, toast, send, query, confirmDialog, currentReceiver, getPath } = ctx;
  const $ = (id) => document.getElementById(id);
  let catalog = null; let catalogDevice = null; let loading = false; let retryAt = 0; let catalogError = '';
  const V = {};
  function reset() { Object.assign(V, { draft: null, hold: null, selected: null, form: null, notice: '', error: '', busy: '', job: (V.job || 0) + 1 }); }
  reset();

  const live = () => getPath(currentReceiver(), 'configuration.satellites') || [];
  function list() {
    if (V.draft) return V.draft;
    // 刚应用完、新状态还没同步回来时，先显示已应用的那份
    if (V.hold && Date.now() < V.hold.until && JSON.stringify(live()) === V.hold.before) return V.hold.list;
    V.hold = null;
    return live();
  }
  const systemOf = (name) => catalog.systems.find((s) => s.name === name);
  const idOf = (sat) => {
    const system = systemOf(sat.system);
    return system ? system.prefix + String(sat.receiver_prn - system.start + 1).padStart(2, '0') : sat.receiver_prn;
  };
  const snr = (sat) => Math.max(0, ...sat.signal_strengths);
  const edit = (next) => { V.draft = next; V.hold = null; V.error = ''; };

  function html() {
    return `<div class="sim-cards">
      <section class="sim-card sim-group"><header class="sim-group-head"><h3>天空图</h3><span class="sim-hint" id="simSatCount"></span></header>
        <div id="simSatSky" class="sim-sky"></div></section>
      <section class="sim-card sim-group"><header class="sim-group-head"><h3>编辑卫星</h3></header><div id="simSatForm"></div></section>
      <section class="sim-card sim-group sim-group--wide"><header class="sim-group-head"><h3>卫星列表</h3><div class="sim-head-tools">
        <button type="button" class="secondary" data-sim-sat="defaults">内置样例</button><button type="button" class="secondary" data-sim-sat="online" id="simSatOnline">在线轨道</button>
        <button type="button" class="secondary" data-sim-sat="import">导入</button><button type="button" class="secondary" data-sim-sat="export">导出</button>
        <input type="file" id="simSatFile" accept=".json,application/json" hidden></div></header>
        <p class="sim-hint">在线轨道由笔记本联网下载，按这台接收机当前的坐标和时间计算。高度角低于 0° 的卫星不会输出。</p>
        <div id="simSatNotice"></div><div id="simSatTable"></div>
        <div class="sim-applybar" id="simSatBar"><span class="sim-applybar-tip">有未应用的修改</span>
          <button type="button" class="secondary" data-sim-sat="revert">放弃修改</button><button type="button" data-sim-sat="apply">应用到接收机</button></div>
      </section></div>`;
  }

  function loadCatalog() {
    if (catalogDevice !== S.deviceId) { catalog = null; catalogDevice = S.deviceId; retryAt = 0; }
    if (catalog || loading || Date.now() < retryAt) return;
    const device = S.deviceId;
    loading = true;
    query('satellite_catalog').then((res) => {
      if (device !== S.deviceId) return;
      if (res.ok) { catalog = res.data; catalogError = ''; } else { catalogError = res.error; retryAt = Date.now() + 3000; }
    }).finally(() => { loading = false; update(); });
  }

  function update() {
    if (!$('simSatTable') || !currentReceiver()) return;
    loadCatalog();
    if (!catalog) { keepFocusHtml($('simSatTable'), `<p class="sim-hint ${catalogError ? 'is-bad' : ''}">${esc(catalogError || '正在读取卫星目录…')}</p>`); return; }
    const sats = [...list()].sort((a, b) => a.receiver_prn - b.receiver_prn);
    if (V.selected != null && !sats.some((s) => s.receiver_prn === V.selected)) V.selected = null;
    const on = sats.filter((s) => s.enabled && s.elevation >= 0).length;
    keepFocusHtml($('simSatCount'), `输出 ${on} / 共 ${sats.length} 颗`);
    renderSky(sats);
    if (!$('simSatForm').firstElementChild) renderForm();
    keepFocusHtml($('simSatTable'), `<div class="sim-tablewrap is-tall"><table class="sim-table"><thead><tr><th>编号</th><th>星座</th><th>方位角</th><th>高度角</th><th>最高 SNR</th><th>输出</th><th></th></tr></thead><tbody>
      ${sats.map((s) => `<tr class="${s.receiver_prn === V.selected ? 'is-changed' : ''}"><th><button type="button" class="sim-linkbtn" data-sim-k="sat:${s.receiver_prn}" data-sim-sat="select" data-value="${s.receiver_prn}">${esc(idOf(s))}</button></th>
        <td>${esc(s.system)}${s.name && s.name !== idOf(s) ? `<small>${esc(s.name)}</small>` : ''}</td><td>${Number(s.azimuth).toFixed(1)}°</td><td>${Number(s.elevation).toFixed(1)}°</td><td>${snr(s)}</td>
        <td><input type="checkbox" data-sim-k="saton:${s.receiver_prn}" data-sim-saton="${s.receiver_prn}" ${s.enabled ? 'checked' : ''} aria-label="输出 ${esc(idOf(s))}"></td>
        <td class="sim-ops"><button type="button" class="sim-linkbtn" data-sim-sat="delete" data-value="${s.receiver_prn}">删除</button></td></tr>`).join('') || '<tr><td colspan="7">没有卫星。可以用内置样例、在线轨道或逐颗新增。</td></tr>'}</tbody></table></div>`);
    keepFocusHtml($('simSatNotice'), `${V.busy ? `<p class="sim-note">${esc(V.busy)}</p>` : ''}${V.notice ? `<p class="sim-note">${esc(V.notice)}</p>` : ''}${V.error ? `<p class="sim-group-error" role="alert">${esc(V.error)}</p>` : ''}`);
    $('simSatOnline').disabled = !!V.busy;
    $('simSatBar').classList.toggle('is-dirty', !!V.draft);
  }

  // 与 GUI 一致：半径 =（90 − 高度角）/ 90，正上方为北
  function renderSky(sats) {
    const c = 160; const r = 132;
    const point = (az, el) => { const d = ((90 - el) / 90) * r; const a = (az * Math.PI) / 180; return [c + d * Math.sin(a), c - d * Math.cos(a)].map((v) => v.toFixed(1)); };
    keepFocusHtml($('simSatSky'), `<svg viewBox="0 0 320 320" role="group" aria-label="天空图，点卫星可编辑">
      <circle cx="${c}" cy="${c}" r="${r}" class="sim-ring"/>${[30, 60].map((el) => `<circle cx="${c}" cy="${c}" r="${((90 - el) / 90) * r}" class="sim-grid"/><text x="${c + 3}" y="${c - ((90 - el) / 90) * r - 3}" class="sim-sky-el">${el}°</text>`).join('')}
      <line x1="${c - r}" y1="${c}" x2="${c + r}" y2="${c}" class="sim-grid"/><line x1="${c}" y1="${c - r}" x2="${c}" y2="${c + r}" class="sim-grid"/>
      <text x="${c}" y="18" class="sim-dial-label">北</text><text x="${c}" y="309" class="sim-dial-label">南</text><text x="308" y="${c + 4}" class="sim-dial-label">东</text><text x="12" y="${c + 4}" class="sim-dial-label">西</text>
      ${sats.filter((s) => s.elevation >= 0).map((s) => { const [x, y] = point(s.azimuth, s.elevation); return `<g class="sim-sat ${s.enabled ? '' : 'is-off'} ${s.receiver_prn === V.selected ? 'is-selected' : ''}" data-sim-sat="select" data-value="${s.receiver_prn}"><title>${esc(idOf(s))} 方位 ${Number(s.azimuth).toFixed(1)}° 高度 ${Number(s.elevation).toFixed(1)}°${s.enabled ? '' : '（不输出）'}</title><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${(Number(y) + 3).toFixed(1)}">${esc(idOf(s))}</text></g>`; }).join('')}
    </svg>`);
  }

  function blank() { return { system: 'GPS', slot: 1, azimuth: 0, elevation: 45, name: '', enabled: true, snr: [45, 43, 41, 0, 0, 0] }; }

  // 表单只在选中 / 清空时重画，不随轮询重画，避免打断输入
  function renderForm() {
    const sat = list().find((s) => s.receiver_prn === V.selected);
    const f = sat ? { system: sat.system, slot: sat.receiver_prn - systemOf(sat.system).start + 1, azimuth: sat.azimuth, elevation: sat.elevation, name: sat.name, enabled: sat.enabled, snr: sat.signal_strengths } : blank();
    const number = (id, label, value, unit = '', extra = '') => `<div class="sim-field"><label class="sim-field-top" for="simSat-${id}"><span class="sim-field-label">${label}${unit ? `<em>${unit}</em>` : ''}</span></label><input type="number" id="simSat-${id}" ${extra} value="${esc(value)}"></div>`;
    $('simSatForm').innerHTML = `<div class="sim-fields">
      <div class="sim-field"><label class="sim-field-top" for="simSat-system"><span class="sim-field-label">星座</span></label><select id="simSat-system">${catalog.systems.map((s) => `<option value="${s.name}" ${s.name === f.system ? 'selected' : ''}>${s.name}（${s.prefix}）</option>`).join('')}</select></div>
      ${number('slot', '星座内序号', f.slot, '', 'min="1" step="1"')}${number('azimuth', '方位角', f.azimuth, '°', 'min="0" max="359.999" step="any"')}${number('elevation', '高度角', f.elevation, '°', 'min="-90" max="90" step="any"')}
      <div class="sim-field is-wide"><span class="sim-field-label">六个频点的 SNR（0 表示没有这个频点）</span><div class="sim-snr">${SLOTS.map((i) => `<input type="number" min="0" max="255" step="1" id="simSat-snr${i}" aria-label="频点 ${i + 1} SNR" value="${esc(f.snr[i])}">`).join('')}</div></div>
      <div class="sim-field"><label class="sim-field-top" for="simSat-name"><span class="sim-field-label">名称</span></label><input type="text" id="simSat-name" maxlength="80" placeholder="可留空" value="${esc(f.name)}"></div>
      <label class="sim-field is-bool"><span class="sim-field-label">输出到接收机</span><span class="sim-switch"><input type="checkbox" role="switch" id="simSat-enabled" ${f.enabled ? 'checked' : ''}><span></span></span></label></div>
      <p class="sim-group-error" id="simSatFormError" role="alert" hidden></p>
      <div class="sim-actions"><button type="button" class="secondary" data-sim-sat="upsert">${sat ? '更新这颗卫星' : '新增卫星'}</button>${sat ? '<button type="button" class="secondary" data-sim-sat="new">改为新增</button>' : ''}</div>`;
  }

  // 统一检查一颗卫星；来自表单和导入文件的都走这里
  function normalize(raw) {
    const system = raw && systemOf(String(raw.system).toUpperCase());
    if (!system) return { error: '星座无效' };
    const prn = Number(raw.receiver_prn);
    if (!Number.isInteger(prn) || prn < system.start || prn >= system.start + system.slots) return { error: `${system.name} 的序号要在 1–${system.slots} 之间` };
    const azimuth = Number(raw.azimuth); const elevation = Number(raw.elevation);
    if (raw.azimuth === '' || raw.azimuth == null || !(azimuth >= 0 && azimuth < 360)) return { error: '方位角要在 0–360° 之间（不含 360）' };
    if (raw.elevation === '' || raw.elevation == null || !(elevation >= -90 && elevation <= 90)) return { error: '高度角要在 −90° 到 90° 之间' };
    const six = (values) => Array.isArray(values) && values.length === 6 && values.every((v) => Number.isInteger(v) && v >= 0 && v <= 255);
    if (!six(raw.signal_strengths)) return { error: 'SNR 要填六个 0–255 的整数' };
    if (raw.signal_flags != null && !six(raw.signal_flags)) return { error: '信号标志无效' };
    const sat = { system: system.name, receiver_prn: prn, azimuth, elevation, enabled: raw.enabled !== false, name: String(raw.name || '').slice(0, 80), signal_strengths: raw.signal_strengths };
    if (raw.signal_flags != null) sat.signal_flags = raw.signal_flags;
    if (Number.isInteger(raw.catalog_id) && raw.catalog_id > 0) sat.catalog_id = raw.catalog_id;
    return { sat };
  }

  function upsert() {
    const value = (id) => $(`simSat-${id}`).value.trim();
    const system = systemOf(value('system'));
    const slot = value('slot');
    const old = list().find((s) => s.receiver_prn === V.selected);
    const { sat, error } = normalize({ system: system.name, receiver_prn: slot === '' ? NaN : system.start + Number(slot) - 1, azimuth: value('azimuth'), elevation: value('elevation'),
      signal_strengths: SLOTS.map((i) => (value(`snr${i}`) === '' ? NaN : Number(value(`snr${i}`)))), name: value('name'), enabled: $('simSat-enabled').checked, catalog_id: old && old.catalog_id });
    const box = $('simSatFormError');
    const next = sat && [...list().filter((s) => s.receiver_prn !== sat.receiver_prn && s.receiver_prn !== V.selected), sat];
    const problem = error || (next.length > MAX ? `最多 ${MAX} 颗卫星` : V.selected !== sat.receiver_prn && list().some((s) => s.receiver_prn === sat.receiver_prn) ? `${idOf(sat)} 已存在，请先删除它或换一个序号` : '');
    box.hidden = !problem; box.textContent = problem;
    if (problem) return;
    edit(next);
    V.selected = sat.receiver_prn;
    renderForm(); update();
  }

  function replace(sats, notice = '') { edit(sats); V.notice = notice; V.selected = null; renderForm(); update(); }
  async function confirmReplace() {
    return !V.draft || confirmDialog({ title: '替换卫星列表', message: '当前未应用的修改会被替换掉，确定继续？', okText: '替换' });
  }

  async function online() {
    if (V.busy || !(await confirmReplace())) return;
    const c = currentReceiver().coordinate;
    const args = { latitude: c.latitude, longitude: c.longitude, height: c.ellipsoid_height };
    const job = ++V.job;
    const deadline = Date.now() + ONLINE_TIMEOUT_MS;
    V.busy = '笔记本正在下载轨道并计算天空图，通常需要几秒到一分钟…'; V.notice = ''; V.error = '';
    update();
    let res;
    do {
      res = await query('satellite_online', args);
      if (job !== V.job) return;
      if (res.ok && res.data.pending) await new Promise((r) => setTimeout(r, 1000));
    } while (job === V.job && res.ok && res.data.pending && Date.now() < deadline);
    if (job !== V.job) return;
    V.busy = '';
    if (!res.ok || res.data.pending) { V.error = `在线轨道获取失败：${res.ok ? '下载超时，请稍后再试' : res.error}`; update(); return; }
    const { satellites, missing, stale } = res.data;
    const notes = ['已按当前坐标和时间计算，地平线 5° 以上的卫星默认输出。'];
    if (missing.length) notes.push(`没有取到 ${missing.join('、')} 的轨道，这些星座本次没有卫星；稍后再点一次只会补取缺少的。`);
    if (stale.length) notes.push(`${stale.join('、')} 下载失败，用的是较早的缓存。`);
    replace(satellites, notes.join(''));
  }

  async function importFile(file) {
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('文件过大');
      const data = JSON.parse(await file.text());
      const rows = Array.isArray(data) ? data : data && data.satellites;
      if (!Array.isArray(rows)) throw new Error('文件里没有卫星列表');
      if (rows.length > MAX) throw new Error(`最多 ${MAX} 颗卫星`);
      const sats = rows.map((row, i) => { const { sat, error } = normalize(row); if (error) throw new Error(`第 ${i + 1} 颗：${error}`); return sat; });
      if (new Set(sats.map((s) => s.receiver_prn)).size !== sats.length) throw new Error('有重复的卫星');
      if (await confirmReplace()) replace(sats, `已读入 ${sats.length} 颗卫星，确认后点「应用到接收机」。`);
    } catch (err) {
      V.error = `导入失败：${err instanceof SyntaxError ? '不是合法的 JSON 文件' : err.message}`; update();
    }
  }

  function exportFile() {
    const satellites = list();
    const url = URL.createObjectURL(new Blob([JSON.stringify({ schema: SCHEMA, satellites }, null, 2)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `satellites-${S.receiverId}.json` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function apply(button) {
    const sent = V.draft; const receiverId = S.receiverId; const before = JSON.stringify(live());
    if (!sent) return;
    button.disabled = true;
    const res = await send({ satellites: sent }, { quiet: true });
    button.disabled = false;
    if (receiverId !== S.receiverId) return;
    if (res.ok === false) { V.error = `没有应用：${res.error}`; update(); return; }
    V.error = ''; V.notice = '';
    // 等待回执期间又改过的话，保留新的草稿
    if (V.draft === sent) { V.draft = null; V.hold = { list: sent, before, until: Date.now() + 4000 }; }
    toast('卫星已应用'); update();
  }

  async function onClick(e) {
    const el = e.target.closest('[data-sim-sat]');
    if (!el) return false;
    if (!catalog) return true;
    const prn = Number(el.dataset.value);
    switch (el.dataset.simSat) {
      case 'select': V.selected = prn; renderForm(); update(); break;
      case 'new': V.selected = null; renderForm(); update(); break;
      case 'upsert': upsert(); break;
      case 'delete': edit(list().filter((s) => s.receiver_prn !== prn)); if (V.selected === prn) { V.selected = null; renderForm(); } update(); break;
      case 'defaults': if (await confirmReplace()) replace(catalog.defaults); break;
      case 'online': online(); break;
      case 'import': $('simSatFile').click(); break;
      case 'export': exportFile(); break;
      case 'revert': V.draft = null; V.notice = ''; V.error = ''; renderForm(); update(); break;
      case 'apply': apply(el); break;
      default: return false;
    }
    return true;
  }

  function onChange(e) {
    const t = e.target;
    if (t.id === 'simSatFile') { importFile(t.files[0]); t.value = ''; return true; }
    if (t.dataset.simSaton) {
      edit(list().map((s) => (s.receiver_prn === Number(t.dataset.simSaton) ? { ...s, enabled: t.checked } : s)));
      if (V.selected === Number(t.dataset.simSaton)) renderForm();
      update();
      return true;
    }
    return String(t.id).startsWith('simSat-');
  }

  return { html, update, reset, dirtyNames: () => (V.draft ? ['卫星'] : []), onClick, onChange };
}
