/**
 * 织流 Weaveflow — 动效引擎
 *
 * 职责（与业务零耦合，挂在 showTab 之后做纯视觉增强）：
 *  1. 左侧导航 rail 的流体弹簧指示器（FLIP）+ 选中态（修复 active-tab 从未被设置的问题）
 *  2. Tab 切换时章节内容的 stagger 弹簧入场
 *  3. .metric-value 数字 count-up（easeOutExpo），含 SSE/报表异步刷新时的增量动画
 *  4. 章节编号注入（01/02/…，对应每个 section 的 h2）
 *
 * 加载方式：<script defer>，在 index.html 内联脚本（定义 showTab）之后执行。
 */
(function () {
  "use strict";

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const TAB_BUTTON_MAP = {
    assign: "tabAssignBtn", mine: "tabMineBtn", "task-board": "tabTaskBoardBtn",
    feedback: "tabFeedbackBtn", "field-test": "tabFieldTestBtn",
    "build-records": "tabBuildRecordsBtn", "testcase-center": "tabTestcaseCenterBtn",
    report: "tabReportBtn", activity: "tabActivityBtn",
    data: "tabDataBtn", "zentao-ai": "tabZentaoAiBtn",
    jenkins: "tabJenkinsBtn", "cad-test": "tabCadTestBtn", terminal: "tabTerminalBtn",
    learning: "tabLearningBtn", tools: "tabToolsBtn",
    bugly: "tabBuglyBtn", "competitor-analysis": "tabCompetitorAnalysisBtn",
  };
  // retest / overall-test 是工作台子页，归并到 mine
  const ALIAS = { retest: "mine", "overall-test": "mine", "database-compare": "tools", "learning-steer": "learning", "content-review": "learning" };

  /* ── 1. 流体导航指示器 ─────────────────────────────── */

  let indicator = null;

  function ensureIndicator() {
    const tabs = document.getElementById("tabs");
    if (!tabs) return null;
    // 壳层 v2：导航项位于可滚动的 .nav-scroll（position:relative）内，
    // 指示器必须与它们同处一个滚动容器，offsetTop 才对得上且随列表滚动
    const host = tabs.querySelector(".nav-scroll") || tabs;
    if (!indicator || !indicator.isConnected || indicator.parentElement !== host) {
      if (indicator && indicator.isConnected) indicator.remove();
      indicator = document.createElement("div");
      indicator.id = "weaveRailIndicator";
      indicator.setAttribute("aria-hidden", "true");
      host.prepend(indicator);
    }
    return indicator;
  }

  function markActive(name) {
    const resolved = ALIAS[name] || name;
    Object.entries(TAB_BUTTON_MAP).forEach(([key, id]) => {
      const btn = document.getElementById(id);
      if (btn) btn.classList.toggle("active-tab", key === resolved);
    });
  }

  function moveIndicator() {
    const ind = ensureIndicator();
    const active = document.querySelector("#tabs button.active-tab");
    if (!ind) return;
    if (!active || active.classList.contains("hidden")) {
      ind.style.opacity = "0";
      return;
    }
    ind.style.opacity = "1";
    ind.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
    ind.style.width = `${active.offsetWidth}px`;
    ind.style.height = `${active.offsetHeight}px`;
  }

  /* ── 2. 章节 stagger 入场 ──────────────────────────── */

  const STAGGER_CAP = 12;

  function staggerSection(name) {
    if (reduceMotion) return;
    const resolved = ALIAS[name] || name;
    const section = document.getElementById("tab-" + resolved);
    if (!section || section.classList.contains("hidden")) return;
    const children = Array.from(section.children).filter(
      (el) => !el.classList.contains("hidden") && el.tagName !== "SCRIPT"
    );
    children.forEach((el, i) => {
      el.classList.remove("weave-enter");
      if (i < STAGGER_CAP) {
        el.style.setProperty("--wi", i);
        // 强制 reflow 以便重复触发动画
        void el.offsetWidth;
        el.classList.add("weave-enter");
      }
    });
  }

  // 入场动画结束后摘掉类，避免 transform 残留影响 sticky/fixed 子元素
  document.addEventListener("animationend", (e) => {
    if (e.animationName === "weaveFloatIn" && e.target.classList) {
      e.target.classList.remove("weave-enter");
    }
  });

  /* ── 3. 数字 count-up ─────────────────────────────── */

  function animateNumber(el, from, to, suffix, dur) {
    el.dataset.weaveAnimating = "1";
    const t0 = performance.now();
    function tick(now) {
      const p = Math.min((now - t0) / dur, 1);
      const eased = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
      el.textContent = Math.round(from + (to - from) * eased) + suffix;
      if (p < 1) {
        requestAnimationFrame(tick);
      } else {
        delete el.dataset.weaveAnimating;
      }
    }
    requestAnimationFrame(tick);
  }

  // 解析 "128" / "86%" / "12 条" 这类文本；不可解析则返回 null
  function parseMetric(text) {
    const m = /^\s*(-?\d[\d,]*)\s*(.*)$/.exec(text || "");
    if (!m) return null;
    const value = parseInt(m[1].replace(/,/g, ""), 10);
    if (!Number.isFinite(value) || Math.abs(value) > 1e7) return null;
    return { value, suffix: m[2] ? (text.includes(" ") ? " " + m[2] : m[2]) : "" };
  }

  function countUpIn(rootEl) {
    if (reduceMotion) return;
    rootEl.querySelectorAll(".metric-value").forEach((el) => {
      if (el.dataset.weaveAnimating) return;
      const parsed = parseMetric(el.textContent);
      if (!parsed || parsed.value === 0) return;
      animateNumber(el, 0, parsed.value, parsed.suffix, Math.min(900, 450 + Math.abs(parsed.value)));
    });
  }

  // 异步刷新（报表加载 / SSE 推送）时，让数字从旧值滚到新值
  function observeMetrics() {
    if (reduceMotion || typeof MutationObserver === "undefined") return;
    const seen = new WeakMap();
    const mo = new MutationObserver((muts) => {
      muts.forEach((m) => {
        const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (!el || !el.classList || !el.classList.contains("metric-value")) return;
        if (el.dataset.weaveAnimating) return;
        const parsed = parseMetric(el.textContent);
        if (!parsed) return;
        const prev = seen.get(el);
        seen.set(el, parsed.value);
        if (prev === undefined || prev === parsed.value) return;
        animateNumber(el, prev, parsed.value, parsed.suffix, 650);
      });
    });
    mo.observe(document.body, { subtree: true, childList: true, characterData: true });
  }

  /* ── 4. 章节编号注入 ──────────────────────────────── */

  function injectChapterNumbers() {
    let n = 0;
    document.querySelectorAll("section.card[id^='tab-']").forEach((section) => {
      const h2 = section.querySelector("h2");
      if (!h2 || h2.querySelector(".chapter-no")) return;
      n += 1;
      const span = document.createElement("span");
      span.className = "chapter-no";
      span.textContent = String(n).padStart(2, "0");
      h2.prepend(span);
    });
  }

  /* ── 接线 ─────────────────────────────────────────── */

  function onTabShown(requestedName) {
    // showTab 内部可能因权限/模块未就绪而改用 fallback tab，
    // 因此以"实际可见的 section"为准，而非入参
    const name = currentVisibleTab() || ALIAS[requestedName] || requestedName;
    markActive(name);
    // 等按钮 hidden 状态/布局稳定后再定位指示器；选中项在侧栏可视区外时滚入
    requestAnimationFrame(() => {
      moveIndicator();
      const active = document.querySelector("#tabs button.active-tab");
      if (active && active.offsetParent) active.scrollIntoView({ block: "nearest" });
    });
    staggerSection(name);
    const section = document.getElementById("tab-" + (ALIAS[name] || name));
    if (section) countUpIn(section);
  }

  function wrapShowTab() {
    const orig = window.showTab;
    if (typeof orig !== "function" || orig.__weaveWrapped) return;
    const wrapped = async function (name) {
      await orig.apply(this, arguments);
      onTabShown(name);
    };
    wrapped.__weaveWrapped = true;
    window.showTab = wrapped;
  }

  function currentVisibleTab() {
    // tab-retest / tab-overall-test 是「我的工作台」的子页，被 mountWorkbenchSubpages
    // 搬进 tab-mine 内部，且自身永远不带 .hidden（仅靠祖先隐藏）。若按文档顺序直接取
    // 第一个 :not(.hidden) 的 section，会在离开 mine 后误命中这段嵌套子页，导致排在
    // mine 之后的 tab 拿不到指示器/入场动画。这里跳过子页，并用 offsetParent 排除
    // 「祖先被隐藏」的实际不可见 section。
    const list = document.querySelectorAll("section.card[id^='tab-']:not(.hidden)");
    for (const s of list) {
      if (s.id === "tab-retest" || s.id === "tab-overall-test") continue;
      if (s.offsetParent === null) continue;
      return s.id.replace(/^tab-/, "");
    }
    return null;
  }

  /* ── 5. SSE 流光角度回退（不支持 @property 的浏览器） ──
     weave.css 用 @property 注册 --sse-ang，由 CSS 动画插值角度实现色彩沿
     边缘流动。老内核（Chrome<85、Firefox<128、双核浏览器兼容模式等）不支持
     注册型属性：角度不插值、动画对未注册变量只做离散翻转（0↔360 视觉等价），
     流光退化成静态。这里检测到不支持时改用 rAF 驱动：
     - 注入 animation:none 停掉元素上的离散动画（它会盖住继承值）；
     - 在 :root 上逐帧写 --sse-ang（未注册的自定义属性天然继承到 ::before）。
     支持 @property 的浏览器直接返回，不产生任何开销。 */
  function sseAngleFallback() {
    if (reduceMotion) return;
    try {
      if (window.CSS && CSS.registerProperty) {
        // 直接注册 --sse-ang 本身：CSS @property 已生效会抛 InvalidModificationError
        // （说明支持，返回）；未生效则 JS 注册补位，CSS 动画同样能插值（返回）。
        CSS.registerProperty({ name: "--sse-ang", syntax: "<angle>", inherits: true, initialValue: "0deg" });
        // 悬停/焦点流光的角度变量同样补注册（Chrome 78-84 只有 JS 注册没有 @property）
        try {
          CSS.registerProperty({ name: "--w-ang", syntax: "<angle>", inherits: false, initialValue: "0deg" });
        } catch (e2) { /* 已注册即达成目的 */ }
        return;
      }
    } catch (e) {
      if (e && e.name === "InvalidModificationError") return; // 已注册 = @property 生效
      // 其余异常说明注册型属性不可用 → 走 rAF 回退
    }
    const style = document.createElement("style");
    // 空 keyframes 覆盖同名 weaveAngSpin：元素上的离散动画不再逐帧写 0/360
    // 覆盖自身 --w-ang，:root 继承下来的 rAF 角度才能生效（--w-ang 未注册时
    // 默认可继承，恰好补上 @property inherits:false 缺席后的传递通道）。
    style.textContent = ".sse-glow { animation: none !important; } @keyframes weaveAngSpin {}";
    document.head.appendChild(style);
    const PERIOD = 4800;
    const HOVER_PERIOD = 3000; // 与 weave.css 悬停流光环 3s 同速
    function tick(now) {
      if (document.querySelector(".sse-glow")) {
        const deg = ((now % PERIOD) / PERIOD * 360).toFixed(1) + "deg";
        document.documentElement.style.setProperty("--sse-ang", deg);
      }
      // 悬停不可预知，常驻驱动（只写 :root 一个变量，未悬停时无人引用，开销可忽略）
      const wdeg = ((now % HOVER_PERIOD) / HOVER_PERIOD * 360).toFixed(1) + "deg";
      document.documentElement.style.setProperty("--w-ang", wdeg);
      window.requestAnimationFrame(tick);
    }
    window.requestAnimationFrame(tick);
  }

  function init() {
    document.documentElement.classList.add("weave");
    wrapShowTab();
    injectChapterNumbers();
    observeMetrics();
    ensureIndicator();
    sseAngleFallback();
    // 应用启动时 app.js 可能已经展示了默认 tab
    const name = currentVisibleTab();
    if (name) onTabShown(name);
    // 登录完成后按钮可见性会变化，多校准几次指示器
    let tries = 0;
    const timer = setInterval(() => {
      moveIndicator();
      const visible = currentVisibleTab();
      if (visible && !document.querySelector("#tabs button.active-tab")) markActive(visible);
      if (++tries >= 10) clearInterval(timer);
    }, 500);
    window.addEventListener("resize", moveIndicator);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.WeaveMotion = { moveIndicator, staggerSection, countUpIn };
})();
