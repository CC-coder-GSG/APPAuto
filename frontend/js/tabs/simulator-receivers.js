// 模拟接收机 ·「虚拟接收机」管理视图（2026-12-23，从笔记本 GUI 移植）
// 新建 / 复制 / 命名 / 绑定 IP / 启停 / 删除，以及手机之间的参数复制、持续跟随、共同修改。
// 所有成员可用；改到别人占用的接收机时先确认接管。开放独立端口会在笔记本上监听新端口，仅管理员可用。
// 场景：把全部接收机存成笔记本上的一个命名文件；载入、删除和覆盖会影响所有人，仅管理员可用。
import { keepFocusHtml } from './simulator-dom.js?v=20261223-2';

const ROLES = { main: '主连接', bottom: '底部相机', side: '侧面相机', position: '位置' };
const MODES = ['复制一次', '持续跟随', '共同修改'];
const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;
const validIp = (v) => IPV4.test(v) && v.split('.').every((n) => Number(n) <= 255);

export function createReceivers(ctx) {
  const { S, esc, toast, manage, confirmDialog, formDialog, promptDialog, receivers, sortReceivers, matchReceiver, receiverName } = ctx;
  const V = { search: '', showOffline: false, sync: { mode: MODES[0], source: '', targets: [], fields: [], offsets: { east_offset: 0, north_offset: 0, up_offset: 0 }, error: '' } };
  let scenes = null; let scenesDevice = null; let scenesError = ''; let scenesAt = 0; let scenesLoading = false; let sceneBusy = false;
  const $ = (id) => document.getElementById(id);
  const adminOnly = () => (S.me && S.me.is_admin ? '' : 'disabled title="仅管理员可操作"');
  const byId = (id) => receivers().find((r) => r.id === id);
  const label = (id) => { const r = byId(id); return r ? receiverName(r) : id; };

  function html() {
    return `<div class="sim-manage">
      <section class="sim-card sim-group">
        <header class="sim-group-head"><h3>接收机列表</h3><div class="sim-head-tools">
          <input type="text" class="sim-search" id="simMgSearch" data-sim-k="mgSearch" placeholder="搜索 IP、名称、型号或 SN" autocomplete="off" value="${esc(V.search)}">
          <button type="button" data-sim-mg="create">新建接收机</button></div></header>
        <p class="sim-hint">手机连上模拟器后会自动出现一台。需要提前准备配置时，可以先新建并绑定手机 IP。</p>
        <div id="simMgList"></div>
      </section>
      <section class="sim-card sim-group" id="simMgPending" hidden></section>
      <section class="sim-card sim-group" id="simMgSync"></section>
      <section class="sim-card sim-group" id="simMgLinks"></section>
      <section class="sim-card sim-group" id="simMgScenes"></section>
      <section class="sim-card sim-group"><header class="sim-group-head"><h3>最近操作</h3></header><ol id="simLog" class="sim-log"></ol></section>
    </div>`;
  }

  function update() {
    if (!$('simMgList')) return;
    renderList();
    renderPending();
    renderSync();
    renderLinks();
    renderScenes();
  }

  function statusOf(r) {
    if (r.enabled === false) return ['已停用', 'is-warn'];
    if (r.online) return ['在线', 'is-ok'];
    return [r.last_host ? '未连接' : '待连接', 'is-off'];
  }

  function rowHtml(r) {
    const [text, tone] = statusOf(r);
    const claim = ((S.detail && S.detail.claims) || {})[r.id];
    const connections = r.connections || [];
    const op = (name, title, extra = '') => `<button type="button" class="sim-linkbtn" data-sim-mg="${name}" data-id="${esc(r.id)}" ${extra}>${title}</button>`;
    return `<tr><td><span class="sim-chip ${tone}">${text}</span></td>
      <th>${esc(receiverName(r))}${claim ? `<small>${esc(claim.user_name)} 在操作</small>` : ''}</th>
      <td>${esc(r.last_host || '—')}</td><td>${esc(r.name || '')}<small>SN ${esc(r.serial || '—')}</small></td>
      <td>${connections.length ? `<span title="${esc(connections.map((c) => `${ROLES[c.role] || c.role} ${c.host || ''} → ${c.local_ip || ''}:${c.port || ''}`).join('\n'))}">${connections.length} 路</span>` : '—'}</td>
      <td class="sim-ops"><button type="button" class="sim-linkbtn" data-sim-mg="open" data-id="${esc(r.id)}">去操作</button>
        ${op('rename', '命名')}${op('bind', '绑定 IP')}${op('clone', '复制')}${op(r.enabled === false ? 'start' : 'stop', r.enabled === false ? '启用' : '停用')}${op('endpoint', '独立端口', adminOnly())}${r.id === 'R01' ? '' : op('delete', '删除')}</td></tr>`;
  }

  function renderList() {
    const list = sortReceivers(receivers().filter((r) => matchReceiver(r, V.search)));
    const online = list.filter((r) => r.online);
    const offline = list.filter((r) => !r.online);
    const expand = V.showOffline || !!V.search.trim() || !online.length;
    keepFocusHtml($('simMgList'), `<div class="sim-tablewrap"><table class="sim-table"><thead><tr><th>状态</th><th>名称 / 编号</th><th>手机 IP</th><th>型号</th><th>连接</th><th>操作</th></tr></thead><tbody>
      ${online.map(rowHtml).join('')}
      ${offline.length && online.length && !V.search.trim() ? `<tr class="sim-fold"><td colspan="6"><button type="button" class="sim-linkbtn" data-sim-mg="toggle-offline">${expand ? '收起' : '显示'}未连接的 ${offline.length} 台</button></td></tr>` : ''}
      ${expand ? offline.map(rowHtml).join('') : ''}
      ${list.length ? '' : '<tr><td colspan="6">没有匹配的接收机</td></tr>'}</tbody></table></div>`);
  }

  function options(selected, placeholder) {
    return `${placeholder ? `<option value="">${placeholder}</option>` : ''}${sortReceivers(receivers()).map((r) => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${r.online ? '● ' : '○ '}${esc(r.last_host ? `${r.last_host}  ${receiverName(r)}` : receiverName(r))}</option>`).join('')}`;
  }

  function renderPending() {
    const box = $('simMgPending');
    const pending = Object.entries((S.state && S.state.pending_auxiliary) || {});
    box.hidden = !pending.length;
    keepFocusHtml(box, pending.length ? `<header class="sim-group-head"><h3>待归属的辅助通道</h3></header>
      <p class="sim-hint">这些相机或位置连接分不清属于哪台接收机，请手动指定。</p>
      <ul class="sim-links">${pending.map(([session, p]) => `<li><span>${esc(p.host)}:${esc(p.port)} · ${esc(ROLES[p.role] || p.role)}</span>
        <select data-sim-k="pend:${esc(session)}" data-sim-pend="${esc(session)}" aria-label="归属接收机">${options('', '选择接收机')}</select></li>`).join('')}</ul>` : '');
  }

  function renderSync() {
    const box = $('simMgSync');
    const cat = ctx.catalog();
    if (!cat) {
      if (ctx.supportsQuery()) ctx.loadCatalog().then((ok) => { if (ok) update(); });
      keepFocusHtml(box, `<header class="sim-group-head"><h3>参数同步与关联</h3></header><p class="sim-hint">${ctx.supportsQuery() ? '正在读取参数清单…' : esc(ctx.updateNotice)}</p>`);
      return;
    }
    const s = V.sync;
    if (!byId(s.source)) s.source = '';
    s.targets = s.targets.filter((id) => byId(id) && id !== s.source);
    const chip = (kind, value, text, on) => `<button type="button" role="checkbox" aria-checked="${on}" data-sim-mg="${kind}" data-value="${esc(value)}">${esc(text)}</button>`;
    const others = sortReceivers(receivers().filter((r) => r.id !== s.source));
    keepFocusHtml(box, `<header class="sim-group-head"><h3>参数同步与关联</h3></header>
      <div class="sim-choice is-segmented" role="radiogroup" aria-label="同步方式">${MODES.map((m) => `<button type="button" role="radio" aria-checked="${m === s.mode}" data-sim-mg="mode" data-value="${m}">${m}</button>`).join('')}</div>
      <p class="sim-hint sim-idgap">${esc(cat.associations[s.mode])}</p>
      <div class="sim-fields">
        <div class="sim-field is-wide"><label class="sim-field-top" for="simMgSource"><span class="sim-field-label">来源手机</span></label><select id="simMgSource" data-sim-k="source">${options(s.source, '请选择')}</select></div>
        <div class="sim-field is-wide"><span class="sim-field-label">目标手机</span><div class="sim-choice is-chips is-scroll">${others.map((r) => chip('target', r.id, `${r.online ? '● ' : '○ '}${r.last_host || ''} ${receiverName(r)}`.trim(), s.targets.includes(r.id))).join('') || '<span class="sim-hint">没有其他接收机</span>'}</div></div>
        <div class="sim-field is-wide"><span class="sim-field-label">要同步的参数</span><div class="sim-choice is-chips">${Object.entries(cat.domains).map(([k, v]) => chip('field', k, v, s.fields.includes(k))).join('')}</div></div>
        ${s.mode === '持续跟随' && s.fields.includes('position') ? [['east_offset', '东向偏移'], ['north_offset', '北向偏移'], ['up_offset', '高程偏移']].map(([k, v]) => `<div class="sim-field"><label class="sim-field-top" for="simMg-${k}"><span class="sim-field-label">${v}<em>m</em></span></label><input type="number" step="any" id="simMg-${k}" data-sim-k="off:${k}" data-sim-off="${k}" value="${esc(s.offsets[k])}"></div>`).join('') : ''}
      </div>
      ${s.error ? `<p class="sim-group-error" role="alert">${esc(s.error)}</p>` : ''}
      <div class="sim-actions"><button type="button" data-sim-mg="associate">${s.mode === '复制一次' ? '复制参数' : '建立关联'}</button></div>`);
  }

  // 共同修改在底层也是一组「跟随」：能对上某个组的归到组里，解除时整组解除
  function relationships() {
    const links = (S.state && S.state.links) || [];
    const groups = (S.state && S.state.groups) || {};
    const out = Object.entries(groups).map(([name, g]) => ({
      kind: '共同修改', source: g.controller, targets: g.members.filter((m) => m !== g.controller), fields: g.fields, operation: { operation: 'ungroup', name } }));
    const domain = (f) => f.split('.')[0];
    links.forEach((l) => {
      const grouped = Object.values(groups).some((g) => g.controller === l.source && g.members.includes(l.target) && l.fields.every((f) => g.fields.some((x) => x === f || x === domain(f))));
      if (grouped) return;
      const offset = [['东', l.east_offset], ['北', l.north_offset], ['高', l.up_offset]].filter(([, v]) => v).map(([k, v]) => `${k} ${v} m`).join('，');
      out.push({ kind: '持续跟随', source: l.source, targets: [l.target], fields: l.fields, offset, operation: { operation: 'unlink', target: l.target, fields: l.fields } });
    });
    return out;
  }

  let shown = [];
  function renderLinks() {
    const cat = ctx.catalog();
    shown = relationships();
    const names = (fields) => [...new Set(fields.map((f) => (cat && cat.domains[f.split('.')[0]]) || f))].join('、');
    keepFocusHtml($('simMgLinks'), `<header class="sim-group-head"><h3>当前关联</h3></header>${shown.length ? `<ul class="sim-links">${shown.map((r, i) => `<li>
      <b>${r.kind}</b><span>${esc(label(r.source))} ${r.kind === '共同修改' ? '⇄' : '→'} ${esc(r.targets.map(label).join('、'))}<small>${esc(names(r.fields))}${r.offset ? `；偏移 ${esc(r.offset)}` : ''}</small></span>
      <button type="button" class="secondary" data-sim-mg="unlink" data-value="${i}">解除</button></li>`).join('')}</ul>` : '<p class="sim-hint">还没有持续关联</p>'}`);
  }

  function loadScenes(force = false) {
    if (scenesDevice !== S.deviceId) { scenes = null; scenesDevice = S.deviceId; scenesAt = 0; }
    if (scenesLoading || (!force && Date.now() - scenesAt < (scenes ? 15000 : 3000))) return;
    const device = S.deviceId;
    scenesLoading = true; scenesAt = Date.now();
    ctx.query('scene_list').then((res) => {
      if (device !== S.deviceId) return;
      if (res.ok) { scenes = res.data.scenes; scenesError = ''; } else scenesError = res.error;
    }).finally(() => { scenesLoading = false; update(); });
  }

  function renderScenes() {
    const box = $('simMgScenes');
    const ready = ctx.supports('services');
    if (ready) loadScenes();
    const time = (at) => new Date(at * 1000).toLocaleString('zh-CN', { hour12: false });
    keepFocusHtml(box, `<header class="sim-group-head"><h3>场景</h3><div class="sim-head-tools">${ready ? `<button type="button" data-sim-mg="scene-save" ${sceneBusy ? 'disabled' : ''}>保存当前场景</button>` : ''}</div></header>
      <p class="sim-hint">场景包含全部接收机的参数和关联，保存在笔记本上。载入场景会替换现有的全部接收机，需要先断开所有手机。</p>
      ${!ready ? `<p class="sim-hint">${esc(ctx.updateNotice)}</p>` : scenesError ? `<p class="sim-hint is-bad">${esc(scenesError)}</p>` : !scenes ? '<p class="sim-hint">正在读取场景…</p>'
        : scenes.length ? `<ul class="sim-links">${scenes.map((s, i) => `<li><span>${esc(s.name)}<small>${esc(time(s.modified))}</small></span>
          <button type="button" class="secondary" data-sim-mg="scene-load" data-value="${i}" ${sceneBusy ? 'disabled' : adminOnly()}>载入</button><button type="button" class="secondary" data-sim-mg="scene-delete" data-value="${i}" ${sceneBusy ? 'disabled' : adminOnly()}>删除</button></li>`).join('')}</ul>` : '<p class="sim-hint">还没有保存过场景</p>'}`);
  }

  async function runScene(operation, done) {
    sceneBusy = true; renderScenes();
    const res = await manage(operation);
    sceneBusy = false;
    if (res.ok === false) toast(res.error, 'error'); else toast(res.ok ? done : '已提交，笔记本还在处理');
    loadScenes(true); renderScenes();
  }

  async function saveScene() {
    const admin = S.me && S.me.is_admin;
    const exists = (v) => (scenes || []).some((s) => s.name.toLowerCase() === v.trim().toLowerCase());
    const name = await promptDialog({ title: '保存当前场景', label: '场景名称', placeholder: '如 回归测试-双机', validate: (v) => {
      const text = v.trim();
      if (!text || [...text].length > 60) return '名称需要 1–60 个字';
      if (/[\\/:*?"<>|]/.test(text) || /^\.|\.$/.test(text)) return '名称不能包含 \\ / : * ? " < > |，也不能以点开头或结尾';
      return !admin && exists(text) ? '同名场景已存在，请换个名称' : '';
    } });
    if (!name) return;
    const operation = { operation: 'save_scene', name: name.trim() };
    if (exists(name)) {
      if (!(await confirmDialog({ title: '覆盖场景', message: `「${name.trim()}」已存在，保存后原来的内容不能恢复。`, okText: '覆盖', danger: true }))) return;
      operation.overwrite = true;
    }
    runScene(operation, '场景已保存');
  }

  // ── 操作 ──
  async function run(operation, done) {
    const res = await manage(operation);
    if (res.ok === false) { toast(res.error, 'error'); return false; }
    if (done) toast(done);
    return true;
  }

  const nameRule = (v) => ([...v].length > 80 ? '名称最多 80 个字' : '');

  async function create(source) {
    const from = source && byId(source);
    const values = await formDialog({
      title: from ? '复制为新的接收机' : '新建接收机', okText: '创建',
      message: from ? `新接收机会带上「${receiverName(from)}」的全部参数。` : '手机连接后会自动创建接收机，这里用于提前准备配置。',
      fields: [
        { name: 'name', label: '名称', required: false, placeholder: '可留空', validate: nameRule },
        { name: 'host', label: '手机 IP', required: false, placeholder: '可留空，如 192.168.1.23', validate: (v) => (!v ? '' : !validIp(v) ? '请输入有效的 IP 地址' : receivers().some((r) => r.last_host === v) ? '这个 IP 已经有接收机了' : '') },
        { name: 'id', label: '编号', required: false, placeholder: '留空自动分配', validate: (v) => (!v ? '' : !/^[A-Za-z0-9_-]{1,40}$/.test(v) ? '请用 1–40 位字母、数字、下划线或短横线' : byId(v) ? '这个编号已存在' : '') },
      ],
    });
    if (!values) return;
    const operation = { operation: 'create', name: values.name || '', host: values.host || '' };
    if (values.id) operation.id = values.id;
    if (from) operation.source = from.id;
    if (await run(operation, from ? '已复制' : '已新建')) V.showOffline = true;
  }

  async function associate() {
    const s = V.sync;
    s.error = !s.source ? '请选择来源手机' : !s.targets.length ? '请选择至少一台目标手机' : !s.fields.length ? '请选择要同步的参数' : '';
    if (s.error) { renderSync(); return; }
    const base = { source: s.source, targets: s.targets, fields: s.fields };
    const operation = s.mode === '复制一次' ? { operation: 'copy', ...base }
      : s.mode === '持续跟随' ? { operation: 'link_many', ...base, offsets: s.fields.includes('position') ? s.offsets : { east_offset: 0, north_offset: 0, up_offset: 0 } }
        : { operation: 'group', name: `sync-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, members: [s.source, ...s.targets], controller: s.source, fields: s.fields, writable: 'any' };
    const res = await manage(operation);
    s.error = res.ok === false ? res.error : '';
    if (res.ok !== false) { toast(s.mode === '复制一次' ? '参数已复制' : '关联已建立'); s.targets = []; }
    renderSync();
  }

  async function onClick(e) {
    const el = e.target.closest('[data-sim-mg]');
    if (!el) return false;
    const { id, value } = el.dataset;
    const r = id && byId(id);
    const s = V.sync;
    const toggle = (list, item) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
    switch (el.dataset.simMg) {
      case 'open': ctx.openConsole(id); break;
      case 'toggle-offline': V.showOffline = !V.showOffline; renderList(); break;
      case 'create': create(); break;
      case 'clone': create(id); break;
      case 'rename': {
        const custom = receiverName(r) === r.id ? '' : r.label;
        const name = await promptDialog({ title: '接收机命名', label: '名称', value: custom || '', required: false, placeholder: '留空恢复按 IP 自动命名', validate: nameRule });
        if (name !== null) run({ operation: 'rename', id, name }, '已保存');
        break;
      }
      case 'bind': {
        const host = await promptDialog({ title: '绑定手机 IP', label: '手机 IP', value: r.last_host || '', hint: '这个 IP 的手机连上来时会使用这台接收机', validate: (v) => (validIp(v) ? '' : '请输入有效的 IP 地址') });
        if (host) run({ operation: 'bind', id, host }, '已绑定，手机下次连接时生效');
        break;
      }
      case 'endpoint': {
        const bind = await promptDialog({ title: '开放独立端口', label: '笔记本上的 IP', placeholder: '如 192.168.1.9', hint: '笔记本有多个 IP 时，可以让这个 IP 固定对应这台接收机', validate: (v) => (validIp(v) && v !== '0.0.0.0' ? '' : '请输入笔记本网卡上的具体 IP') });
        if (bind) run({ operation: 'endpoint', id, bind }, '已开放');
        break;
      }
      case 'start': run({ operation: 'start', id }, '已启用'); break;
      case 'stop': if (await confirmDialog({ title: '停用接收机', message: `停用「${receiverName(r)}」后，它不再向手机输出数据。`, okText: '停用' })) run({ operation: 'stop', id }, '已停用'); break;
      case 'delete':
        if (r.online) { toast('手机还连着，请先断开手机再删除', 'error'); break; }
        if (await confirmDialog({ title: '删除接收机', message: `「${receiverName(r)}」的参数和关联会一并删除，不能恢复。`, danger: true })) run({ operation: 'delete', id }, '已删除');
        break;
      case 'mode': s.mode = value; s.error = ''; renderSync(); break;
      case 'target': s.targets = toggle(s.targets, value); s.error = ''; renderSync(); break;
      case 'field': s.fields = toggle(s.fields, value); s.error = ''; renderSync(); break;
      case 'associate': associate(); break;
      case 'scene-save': saveScene(); break;
      case 'scene-load': {
        const scene = scenes[Number(value)];
        if (scene && await confirmDialog({ title: '载入场景', message: `载入「${scene.name}」会替换现有的全部接收机和关联，所有人的当前设置都会丢失。需要保留的话请先保存当前场景。`, okText: '载入', danger: true })) runScene({ operation: 'load_scene', name: scene.name }, '场景已载入');
        break;
      }
      case 'scene-delete': {
        const scene = scenes[Number(value)];
        if (scene && await confirmDialog({ title: '删除场景', message: `「${scene.name}」删除后不能恢复。`, okText: '删除', danger: true })) runScene({ operation: 'delete_scene', name: scene.name }, '场景已删除');
        break;
      }
      case 'unlink': { const rel = shown[Number(value)]; if (rel) run(rel.operation, '已解除'); break; }
      default: return false;
    }
    return true;
  }

  function onInput(e) {
    if (e.target.id !== 'simMgSearch') return false;
    V.search = e.target.value;
    renderList();
    return true;
  }

  function onChange(e) {
    const t = e.target;
    if (t.id === 'simMgSearch') return true;
    if (t.id === 'simMgSource') { V.sync.source = t.value; V.sync.error = ''; renderSync(); return true; }
    if (t.dataset.simOff) { V.sync.offsets[t.dataset.simOff] = Number(t.value) || 0; return true; }
    if (t.dataset.simPend) { if (t.value) run({ operation: 'bind_connection', id: t.value, session: t.dataset.simPend }, '已归属'); return true; }
    return false;
  }

  return { html, update, onClick, onInput, onChange };
}
