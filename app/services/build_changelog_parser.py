"""
Jenkins 更新日志解析：给「新包待验证清单」用。

兼容两种输入：
1. 平台实际收到的 change_log（notify_wecom.py 的 send_backend 拍平后的格式）：
       测试说明：重点测试 CAD 多图        ← 构建目的（可多行，空行结束）
       <空行>
       修复导出综合图形预览显示异常 b#34076
       优化 统一数据回传入口，支持项目、日志和CAD多选上传。 t#21662、b#34088
       修复CadX放大到分米级时不显示点的问题; b# 33954   ← 「>b# 33954」没被识别成编号，按备注拼进来
       打包4.0.5.0.261124Release_free_Sinognss(40500037)   ← 打包提交，跳过
2. Jenkins 归档的原始 log.md（「- / * / —」开头一条，下一行「>b#…」是编号，「>」其它内容是备注，
   「## 构建目的 / 重点测试项」下的「> 」行是构建目的）。

输出 LogEntry 列表：kind = entry（更新条目）| focus（构建目的 / 重点测试项）。
"""
from __future__ import annotations

import difflib
import re
from dataclasses import dataclass, field

REF_RE = re.compile(r'(?<![A-Za-z0-9])([bBtT])\s*#\s*(\d+)')
_PACK_RE = re.compile(r'^打包\s*\d')
_BULLET_RE = re.compile(r'^[-*—–•]\s*')
_PURPOSE_PREFIX = '测试说明：'
_EMPTY_MARK = '（无日志内容）'
_LEAD_VERB_RE = re.compile(r'^(修复|优化|增加|新增|添加|调整|修改|删除|移除|支持|更新|完善|处理|解决)+')
_SEP_TAIL = ' \t;；,，、。.:：'


@dataclass
class LogEntry:
    line_no: int
    kind: str  # entry | focus
    text: str
    refs: list[tuple[str, int]] = field(default_factory=list)  # [('b', 34058), ('t', 21662)]
    notes: list[str] = field(default_factory=list)

    @property
    def bug_ids(self) -> list[int]:
        return [n for k, n in self.refs if k == 'b']

    @property
    def task_ids(self) -> list[int]:
        return [n for k, n in self.refs if k == 't']


def _refs(text: str) -> list[tuple[str, int]]:
    out: list[tuple[str, int]] = []
    for kind, num in REF_RE.findall(text or ''):
        ref = (kind.lower(), int(num))
        if ref not in out:
            out.append(ref)
    return out


def _strip_refs(text: str) -> str:
    return REF_RE.sub('', text or '').strip(_SEP_TAIL)


def _skip_line(text: str) -> bool:
    return not text or set(text) <= set('.·…-=*') or bool(_PACK_RE.match(text)) or text.startswith('Merged revision')


def _is_raw_log(lines: list[str]) -> bool:
    """原始 log.md：有「# 版本」标题或「>」开头的编号行。"""
    return any(l.startswith('# ') or l.startswith('## ') for l in lines[:3]) or any(
        l.startswith('>') and REF_RE.search(l) for l in lines)


def parse_changelog(text: str | None) -> list[LogEntry]:
    raw = str(text or '').replace('\r\n', '\n').replace('\r', '\n')
    if not raw.strip() or raw.strip() == _EMPTY_MARK:
        return []
    lines = [l.strip() for l in raw.split('\n')]
    if _is_raw_log([l for l in lines if l]):
        return _parse_raw(lines)
    return _parse_flat(lines)


def _parse_flat(lines: list[str]) -> list[LogEntry]:
    entries: list[LogEntry] = []
    i = 0
    if lines and lines[0].startswith(_PURPOSE_PREFIX):
        first = lines[0][len(_PURPOSE_PREFIX):].strip()
        block = [first] if first else []
        i = 1
        while i < len(lines) and lines[i]:
            block.append(lines[i])
            i += 1
        for n, line in enumerate(block):
            if line:
                entries.append(LogEntry(line_no=n + 1, kind='focus', text=line))
    for idx in range(i, len(lines)):
        line = _BULLET_RE.sub('', lines[idx]).strip()
        if line == _EMPTY_MARK:
            continue
        text = _strip_refs(line)
        if _skip_line(text):
            continue
        entries.append(LogEntry(line_no=idx + 1, kind='entry', text=text, refs=_refs(line)))
    return entries


def _parse_raw(lines: list[str]) -> list[LogEntry]:
    entries: list[LogEntry] = []
    current: LogEntry | None = None
    section = 'log'
    for idx, line in enumerate(lines, start=1):
        if not line:
            continue
        if line.startswith('## '):
            section = 'purpose' if '构建目的' in line else 'log'
            current = None
            continue
        if line.startswith('# '):
            continue
        if section == 'purpose':
            body = line.lstrip('>').strip()
            if body:
                entries.append(LogEntry(line_no=idx, kind='focus', text=body))
            continue
        if line.startswith('>'):
            body = line.lstrip('>').strip()
            if current is None or not body:
                continue
            refs = _refs(body)
            rest = _strip_refs(body)
            for ref in refs:
                if ref not in current.refs:
                    current.refs.append(ref)
            if rest and not refs:
                current.notes.append(rest)
            continue
        text = _strip_refs(_BULLET_RE.sub('', line))
        if _skip_line(text):
            current = None
            continue
        current = LogEntry(line_no=idx, kind='entry', text=text, refs=_refs(line))
        entries.append(current)
    return entries


# ---------------------------------------------------------------------------
# 文本去重
# ---------------------------------------------------------------------------

def text_core(text: str | None) -> str:
    """去掉编号、标点空白、前缀动词后的比较用文本。"""
    t = REF_RE.sub('', str(text or ''))
    t = re.sub(r'[\W_]+', '', t).lower()
    return _LEAD_VERB_RE.sub('', t)


def text_key(text: str | None) -> str:
    return text_core(text)[:255]


def _bigrams(s: str) -> set[str]:
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else ({s} if s else set())


def similarity(a: str | None, b: str | None) -> float:
    """0~1：bigram 重叠系数与 difflib 比值取大。两个都很短时只看 difflib，避免「增加翻译」类短句误判。"""
    ca, cb = text_core(a), text_core(b)
    if not ca or not cb:
        return 0.0
    if ca == cb:
        return 1.0
    ratio = difflib.SequenceMatcher(None, ca, cb).ratio()
    ga, gb = _bigrams(ca), _bigrams(cb)
    if min(len(ga), len(gb)) < 4:
        return round(ratio, 3)
    overlap = len(ga & gb) / min(len(ga), len(gb))
    return round(max(overlap, ratio), 3)


__all__ = ['LogEntry', 'parse_changelog', 'similarity', 'text_core', 'text_key', 'REF_RE']
