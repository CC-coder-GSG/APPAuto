"""读取 EPUB：正文转成 Markdown 段落，并按目录给出建议的分节。

只用标准库。电子书是外部文件，一律当作不可信数据：限制解压大小和文件数，不解析外部实体，
不保留 HTML，只接受常见位图。带加密（DRM）的直接拒绝，不尝试解密。
"""
from __future__ import annotations

import hashlib
import posixpath
import re
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable, Iterator, Optional
from urllib.parse import unquote, urldefrag
from xml.etree import ElementTree

MAX_FILES, MAX_TOTAL, MAX_TEXT, MAX_IMAGE = 20_000, 600 * 1024 * 1024, 20 * 1024 * 1024, 15 * 1024 * 1024
MAX_BLOCKS, MAX_BLOCK_CHARS, MAX_DEPTH = 60_000, 20_000, 60
GOAL, LIMIT = 10.0, 15.0  # 一节大约读 10 分钟，最长 15 分钟
SHORT, STRETCH = 3.0, 18.0  # 不到 3 分钟的碎片并进同一章的邻居，合起来不超过 18 分钟
ZH_SPEED, EN_SPEED = 400.0, 1100.0  # 每分钟字符数，与 QA Learn 的算法一致
IMAGE_HOST = "https://book.invalid/"  # 正文里的图片先写成占位网址，显示时再换成带签名的地址


class BookError(ValueError):
    """给用户看的原因。"""


# ── HTML → 轻量树 ────────────────────────────
VOID = {"img", "br", "hr", "input", "meta", "link", "col", "source", "area", "wbr", "image"}
SKIP = {"script", "style", "head", "title", "template", "noscript", "iframe", "object", "audio", "video", "form", "rt", "rp", "nav"}
BLOCK = {"p", "div", "section", "article", "aside", "header", "footer", "main", "figure", "figcaption", "blockquote", "ul", "ol", "li", "dl", "dt", "dd",
         "table", "pre", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "details", "summary", "address", "center", "body"}


class Node:
    __slots__ = ("tag", "attrs", "kids")

    def __init__(self, tag: str, attrs: Optional[dict] = None):
        self.tag, self.attrs, self.kids = tag, attrs or {}, []


class _Tree(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Node("body")
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        tag = tag.split(":")[-1]
        if tag in ("html", "body"):
            self.root.attrs.update({k: v or "" for k, v in attrs})
            return
        # 没写结束标签的段落和列表项
        if tag in BLOCK and self.stack[-1].tag == "p":
            self.stack.pop()
        node = Node(tag, {k.split(":")[-1] if k.startswith("xlink:") else k: v or "" for k, v in attrs})
        self.stack[-1].kids.append(node)
        if tag not in VOID and len(self.stack) < 400:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        depth = len(self.stack)
        self.handle_starttag(tag, attrs)
        if tag.split(":")[-1] not in VOID and len(self.stack) > min(depth, 1):
            if self.stack[-1].tag == tag.split(":")[-1]:
                self.stack.pop()

    def handle_endtag(self, tag):
        tag = tag.split(":")[-1]
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        self.stack[-1].kids.append(data)


def _tree(html: str) -> Node:
    parser = _Tree()
    parser.feed(html)
    parser.close()
    return parser.root


def _walk(node: Node) -> Iterator[Node]:
    todo = [node]
    while todo:
        x = todo.pop()
        yield x
        todo.extend(k for k in reversed(x.kids) if isinstance(k, Node))


def _plain(node: Any) -> str:
    if isinstance(node, str):
        return node
    if node.tag in SKIP:
        return ""
    if node.tag == "br":
        return "\n"
    return "".join(_plain(k) for k in node.kids)


CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b\u2028\u2029\ufeff\ufffe\uffff]")
SPACE = re.compile(r"[ \t\n\r\f\u00a0]+")
LEAD = re.compile(r"^(#{1,6}(?=\s)|[-+*](?=\s)|>|\d{1,9}[.)](?=\s)|~~~|\|)")


def _squash(text: str) -> str:
    return SPACE.sub(" ", CONTROL.sub("", text))


def _escape(text: str) -> str:
    """只转义会改变显示的符号，少加反斜杠，读起来和改起来都方便。"""
    text = text.replace("\\", "\\\\").replace("`", "\\`").replace("*", "\\*")
    text = re.sub(r"(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])", r"\\_", text)
    text = re.sub(r"\[(?=[^\]]*\]\()", r"\\[", text).replace("~~", "\\~~")
    return re.sub(r"<(?=[A-Za-z/!?])", r"\\<", text)


