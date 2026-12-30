"""Batch import parsing and export packaging for notes, poems and quotes."""

import io
import re
import zipfile
from datetime import date
from pathlib import PurePosixPath
from typing import Iterable

import yaml

from app.core import normalize_article_path
from app.services.frontmatter import article_type, frontmatter_warning, meta_text, split_frontmatter

MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_ARTICLE_BYTES = 2 * 1024 * 1024
MAX_ITEMS = 2000
DEFAULT_FOLDERS = {"note": "notes", "poem": "poems", "quote": "quotes"}
# 文件名按字节计长，留出重名后缀和扩展名的空间
MAX_STEM_BYTES = 180
QUOTE_NAME_LENGTH = 24

DYNASTIES = "先秦|春秋|战国|秦|两汉|西汉|东汉|汉|三国|魏晋|魏|西晋|东晋|晋|南北朝|南朝|北朝|隋|唐|五代|南唐|北宋|南宋|宋|辽|金|元|明|清|近代|近现代|现代|当代"
AUTHOR = r"[^\s，。！？；、：:]{1,20}"
# 依次为：〔唐〕王维、唐代 王维 / 唐·王维、王维〔唐〕、作者：王维
BYLINE_PATTERNS = [
    re.compile(pattern)
    for pattern in (
        rf"^[\[【〔(（](?P<dynasty>{DYNASTIES})(?:代|朝)?[\]】〕)）]\s*(?P<author>{AUTHOR})$",
        rf"^(?P<dynasty>{DYNASTIES})(?:代|朝)?(?:\s+|\s*[·：:]\s*)(?P<author>{AUTHOR})$",
        rf"^(?P<author>[^\s，。！？；、：:\[【〔(（]{{1,20}})\s*[\[【〔(（](?P<dynasty>{DYNASTIES})(?:代|朝)?[\]】〕)）]$",
        rf"^作者\s*[：:]\s*(?P<author>{AUTHOR})$",
    )
]
ATTRIBUTION = r"(?:——|--)\s*(?P<author>[^《，。！？；]{0,30}?)\s*(?:《(?P<source>[^》]+)》)?"
QUOTE_PATTERN = re.compile(rf"^(?P<text>.+){ATTRIBUTION}$")
ATTRIBUTION_LINE_PATTERN = re.compile(rf"^{ATTRIBUTION}$")
SENTENCE_END = tuple("。！？!?.…”’」』")
# 正文没有句末标点时，破折号后较长的文字更可能是句子的一部分
SHORT_AUTHOR_LENGTH = 4
SEPARATOR_PATTERN = re.compile(r"^[ \t]*---[ \t]*$", re.MULTILINE)
UNSAFE_NAME_PATTERN = re.compile(r'[\\/:*?"<>|#\x00-\x1f]+')


class TransferError(ValueError):
    """Raised when an uploaded batch or export request cannot be processed."""


def _entry(kind: str, title: str, body: str, today: date, hint: str = "", **fields: str | None) -> dict:
    """Build a new article from pasted text."""
    meta = {"type": kind, "title": title, **fields, "date": today}
    frontmatter = yaml.safe_dump({key: value for key, value in meta.items() if value}, allow_unicode=True, sort_keys=False)
    return {
        "type": kind,
        "name": title or body[:QUOTE_NAME_LENGTH],
        "content": f"---\n{frontmatter}---\n\n{body}\n" if body else "",
        "message": hint,
    }


def _split_attribution(line: str) -> tuple[str, dict, str]:
    """Return the quote text, its author and source, and a hint when the split is uncertain."""
    match = QUOTE_PATTERN.match(line)
    if match is None or not (match["author"] or match["source"]):
        return line, {}, ""
    text = match["text"].strip()
    fields = {"author": match["author"], "source": match["source"]}
    if match["source"] or text.endswith(SENTENCE_END):
        return text, fields, ""
    if "——" in line and len(match["author"]) <= SHORT_AUTHOR_LENGTH:
        return text, fields, "请核对作者"
    return line, {}, ""


