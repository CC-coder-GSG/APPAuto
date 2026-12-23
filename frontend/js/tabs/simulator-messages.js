// 模拟接收机 ·「报文输出」分区（2026-12-23，从笔记本 GUI 移植）
// 每行一种报文，改完立即下发；全部恢复默认等于「按 App 请求」。名称表来自笔记本的 identity_catalog。
import { keepFocusHtml } from './simulator-dom.js?v=20261223-1';

const INS_STATUS = 177; // 只有它支持选 8 / 12 字节布局

export function createMessages(ctx) {
  const { S, esc, toast, send, formDialog, currentReceiver, getPath } = ctx;
  let extra = new Set();   // 手工添加、还没有设置的编号
  let receiverId = null;
  let errors = {};
  let revision = 0;        // 被拒绝后强制按状态重画
  const configured = () => getPath(currentReceiver(), 'configuration.messages') || {};

  function html() {
    return `<div class="sim-cards"><section class="sim-card sim-group sim-group--wide">
      <header class="sim-group-head"><h3>报文输出</h3><span class="sim-mode-tag" title="修改后立即下发到接收机">即时生效</span></header>
      <p class="sim-hint">默认按测量大师的请求输出。这里可以强制停用某种报文、改输出周期或版本，用来复现丢报文、频率异常和版本不兼容。</p>
      <div id="simMessages"></div>
      <div class="sim-actions"><button type="button" class="secondary" data-sim-msg="add">添加其他报文</button></div>
    </section></div>`;
  }

  function update() {
    const box = document.getElementById('simMessages');
    if (!box || !currentReceiver()) return;
    if (receiverId !== S.receiverId) { receiverId = S.receiverId; extra = new Set(); errors = {}; }
    const names = (ctx.catalog() || {}).messages || {};
    if (!ctx.catalog()) ctx.loadCatalog().then((ok) => { if (ok) update(); });
    const config = configured();
    const ids = [...new Set([...Object.keys(names), ...Object.keys(config), ...extra])].map(Number).sort((a, b) => a - b);
    keepFocusHtml(box, `<!--${revision}--><div class="sim-tablewrap"><table class="sim-table"><thead><tr><th>编号</th><th>报文</th><th>输出</th><th>周期（秒）</th><th>版本</th><th>布局</th><th></th></tr></thead><tbody>
      ${ids.map((mid) => {
        const o = config[mid] || {};
        const state = o.enabled === undefined ? '' : String(o.enabled);
        const custom = Object.keys(o).length > 0;
        return `<tr class="${custom ? 'is-changed' : ''}"><td>${mid}</td><th>${esc(names[mid] || '自定义报文')}${errors[mid] ? `<small class="is-bad">${esc(errors[mid])}</small>` : ''}</th>
          <td><select data-sim-k="msg:${mid}:enabled" data-sim-msgf="${mid}:enabled" aria-label="${mid} 输出">${[['', '按 App 请求'], ['true', '启用'], ['false', '停用']].map(([v, l]) => `<option value="${v}" ${v === state ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
          <td><input type="number" min="0.01" step="any" placeholder="跟随订阅" data-sim-k="msg:${mid}:period" data-sim-msgf="${mid}:period" value="${esc(o.period)}" aria-label="${mid} 周期"></td>
          <td><input type="number" min="0" max="65535" step="1" placeholder="自动" data-sim-k="msg:${mid}:version" data-sim-msgf="${mid}:version" value="${esc(o.version)}" aria-label="${mid} 版本"></td>
          <td>${mid === INS_STATUS ? `<select data-sim-k="msg:${mid}:wire_size" data-sim-msgf="${mid}:wire_size" aria-label="${mid} 布局">${[['', '自动'], ['8', '8 字节'], ['12', '12 字节']].map(([v, l]) => `<option value="${v}" ${v === String(o.wire_size ?? '') ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}</td>
          <td>${custom ? `<button type="button" class="sim-linkbtn" data-sim-msg="reset" data-value="${mid}">恢复默认</button>` : ''}</td></tr>`;
      }).join('')}</tbody></table></div>`);
  }

  async function apply(mid, options) {
    const payload = Object.keys(options).length
      ? { message_policy: { id: String(mid), options } } : { messages: { [mid]: null } };
    const res = await send(payload, { quiet: true });
    if (res.ok === false) { errors[mid] = res.error; revision += 1; toast(`报文 ${mid} 未修改：${res.error}`, 'error'); } else { delete errors[mid]; }
    update();
  }

  // 一行的几个控件合成完整设置：周期 / 版本留空表示不指定
  function collect(mid) {
    const read = (name) => (document.querySelector(`[data-sim-msgf="${mid}:${name}"]`) || {}).value || '';
    const options = {};
    if (read('enabled')) options.enabled = read('enabled') === 'true';
    if (read('period')) options.period = Number(read('period'));
    if (read('version')) options.version = Number(read('version'));
    if (read('wire_size')) options.wire_size = Number(read('wire_size'));
    if (options.period !== undefined && !(options.period >= 0.01)) return { error: '周期至少 0.01 秒' };
    if (options.version !== undefined && !(Number.isInteger(options.version) && options.version >= 0 && options.version <= 65535)) return { error: '版本请输入 0–65535 的整数' };
    return { options };
  }

  async function onClick(e) {
    const el = e.target.closest('[data-sim-msg]');
    if (!el) return false;
    if (el.dataset.simMsg === 'reset') { apply(Number(el.dataset.value), {}); return true; }
    const values = await formDialog({ title: '添加其他报文', fields: [{ name: 'id', label: '报文编号', placeholder: '0–65535', validate: (v) => (/^\d+$/.test(v) && Number(v) <= 65535 ? '' : '请输入 0–65535 的整数') }] });
    if (values) { extra.add(String(Number(values.id))); update(); }
    return true;
  }

  function onChange(e) {
    const ref = e.target.dataset.simMsgf;
    if (!ref) return false;
    const mid = Number(ref.split(':')[0]);
    const { options, error } = collect(mid);
    if (error) { errors[mid] = error; update(); toast(`报文 ${mid}：${error}`, 'error'); return true; }
    apply(mid, options);
    return true;
  }

  return { html, update, onClick, onChange };
}