def _lead(text: str) -> str:
    """段落开头恰好像列表、标题时，避免被当成那种格式。"""
    return LEAD.sub(lambda m: m[1][:-1] + "\\" + m[1][-1] if m[1][0].isdigit() else "\\" + m[1], text)


class _Writer:
    """把一个正文文件转成段落。每段记下它包含的锚点，供目录定位。"""

    def __init__(self, image: Callable[[str], Optional[str]]):
        self.image, self.out, self.marks = image, [], []

    def add(self, md: str, level: int = 0, title: str = "", code: bool = False) -> None:
        md = md.strip("\n")
        for part in [md] if len(md) <= MAX_BLOCK_CHARS or code else _cut_block(md, MAX_BLOCK_CHARS):
            if part.strip():
                self.out.append({"md": part, "level": level, "title": title, "code": code, "ids": self.marks})
                self.marks = []

    def mark(self, node: Node) -> None:
        for key in ("id", "name"):
            if node.attrs.get(key):
                self.marks.append(node.attrs[key])

    # 行内
    def inline(self, kids: list, depth: int = 0) -> str:
        return re.sub(r" *\n *", "\n", self._join(kids, depth)).strip(" \n")

    def _join(self, kids: list, depth: int) -> str:
        out = ""
        for k in kids:
            piece = self._one(k, depth)
            if out.endswith((" ", "\n")):
                piece = piece.lstrip(" ")
            # 粗体紧挨着粗体会粘成一串星号
            if out.endswith("*") and piece.startswith("*"):
                piece = " " + piece
            out += piece
        return out

    def _one(self, k: Any, depth: int) -> str:
        if isinstance(k, str):
            return _escape(_squash(k))
        if k.tag in SKIP or depth > MAX_DEPTH:
            return ""
        self.mark(k)
        if k.tag == "br":
            return "<br>"
        if k.tag in ("img", "image"):
            return self.picture(k)
        if k.tag == "math":
            return _escape(_squash(k.attrs.get("alttext") or _plain(k)))
        if k.tag in ("code", "kbd", "samp", "tt") and not any(isinstance(x, Node) and x.tag in ("img", "a") for x in _walk(k) if x is not k):
            text = _squash(_plain(k))
            body = text.strip()
            if not body:
                return text
            ticks = "`" * (max((len(x) for x in re.findall(r"`+", body)), default=0) + 1)
            pad = " " if body[0] == "`" or body[-1] == "`" else ""
            return f"{ticks}{pad}{body}{pad}{ticks}"
        text = self._join(k.kids, depth + 1)
        core = text.strip(" ")
        if not core or "\n" in core:
            return text
        left, right = text[: len(text) - len(text.lstrip(" "))], text[len(text.rstrip(" ")):]
        if k.tag in ("strong", "b") and not core.startswith("*"):
            return f"{left}**{core}**{right}"
        if k.tag in ("em", "i", "cite", "dfn", "var") and "*" not in core and "![" not in core:
            return f"{left}*{core}*{right}"
        if k.tag in ("del", "s", "strike"):
            return f"{left}~~{core}~~{right}"
        if k.tag == "a":
            href = (k.attrs.get("href") or "").strip()
            if re.fullmatch(r"https?://[^\s<>()\\]+", href) and "](" not in core:
                return f"{left}[{core}]({href}){right}" if core != href else f"{left}<{href}>{right}"
        if k.tag == "q":
            return f"{left}“{core}”{right}"
        return text

    def picture(self, node: Node) -> str:
        url = self.image(node.attrs.get("src") or node.attrs.get("href") or "")
        alt = re.sub(r"[\[\]\\\n]+", " ", _squash(node.attrs.get("alt") or "")).strip()[:200]
        return f"![{alt}]({url})" if url else (f"[图片：{alt}]" if alt else "")

    # 块
    def blocks(self, kids: list, depth: int = 0) -> None:
        run: list = []

        def flush() -> None:
            if run:
                # 公式里才有的 svg 包着位图，按图片处理
                text = self.inline(run)
                if text:
                    self.add(_lead(text))
                run.clear()

        for k in kids:
            if isinstance(k, Node) and k.tag not in SKIP and (k.tag in BLOCK or self.has_block(k)):
                flush()
                self.block(k, depth)
            else:
                run.append(k)
        flush()

    @staticmethod
    def has_block(node: Node) -> bool:
        return any(x.tag in BLOCK for x in _walk(node) if x is not node)

    def block(self, k: Node, depth: int) -> None:
        if depth > MAX_DEPTH:
            return
        self.mark(k)
        tag = k.tag
        if re.fullmatch(r"h[1-6]", tag):
            text = self.inline(k.kids).replace("<br>", " ").replace("\n", " ")
            title = _squash(_plain(k).replace("\n", " ")).strip()
            if title:
                self.add(f"{'#' * int(tag[1])} {text}", int(tag[1]), title[:200])
            elif text:  # 标题里只有图片
                self.add(text)
        elif tag == "p" and not self.has_block(k):
            text = self.inline(k.kids)
            if text:
                self.add(_lead(text))
        elif tag == "pre":
            body = CONTROL.sub("", _plain(k).replace("\r\n", "\n").replace("\r", "\n").replace("\t", "    ")).strip("\n")
            body = "\n".join(line.rstrip() for line in body.split("\n"))
            if body.strip():
                names = " ".join([k.attrs.get("class", "")] + [x.attrs.get("class", "") + " " + x.attrs.get("data-lang", "") for x in _walk(k) if x.tag == "code"])
                lang = re.search(r"(?:language|lang|highlight-source|brush:)[-\s]*([A-Za-z0-9+#]{1,20})", names)
                fence = "`" * max(3, max((len(x) for x in re.findall(r"`+", body)), default=0) + 1)
                for part in _cut_lines(body, MAX_BLOCK_CHARS - 100):
                    self.add(f"{fence}{lang[1].lower() if lang else ''}\n{part}\n{fence}", code=True)
        elif tag == "blockquote":
            inner = self.sub(k.kids, depth)
            if inner:
                self.add("\n".join("> " + line if line else ">" for line in inner.split("\n")))
        elif tag in ("ul", "ol"):
            self.add(self.items(k, depth))
        elif tag == "dl":
            for x in k.kids:
                if isinstance(x, Node) and x.tag == "dt":
                    text = self.inline(x.kids)
                    if text:
                        self.add(text if text.startswith("**") else f"**{text}**")
                elif isinstance(x, Node):
                    self.blocks(x.kids, depth + 1)
        elif tag == "table":
            self.table(k, depth)
        elif tag == "hr":
            self.add("---")
        elif tag == "figcaption":
            text = self.inline(k.kids)
            if text:
                self.add(text if "*" in text or "![" in text else f"*{text}*")
        else:
            self.blocks(k.kids, depth + 1)

    def sub(self, kids: list, depth: int) -> str:
        """嵌在引用、列表里的内容：单独转换后拼成一段。"""
        inner = _Writer(self.image)
        inner.blocks(kids, depth + 1)
        self.marks += [i for b in inner.out for i in b["ids"]] + inner.marks
        return "\n\n".join(re.sub(r"^#+ (.*)$", r"**\1**", b["md"]) if b["level"] else b["md"] for b in inner.out)

    def items(self, k: Node, depth: int) -> str:
        out, n = [], int(k.attrs["start"]) if re.fullmatch(r"\d{1,6}", k.attrs.get("start", "")) else 1
        for x in k.kids:
            if not isinstance(x, Node) or x.tag in SKIP:
                continue
            self.mark(x)
            body = self.sub(x.kids if x.tag == "li" else [x], depth)
            if not body:
                continue
            head = f"{n}. " if k.tag == "ol" else "- "
            n += 1
            pad = " " * len(head)
            # 紧跟着的子列表不空行，显示更紧凑
            body = re.sub(r"\n\n(?=(?:[-]|\d+\.) )", "\n", body)
            out.append(head + "\n".join(pad + line if line and i else line for i, line in enumerate(body.split("\n"))))
        return "\n".join(out)

    def table(self, k: Node, depth: int) -> None:
        rows, simple = [], True
        for tr in (x for x in _walk(k) if x.tag == "tr"):
            cells = [c for c in tr.kids if isinstance(c, Node) and c.tag in ("td", "th")]
            simple = simple and not any(x.tag in ("pre", "ul", "ol", "table") for c in cells for x in _walk(c))
            if cells:
                rows.append(cells)
        width = max((len(r) for r in rows), default=0)
        if not width:
            return
        if not simple or width == 1:  # 用表格排版的正文，或格子里有代码、列表：按顺序铺开，不丢内容
            for r in rows:
                for c in r:
                    self.mark(c)
                    self.blocks(c.kids, depth + 1)
            return
        caption = next((x for x in k.kids if isinstance(x, Node) and x.tag == "caption"), None)
        if caption is not None and self.inline(caption.kids):
            self.add(f"**{self.inline(caption.kids).strip('*')}**")

        def cell(c: Node) -> str:
            parts = self.sub(c.kids, depth).replace("\n\n", "<br>").replace("\n", " ")
            return re.sub(r"(?<!\\)\|", r"\\|", parts)

        lines = ["| " + " | ".join([cell(c) for c in r] + [""] * (width - len(r))) + " |" for r in rows]
        self.add("\n".join([lines[0], "|" + " --- |" * width, *lines[1:]]))


