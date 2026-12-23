// 模拟接收机 · 描述文件里的记录表（widget=log，例如「探头通信记录」）
// 完整记录按序号增量读取；筛选、搜索、暂停和清空都只影响自己的页面。语义与笔记本操作台的 LogView 一致。
const LOG_MS = 1000;
const RETRY_MS = 5000;
const PAGE = 300;        // 一次画多少行，其余点「再显示」

export function createLogs(ctx) {
  const { S, esc, query, currentReceiver, getPath, supportsQuery, toast, findGroup } = ctx;
  const views = {};      // groupId -> 筛选条件和已读到的记录，切换分区后仍保留

  function view(id) {
    if (!views[id]) views[id] = { chosen: {}, text: '', cleared: null, pausedAt: null, limit: PAGE, buffer: null, source: '', loading: false, askedAt: 0, error: '', drawn: '' };
    return views[id];
  }

  function html(group) {
    const spec = group.log;
    const v = view(group.id);
    const table = `<div class="sim-tablewrap is-tall sim-logtable" data-sim-grouplog="${esc(group.id)}" tabindex="0" role="region" aria-label="${esc(group.title || '记录')}"></div>`;
    v.drawn = '';
    if (!spec.query) return table;
    const chip = (key, value, label) => `<button type="button" class="sim-logchip" data-sim-logchip="${esc(key)}" data-value="${esc(value)}" aria-pressed="false">${esc(label)}</button>`;
    return `<div class="sim-logtools" data-sim-logtools="${esc(group.id)}">
      <div class="sim-logfilters">${(spec.filters || []).map((f) => `<div class="sim-logfilter" role="group" aria-label="${esc(f.label)}"><span>${esc(f.label)}</span>${chip(f.key, '', '全部')}${f.options.map((o) => chip(f.key, o.value, o.label)).join('')}</div>`).join('')}</div>
      <div class="sim-logbar"><input type="text" class="sim-search" data-sim-logsearch placeholder="搜索内容，多个词用空格隔开" aria-label="搜索记录" autocomplete="off" value="${esc(v.text)}">
        <span class="sim-hint" data-sim-lognote></span>
        <button type="button" class="secondary" data-sim-logop="pause">暂停</button><button type="button" class="secondary" data-sim-logop="clear">清空显示</button><button type="button" class="secondary" data-sim-logop="copy">复制</button></div>
      ${table}<button type="button" class="secondary sim-logmore" data-sim-logop="more" hidden></button></div>`;
  }

  // ── 数据 ──
  function poll(v, spec) {
    const source = [S.deviceId, S.receiverId, spec.query].join('|');
    if (v.source !== source) Object.assign(v, { source, buffer: null, pausedAt: null, limit: PAGE, askedAt: 0, error: '', loading: false });
    if (!spec.query || !supportsQuery() || v.loading || Date.now() < v.askedAt) return;
    v.loading = true;
    const b = v.buffer;
    query(spec.query, { receiver_id: S.receiverId, after: b ? b.last : 0, epoch: b ? b.epoch : null }).then((res) => {
      if (v.source !== source) return;
      v.loading = false;
      v.error = res.ok ? '' : res.error;
      v.askedAt = Date.now() + (!res.ok ? RETRY_MS : res.data.more ? 0 : LOG_MS);
      if (res.ok) merge(v, res.data);
      update();
    });
  }

  function merge(v, data) {
    if (!v.buffer || v.buffer.epoch !== data.epoch) { v.buffer = { epoch: data.epoch, last: 0, items: [] }; v.pausedAt = null; }
    const b = v.buffer;
    b.capacity = data.capacity;
    const fresh = data.records.filter((r) => r.seq > b.last);
    if (fresh.length) b.items = [...b.items, ...fresh].slice(-b.capacity);
    b.last = Math.max(b.last, data.last);
  }

  function cell(item, c) {
    const value = item == null ? undefined : item[c.key];
    return {
      text: value == null ? '' : (c.map && c.map[String(value)] != null ? c.map[String(value)] : String(value)),
      tone: (c.tone && c.tone[String(value)]) || '',
    };
  }

  // 筛选项之间是「且」，同一项内多选是「或」；搜索的每个词都要出现在这一行显示的文字里
  function matching(v, spec, items) {
    const active = Object.entries(v.chosen).filter(([, values]) => values.length);
    const words = v.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const from = clearedAt(v);
    return items.filter((item) => {
      if (from && item.seq <= from) return false;
      if (v.pausedAt != null && item.seq > v.pausedAt) return false;
      if (active.some(([key, values]) => !values.includes(String(item[key])))) return false;
      if (!words.length) return true;
      const line = spec.columns.map((c) => cell(item, c).text).join(' ').toLowerCase();
      return words.every((w) => line.includes(w));
    });
  }
  const clearedAt = (v) => (v.cleared && v.buffer && v.cleared.epoch === v.buffer.epoch ? v.cleared.seq : 0);
  const itemsOf = (v, spec) => {
    if (v.buffer) return v.buffer.items;
    const items = getPath(currentReceiver(), spec.state);
    return Array.isArray(items) ? items : [];
  };

  // ── 显示 ──
  function update() {
    document.querySelectorAll('#tab-simulator [data-sim-grouplog]').forEach((box) => {
      const id = box.dataset.simGrouplog;
      const spec = (findGroup(id) || {}).log;
      if (!spec) return;
      const v = view(id);
      poll(v, spec);
      draw(box, v, spec);
    });
  }

  function draw(box, v, spec) {
    const items = itemsOf(v, spec);
    const newest = items.length ? items[items.length - 1] : null;
    const key = JSON.stringify([v.source, v.buffer ? [v.buffer.epoch, v.buffer.last] : items, v.chosen, v.text, clearedAt(v), v.pausedAt, v.limit, v.error]);
    if (v.drawn === key && box.childElementCount) return;
    // 正在选中文字（准备复制）时先不重画
    const picked = window.getSelection();
    if (box.childElementCount && picked && !picked.isCollapsed && box.contains(picked.anchorNode)) return;
    v.drawn = key;
    const shown = matching(v, spec, items);
    // 往下翻着看旧记录时，记住顶上那一行，新行进来后位置不动
    const head = box.querySelector('thead');
    const top = box.scrollTop;
    const anchor = top > 0 && spec.newest_first ? [...box.querySelectorAll('tbody tr[data-seq]')].find((tr) => tr.offsetTop + tr.offsetHeight > top + (head ? head.offsetHeight : 0)) : null;
    const anchorSeq = anchor ? Number(anchor.dataset.seq) : 0;
    const anchorGap = anchor ? anchor.offsetTop - top : 0;
    const newer = anchorSeq ? shown.reduce((n, r) => n + (r.seq > anchorSeq ? 1 : 0), 0) : 0;
    const count = v.buffer ? Math.max(v.limit, newer + PAGE) : shown.length;
    const rows = shown.slice(-count);
    if (spec.newest_first) rows.reverse();
    box.innerHTML = rows.length
      ? `<table class="sim-table"><thead><tr>${spec.columns.map((c) => `<th>${esc(c.label || c.key)}</th>`).join('')}</tr></thead><tbody>${rows.map((item) => `<tr${item.seq ? ` data-seq="${Number(item.seq)}"` : ''}>${spec.columns.map((c) => { const { text, tone } = cell(item, c); return `<td class="${c.mono ? 'is-mono' : 'is-nowrap'} ${tone ? `tone-${esc(tone)}` : ''}">${esc(text)}</td>`; }).join('')}</tr>`).join('')}</tbody></table>`
      : `<p class="sim-hint">${esc(!items.length ? spec.empty || '暂无记录' : clearedAt(v) ? '已清空显示，新的记录会继续出现' : '没有符合条件的记录')}</p>`;
    const again = anchorSeq ? box.querySelector(`tbody tr[data-seq="${anchorSeq}"]`) : null;
    if (again) box.scrollTop = again.offsetTop - anchorGap;
    const tools = box.closest('[data-sim-logtools]');
    if (tools) drawTools(tools, v, spec, items, shown.length, rows.length, newest);
  }

  function drawTools(tools, v, spec, items, matched, drawn, newest) {
    // 旧服务给的记录没有发送方，筛不了就不显示筛选
    tools.querySelector('.sim-logfilters').hidden = !v.buffer && !!newest && (spec.filters || []).some((f) => !(f.key in newest));
    const counts = {};
    items.forEach((item) => (spec.filters || []).forEach((f) => { const k = `${f.key}|${item[f.key]}`; counts[k] = (counts[k] || 0) + 1; }));
    // 只改文字和状态，不换掉按钮：每秒都有新记录，换掉会丢点击
    tools.querySelectorAll('[data-sim-logchip]').forEach((btn) => {
      const { simLogchip: key, value } = btn.dataset;
      const chosen = v.chosen[key] || [];
      const on = value ? chosen.includes(value) : !chosen.length;
      if (value) {
        const option = spec.filters.find((f) => f.key === key).options.find((o) => String(o.value) === value);
        const text = `${option.label} ${counts[`${key}|${value}`] || 0}`;
        if (btn.textContent !== text) btn.textContent = text;
      }
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    const op = (name) => tools.querySelector(`[data-sim-logop="${name}"]`);
    op('pause').textContent = v.pausedAt != null ? '继续' : '暂停';
    op('clear').textContent = clearedAt(v) ? '恢复显示' : '清空显示';
    op('pause').disabled = !v.buffer; op('clear').disabled = !v.buffer;
    op('more').hidden = drawn >= matched;
    op('more').textContent = `再显示 ${Math.min(PAGE, matched - drawn)} 条（还有 ${matched - drawn} 条较早的）`;
    let note = items.length ? `符合 ${matched} 条，共 ${items.length} 条` : '';
    if (v.pausedAt != null) note += ` · 已暂停，新到 ${v.buffer.last - v.pausedAt} 条`;
    if (v.error) note = `只能显示最近几条：${v.error}`;
    const el = tools.querySelector('[data-sim-lognote]');
    if (el.textContent !== note) el.textContent = note;
    el.title = v.buffer ? `笔记本上最多保留最近 ${v.buffer.capacity} 条` : '';
  }

  // ── 操作 ──
  async function copy(v, spec) {
    // 平台多用 http 打开，此时没有 navigator.clipboard，退回旧办法
    const rows = matching(v, spec, itemsOf(v, spec));
    const text = rows.map((item) => spec.columns.map((c) => cell(item, c).text).join('\t')).join('\n');
    let ok = false;
    if (!rows.length) { toast('没有可复制的记录', 'error'); return; }
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      const area = document.createElement('textarea');
      area.value = text; area.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(area); area.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove();
    }
    toast(ok ? `已复制 ${rows.length} 条` : '复制失败，请手动选择', ok ? 'success' : 'error');
  }

  function target(e) {
    const tools = e.target.closest && e.target.closest('[data-sim-logtools]');
    if (!tools) return null;
    return { v: view(tools.dataset.simLogtools), spec: findGroup(tools.dataset.simLogtools).log };
  }

  function onClick(e) {
    const hit = target(e);
    const chip = e.target.closest('[data-sim-logchip]');
    const op = e.target.closest('[data-sim-logop]');
    if (!hit || !(chip || op)) return false;
    const { v, spec } = hit;
    if (chip) {
      const { simLogchip: key, value } = chip.dataset;
      const now = v.chosen[key] || [];
      v.chosen[key] = !value ? [] : now.includes(value) ? now.filter((x) => x !== value) : [...now, value];
      v.limit = PAGE;
    } else if (op.dataset.simLogop === 'copy') copy(v, spec);
    else if (op.dataset.simLogop === 'more') v.limit += PAGE;
    else if (v.buffer && op.dataset.simLogop === 'pause') v.pausedAt = v.pausedAt == null ? v.buffer.last : null;
    else if (v.buffer && op.dataset.simLogop === 'clear') { v.cleared = clearedAt(v) ? null : { epoch: v.buffer.epoch, seq: v.buffer.last }; v.pausedAt = null; }
    update();
    return true;
  }

  function onInput(e) {
    if (e.target.dataset.simLogsearch === undefined) return false;
    const { v } = target(e);
    v.text = e.target.value; v.limit = PAGE;
    update();
    return true;
  }

  return { html, update, onClick, onInput };
}
