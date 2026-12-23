// 模拟接收机页共用：重画一块内容但不打断正在输入的人（2026-12-23）
// 控件用 data-sim-k 标识。重画后焦点回到同一控件；正在输入、还没提交的文字也保留
// （已提交的值记在 __simCommitted，由 change 事件写入，重画时改用规整后的新值）。
// 鼠标按在按钮上还没松开时先不重画（留给下一次轮询），否则按钮被换掉，这次点击就丢了：
// 典型情形是改完输入框不失焦直接点「应用」，失焦触发的重画正好发生在按下和松开之间。
let pressed = null; let pressedAt = 0;
document.addEventListener('pointerdown', (e) => { pressed = e.target.closest && e.target.closest('button, summary'); pressedAt = Date.now(); }, true);
['pointerup', 'pointercancel'].forEach((name) => document.addEventListener(name, () => { pressed = null; }, true));

export function keepFocusHtml(el, html) {
  if (!el || el.__simHtml === html) return;
  if (pressed && el.contains(pressed) && Date.now() - pressedAt < 1000) return;
  const active = document.activeElement;
  const key = active && el.contains(active) ? active.dataset.simK : '';
  const typing = key && active.tagName === 'INPUT' && !['checkbox', 'file'].includes(active.type);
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