def _cut_lines(text: str, size: int) -> Iterator[str]:
    buf: list[str] = []
    n = 0
    for line in text.split("\n"):
        for piece in [line[i:i + size] for i in range(0, len(line), size)] or [""]:
            if buf and n + len(piece) > size:
                yield "\n".join(buf)
                buf, n = [], 0
            buf.append(piece)
            n += len(piece) + 1
    yield "\n".join(buf)


def _cut_block(md: str, size: int) -> Iterator[str]:
    """特别长的列表、表格、段落切成几段，内容不丢。列表只在条目之间断开，表格每段都带表头。"""
    lines = md.split("\n")
    head = lines[:2] if len(lines) > 2 and re.fullmatch(r"\|( --- \|)+", lines[1]) else []
    buf: list[str] = []
    n = 0
    for line in lines[len(head):]:
        for piece in [line[i:i + size] for i in range(0, len(line), size)] or [""]:
            if buf and n + len(piece) > size / 2 and not piece.startswith(" ") or n + len(piece) > size:
                if buf:
                    yield "\n".join(head + buf)
                buf, n = [], 0
            buf.append(piece)
            n += len(piece) + 1
    yield "\n".join(head + buf)


# ── EPUB 容器 ────────────────────────────────
MAGIC = ((b"\x89PNG\r\n\x1a\n", "png"), (b"\xff\xd8\xff", "jpg"), (b"GIF87a", "gif"), (b"GIF89a", "gif"))
FONT_ONLY = {"http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"}


