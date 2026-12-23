// 模拟接收机 ·「接收机身份」分区（2026-12-23，从笔记本 GUI 移植）
// 型号 / 固件 / SN / 运行时参数 / 固件版本与升级 / 升级异常测试 / 功能注册(929) / 整机能力(1329)。
// 平台规则（哪些参数生效、电台预设、校验、能力预览）都在笔记本的 identity_service 里：
// 每次修改把草稿发过去，由它返回整张表单和应用时要发送的控制（payload），网页不重复实现规则。
import { keepFocusHtml } from './simulator-dom.js?v=20261223-2';

const MAX_HITS = 40;

export function createIdentity(ctx) {
  const { S, esc, setHtml, toast, query, send, confirmDialog, currentReceiver, getPath } = ctx;
  const blank = () => ({
    receiverId: null, form: null, draft: null, error: '', loading: false, token: 0, pending: null, sourceKey: '',
    search: '', browse: '', open: {}, applying: false,
    fault: null, registers: null, features: null, featureRows: null, baseline: [], featureKey: '', featureSearch: '', featureError: '',
  });
  let I = blank();

  const $ = (id) => document.getElementById(id);
  const catalog = () => ctx.catalog();
  const firmwareOf = (key) => String(key || '').split(':')[0];
  // 身份被别人或手机改了：草稿没动过时按新身份重新读取
  const sourceKey = (rec) => JSON.stringify([rec.id, getPath(rec, 'configuration.profile'), getPath(rec, 'configuration.identity_mode')]);
  const featuresOf = (rec) => getPath(rec, 'configuration.features') || [];
  const registersOf = (rec) => getPath(rec, 'configuration.registers') || [];

  function reset() { const token = I.token; I = blank(); I.token = token + 1; }
  function dirtyNames() {
    return [I.draft && '接收机身份', I.registers && '功能注册', I.features && '整机能力'].filter(Boolean);
  }

  // ── 读取与校验 ──
  function load(changed = '') {
    const token = ++I.token;
    const receiverId = S.receiverId;
    I.loading = true;
    const args = { receiver_id: receiverId };
    if (I.draft) Object.assign(args, { draft: I.draft, changed });
    const run = (async () => {
      const [, res] = await Promise.all([ctx.loadCatalog(), query('identity_form', args)]);
      if (token !== I.token || receiverId !== S.receiverId) return;
      I.loading = false;
      if (!res.ok) { I.error = res.error; renderApply(); if (!I.form) renderForm(); return; }
      I.error = '';
      I.form = res.data;
      if (I.draft) I.draft = res.data.selection;
      renderForm();
      renderApply();
    })();
    I.pending = run;
    return run;
  }

  function edit(change, changed = '') {
    if (!I.form) return;
    I.draft = { ...I.form.selection, ...(I.draft || {}), ...change };
    renderApply();
    load(changed);
  }

  const selection = () => I.draft || (I.form && I.form.selection) || {};

  // ── 页面 ──
  function html() {
    return `<div class="sim-identity">
      <div class="sim-cards">
        <section class="sim-card sim-group" id="simIdModel"><div class="sim-hint">正在读取接收机身份…</div></section>
        <section class="sim-card sim-group" id="simIdPreview"></section>
        <section class="sim-card sim-group sim-group--wide" id="simIdRuntime"></section>
        <section class="sim-card sim-group sim-group--wide" id="simIdFirmware"></section>
      </div>
      <div class="sim-idbar" id="simIdBar">
        <span class="sim-idbar-tip" id="simIdTip" role="status"></span>
        <button type="button" class="secondary" id="simIdRevert">放弃修改</button>
        <button type="button" id="simIdApply">应用身份</button>
      </div>
      <div class="sim-cards">
        <section class="sim-card sim-group">
          <header class="sim-group-head"><h3>升级进度</h3></header>
          <div id="simIdUpgrade"></div>
        </section>
        <section class="sim-card sim-group" id="simIdFault"></section>
        <details class="sim-card sim-group sim-group--wide sim-group--collapsible" data-sim-idopen="registers" ${I.open.registers ? 'open' : ''}>
          <summary class="sim-group-head"><h3>功能注册（929）</h3></summary>
          <p class="sim-hint">控制测量大师里各功能是否已注册。改完点「应用功能注册」，手机重新读取注册信息后生效。</p>
          <div id="simIdRegisters"></div>
        </details>
        <details class="sim-card sim-group sim-group--wide sim-group--collapsible" data-sim-idopen="features" ${I.open.features ? 'open' : ''}>
          <summary class="sim-group-head"><h3>整机能力（1329）</h3></summary>
          <p class="sim-hint">型号自带的能力表。切换型号会恢复成该型号的出厂能力；这里的单项修改用来测试特殊组合。</p>
          <div id="simIdFeatures"></div>
        </details>
      </div>
    </div>`;
  }

  function update() {
    const rec = currentReceiver();
    if (!rec || !$('simIdModel')) return;
    if (I.receiverId !== rec.id) { reset(); I.receiverId = rec.id; }
    const key = sourceKey(rec);
    if (!I.draft && key !== I.sourceKey && !I.applying) { I.sourceKey = key; load(); }
    // 分区切换会重建外框：已有数据时直接画出来
    if (I.form && !$('simIdModel').__simHtml) { renderForm(); renderApply(); }
    if (!$('simIdBar').dataset.ready) { $('simIdBar').dataset.ready = '1'; renderApply(); }
    renderUpgrade(rec);
    renderFault(rec);
    renderRegisters(rec);
    renderFeatures(rec);
  }

  function renderForm() {
    if (!$('simIdModel')) return;
    if (!I.form || !catalog()) {
      setHtml($('simIdModel'), `<p class="sim-group-error">${esc(I.error || '读取失败')}</p><div class="sim-actions"><button type="button" class="secondary" data-sim-id="reload">重试</button></div>`);
      return;
    }
    keepFocusHtml($('simIdModel'), modelHtml());
    keepFocusHtml($('simIdPreview'), previewHtml());
    const model = selection().mode === 'model' && !!selection().key;
    $('simIdRuntime').hidden = !model;
    $('simIdFirmware').hidden = !model;
    keepFocusHtml($('simIdRuntime'), model ? runtimeHtml() : '');
    keepFocusHtml($('simIdFirmware'), model ? firmwareHtml() : '');
  }

  function modelHtml() {
    const sel = selection();
    const cat = catalog();
    const cur = I.form.current;
    const firmware = I.browse || firmwareOf(sel.key) || cat.firmwares[0].id;
    const rows = cat.hardware.filter((h) => h[1] === firmware);
    const policy = cat.sn_policies.find((p) => p.value === sel.sn_policy) || cat.sn_policies[0];
    const modeButton = (mode, label) => `<button type="button" role="radio" aria-checked="${sel.mode === mode}" data-sim-id="mode" data-value="${mode}">${label}</button>`;
    return `
      <header class="sim-group-head"><h3>型号与序列号</h3></header>
      <p class="sim-hint">当前生效：${esc(cur.name)} · ${esc(cur.hardware_id)} · SN ${esc(cur.serial)}${cur.mode === 'capture' ? '（抓包身份）' : ''}</p>
      <div class="sim-choice is-segmented" role="radiogroup" aria-label="身份来源">${modeButton('model', '从型号目录选择')}${modeButton('capture', '使用抓包身份')}</div>
      ${sel.mode === 'capture' ? `<p class="sim-hint sim-idgap">${I.form.capture_file ? `使用 ${esc(I.form.capture_file)} 里的型号、SN 和能力应答。` : '这台接收机没有配置抓包文件，请先在「素材与视频」里把一个 SMTR 文件设为抓包身份。'}</p>` : `
      <div class="sim-fields sim-idgap">
        <div class="sim-field is-wide">
          <label class="sim-field-top" for="simIdSearch"><span class="sim-field-label">搜索型号</span></label>
          <input type="text" id="simIdSearch" data-sim-k="search" autocomplete="off" placeholder="输入硬件识别号或型号名，如 SA2A15、T80" value="${esc(I.search)}">
          <div id="simIdHits">${hitsHtml()}</div>
        </div>
        <div class="sim-field"><label class="sim-field-top" for="simIdFw"><span class="sim-field-label">固件版本</span></label>
          <select id="simIdFw" data-sim-k="fw">${cat.firmwares.map((f) => `<option value="${esc(f.id)}" ${f.id === firmware ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select></div>
        <div class="sim-field"><label class="sim-field-top" for="simIdHw"><span class="sim-field-label">硬件识别号</span></label>
          <select id="simIdHw" data-sim-k="hw">${rows.some((h) => h[0] === sel.key) ? '' : '<option value="">请选择</option>'}${rows.map((h) => `<option value="${esc(h[0])}" ${h[0] === sel.key ? 'selected' : ''}>${esc(h[2])} · ${esc(h[3])}${h[4] ? ' · 支持测深仪' : ''}</option>`).join('')}</select></div>
        <div class="sim-field"><label class="sim-field-top" for="simIdPolicy"><span class="sim-field-label">SN 规则</span></label>
          <select id="simIdPolicy" data-sim-k="policy">${cat.sn_policies.map((p) => `<option value="${esc(p.value)}" ${p.value === policy.value ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></div>
        <div class="sim-field"><label class="sim-field-top" for="simIdSn"><span class="sim-field-label">SN</span></label>
          <input type="text" id="simIdSn" data-sim-k="sn" maxlength="16" autocomplete="off" spellcheck="false" placeholder="${esc(policy.hint)}" value="${esc(sel.serial_number)}"></div>
      </div>`}`;
  }

  function hitsHtml() {
    const words = I.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return '';
    const cat = catalog();
    const labels = Object.fromEntries(cat.firmwares.map((f) => [f.id, f.label]));
    const hits = cat.hardware.filter((h) => { const text = `${h[2]} ${h[3]} ${labels[h[1]]}`.toLowerCase(); return words.every((w) => text.includes(w)); });
    if (!hits.length) return '<p class="sim-hint sim-idgap">没有匹配的型号</p>';
    return `<div class="sim-hits" role="listbox" aria-label="匹配的型号">${hits.slice(0, MAX_HITS).map((h) => `
      <button type="button" role="option" aria-selected="${h[0] === selection().key}" data-sim-id="pick" data-value="${esc(h[0])}"><b>${esc(h[2])}</b><span>${esc(h[3])}${h[4] ? ' · 支持测深仪' : ''}</span><small>${esc(labels[h[1]])}</small></button>`).join('')}</div>
      ${hits.length > MAX_HITS ? `<p class="sim-hint sim-idgap">共 ${hits.length} 项，只显示前 ${MAX_HITS} 项，请继续输入缩小范围</p>` : ''}`;
  }

  function previewHtml() {
    const lines = I.form.preview || [];
    return `<header class="sim-group-head"><h3>能力预览</h3></header>
      <p class="sim-hint">按当前草稿计算，应用后手机识别到的就是这些能力。</p>
      ${lines.length ? `<ul class="sim-preview">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '<p class="sim-hint">修正上面的问题后显示</p>'}`;
  }

  function runtimeHtml() {
    const open = I.open.runtime ? 'open' : '';
    const field = (f) => {
      const id = `simIdRt-${f.name}`;
      const control = f.choices.length
        ? `<select id="${id}" data-sim-k="rt:${esc(f.name)}" data-sim-rt="${esc(f.name)}" ${f.inactive ? 'disabled' : ''}>${f.choices.map((c, i) => `<option value="${i}" ${c.value === f.value ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select>`
        : `<input type="text" id="${id}" data-sim-k="rt:${esc(f.name)}" data-sim-rt="${esc(f.name)}" autocomplete="off" value="${esc(f.value)}" ${f.inactive ? 'disabled' : ''}>`;
      return `<div class="sim-field ${f.inactive ? 'is-inactive' : ''}" ${f.inactive ? 'title="当前硬件不使用这项参数"' : ''}><label class="sim-field-top" for="${id}"><span class="sim-field-label">${esc(f.label)}</span></label>${control}</div>`;
    };
    return `<details class="sim-group--collapsible" data-sim-idopen="runtime" ${open}>
      <summary class="sim-group-head"><h3>运行时参数</h3></summary>
      <p class="sim-hint">真实接收机开机后才识别到的组件，如电台、OEM 板、激光。改电台类型或电台版本会重新填写协议；灰色项对当前硬件无效。</p>
      ${(I.form.runtime_groups || []).map((g) => `<h4 class="sim-subhead">${esc(g.title)}</h4><div class="sim-fields is-three">${g.fields.map(field).join('')}</div>`).join('')}
    </details>`;
  }

  function firmwareHtml() {
    const cat = catalog();
    const { firmware: fw, firmware_upgrade: up } = selection();
    const cell = (scope, name, value, number) => `<input type="${number ? 'number' : 'text'}" data-sim-k="${scope}:${name}" data-sim-fw="${scope}:${esc(name)}" value="${esc(value)}" aria-label="${esc(name)}" autocomplete="off">`;
    return `<details class="sim-group--collapsible" data-sim-idopen="firmware" ${I.open.firmware ? 'open' : ''}>
      <summary class="sim-group-head"><h3>固件版本与升级</h3></summary>
      <p class="sim-hint">版本名填原始值，不加前缀 V；电台或屏幕留空表示没装这个组件。升级前后安装的组件必须一致。</p>
      <div class="sim-tablewrap"><table class="sim-table"><thead><tr><th>组件</th><th>模块 ID</th><th>当前版本</th><th>数值版本号</th><th>升级后版本</th><th>数值版本号</th></tr></thead><tbody>
        ${cat.components.map(({ prefix, label, version }) => `<tr><th>${esc(label)}</th>
          <td>${prefix === 'product' ? '—' : cell('cur', `${prefix}_pid`, fw[`${prefix}_pid`], true)}</td>
          <td>${cell('cur', version, fw[version])}</td><td>${cell('cur', `${prefix}_code`, fw[`${prefix}_code`], true)}</td>
          <td>${cell('tgt', version, up.target[version])}</td><td>${cell('tgt', `${prefix}_code`, up.target[`${prefix}_code`], true)}</td></tr>`).join('')}
      </tbody></table></div>
      <label class="sim-check sim-idgap"><input type="checkbox" data-sim-k="up:enabled" data-sim-up="enabled" ${up.enabled ? 'checked' : ''}>允许手机给它升级固件（模拟接收、写入和重启）</label>
      <div class="sim-fields is-three sim-idgap">
        <div class="sim-field"><label class="sim-field-top" for="simIdProto"><span class="sim-field-label">升级协议</span></label><select id="simIdProto" data-sim-k="up:protocol" data-sim-up="protocol">${['100k', '128'].map((p) => `<option ${p === up.protocol ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
        ${cat.upgrade_options.map((o) => `<div class="sim-field"><label class="sim-field-top" for="simIdUp-${o.name}"><span class="sim-field-label">${esc(o.label)}</span></label><input type="number" step="any" min="0" id="simIdUp-${o.name}" data-sim-k="up:${o.name}" data-sim-up="${o.name}" value="${esc(up[o.name])}"></div>`).join('')}
      </div>
    </details>`;
  }

  function renderApply() {
    const tip = $('simIdTip');
    if (!tip) return;
    const problem = I.error || (I.draft && I.form && I.form.error) || '';
    const dirty = !!I.draft;
    let text = '';
    if (problem) text = problem;
    else if (dirty && I.form) text = I.form.unchanged ? '和当前身份相同' : I.form.reconnect ? '有未应用的修改；应用后手机会断开，需要重新连接' : '有未应用的修改；应用时手机不断开';
    tip.textContent = text;
    $('simIdBar').classList.toggle('is-dirty', dirty || !!problem);
    $('simIdBar').classList.toggle('is-error', !!problem);
  }

  async function apply(button) {
    if (!I.draft || I.applying) return;
    I.applying = true;
    button.disabled = true;
    try {
      // 失焦触发的校验还在路上：等最新一次结果再提交
      let waiting;
      do { waiting = I.pending; await waiting; } while (waiting !== I.pending);
      if (!I.draft || !I.form) return;
      if (I.error || I.form.error || !I.form.payload) { toast(I.error || I.form.error || '和当前身份相同，不需要应用', I.form.unchanged ? 'success' : 'error'); return; }
      const rec = currentReceiver();
      if (I.form.reconnect && rec && rec.online && !(await confirmDialog({
        title: '应用接收机身份', message: '手机会和这台接收机断开，需要在测量大师里重新连接才能识别新身份。确定应用？', okText: '应用',
      }))) return;
      const res = await send(I.form.payload, { quiet: true });
      if (res.ok === false) { I.error = res.error; renderApply(); toast(`身份未应用：${res.error}`, 'error'); return; }
      I.draft = null; I.search = ''; I.browse = '';
      I.registers = null; I.features = null;
      toast('接收机身份已应用');
      await load();
    } finally {
      I.applying = false;
      button.disabled = false;
      renderApply();
    }
  }

  // ── 升级进度 / 异常测试 ──
  function renderUpgrade(rec) {
    const cat = catalog();
    const box = $('simIdUpgrade');
    if (!cat || !box) return;
    const state = rec.firmware_upgrade || {};
    const failure = cat.upgrade_failures[state.result];
    const done = state.result === 'success' || state.result === 'version_unchanged';
    let text = cat.upgrade_phases[state.phase] || '等待升级';
    if (state.phase === 'idle' && state.result === 'success') text = '重启完成，手机可以重新读取新版本';
    else if (state.result === 'version_unchanged') text = '测试注入：已通知完成，但重启后保持旧版本';
    else if (failure) text = `升级未完成：${failure}`;
    const total = state.total_events || 0;
    const percent = done ? 100 : total ? Math.round((100 * (state.completed_events || 0)) / total) : 0;
    const enabled = getPath(rec, 'configuration.profile.firmware_upgrade.enabled');
    setHtml(box, `<p class="sim-upgrade-text ${failure ? 'is-bad' : done ? 'is-ok' : ''}">${esc(text)}</p>
      <span class="sim-gauge"><span style="width:${percent}%"></span></span>
      <p class="sim-hint sim-idgap">已接收 ${((state.bytes || 0) / 1024).toFixed(1)} KiB · ${state.packets || 0} 包${state.phase === 'writing' && total ? ` · 模块事件 ${state.completed_events || 0}/${total}` : ''}${enabled ? '' : '。当前没有允许升级，请在「固件版本与升级」里打开'}</p>`);
  }

  const faultPlan = (rec) => I.fault || getPath(rec, 'firmware_upgrade.fault.preset') || { scenario: 'normal' };

  function renderFault(rec) {
    const cat = catalog();
    const box = $('simIdFault');
    if (!cat || !box) return;
    const plan = faultPlan(rec);
    const status = getPath(rec, 'firmware_upgrade.fault') || {};
    const phase = getPath(rec, 'firmware_upgrade.phase') || 'idle';
    const protocol = getPath(rec, 'configuration.profile.firmware_upgrade.protocol') || '100k';
    const capture = getPath(rec, 'configuration.identity_mode') === 'capture';
    const spec = cat.fault_scenarios.find((s) => s.value === plan.scenario) || cat.fault_scenarios[0];
    const usable = !capture && (protocol === '100k' || !spec.only_100k);
    const value = (f) => { const v = plan[f.name] ?? f.default; return f.name === 'after_bytes' ? v / 1024 : v; };
    keepFocusHtml(box, `
      <header class="sim-group-head"><h3>升级异常测试</h3></header>
      <p class="sim-hint">只影响这台模拟接收机。先选场景，再「用于下一次升级」；升级进行到对应阶段时也可以立即触发。</p>
      <div class="sim-fields">
        <div class="sim-field is-wide"><label class="sim-field-top" for="simIdScenario"><span class="sim-field-label">异常场景</span></label>
          <select id="simIdScenario" data-sim-k="fault:scenario" data-sim-fault="scenario">${cat.fault_scenarios.map((s) => `<option value="${esc(s.value)}" ${s.value === spec.value ? 'selected' : ''} ${s.only_100k && protocol !== '100k' ? 'disabled' : ''}>${esc(s.label)}</option>`).join('')}</select></div>
        ${cat.fault_fields.filter((f) => spec.fields.includes(f.name)).map((f) => `<div class="sim-field"><label class="sim-field-top" for="simIdFault-${f.name}"><span class="sim-field-label">${esc(f.label)}</span></label><input type="number" min="0" step="any" id="simIdFault-${f.name}" data-sim-k="fault:${f.name}" data-sim-fault="${f.name}" value="${esc(value(f))}"></div>`).join('')}
      </div>
      <label class="sim-check sim-idgap"><input type="checkbox" data-sim-k="fault:repeat" data-sim-fault="repeat" ${plan.repeat ? 'checked' : ''}>每次升级都重复</label>
      <div class="sim-actions"><div class="sim-actions-btns">
        <button type="button" data-sim-id="fault" data-value="arm" ${usable && phase === 'idle' ? '' : 'disabled'}>用于下一次升级</button>
        <button type="button" class="secondary" data-sim-id="fault" data-value="trigger_now" ${usable && spec.trigger_phases.includes(phase) ? '' : 'disabled'}>立即触发</button>
        <button type="button" class="secondary" data-sim-id="fault" data-value="cancel" ${capture ? 'disabled' : ''}>取消故障</button>
      </div></div>
      <p class="sim-hint sim-idgap ${status.triggered ? 'is-bad' : ''}">${esc(status.detail || '未启用异常测试')}</p>`);
  }

  async function runFault(action) {
    const rec = currentReceiver();
    const payload = { action };
    if (action !== 'cancel') {
      const plan = faultPlan(rec);
      const spec = catalog().fault_scenarios.find((s) => s.value === plan.scenario);
      payload.plan = { scenario: plan.scenario, repeat: !!plan.repeat };
      for (const f of catalog().fault_fields) if (spec.fields.includes(f.name)) payload.plan[f.name] = plan[f.name] ?? f.default;
    }
    const res = await send({ firmware_fault: payload }, { quiet: true });
    if (res.ok === false) { toast(`未执行：${res.error}`, 'error'); return; }
    I.fault = null;
    toast({ arm: '已设置，下一次升级时生效', trigger_now: '已触发', cancel: '已取消故障' }[action]);
  }

  // ── 功能注册 / 整机能力 ──
  const tableBar = (kind, dirty, label, extra) => `<div class="sim-applybar is-dirty sim-tablebar"><span class="sim-applybar-tip" ${dirty ? '' : 'style="visibility:hidden"'}>有未应用的修改</span>${extra}
    ${dirty ? `<button type="button" class="secondary" data-sim-id="${kind}-revert">放弃修改</button><button type="button" data-sim-id="${kind}-apply">${label}</button>` : ''}</div>`;

  function renderRegisters(rec) {
    const cat = catalog();
    const box = $('simIdRegisters');
    if (!cat || !box || !I.open.registers) return;
    const rows = I.registers || registersOf(rec);
    const input = (i, name, value) => `<input type="number" min="0" data-sim-k="reg:${i}:${name}" data-sim-reg="${i}:${name}" value="${esc(value)}" aria-label="${name}">`;
    keepFocusHtml(box, `<div class="sim-tablewrap is-tall"><table class="sim-table"><thead><tr><th>编号</th><th>功能</th><th>可用</th><th>状态</th><th>到期 年</th><th>月</th><th>日</th></tr></thead><tbody>
      ${rows.map((r, i) => `<tr><td>${r.function_id}</td><th>${esc(cat.functions[r.function_id] || '未命名')}</th>
        <td><input type="checkbox" data-sim-k="reg:${i}:usable" data-sim-reg="${i}:usable" ${r.usable ? 'checked' : ''} aria-label="可用"></td>
        <td><select data-sim-k="reg:${i}:status" data-sim-reg="${i}:status" aria-label="状态">${Object.entries(cat.function_statuses).map(([v, l]) => `<option value="${v}" ${Number(v) === r.status ? 'selected' : ''}>${v} · ${esc(l)}</option>`).join('')}</select></td>
        <td>${input(i, 'year', r.year)}</td><td>${input(i, 'month', r.month)}</td><td>${input(i, 'day', r.day)}</td></tr>`).join('')}
    </tbody></table></div>
    ${tableBar('registers', !!I.registers, '应用功能注册', '<button type="button" class="secondary" data-sim-id="registers-default">填入默认值</button>')}`);
  }

  async function loadFeatures(rec) {
    const receiverId = rec.id;
    const res = await query('feature_table', { receiver_id: receiverId, ...(I.features ? { features: I.features } : {}) });
    if (receiverId !== S.receiverId) return;
    I.featureError = res.ok ? '' : res.error;
    if (res.ok) { I.featureRows = res.data.rows; I.baseline = res.data.baseline; }
    const now = currentReceiver();
    if (now) renderFeatures(now);
  }

  function renderFeatures(rec) {
    const box = $('simIdFeatures');
    if (!catalog() || !box || !I.open.features) return;
    const key = JSON.stringify(I.features || featuresOf(rec));
    if (key !== I.featureKey) { I.featureKey = key; loadFeatures(rec); }
    const rows = I.features || featuresOf(rec);
    const meanings = Object.fromEntries((I.featureRows || []).map((r) => [`${r.feature_id}:${r.status}`, r]));
    const word = I.featureSearch.trim().toLowerCase();
    const names = catalog().features;
    const shown = rows.map((r, i) => [r, i]).filter(([r]) => !word || `${r.feature_id} ${names[r.feature_id] || ''}`.toLowerCase().includes(word));
    const base = Object.fromEntries(I.baseline.map((r) => [r.feature_id, r]));
    const changed = (r) => I.baseline.length && (!base[r.feature_id] || base[r.feature_id].status !== r.status || base[r.feature_id].reserved !== r.reserved);
    keepFocusHtml(box, `<input type="text" class="sim-search" data-sim-k="featureSearch" id="simIdFeatureSearch" placeholder="按编号或名称筛选，如 87、CAMERA" value="${esc(I.featureSearch)}" autocomplete="off">
      <div class="sim-tablewrap is-tall"><table class="sim-table"><thead><tr><th>编号</th><th>名称</th><th>取值</th><th>保留字节</th><th>含义</th><th></th></tr></thead><tbody>
      ${shown.map(([r, i]) => `<tr class="${changed(r) ? 'is-changed' : ''}"><td>${r.feature_id}</td><th>${esc(names[r.feature_id] || '未命名')}</th>
        <td><input type="number" min="0" max="255" data-sim-k="feat:${r.feature_id}:status" data-sim-feat="${i}:status" value="${esc(r.status)}" aria-label="取值"></td>
        <td><input type="number" min="0" max="255" data-sim-k="feat:${r.feature_id}:reserved" data-sim-feat="${i}:reserved" value="${esc(r.reserved)}" aria-label="保留字节"></td>
        <td>${esc((meanings[`${r.feature_id}:${r.status}`] || {}).meaning || '')}</td>
        <td><button type="button" class="sim-linkbtn" data-sim-id="feature-remove" data-value="${i}">移除</button></td></tr>`).join('') || '<tr><td colspan="6">没有匹配的能力</td></tr>'}
    </tbody></table></div>
    ${I.featureError ? `<p class="sim-group-error">${esc(I.featureError)}</p>` : ''}
    ${tableBar('features', !!I.features, '应用整机能力', `<button type="button" class="secondary" data-sim-id="feature-add">添加能力项</button><button type="button" class="secondary" data-sim-id="features-default" ${I.baseline.length ? '' : 'disabled'}>填入出厂能力</button>`)}`);
  }

  async function applyTable(kind) {
    const rows = I[kind];
    const [key, label] = kind === 'registers' ? ['function_registers', '功能注册'] : ['model_features', '整机能力'];
    const res = await send({ [key]: rows }, { quiet: true });
    if (res.ok === false) { toast(`${label}未应用：${res.error}`, 'error'); return; }
    // 期间又改过就保留新的修改
    if (I[kind] === rows) I[kind] = null;
    toast(`${label}已应用`);
  }

  // ── 事件 ──
  const repaint = () => { const rec = currentReceiver(); if (rec) { renderRegisters(rec); renderFeatures(rec); renderFault(rec); } };

  async function onClick(e) {
    const t = e.target;
    if (t.closest('#simIdApply')) { apply(t.closest('#simIdApply')); return true; }
    if (t.closest('#simIdRevert')) { I.draft = null; I.error = ''; I.search = ''; I.browse = ''; load(); renderApply(); return true; }
    const el = t.closest('[data-sim-id]');
    if (!el) return false;
    const value = el.dataset.value;
    switch (el.dataset.simId) {
      case 'reload': I.error = ''; load(); break;
      case 'mode': if (selection().mode !== value) edit({ mode: value }); break;
      case 'pick': I.search = ''; I.browse = ''; edit({ mode: 'model', key: value }, 'hardware'); renderForm(); break;
      case 'fault': runFault(value); break;
      case 'registers-default': I.registers = catalog().default_registers.map((r) => ({ ...r })); repaint(); break;
      case 'registers-revert': I.registers = null; repaint(); break;
      case 'registers-apply': await applyTable('registers'); repaint(); break;
      case 'features-default': I.features = I.baseline.map((r) => ({ ...r })); repaint(); break;
      case 'features-revert': I.features = null; repaint(); break;
      case 'features-apply': await applyTable('features'); repaint(); break;
      case 'feature-remove': I.features = (I.features || featuresOf(currentReceiver())).filter((_, i) => i !== Number(value)); repaint(); break;
      case 'feature-add': {
        const used = new Set((I.features || featuresOf(currentReceiver())).map((r) => r.feature_id));
        const values = await ctx.formDialog({ title: '添加能力项', fields: [
          { name: 'id', label: '能力编号', placeholder: '0–65535', validate: (v) => (!/^\d+$/.test(v) || Number(v) > 65535 ? '请输入 0–65535 的整数' : used.has(Number(v)) ? '这个编号已经在表里' : '') },
          { name: 'status', label: '取值', value: '1', validate: (v) => (/^\d+$/.test(v) && Number(v) <= 255 ? '' : '请输入 0–255 的整数') }] });
        const rec = currentReceiver();
        if (!values || !rec) break;
        I.features = [...(I.features || featuresOf(rec)), { feature_id: Number(values.id), status: Number(values.status), reserved: 0 }];
        repaint();
        break;
      }
      default: return false;
    }
    return true;
  }

  function onInput(e) {
    if (e.target.id === 'simIdSearch') { I.search = e.target.value; setHtml($('simIdHits'), hitsHtml()); return true; }
    if (e.target.id === 'simIdFeatureSearch') { I.featureSearch = e.target.value; repaint(); return true; }
    return false;
  }

  function onChange(e) {
    const t = e.target;
    const d = t.dataset;
    const sel = selection();
    const number = (v) => (v === '' ? null : Number(v));
    if (t.id === 'simIdSearch' || t.id === 'simIdFeatureSearch') return true;
    if (t.id === 'simIdFw') {
      // 换固件时尽量保持同一硬件号；新固件没有这个号就等用户再选
      const id = String(sel.key).split(':')[1];
      const same = catalog().hardware.find((h) => h[1] === t.value && h[2] === id);
      I.browse = t.value;
      if (same) { I.browse = ''; edit({ mode: 'model', key: same[0] }, 'hardware'); } else renderForm();
      return true;
    }
    if (t.id === 'simIdHw') { if (t.value) { I.browse = ''; edit({ mode: 'model', key: t.value }, 'hardware'); } return true; }
    if (t.id === 'simIdPolicy') { edit({ sn_policy: t.value }); return true; }
    if (t.id === 'simIdSn') { edit({ serial_number: t.value.trim().toUpperCase() }); return true; }
    if (d.simRt) {
      const field = I.form.runtime_groups.flatMap((g) => g.fields).find((f) => f.name === d.simRt);
      const value = field.choices.length ? field.choices[Number(t.value)].value : t.value.trim();
      edit({ runtime: { ...sel.runtime, [d.simRt]: value } }, d.simRt);
      return true;
    }
    if (d.simFw) {
      const [scope, name] = d.simFw.split(':');
      const value = t.type === 'number' ? number(t.value) : t.value.trim();
      if (scope === 'cur') edit({ firmware: { ...sel.firmware, [name]: value } });
      else edit({ firmware_upgrade: { ...sel.firmware_upgrade, target: { ...sel.firmware_upgrade.target, [name]: value } } });
      return true;
    }
    if (d.simUp) {
      const value = t.type === 'checkbox' ? t.checked : t.type === 'number' ? number(t.value) : t.value;
      edit({ firmware_upgrade: { ...sel.firmware_upgrade, [d.simUp]: value } });
      return true;
    }
    if (d.simFault) {
      const value = t.type === 'checkbox' ? t.checked : t.type === 'number' ? Number(t.value) || 0 : t.value;
      I.fault = { ...faultPlan(currentReceiver()), [d.simFault]: d.simFault === 'after_bytes' ? Math.round(value * 1024) : ['packet', 'module_pid'].includes(d.simFault) ? Math.round(value) : value };
      repaint();
      return true;
    }
    if (d.simReg) {
      const [i, name] = d.simReg.split(':');
      const rows = I.registers || registersOf(currentReceiver());
      I.registers = rows.map((r, n) => (n === Number(i) ? { ...r, [name]: t.type === 'checkbox' ? t.checked : Number(t.value) || 0 } : r));
      repaint();
      return true;
    }
    if (d.simFeat) {
      const [i, name] = d.simFeat.split(':');
      const rows = I.features || featuresOf(currentReceiver());
      I.features = rows.map((r, n) => (n === Number(i) ? { ...r, [name]: Math.max(0, Math.min(255, Math.round(Number(t.value) || 0))) } : r));
      repaint();
      return true;
    }
    return false;
  }

  // <details> 的 toggle 不冒泡：由外层用捕获监听转进来
  function onToggle(e) {
    const name = e.target.dataset && e.target.dataset.simIdopen;
    if (!name) return;
    I.open[name] = e.target.open;
    repaint();
  }

  return { html, update, reset, dirtyNames, onClick, onInput, onChange, onToggle };
}
