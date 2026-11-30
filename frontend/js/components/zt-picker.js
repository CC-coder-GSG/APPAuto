// 禅道风格选择器（2026-11-30）：单选 / 多选、按文字 / 编号 / 拼音（禅道选项自带 keys）检索、
// 键盘上下选择、多选以标签展示。选项多时只渲染前 MAX_RENDER 项，输入关键字筛选。
// 弹层挂 body（position: fixed），不会被侧栏滚动容器裁切；样式见 weave.css R29 .ztp-*。
//
//   const p = createPicker(el, { items, multiple, value, placeholder, onChange, remote, clearable });
//   p.setItems(items) / p.setValue(v) / p.getValue() / p.setDisabled(b) / p.setLoading(b) / p.destroy()
// items: [{ value, text, keys?, hint? }]；value：单选为字符串，多选为字符串数组。
// remote(q) => Promise<items>：远程搜索（如来源用例），输入后防抖调用。
import { escapeHtml } from '../utils.js';

const MAX_RENDER = 200;
let openPicker = null;

function norm(v) { return String(v ?? '').toLowerCase(); }

export function createPicker(host, opts = {}) {
  const o = { multiple: false, clearable: true, placeholder: '请选择', ...opts };
  let items = [];
  let byValue = new Map();
  let value = o.multiple ? [] : '';
  let disabled = false;
  let loading = false;
  let pop = null;
  let active = -1;
  let shown = [];
  let remoteTimer = 0;
  let remoteSeq = 0;

  host.classList.add('ztp');
  host.innerHTML = `<div class="ztp-box" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false">
      <div class="ztp-val"></div>
      <button type="button" class="ztp-clear" tabindex="-1" aria-label="清除" hidden>×</button>
      <svg class="ztp-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </div>`;
  const box = host.querySelector('.ztp-box');
  const valEl = host.querySelector('.ztp-val');
  const clearBtn = host.querySelector('.ztp-clear');

  function labelOf(v) {
    const it = byValue.get(String(v));
    return it ? it.text : String(v);
  }

  function renderValue() {
    const has = o.multiple ? value.length > 0 : value !== '';
    if (loading) {
      valEl.innerHTML = '<span class="ztp-ph">加载中…</span>';
    } else if (!has) {
      valEl.innerHTML = `<span class="ztp-ph">${escapeHtml(o.placeholder)}</span>`;
    } else if (o.multiple) {
      valEl.innerHTML = value.map((v) => `<span class="ztp-tag" data-v="${escapeHtml(v)}"><span>${escapeHtml(labelOf(v))}</span><i data-remove="${escapeHtml(v)}" aria-label="移除">×</i></span>`).join('');
    } else {
      valEl.innerHTML = `<span class="ztp-text" title="${escapeHtml(labelOf(value))}">${escapeHtml(labelOf(value))}</span>`;
    }
    clearBtn.hidden = !(o.clearable && has && !disabled);
    host.classList.toggle('is-empty', !has);
    host.classList.toggle('is-disabled', disabled);
    box.setAttribute('aria-disabled', disabled ? 'true' : 'false');
  }

  function emit() {
    renderValue();
    o.onChange?.(getValue());
    host.dispatchEvent(new CustomEvent('ztp-change', { bubbles: true, detail: getValue() }));
  }

  function filter(q) {
    const kw = norm(q).trim();
    if (!kw) return items;
    return items.filter((it) => norm(it.text).includes(kw) || norm(it.value).includes(kw) || norm(it.keys).includes(kw) || norm(it.hint).includes(kw));
  }

  function renderList(q = '') {
    if (!pop) return;
    const list = pop.querySelector('.ztp-list');
    shown = filter(q);
    const total = shown.length;
    const slice = shown.slice(0, MAX_RENDER);
    const selected = new Set(o.multiple ? value : [value]);
    if (!slice.length) {
      list.innerHTML = `<div class="ztp-none">${o.remote && !q ? '输入关键字搜索' : '无匹配选项'}</div>`;
      active = -1;
      return;
    }
    if (active < 0 || active >= slice.length) active = Math.max(0, slice.findIndex((it) => selected.has(String(it.value))));
    list.innerHTML = slice.map((it, i) => `<div class="ztp-opt${i === active ? ' is-active' : ''}${selected.has(String(it.value)) ? ' is-on' : ''}" role="option" data-i="${i}">
        ${o.multiple ? '<span class="ztp-check" aria-hidden="true"></span>' : ''}
        <span class="ztp-opt-text">${escapeHtml(it.text)}</span>${it.hint ? `<small>${escapeHtml(it.hint)}</small>` : ''}
      </div>`).join('') + (total > slice.length ? `<div class="ztp-more">共 ${total} 项，仅显示前 ${MAX_RENDER} 项，输入关键字筛选</div>` : '');
  }

  function place() {
    if (!pop) return;
    const r = box.getBoundingClientRect();
    const width = Math.max(r.width, o.popWidth || 240);
    const below = window.innerHeight - r.bottom;
    const maxH = Math.min(340, Math.max(below, r.top) - 16);
    pop.style.width = `${Math.min(width, window.innerWidth - 16)}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
    pop.style.maxHeight = `${maxH}px`;
    if (below < 220 && r.top > below) {
      pop.style.top = '';
      pop.style.bottom = `${window.innerHeight - r.top + 4}px`;
    } else {
      pop.style.bottom = '';
      pop.style.top = `${r.bottom + 4}px`;
    }
  }

  function pick(i) {
    const it = shown[i];
    if (!it) return;
    const v = String(it.value);
    if (o.multiple) {
      value = value.includes(v) ? value.filter((x) => x !== v) : [...value, v];
      emit();
      renderList(pop?.querySelector('input')?.value || '');
      place();
    } else {
      value = v;
      close();
      emit();
      box.focus();
    }
  }

  function runRemote(q) {
    clearTimeout(remoteTimer);
    const seq = ++remoteSeq;
    remoteTimer = setTimeout(async () => {
      try {
        const res = await o.remote(q);
        if (seq !== remoteSeq || !pop) return;
        const keep = (o.multiple ? value : [value]).filter(Boolean).map((v) => byValue.get(v)).filter(Boolean);
        setItems([...keep, ...(res || []).filter((r) => !keep.some((k) => String(k.value) === String(r.value)))], { keepOpen: true });
        renderList('');
      } catch { /* 远程搜索失败保留原列表 */ }
    }, 280);
  }

  function open() {
    if (disabled || pop) return;
    openPicker?.close();
    pop = document.createElement('div');
    pop.className = 'ztp-pop';
    pop.innerHTML = `<div class="ztp-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><input type="text" placeholder="${escapeHtml(o.searchPlaceholder || '搜索（支持拼音首字母）')}" autocomplete="off"></div><div class="ztp-list" role="listbox"></div>`;
    document.body.appendChild(pop);
    openPicker = api;
    box.setAttribute('aria-expanded', 'true');
    host.classList.add('is-open');
    active = -1;
    renderList('');
    place();
    const input = pop.querySelector('input');
    input.focus({ preventScroll: true });
    input.addEventListener('input', () => {
      active = 0;
      if (o.remote) runRemote(input.value);
      renderList(o.remote ? '' : input.value);
    });
    input.addEventListener('keydown', onKey);
    pop.addEventListener('mousedown', (ev) => {
      const opt = ev.target.closest('.ztp-opt');
      if (ev.target !== input) ev.preventDefault();
      if (opt) pick(Number(opt.dataset.i));
    });
    pop.querySelector('.ztp-list').addEventListener('mousemove', (ev) => {
      const opt = ev.target.closest('.ztp-opt');
      if (!opt) return;
      const i = Number(opt.dataset.i);
      if (i === active) return;
      active = i;
      pop.querySelectorAll('.ztp-opt').forEach((n, k) => n.classList.toggle('is-active', k === i));
    });
    if (o.remote && !items.length) runRemote('');
    setTimeout(() => {
      document.addEventListener('mousedown', onOutside, true);
      window.addEventListener('resize', close);
      document.addEventListener('scroll', onScroll, true);
    });
  }

  function close() {
    if (!pop) return;
    pop.remove();
    pop = null;
    if (openPicker === api) openPicker = null;
    box.setAttribute('aria-expanded', 'false');
    host.classList.remove('is-open');
    document.removeEventListener('mousedown', onOutside, true);
    window.removeEventListener('resize', close);
    document.removeEventListener('scroll', onScroll, true);
  }

  function onOutside(ev) {
    if (pop && !pop.contains(ev.target) && !host.contains(ev.target)) close();
  }
  function onScroll(ev) {
    if (pop && !pop.contains(ev.target)) close();
  }

  function onKey(ev) {
    const opts = pop ? pop.querySelectorAll('.ztp-opt') : [];
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (!opts.length) return;
      active = (active + (ev.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
      opts.forEach((n, k) => n.classList.toggle('is-active', k === active));
      opts[active]?.scrollIntoView({ block: 'nearest' });
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      if (active >= 0) pick(active);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      box.focus();
    } else if (ev.key === 'Tab') {
      close();
    } else if (ev.key === 'Backspace' && o.multiple && !ev.target.value && value.length) {
      value = value.slice(0, -1);
      emit();
      renderList('');
    }
  }

  box.addEventListener('click', (ev) => {
    const rm = ev.target.closest('[data-remove]');
    if (rm) {
      ev.stopPropagation();
      if (disabled) return;
      value = value.filter((v) => v !== rm.dataset.remove);
      emit();
      return;
    }
    if (ev.target.closest('.ztp-clear')) {
      ev.stopPropagation();
      value = o.multiple ? [] : '';
      emit();
      return;
    }
    pop ? close() : open();
  });
  box.addEventListener('keydown', (ev) => {
    if (pop) return;
    if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      open();
    }
  });

  function setItems(list, { keepOpen = false } = {}) {
    items = (list || []).filter((it) => it && it.value !== undefined && it.value !== null && String(it.value) !== '')
      .map((it) => ({ ...it, value: String(it.value), text: String(it.text ?? it.value) }));
    byValue = new Map(items.map((it) => [it.value, it]));
    if (!o.remote) {
      // 选项变了：丢掉已不存在的取值（远程搜索的列表只是候选，不清值）
      value = o.multiple ? value.filter((v) => byValue.has(v)) : (byValue.has(value) ? value : '');
    }
    renderValue();
    if (pop && !keepOpen) renderList(pop.querySelector('input')?.value || '');
  }

  function setValue(v, { silent = true } = {}) {
    if (o.multiple) {
      const arr = Array.isArray(v) ? v : (v ? String(v).split(',') : []);
      value = [...new Set(arr.map(String).filter((x) => x && (o.remote || byValue.has(x))))];
    } else {
      const s = v === null || v === undefined ? '' : String(v);
      value = s && (o.remote || byValue.has(s)) ? s : '';
    }
    silent ? renderValue() : emit();
  }

  function getValue() { return o.multiple ? [...value] : value; }

  const api = {
    el: host,
    setItems,
    setValue,
    getValue,
    getItems: () => items,
    getLabel: () => (o.multiple ? value.map(labelOf) : (value ? labelOf(value) : '')),
    setDisabled(b) { disabled = !!b; if (disabled) close(); renderValue(); },
    setLoading(b) { loading = !!b; renderValue(); },
    open,
    close,
    focus() { box.focus(); },
    destroy() { close(); host.innerHTML = ''; host.classList.remove('ztp'); },
  };
  setItems(o.items || []);
  if (o.value !== undefined) setValue(o.value);
  renderValue();
  return api;
}