def image_kind(data: bytes) -> Optional[str]:
    for head, ext in MAGIC:
        if data.startswith(head):
            return ext
    return "webp" if data[:4] == b"RIFF" and data[8:12] == b"WEBP" else None


def _xml(data: bytes) -> ElementTree.Element:
    if b"<!ENTITY" in data.upper() if len(data) < 65536 else b"<!ENTITY" in data[:65536].upper():
        raise BookError("电子书的结构文件里有不支持的内容，不能导入")
    try:
        return ElementTree.fromstring(data)
    except ElementTree.ParseError:
        raise BookError("电子书的结构文件已损坏，请换一个文件") from None


def _local(tag: Any) -> str:
    return str(tag).rsplit("}", 1)[-1]


def _find(root: ElementTree.Element, name: str) -> list[ElementTree.Element]:
    return [x for x in root.iter() if _local(x.tag) == name]


class _Zip:
    def __init__(self, path: Path):
        try:
            self.zip = zipfile.ZipFile(path)
            infos = self.zip.infolist()
        except (zipfile.BadZipFile, OSError, ValueError):
            raise BookError("这不是有效的 EPUB 文件，或者文件已损坏") from None
        if len(infos) > MAX_FILES or sum(i.file_size for i in infos) > MAX_TOTAL:
            self.zip.close()
            raise BookError("电子书解压后太大，不能导入")
        self.names = {i.filename: i for i in infos}
        self.lower = {k.lower(): k for k in self.names}

    def has(self, name: str) -> bool:
        return name in self.names or name.lower() in self.lower

    def read(self, name: str, limit: int) -> bytes:
        info = self.names.get(name) or self.names.get(self.lower.get(name.lower(), ""))
        if info is None:
            raise BookError("电子书缺少文件，可能没有下载完整")
        if info.flag_bits & 1:
            raise BookError("电子书设了密码，不能导入")
        try:
            with self.zip.open(info) as f:
                data = f.read(limit + 1)  # 不相信文件里写的大小
        except (zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError, EOFError, ValueError) as exc:
            raise BookError("电子书里有文件读不出来，可能已损坏") from exc
        except Exception as exc:  # zlib.error
            raise BookError("电子书里有文件读不出来，可能已损坏") from exc
        if len(data) > limit:
            raise BookError("电子书里有一个文件太大，不能导入")
        return data


