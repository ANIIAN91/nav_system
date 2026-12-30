"""Article service."""

import logging
import re
from datetime import date, datetime, timezone
from functools import lru_cache
from html import unescape
from pathlib import Path
from typing import Iterable

import bleach
import markdown
import yaml
from fastapi.concurrency import run_in_threadpool

from app.config import get_settings
from app.core import is_path_protected, normalize_article_path, safe_path_under_root

logger = logging.getLogger(__name__)

FRONTMATTER_PATTERN = re.compile(r"\A\ufeff?---[ \t]*\r?\n(.*?)(?:\r?\n)?^---[ \t]*(?:\r?\n|\Z)", re.DOTALL | re.MULTILINE)
HTML_TAG_PATTERN = re.compile(r"<[^>]+>")
EXCERPT_LENGTH = 120

MARKDOWN_EXTENSIONS = [
    "fenced_code",
    "tables",
    "toc",
    "codehilite",
    "nl2br",
    "sane_lists",
]
ALLOWED_TAGS = [
    "p",
    "a",
    "strong",
    "em",
    "ul",
    "ol",
    "li",
    "code",
    "pre",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "hr",
    "br",
    "img",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "div",
    "span",
]
ALLOWED_ATTRIBUTES = {
    "a": ["href", "title"],
    "img": ["src", "alt"],
    "code": ["class"],
    "pre": ["class"],
    "div": ["class"],
    "span": ["class"],
}


class ArticleAuthenticationRequiredError(PermissionError):
    """Raised when an anonymous user requests a protected article."""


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


def _meta_text(meta: dict, key: str) -> str:
    value = meta.get(key)
    return "" if value is None else str(value).strip()


def _meta_timestamp(meta: dict) -> float | None:
    """Return the frontmatter date; plain dates use UTC noon so the day is stable across timezones."""
    value = meta.get("date")
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.strip()) if len(value.strip()) > 10 else date.fromisoformat(value.strip())
        except ValueError:
            logger.warning("文章日期无法识别: %s", value)
            return None
    if isinstance(value, datetime):
        return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).timestamp()
    if isinstance(value, date):
        return datetime(value.year, value.month, value.day, 12, tzinfo=timezone.utc).timestamp()
    return None


@lru_cache(maxsize=2048)
def _read_summary(path: Path, mtime_ns: int, size: int) -> dict:
    """Parse the fields shown in article lists; file stamps in the key invalidate the cache."""
    try:
        content = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        # 单篇读取失败时仍按文件名列出，不影响其他文章
        logger.exception("文章读取失败: %s", path)
        content = ""
    meta, body = split_frontmatter(content)
    is_poem = _meta_text(meta, "type").lower() == "poem"
    lines: list[str] = []
    excerpt = ""
    if is_poem:
        lines = [line.strip() for line in body.splitlines() if line.strip() and not line.startswith("#")]
    else:
        # 标题、代码和图片不进摘要
        text = re.sub(r"!\[[^\]]*\]\([^)]*\)|^```.*?^```[^\n]*$|^#{1,6} [^\n]*$", "", body, flags=re.DOTALL | re.MULTILINE)
        html = markdown.markdown(text[: EXCERPT_LENGTH * 10], extensions=["tables", "sane_lists"])
        excerpt = " ".join(unescape(HTML_TAG_PATTERN.sub(" ", html)).split())[:EXCERPT_LENGTH]
    return {
        "title": _meta_text(meta, "title") or path.stem,
        "type": "poem" if is_poem else "note",
        "excerpt": excerpt,
        "author": _meta_text(meta, "author"),
        "dynasty": _meta_text(meta, "dynasty"),
        "lines": lines,
        "created_time": _meta_timestamp(meta) or mtime_ns / 1e9,
    }