def _parse_quotes(text: str, today: date) -> list[dict]:
    quotes: list[tuple[str, dict, str]] = []
    for line in filter(None, (raw.strip() for raw in text.split("\n"))):
        # 署名单独成行时归入上一句
        match = ATTRIBUTION_LINE_PATTERN.match(line)
        if match and (match["author"] or match["source"]) and quotes and not quotes[-1][1]:
            quotes[-1] = (quotes[-1][0], {"author": match["author"], "source": match["source"]}, "")
        else:
            quotes.append(_split_attribution(line))
    return [_entry("quote", "", body, today, hint, **fields) for body, fields, hint in quotes]


def parse_text(kind: str, text: str, today: date) -> list[dict]:
    """Split pasted text into articles: quotes by line, notes and poems by --- lines."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if kind == "quote":
        return _parse_quotes(text, today)

    entries = []
    for block in SEPARATOR_PATTERN.split(text):
        if not block.strip():
            continue
        title, _, body = block.lstrip().partition("\n")
        title = title.lstrip("#").strip() or title.strip()
        # 只去掉首尾空行，保留笔记的缩进和段落
        body = re.sub(r"\A(?:[ \t]*\n)+", "", body).rstrip()
        if kind == "note":
            entries.append(_entry(kind, title, body, today))
            continue
        lines = [line.strip() for line in body.split("\n")]
        fields = next((match.groupdict() for pattern in BYLINE_PATTERNS if (match := pattern.match(lines[0]))), {})
        if fields:
            lines = lines[1:]
        hint = "" if fields else "未识别到作者"
        entries.append(_entry(kind, title, "\n".join(lines).strip(), today, hint, **fields))
    return entries


def _decode(data: bytes) -> str:
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise TransferError("无法识别文字编码")


def _zip_member_name(info: zipfile.ZipInfo) -> str:
    """Recover names written by tools that do not set the UTF-8 flag."""
    if info.flag_bits & 0x800:
        return info.filename
    raw = info.filename.encode("cp437", errors="replace")
    for encoding in ("utf-8", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return info.filename


def _parse_file(name: str, data: bytes, kind: str, today: date, keep_path: bool) -> list[dict]:
    path = PurePosixPath(name.replace("\\", "/"))
    suffix = path.suffix.lower()
    if suffix not in {".md", ".txt"}:
        return [{"name": path.name, "error": "只支持 .md、.txt 和 .zip"}]
    if len(data) > MAX_ARTICLE_BYTES:
        return [{"name": path.name, "error": "单个文件不能超过 2 MB"}]
    try:
        text = _decode(data)
    except TransferError as exc:
        return [{"name": path.name, "error": str(exc)}]
    if suffix == ".txt":
        return parse_text(kind, text, today) or [{"name": path.name, "error": "文件是空的"}]
    entry = {"name": path.stem, "content": text, "message": frontmatter_warning(text) or ""}
    if keep_path:
        entry["path"] = path.with_suffix(".md").as_posix()
    return [entry]


def _parse_zip(name: str, data: bytes, kind: str, today: date) -> list[dict]:
    entries: list[dict] = []
    total = 0
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for info in archive.infolist():
                member = _zip_member_name(info)
                parts = PurePosixPath(member.replace("\\", "/")).parts
                # 系统附带的隐藏文件和目录不是内容
                if info.is_dir() or any(part == "__MACOSX" or (part.startswith(".") and part != "..") for part in parts):
                    continue
                if PurePosixPath(member).suffix.lower() not in {".md", ".txt"}:
                    entries.append({"name": PurePosixPath(member).name, "error": "压缩包内只支持 .md 和 .txt"})
                else:
                    with archive.open(info) as stream:
                        content = stream.read(MAX_ARTICLE_BYTES + 1)
                    total += len(content)
                    if total > MAX_UPLOAD_BYTES:
                        raise TransferError("压缩包解压后不能超过 50 MB")
                    entries.extend(_parse_file(member, content, kind, today, keep_path=True))
                if len(entries) > MAX_ITEMS:
                    raise TransferError(f"一次最多导入 {MAX_ITEMS} 条")
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, EOFError, zipfile.zlib.error) as exc:
        # 加密的压缩包会抛出 RuntimeError
        raise TransferError(f"{name} 无法解压，可能已损坏或加密") from exc
    return entries


def _file_stem(name: str) -> str:
    stem = UNSAFE_NAME_PATTERN.sub(" ", name).strip(" .。")
    return stem.encode("utf-8")[:MAX_STEM_BYTES].decode("utf-8", errors="ignore").strip() or "未命名"


def free_path(path: str, taken: Iterable[str]) -> str:
    """Append a number until the path is unused."""
    base = path[: -len(".md")]
    number = 2
    while path in taken:
        path = f"{base}-{number}.md"
        number += 1
    return path


def content_signature(content: str) -> str:
    """Identify an article by type, title and text, ignoring whitespace and other fields."""
    meta, body = split_frontmatter(content)
    kind = article_type(meta)
    title = "" if kind == "quote" else meta_text(meta, "title")
    return re.sub(r"\s+", "", f"{kind}|{title}|{body}")


def parse_batch(kind: str, text: str, files: list[tuple[str, bytes]], existing: dict[str, str], today: date) -> list[dict]:
    """Turn pasted text and uploaded files into importable items with a status each.

    existing maps article paths to their content signature.
    """
    entries = parse_text(kind, text, today)
    for name, data in files:
        if name.lower().endswith(".zip"):
            entries.extend(_parse_zip(name, data, kind, today))
        else:
            entries.extend(_parse_file(name, data, kind, today, keep_path=False))
    if len(entries) > MAX_ITEMS:
        raise TransferError(f"一次最多导入 {MAX_ITEMS} 条")

    seen = set(existing.values())
    planned: set[str] = set()
    conflicts: set[str] = set()
    return [_plan(entry, existing, seen, planned, conflicts) for entry in entries]


def _plan(entry: dict, existing: dict[str, str], seen: set[str], planned: set[str], conflicts: set[str]) -> dict:
    content = entry.get("content", "")
    meta, body = split_frontmatter(content)
    kind = article_type(meta)
    item = {
        "type": kind,
        "title": meta_text(meta, "title") or entry["name"],
        "author": meta_text(meta, "author"),
        "dynasty": meta_text(meta, "dynasty"),
        "source": meta_text(meta, "source"),
        "path": "",
        "content": content,
        "status": "invalid",
        "message": entry.get("error") or entry.get("message", ""),
    }
    if entry.get("error"):
        return item
    if not body.strip():
        return {**item, "type": entry.get("type", kind), "message": "缺少正文"}
    if kind == "quote" and not meta_text(meta, "title"):
        item["title"] = body.strip().splitlines()[0]
    try:
        path = normalize_article_path(entry.get("path") or f"{DEFAULT_FOLDERS[kind]}/{_file_stem(entry['name'])}.md")
    except ValueError as exc:
        return {**item, "message": str(exc)}

    signature = content_signature(content)
    if signature in seen:
        return {**item, "path": path, "status": "duplicate"}
    seen.add(signature)
    # 句子的文件名只取自开头几个字，重名时直接换名；同一批内重名也换名，避免互相覆盖
    status = "conflict" if kind != "quote" and path in existing and path not in conflicts else "new"
    if status == "new":
        path = free_path(path, existing.keys() | planned)
    else:
        conflicts.add(path)
    # 同名文章可能选择另存，先占用另存后的路径
    planned.add(path if status == "new" else free_path(path, existing.keys() | planned))
    return {**item, "path": path, "status": status}


def matches_export(article: dict, types: Iterable[str], folder: str | None) -> bool:
    """Check an article summary against the export selection; folder None means every folder."""
    if article["type"] not in types:
        return False
    category = article["category"] or ""
    return folder is None or category == folder or bool(folder and category.startswith(f"{folder}/"))


def build_archive(files: Iterable[tuple[str, bytes]]) -> bytes:
    """Pack original Markdown files, keeping their folders."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for path, data in files:
            archive.writestr(path, data)
    return buffer.getvalue()