def _decode(data: bytes) -> str:
    found = re.search(rb"(?:encoding|charset)\s*=\s*[\"']?([A-Za-z0-9_-]{2,20})", data[:1024])
    for name in ("utf-8-sig", found[1].decode() if found else "", "utf-16" if data[:2] in (b"\xff\xfe", b"\xfe\xff") else "", "gb18030"):
        try:
            return data.decode(name) if name else ""[1]
        except (UnicodeDecodeError, LookupError, IndexError):
            continue
    return data.decode("utf-8", "replace")


def _toc(z: _Zip, items: dict, spine: ElementTree.Element) -> list[tuple[int, str, str, str]]:
    """目录：(层级, 标题, 文件, 锚点)。优先用 EPUB 3 的导航，没有再用 NCX。"""
    out: list[tuple[int, str, str, str]] = []
    nav = next((i for i in items.values() if "nav" in i["props"].split()), None)
    if nav and z.has(nav["path"]):
        base = posixpath.dirname(nav["path"])
        root = _tree(_decode(z.read(nav["path"], MAX_TEXT)))
        navs = [x for x in _walk(root) if x.tag == "nav"]
        box = next((x for x in navs if "toc" in (x.attrs.get("epub:type") or "").split()), navs[0] if navs else None)

        def listing(node: Node, depth: int) -> None:
            for li in (x for x in node.kids if isinstance(x, Node)):
                if li.tag != "li":
                    if li.tag in ("ol", "ul", "div", "section"):
                        listing(li, depth)
                    continue
                link = next((x for x in _walk(li) if x.tag == "a" and x.attrs.get("href")), None)
                label = next((x for x in li.kids if isinstance(x, Node) and x.tag in ("a", "span", "p")), None)
                own = label is not None and (label is link or any(x is link for x in _walk(label)))
                if link is not None:
                    href, frag = urldefrag(link.attrs["href"])
                    out.append((depth, _squash(_plain(link if own else label or link)).strip(), posixpath.normpath(posixpath.join(base, unquote(href))) if href else nav["path"], unquote(frag)))
                for sub in li.kids:
                    if isinstance(sub, Node) and sub.tag in ("ol", "ul") and depth < 8:
                        listing(sub, depth + 1)

        if box is not None:
            listing(box, 1)
    if not out:
        ncx = items.get(spine.get("toc") or "") or next((i for i in items.values() if i["type"] == "application/x-dtbncx+xml"), None)
        if ncx and z.has(ncx["path"]):
            base = posixpath.dirname(ncx["path"])

            def points(node: ElementTree.Element, depth: int) -> None:
                for p in node:
                    if _local(p.tag) != "navPoint":
                        continue
                    text = next((t.text or "" for t in p.iter() if _local(t.tag) == "text"), "")
                    src = next((c.get("src") or "" for c in p if _local(c.tag) == "content"), "")
                    href, frag = urldefrag(src)
                    if href:
                        out.append((depth, _squash(text).strip(), posixpath.normpath(posixpath.join(base, unquote(href))), unquote(frag)))
                    if depth < 8:
                        points(p, depth + 1)

            for m in _find(_xml(z.read(ncx["path"], MAX_TEXT)), "navMap"):
                points(m, 1)
    return [x for x in out if x[1]]


def minutes(text_len: int, zh: bool) -> float:
    return text_len / (ZH_SPEED if zh else EN_SPEED)


def size_of(md: str, zh: bool) -> int:
    body = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", md)
    return len(re.sub(r"\s", "", body)) if zh else len(body)


def is_chinese(text: str) -> bool:
    return len(re.findall(r"[一-鿿]", text)) > 2 * len(re.findall(r"[A-Za-z]{2,}", text))


def read_epub(path: Path, save_image: Callable[[str, bytes], None], prefix: str) -> dict:
    """返回书名、作者、语言、段落和建议的分节。图片逐张交给 save_image(文件名, 内容)。"""
    z = _Zip(path)
    try:
        return _read(z, save_image, prefix)
    finally:
        z.zip.close()


