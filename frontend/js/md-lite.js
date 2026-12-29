/**
 * MdLite —— 不可信 Markdown 的安全渲染（App 与网页共用）。
 *
 * 用于外部文章、模型译文和用户填写的正文。先转义再拼标签：原文里的 HTML 一律显示为文字，
 * 链接和图片只放行 http(s)。不追求完整 CommonMark，只覆盖文章里实际出现的写法。
 * 用法：MdLite.render(text, { breaks: true })  → HTML 字符串，外层自行加 class="md"
 */
(function (root) {
  "use strict";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (/^https?:\/\/[^\s]+$/i.test(u) ? u : null);
  const anchor = (url, html) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow">${html}</a>`;

  const TOKEN = new RegExp([
    /\\([\\`*_{}\[\]()#+\-.!|<>~])/.source,                                   // 1 转义
    /(`+)([^`]|[^`][\s\S]*?[^`])\2(?!`)/.source,                               // 2,3 行内代码
    /(!?)\[((?:\\.|\[[^\[\]]*\]|[^\[\]\\])*)\]\(\s*<?((?:\\.|\([^\s()]*\)|[^\s()<>\\])+)>?(?:\s+"[^"]*")?\s*\)/.source, // 4,5,6 图片/链接
    /<(https?:\/\/[^\s<>]+)>/.source,                                          // 7 自动链接
    /(https?:\/\/[^\s<>"'`*，。；：！？、（）《》“”]+)/.source,                   // 8 裸网址
    /\*\*(?=\S)([\s\S]*?\S)\*\*/.source,                                       // 9 加粗
    /\*(?=[^\s*])([^*]*[^\s*])\*(?!\*)/.source,                                // 10 斜体
    /(?<![A-Za-z0-9_])_(?=[^\s_])([^_]*[^\s_])_(?![A-Za-z0-9_])/.source,       // 11 斜体
    /~~(?=\S)([^~]*\S)~~/.source,                                              // 12 删除线
    /<br\s*\/?>/.source,
  ].join("|"), "g");

  function inline(text, opt, depth) {
    if (depth > 6) return esc(text);
    let out = "", last = 0;
    for (const m of text.matchAll(TOKEN)) {
      out += esc(text.slice(last, m.index));
      last = m.index + m[0].length;
      const next = (s) => inline(s, opt, depth + 1);
      if (m[1] !== undefined) out += esc(m[1]);
      else if (m[2] !== undefined) out += `<code>${esc(m[3].replace(/^ (.*[^ ].*) $/, "$1"))}</code>`;
      else if (m[6] !== undefined) {
        const url = safeUrl(m[6].replace(/\\(.)/g, "$1"));
        if (!url) out += m[4] ? esc(m[5]) : next(m[5]);
        else if (m[4]) out += `<img src="${esc(url)}" alt="${esc(m[5])}" loading="lazy" referrerpolicy="no-referrer">`;
        else out += anchor(url, next(m[5]).replace(/<a [^>]*>|<\/a>/g, "") || esc(url));
      } else if (m[7] !== undefined) out += anchor(m[7], esc(m[7]));
      else if (m[8] !== undefined) {
        const tail = /[.,;:!?)\]]+$/.exec(m[8]);
        const url = tail ? m[8].slice(0, -tail[0].length) : m[8];
        out += (safeUrl(url) ? anchor(url, esc(url)) : esc(url)) + esc(tail ? tail[0] : "");
      } else if (m[9] !== undefined) out += `<strong>${next(m[9])}</strong>`;
      else if (m[10] !== undefined || m[11] !== undefined) out += `<em>${next(m[10] ?? m[11])}</em>`;
      else if (m[12] !== undefined) out += `<del>${next(m[12])}</del>`;
      else out += "<br>";
    }
    out += esc(text.slice(last));
    return opt.breaks ? out.replace(/\n/g, "<br>") : out;
  }

  const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\S.*)?$/;
  const HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const TABLE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const indentOf = (l) => l.length - l.trimStart().length;

  function cells(line) {
    const out = [""];
    const s = line.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1");
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && s[i + 1] === "|") { out[out.length - 1] += "|"; i++; }
      else if (s[i] === "|") out.push("");
      else out[out.length - 1] += s[i];
    }
    return out.map((x) => x.trim());
  }

  function blocks(lines, opt, depth) {
    let html = "", i = 0;
    const text = (s) => inline(s, opt, 0);
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m = FENCE.exec(line);
      if (m) {
        const mark = m[1], pad = indentOf(line), body = [];
        for (i++; i < lines.length; i++) {
          const t = lines[i].trim();
          if (t.length >= mark.length && t === mark[0].repeat(t.length)) { i++; break; }
          body.push(lines[i].slice(Math.min(pad, indentOf(lines[i]))));
        }
        html += `<pre${m[2] ? ` data-lang="${esc(m[2])}"` : ""}><code>${esc(body.join("\n"))}</code></pre>`;
        continue;
      }
      if ((m = HEAD.exec(line))) { html += `<h${m[1].length}>${text(m[2])}</h${m[1].length}>`; i++; continue; }
      if (RULE.test(line)) { html += "<hr>"; i++; continue; }
      if (/^\s{0,3}>/.test(line)) {
        const body = [];
        while (i < lines.length && lines[i].trim() && (/^\s{0,3}>/.test(lines[i]) || body.length)) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
        html += `<blockquote>${depth > 8 ? text(body.join("\n")) : blocks(body, opt, depth + 1)}</blockquote>`;
        continue;
      }
      if (line.includes("|") && i + 1 < lines.length && lines[i + 1].includes("-") && TABLE.test(lines[i + 1]) && cells(line).length === cells(lines[i + 1]).length) {
        const head = cells(line), rows = [];
        for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
        html += `<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${text(c)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${head.map((_, k) => `<td>${text(r[k] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
        continue;
      }
      m = ITEM.exec(line);
      if (m && depth <= 8) {
        const base = m[1].length, ordered = /\d/.test(m[2]), items = [], start = parseInt(m[2], 10);
        while (i < lines.length) {
          const k = ITEM.exec(lines[i]);
          if (!k || k[1].length < base || k[1].length > base + 1 || /\d/.test(k[2]) !== ordered) break;
          const width = k[1].length + k[2].length + 1, body = [k[4] || ""];
          for (i++; i < lines.length; i++) {
            const l = lines[i];
            if (!l.trim()) {
              // 空行后仍缩进的内容属于本项，否则本项结束
              let n = i + 1;
              while (n < lines.length && !lines[n].trim()) n++;
              if (n < lines.length && indentOf(lines[n]) > base + 1) { body.push(""); continue; }
              i = n;
              break;
            }
            if (indentOf(l) <= base + 1 && (ITEM.test(l) || HEAD.test(l) || FENCE.test(l))) break;
            body.push(l.slice(Math.min(width, indentOf(l))));
          }
          items.push(body);
        }
        const tag = ordered ? "ol" : "ul";
        html += `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${items.map((b) => {
          const inner = blocks(b, opt, depth + 1);
          // 单段的列表项不套 <p>，间距更紧凑
          return `<li>${inner.replace(/^<p>([\s\S]*?)<\/p>/, "$1")}</li>`;
        }).join("")}</${tag}>`;
        continue;
      }
      const body = [line.trim()];
      for (i++; i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEAD.test(lines[i]) && !ITEM.test(lines[i]) && !/^\s{0,3}>/.test(lines[i]) && !RULE.test(lines[i]); i++) body.push(lines[i].trim());
      html += `<p>${text(body.join("\n"))}</p>`;
    }
    return html;
  }

  function render(source, options) {
    const lines = String(source ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
    return blocks(lines, { breaks: false, ...options }, 0);
  }

  root.MdLite = { render, esc };
  if (typeof module !== "undefined" && module.exports) module.exports = root.MdLite;
})(typeof window !== "undefined" ? window : globalThis);
