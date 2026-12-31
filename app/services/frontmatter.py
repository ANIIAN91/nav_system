"""Article frontmatter parsing."""

import logging
import re

import yaml

logger = logging.getLogger(__name__)

FRONTMATTER_PATTERN = re.compile(r"\A\ufeff?---[ \t]*\r?\n(.*?)^---[ \t]*(?:\r?\n|\Z)", re.DOTALL | re.MULTILINE)
ARTICLE_TYPES = ("note", "poem", "quote")

# PyYAML 对非法的显式类型标记会抛出 AttributeError 或 KeyError
FRONTMATTER_ERRORS = (yaml.YAMLError, ValueError, AttributeError, KeyError, RecursionError)

EDITABLE_FIELDS = ("title", "author", "dynasty", "source")


class FieldEditError(ValueError):
    """无法安全修改文章属性。"""


def _parse(match: re.Match | None) -> dict | None:
    if not match:
        return {}
    try:
        meta = yaml.safe_load(match.group(1))
    except FRONTMATTER_ERRORS as exc:
        logger.warning("文章属性解析失败，按正文显示: %s", exc)
        return None
    if meta is None:
        return {}
    return meta if isinstance(meta, dict) else None


def frontmatter_warning(content: str) -> str | None:
    if _parse(FRONTMATTER_PATTERN.match(content)) is None:
        return "开头的属性格式有误，已按正文显示；值中含冒号时请加引号"
    return None


def _body(content: str, match: re.Match | None, meta: dict | None) -> str:
    if match and meta is not None:
        return content[match.end():].lstrip("\r\n")
    return content


def split_frontmatter(content: str) -> tuple[dict, str]:
    match = FRONTMATTER_PATTERN.match(content)
    meta = _parse(match)
    return meta or {}, _body(content, match, meta)


def _field_values(meta: dict) -> dict[str, str]:
    return {key: "" if meta.get(key) is None else str(meta[key]) for key in EDITABLE_FIELDS}


def article_editor_data(content: str) -> dict:
    match = FRONTMATTER_PATTERN.match(content)
    meta = _parse(match)
    return {
        "editable_fields": meta is not None,
        "body": _body(content, match, meta),
        "fields": _field_values(meta or {}),
        "type": article_type(meta or {}),
    }


def meta_text(meta: dict, key: str) -> str:
    value = meta.get(key)
    return "" if value is None else str(value).strip()


def article_type(meta: dict) -> str:
    """Return the content type; anything unrecognized is a note."""
    value = meta_text(meta, "type").lower()
    return value if value in ARTICLE_TYPES else "note"


def _quoted(value: str) -> str:
    # 始终加引号，避免日期、数字和布尔值被隐式转换。
    return yaml.safe_dump(value, allow_unicode=True, default_style='"', width=len(value) * 8 + 10).strip()


def _patch_mapping(raw: str, changes: dict[str, str], newline: str) -> str:
    """按顶层节点的源位置倒序替换，保留未经编辑的 YAML 原文。"""
    root = yaml.compose(raw, Loader=yaml.SafeLoader)
    if root is not None and not isinstance(root, yaml.MappingNode):
        raise FieldEditError("属性格式有误，请先修改全文")
    pairs = root.value if root else []
    flow = root and root.flow_style
    remaining = changes.copy()
    edits = []
    for index, (key, value) in enumerate(pairs):
        if not isinstance(key, yaml.ScalarNode) or key.value not in changes:
            continue
        replacement = changes[key.value]
        remaining.pop(key.value, None)
        start = value.start_mark.index
        end = value.end_mark.index
        if start < key.end_mark.index:
            raise FieldEditError("属性引用了其他字段，请修改全文")
        # 块标量的结束位置可能包含分隔换行和下一行的缩进。
        end = start + len(raw[start:end].rstrip(" \t\r\n"))
        comment = ""
        if isinstance(value, yaml.ScalarNode) and value.style in ("|", ">"):
            indicator = raw[start:end].split("\n", 1)[0]
            match = re.search(r"[ \t]+#.*", indicator)
            if match:
                comment = match.group().rstrip("\r")
        if replacement:
            text = _quoted(replacement) + comment
            if start == end:
                text = " " + text
        else:
            start = key.start_mark.index
            text = comment
            if flow:
                if index + 1 < len(pairs):
                    end = pairs[index + 1][0].start_mark.index
            else:
                start -= key.start_mark.column
                # 删除字段时保留行尾注释。
                suffix = re.match(r"[ \t]*\r?\n", raw[end:])
                if suffix and not comment:
                    end += suffix.end()
        edits.append((start, end, text))

    for start, end, text in sorted(edits, reverse=True):
        raw = raw[:start] + text + raw[end:]
    added = [f"{name}: {_quoted(value)}" for name, value in remaining.items() if value]
    if added:
        if flow:
            # 删除末项时可能留下合法的尾逗号，新增项复用这个分隔符。
            try:
                updated_root = yaml.compose(raw, Loader=yaml.SafeLoader)
            except FRONTMATTER_ERRORS as exc:
                raise FieldEditError("无法保留原有属性，请修改全文") from exc
            offset = updated_root.end_mark.index - 1
            separator = ", " if updated_root.value and not raw[:offset].rstrip().endswith(",") else ""
            raw = raw[:offset] + separator + ", ".join(added) + raw[offset:]
        else:
            indent = " " * (root.start_mark.column if root else 0)
            raw += "".join(indent + item + newline for item in added)
    try:
        updated = yaml.safe_load(raw) or {}
    except FRONTMATTER_ERRORS as exc:
        raise FieldEditError("无法保留原有属性，请修改全文") from exc
    for key, value in changes.items():
        if (value and updated.get(key) != value) or (not value and key in updated):
            raise FieldEditError("无法保留原有属性，请修改全文")
    return raw


def edit_article_content(content: str, body: str | None = None, fields: dict[str, str] | None = None) -> str:
    match = FRONTMATTER_PATTERN.match(content)
    meta = _parse(match)
    if fields is not None and meta is None:
        raise FieldEditError("属性格式有误，请先修改全文")
    original = _body(content, match, meta)
    # 浏览器的文本框会把 CRLF 规整为 LF，未改动时仍沿用原始字节。
    if body is None or body == original.replace("\r\n", "\n"):
        body = original
    prefix = content[:len(content) - len(original)]
    newline = "\r\n" if "\r\n" in content else "\n"
    current = _field_values(meta or {})
    changes = {key: value for key, value in (fields or {}).items() if value != current[key]}
    if changes:
        raw = _patch_mapping(match.group(1) if match else "", changes, newline)
        if match:
            prefix = prefix[:match.start(1)] + raw + prefix[match.end(1):]
        else:
            prefix = f"---{newline}{raw}---{newline}{newline}"
    if prefix and body and not prefix.endswith("\n"):
        prefix += newline
    return prefix + body