def _read(z: _Zip, save_image: Callable[[str, bytes], None], prefix: str) -> dict:
    if z.has("META-INF/encryption.xml"):
        kinds = {x.get("Algorithm") for x in _find(_xml(z.read("META-INF/encryption.xml", MAX_TEXT)), "EncryptionMethod")}
        if kinds - FONT_ONLY:
            raise BookError("这本书带有版权保护加密（DRM），不能导入。请向授权方要没有加密的版本")
    if z.has("META-INF/rights.xml") or z.has("META-INF/sinf.xml"):  # 正文没加密但带着版权限制标记，来源不明，同样不收
        raise BookError("这本书带有版权保护加密（DRM），不能导入。请向授权方要没有加密的版本")
    if not z.has("META-INF/container.xml"):
        raise BookError("这不是有效的 EPUB 文件")
    opf = next((x.get("full-path") for x in _find(_xml(z.read("META-INF/container.xml", MAX_TEXT)), "rootfile") if x.get("full-path")), None)
    if not opf:
        raise BookError("这不是有效的 EPUB 文件")
    root, base = _xml(z.read(opf, MAX_TEXT)), posixpath.dirname(opf)
    meta = lambda name: [_squash("".join(x.itertext())).strip() for x in _find(root, name) if "".join(x.itertext()).strip()]  # noqa: E731
    items = {x.get("id"): {"path": posixpath.normpath(posixpath.join(base, unquote(x.get("href") or ""))), "type": x.get("media-type") or "", "props": x.get("properties") or ""}
             for x in _find(root, "item") if x.get("id") and x.get("href")}
    spine = next(iter(_find(root, "spine")), None)
    if spine is None:
        raise BookError("电子书里没有正文顺序，不能导入")

    saved: dict[str, Optional[str]] = {}

    def image(src: str, folder: str) -> Optional[str]:
        src = urldefrag(src.strip())[0]
        if not src or re.match(r"[A-Za-z][\w+.-]*:", src):
            return None
        name = posixpath.normpath(posixpath.join(folder, unquote(src)))
        if name not in saved:
            saved[name] = None
            if z.has(name):
                data = z.read(name, MAX_IMAGE)
                kind = image_kind(data)
                if kind:
                    file = f"{hashlib.sha256(data).hexdigest()[:32]}.{kind}"
                    save_image(file, data)
                    saved[name] = f"{prefix}{file}"
        return saved[name]

    blocks: list[dict] = []
    first: dict[str, int] = {}
    anchors: dict[tuple[str, str], int] = {}
    for ref in _find(spine, "itemref"):
        item = items.get(ref.get("idref") or "")
        if not item or item["path"] in first or "html" not in item["type"] or "nav" in item["props"].split():
            continue
        folder = posixpath.dirname(item["path"])
        writer = _Writer(lambda src, folder=folder: image(src, folder))
        writer.blocks(_tree(_decode(z.read(item["path"], MAX_TEXT))).kids)
        first[item["path"]] = len(blocks)
        for b in writer.out:
            for i in b.pop("ids"):
                anchors.setdefault((item["path"], i), len(blocks))
            blocks.append(b)
        if len(blocks) > MAX_BLOCKS:
            raise BookError("这本书太长，不能导入")
    if not any(b["level"] == 0 and b["md"].strip() for b in blocks):
        raise BookError("没有读到正文。这本书可能全是图片（扫描版），目前不支持")
    zh = is_chinese("\n".join(b["md"] for b in blocks if not b["code"])[:400_000])
    starts: dict[int, tuple[int, str]] = {}
    for depth, title, file, frag in _toc(z, items, spine):
        at = anchors.get((file, frag)) if frag else None
        at = first.get(file) if at is None else at
        if at is not None and at < len(blocks):
            starts.setdefault(at, (depth, title[:200]))
    return {
        "title": (meta("title") or [""])[0][:200], "author": "、".join(dict.fromkeys(meta("creator")))[:200], "publisher": (meta("publisher") or [""])[0][:200],
        "language": "zh" if zh else "en", "blocks": [{k: v for k, v in b.items() if v or k == "md"} for b in blocks],
        "parts": split(blocks, starts, zh), "images": sum(1 for v in saved.values() if v), "lost_images": sum(1 for v in saved.values() if not v),
    }


