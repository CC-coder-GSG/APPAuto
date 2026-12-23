// 模拟接收机页共用：重画一块内容但不打断正在输入的人（2026-12-23）
// 控件用 data-sim-k 标识。重画后焦点回到同一控件；正在输入、还没提交的文字也保留
// （已提交的值记在 __simCommitted，由 change 事件写入，重画时改用规整后的新值）。
export function keepFocusHtml(el, html) {
  if (!el || el.__simHtml === html) return;
  const active = document.activeElement;
  const key = active && el.contains(active) ? active.dataset.simK : '';
  const typing = key && active.tagName === 'INPUT' && active.type !== 'checkbox';
  const saved = typing ? { value: active.value, edited: active.value !== active.defaultValue && active.value !== active.__simCommitted } : null;
  let range = null;
  if (typing) { try { range = [active.selectionStart, active.selectionEnd]; } catch { range = null; } }
  const scroll = [...el.querySelectorAll('.sim-tablewrap, .sim-hits')].map((box) => box.scrollTop);
  el.__simHtml = html;
  el.innerHTML = html;
  [...el.querySelectorAll('.sim-tablewrap, .sim-hits')].forEach((box, i) => { if (scroll[i]) box.scrollTop = scroll[i]; });
  if (!key) return;
  const next = [...el.querySelectorAll('[data-sim-k]')].find((node) => node.dataset.simK === key);
  if (!next) return;
  if (saved && saved.edited) next.value = saved.value;
  next.focus({ preventScroll: true });
  if (range && range[0] != null) { try { next.setSelectionRange(range[0], range[1]); } catch { /* 数字框不支持选区 */ } }
}