class ArticleService:
    """File-backed article operations."""

    def __init__(self, articles_dir: Path | None = None):
        self.articles_dir = articles_dir or get_settings().articles_dir

    def list_articles(self, protected_paths: Iterable[str], include_protected: bool) -> list[dict]:
        """List articles visible to the current caller."""
        articles: list[dict] = []
        if not self.articles_dir.exists():
            return articles

        for path in self.articles_dir.rglob("*.md"):
            if not path.is_file():
                continue
            rel_path = path.relative_to(self.articles_dir)
            rel_path_str = rel_path.as_posix()
            protected = is_path_protected(rel_path_str, protected_paths)
            if protected and not include_protected:
                continue

            stat = path.stat()
            category = rel_path.parent.as_posix() if rel_path.parent != Path(".") else None
            articles.append(
                {
                    "path": rel_path_str,
                    **_read_summary(path, stat.st_mtime_ns, stat.st_size),
                    "category": category,
                    "protected": protected,
                }
            )

        articles.sort(key=lambda item: item["created_time"], reverse=True)
        return articles

    async def list_articles_async(self, protected_paths: Iterable[str], include_protected: bool) -> list[dict]:
        """Run blocking article listing off the event loop."""
        return await run_in_threadpool(self.list_articles, protected_paths, include_protected)

    def get_article(self, path: str, protected_paths: Iterable[str], allow_protected: bool) -> dict:
        """Read article content and rendered HTML."""
        normalized_path = normalize_article_path(path)
        if is_path_protected(normalized_path, protected_paths) and not allow_protected:
            raise ArticleAuthenticationRequiredError("需要登录才能查看此文章")

        article_path = safe_path_under_root(self.articles_dir, normalized_path)
        if not article_path.exists() or not article_path.is_file() or article_path.suffix.lower() != ".md":
            raise FileNotFoundError("文章不存在")

        content = article_path.read_text(encoding="utf-8")
        return {
            "path": normalized_path,
            "content": content,
            "html": self.render_markdown(split_frontmatter(content)[1]),
        }

    async def get_article_async(
        self,
        path: str,
        protected_paths: Iterable[str],
        allow_protected: bool,
    ) -> dict:
        """Run blocking article reads and markdown rendering off the event loop."""
        return await run_in_threadpool(self.get_article, path, protected_paths, allow_protected)

    def sync_article(self, path: str, content: str, title: str | None = None, frontmatter: dict | None = None) -> dict:
        """Write article content, optionally prepending frontmatter."""
        normalized_path = normalize_article_path(path)
        if not normalized_path:
            raise ValueError("文章路径不能为空")
        if not normalized_path.endswith(".md"):
            normalized_path = f"{normalized_path}.md"

        article_path = safe_path_under_root(self.articles_dir, normalized_path)
        article_path.parent.mkdir(parents=True, exist_ok=True)

        final_content = content
        if frontmatter:
            frontmatter_str = yaml.safe_dump(frontmatter, allow_unicode=True, sort_keys=False)
            final_content = f"---\n{frontmatter_str}---\n\n{content}"

        article_path.write_text(final_content, encoding="utf-8")
        return {
            "message": "文章同步成功",
            "path": normalized_path,
            "title": title or article_path.stem,
            "warning": frontmatter_warning(final_content),
        }

    async def sync_article_async(
        self,
        path: str,
        content: str,
        title: str | None = None,
        frontmatter: dict | None = None,
    ) -> dict:
        """Run blocking article writes off the event loop."""
        return await run_in_threadpool(
            self.sync_article,
            path,
            content,
            title,
            frontmatter,
        )

    def update_article(self, path: str, content: str) -> dict:
        """Overwrite an existing article."""
        normalized_path = normalize_article_path(path)
        article_path = safe_path_under_root(self.articles_dir, normalized_path)
        if not article_path.exists() or not article_path.is_file() or article_path.suffix.lower() != ".md":
            raise FileNotFoundError("文章不存在")

        article_path.write_text(content, encoding="utf-8")
        return {"path": normalized_path, "title": article_path.stem, "warning": frontmatter_warning(content)}

    async def update_article_async(self, path: str, content: str) -> dict:
        """Run blocking article updates off the event loop."""
        return await run_in_threadpool(self.update_article, path, content)

    def delete_article(self, path: str) -> dict:
        """Delete an existing article."""
        normalized_path = normalize_article_path(path)
        article_path = safe_path_under_root(self.articles_dir, normalized_path)
        if not article_path.exists() or not article_path.is_file():
            raise FileNotFoundError("文章不存在")

        title = article_path.stem
        article_path.unlink()
        return {"path": normalized_path, "title": title}

    async def delete_article_async(self, path: str) -> dict:
        """Run blocking article deletion off the event loop."""
        return await run_in_threadpool(self.delete_article, path)

    @staticmethod
    def render_markdown(content: str) -> str:
        """Render markdown and sanitize HTML output."""
        html_content = markdown.markdown(content, extensions=MARKDOWN_EXTENSIONS)
        return bleach.clean(
            html_content,
            tags=ALLOWED_TAGS,
            attributes=ALLOWED_ATTRIBUTES,
            strip=True,
        )