# ── 分节 ─────────────────────────────────────
PART = re.compile(r"^(第\s*[零一二三四五六七八九十百\d]+\s*(部分|篇|编|卷|部|单元)|[上中下]\s*(篇|卷|编|部)|part\s+([ivxlc]+|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b)", re.I)
NOT_BODY = re.compile(r"^(封面|封底|扉页|书名页?|版权(页|信息|声明)?|目录|总目录|献辞|题献|致谢|鸣谢|贡献者|许可证|索引|术语索引|参考文献|参考资料|作者简介|译者简介|关于作者|广告|前折页|后折页|图书在版编目.*|"
                      r"cover|title ?page|copyright.*|contents|table of contents|dedication|acknowledge?ments?|index|bibliography|references|about the authors?|contributors|license|colophon|praise.*|foreword.*|序言?|序[一二三四五六]|(推荐|译者|作者|总|自|代|再版|中文版).{0,8}序.{0,20}|译序|.{2,30} 序)$", re.I)


def _by_chapter(marks: list[tuple[int, int, str]], ends: list[int], mins: Callable[[int, int], float]) -> list[tuple[int, int, str]]:
    """让最外层都是“章”：拆掉“第一部分”“第二篇”，以及把整本书包在里面的总标题，它们下面的各章提上来。"""
    whole = mins(0, ends[-1]) or 1
    for _ in range(4):
        out: list[tuple[int, int, str]] = []
        k, changed = 0, False
        while k < len(marks):
            a, level, name = marks[k]
            j = k + 1
            while j < len(marks) and marks[j][1] > level:
                j += 1
            kids = marks[k + 1:j]
            if kids:
                up = min(m[1] for m in kids)
                wraps = mins(a, ends[j - 1]) > whole * 0.8 and (sum(m[1] == up for m in kids) >= 3 or any(m[1] == up and PART.match(m[2].strip()) for m in kids))
                if PART.match(name.strip()) or wraps:
                    changed = True
                    kids = [(s, n - up + level, t) for s, n, t in kids]
                    if mins(a, kids[0][0]) < 2:  # 部分前面的几句话，跟着第一章走
                        kids[0] = (a, level, kids[0][2])
                    else:
                        out.append((a, level, name))
                    out += kids
                    k = j
                    continue
            out += marks[k:j]
            k = j
        marks = out
        ends = [m[0] for m in marks[1:]] + [ends[-1]]
        if not changed:
            break
    return marks


def _title(names: list[str]) -> str:
    names = [n for k, n in enumerate(names) if n and n not in names[:k]]
    cut = [re.fullmatch(r"(.*)（(\d+)/(\d+)）", n) for n in names]
    if len(names) > 1 and all(cut) and len({m[1] for m in cut}) == 1 and len(names) == int(cut[0][3]):
        return cut[0][1]  # 切开的几块又合回来了
    title = "、".join(names)
    if len(title) > 40 and len(names) > 1:
        k = 1
        while len("、".join(names[:k + 1])) <= 30:
            k += 1
        title = "、".join(names[:k]) + "等"
    return (title or "未命名")[:200]


