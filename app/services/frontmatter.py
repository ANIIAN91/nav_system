"""Article frontmatter parsing."""

import logging
import re

import yaml

logger = logging.getLogger(__name__)

FRONTMATTER_PATTERN = re.compile(r"\A\ufeff?---[ \t]*\r?\n(.*?)(?:\r?\n)?^---[ \t]*(?:\r?\n|\Z)", re.DOTALL | re.MULTILINE)
ARTICLE_TYPES = ("note", "poem", "quote")

# PyYAML 对非法的显式类型标记会抛出 AttributeError 或 KeyError
FRONTMATTER_ERRORS = (yaml.YAMLError, ValueError, AttributeError, KeyError, RecursionError)


def frontmatter_warning(content: str) -> str | None:
    """Return a user-facing hint when the frontmatter block is not valid YAML."""
    match = FRONTMATTER_PATTERN.match(content)
    if match is None:
        return None
    try:
        yaml.safe_load(match.group(1))
    except FRONTMATTER_ERRORS:
        return "开头的属性格式有误，已按正文显示；值中含冒号时请加引号"
    return None


def split_frontmatter(content: str) -> tuple[dict, str]:
    """Split YAML frontmatter from the body; unparseable frontmatter stays in the body."""
    match = FRONTMATTER_PATTERN.match(content)
    if match is None:
        return {}, content
    try:
        meta = yaml.safe_load(match.group(1))
    except FRONTMATTER_ERRORS as exc:
        logger.warning("文章属性解析失败，按正文显示: %s", exc)
        return {}, content
    if meta is None:
        meta = {}
    if not isinstance(meta, dict):
        return {}, content
    return meta, content[match.end():].lstrip("\r\n")


def meta_text(meta: dict, key: str) -> str:
    value = meta.get(key)
    return "" if value is None else str(value).strip()


def article_type(meta: dict) -> str:
    """Return the content type; anything unrecognized is a note."""
    value = meta_text(meta, "type").lower()
    return value if value in ARTICLE_TYPES else "note"