def split(blocks: list[dict], toc: dict[int, tuple[int, str]], zh: bool) -> list[dict]:
    """分节的规则：一节只讲一章里连着的内容，不跨章；先按目录和标题切成小段，同一章里相邻的短段合起来，
    太长的在段落之间切开，不留不到 3 分钟的碎片。所有小节首尾相接，按顺序读就是整本书。"""
    size = [size_of(b["md"], zh) for b in blocks]
    total = [0]
    for n in size:
        total.append(total[-1] + n)
    mins = lambda a, b: minutes(total[b] - total[a], zh)  # noqa: E731
    marks: list[tuple[int, int, str]] = []  # (起点, 层级, 标题)
    depth, heading = 1, 0
    for i, b in enumerate(blocks):
        if i in toc:
            depth, heading = toc[i][0], b.get("level") or 0
            marks.append((i, depth, toc[i][1]))
        elif b.get("level"):
            if not toc:
                marks.append((i, b["level"], b["title"]))
            elif heading and b["level"] > heading:
                marks.append((i, depth + b["level"] - heading, b["title"]))
            # 没进目录的同级或更高标题，多半是目录写漏了或排版用的，仍可以在这里断开
            else:
                marks.append((i, depth + 1, b["title"]))
    if not marks or marks[0][0] > 0:
        marks.insert(0, (0, 1, blocks[0].get("title") or "开头"))
    marks = _by_chapter(marks, [m[0] for m in marks[1:]] + [len(blocks)], mins)
    ends = [m[0] for m in marks[1:]] + [len(blocks)]
    out: list[dict] = []

    def emit(a: int, b: int, names: list[str]) -> None:
        out.append({"start": a, "end": b, "names": names})

    def tidy(first: int) -> None:
        """一章分好以后，把太短的并进前后较短的那一节。"""
        k = first
        while k < len(out):
            p = out[k]
            near = [i for i in (k - 1, k + 1) if first <= i < len(out) and mins(min(p["start"], out[i]["start"]), max(p["end"], out[i]["end"])) <= STRETCH]
            if mins(p["start"], p["end"]) >= SHORT or not near:
                k += 1
                continue
            i = min(near, key=lambda i: mins(out[i]["start"], out[i]["end"]))
            x, y = sorted((i, k))
            out[x:y + 1] = [{"start": out[x]["start"], "end": out[y]["end"], "names": out[x]["names"] + out[y]["names"]}]
            k = x

    def leaf(a: int, b: int, name: str) -> None:
        n = mins(a, b)
        if n <= LIMIT:
            return emit(a, b, [name])
        want, pieces, at, used = n / max(2, round(n / GOAL)), [], a, 0.0
        for i in range(a, b):
            step = mins(i, i + 1)
            # 不让标题留在上一节的末尾
            if i > at and used + step / 2 > want and not blocks[i - 1].get("level") and mins(i, b) > want / 3:
                pieces.append((at, i))
                at, used = i, 0.0
            used += step
        pieces.append((at, b))
        for k, (x, y) in enumerate(pieces, 1):
            emit(x, y, [f"{name}（{k}/{len(pieces)}）" if len(pieces) > 1 else name])

    def node(lo: int, hi: int) -> None:
        """marks[lo] 是这一段自己的标题，lo+1..hi-1 是它下面的。"""
        a, level, name = marks[lo]
        b = ends[hi - 1]
        if mins(a, b) <= LIMIT:
            return emit(a, b, [name])
        kids = []
        k = lo + 1
        while k < hi:
            j = k + 1
            while j < hi and marks[j][1] > marks[k][1]:
                j += 1
            kids.append((k, j))
            k = j
        if not kids:
            return leaf(a, b, name)
        # 标题下面、第一个小标题之前的引言，并到第一段
        buf: list[Any] = [a, a, []]
        intro = mins(a, marks[kids[0][0]][0])
        if intro > LIMIT:
            leaf(a, marks[kids[0][0]][0], name)
            buf = [marks[kids[0][0]][0], marks[kids[0][0]][0], []]
        for k, j in kids:
            x, y, t = marks[k][0], ends[j - 1], marks[k][2]
            if mins(buf[0], y) <= GOAL * 1.2 or (buf[1] > buf[0] or not buf[2]) and mins(buf[0], x) < 2 and mins(x, y) <= LIMIT - 2:
                buf = [buf[0], y, buf[2] + [t]]
                continue
            lead = mins(buf[0], x)
            if buf[2] or lead >= 2:
                emit(buf[0], x, buf[2] or [name])
            elif x > buf[0] and mins(x, y) > LIMIT:
                # 太短的引言不单独成节：交给下一段的第一节
                before = len(out)
                node(k, j)
                out[before]["start"] = buf[0]
                buf = [y, y, []]
                continue
            if mins(x, y) > LIMIT:
                node(k, j)
                buf = [y, y, []]
            else:  # 引言太短又合不进去时，跟着下一段走，不能丢
                buf = [x if buf[2] or lead >= 2 else buf[0], y, [t]]
        if buf[1] > buf[0]:
            # 最后剩下的太短，就并进前一节
            if out and out[-1]["end"] == buf[0] and out[-1]["start"] >= a and mins(buf[0], buf[1]) < 2 and mins(out[-1]["start"], buf[1]) <= LIMIT:
                out[-1]["end"] = buf[1]
            else:
                emit(buf[0], buf[1], buf[2] or [name])

    k = 0
    while k < len(marks):
        j = k + 1
        while j < len(marks) and marks[j][1] > marks[k][1]:
            j += 1
        before = len(out)
        node(k, j)
        tidy(before)
        chapter = marks[k][2]
        for p in out[before:]:
            p["title"] = _title(p.pop("names"))
            p["chapter"] = chapter
            p["on"] = not NOT_BODY.match(chapter.strip()) and mins(p["start"], p["end"]) >= 0.3
        k = j
    return out
