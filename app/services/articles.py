"""Article service."""

import logging
import re
from datetime import date, datetime, timezone
from functools import lru_cache
from html import unescape
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile
from typing import Iterable

import bleach
import markdown
import yaml
from fastapi.concurrency import run_in_threadpool

from app.config import get_settings
from app.core import is_path_protected, normalize_article_path, safe_path_under_root
from app.services.article_transfer import (
    MAX_ARTICLE_BYTES,
    TransferError,
    build_archive,
    content_signature,
    free_path,
    matches_export,
    parse_batch,
)
from app.services.frontmatter import (
    article_editor_data,
    article_type,
    edit_article_content,
    frontmatter_warning,
    meta_text,
    split_frontmatter,
)

logger = logging.getLogger(__name__)

HTML_TAG_PATTERN = re.compile(r"<[^>]+>")
# 卡片拉大后显示更多正文
EXCERPT_LENGTH = 500
QUOTE_TITLE_LENGTH = 24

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
    kind = article_type(meta)
    title = meta_text(meta, "title")
    lines: list[str] = []
    excerpt = ""
    if kind != "note":
        lines = [line.strip() for line in body.splitlines() if line.strip() and not line.startswith("#")]
        if kind == "quote" and lines and not title:
            title = lines[0][:QUOTE_TITLE_LENGTH]
    else:
        # 标题、代码和图片不进摘要
        text = re.sub(r"!\[[^\]]*\]\([^)]*\)|^```.*?^```[^\n]*$|^#{1,6} [^\n]*$", "", body, flags=re.DOTALL | re.MULTILINE)
        html = markdown.markdown(text[: EXCERPT_LENGTH * 10], extensions=["tables", "sane_lists"])
        excerpt = " ".join(unescape(HTML_TAG_PATTERN.sub(" ", html)).split())[:EXCERPT_LENGTH]
    return {
        "title": title or path.stem,
        "type": kind,
        "excerpt": excerpt,
        "author": meta_text(meta, "author"),
        "dynasty": meta_text(meta, "dynasty"),
        "source": meta_text(meta, "source"),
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

        content = article_path.read_bytes().decode("utf-8")
        editor = article_editor_data(content)
        return {
            "path": normalized_path,
            "content": content,
            "html": self.render_markdown(editor["body"]),
            **editor,
        }

    async def get_article_async(
        self,
        path: str,
        protected_paths: Iterable[str],
        allow_protected: bool,
    ) -> dict:
        """Run blocking article reads and markdown rendering off the event loop."""
        return await run_in_threadpool(self.get_article, path, protected_paths, allow_protected)

    def sync_article(
        self, path: str, content: str, title: str | None = None,
        frontmatter: dict | None = None, overwrite: bool = True,
    ) -> dict:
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

        with article_path.open("w" if overwrite else "x", encoding="utf-8") as stream:
            stream.write(final_content)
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
        overwrite: bool = True,
    ) -> dict:
        """Run blocking article writes off the event loop."""
        return await run_in_threadpool(
            self.sync_article,
            path,
            content,
            title,
            frontmatter,
            overwrite,
        )

    def update_article(
        self, path: str, content: str | None = None, body: str | None = None,
        fields: dict[str, str] | None = None, new_path: str | None = None,
    ) -> dict:
        source = safe_path_under_root(self.articles_dir, path)
        if not source.is_file() or source.suffix.lower() != ".md":
            raise FileNotFoundError("文章不存在")
        destination = normalize_article_path(new_path if new_path is not None else path)
        target = safe_path_under_root(self.articles_dir, destination)
        if target.suffix.lower() != ".md":
            raise ValueError("文章路径无效")

        if content is None:
            original = source.read_bytes().decode("utf-8")
            content = edit_article_content(original, body, fields)
        warning = frontmatter_warning(content)
        target.parent.mkdir(parents=True, exist_ok=True)
        # 完整写入后再发布。跨目录用硬链接独占目标名，最后才删除原文。
        data = content.encode("utf-8")
        stream = NamedTemporaryFile(dir=target.parent, delete=False)
        draft = Path(stream.name)
        try:
            with stream:
                stream.write(data)
            draft.chmod(source.stat().st_mode)
            if target == source:
                draft.replace(source)
            else:
                target.hardlink_to(draft)
                try:
                    draft.unlink()
                    source.unlink()
                except OSError:
                    target.unlink()
                    raise
        except OSError:
            draft.unlink(missing_ok=True)
            raise
        return {"path": destination, "title": target.stem, "warning": warning}

    async def update_article_async(
        self, path: str, content: str | None = None, body: str | None = None,
        fields: dict[str, str] | None = None, new_path: str | None = None,
    ) -> dict:
        """Run blocking article updates off the event loop."""
        return await run_in_threadpool(self.update_article, path, content, body, fields, new_path)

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

    def _transfer_index(self) -> dict[str, str]:
        """Map every article path to its content signature."""
        index = {}
        for path in self.articles_dir.rglob("*.md"):
            if not path.is_file():
                continue
            try:
                index[path.relative_to(self.articles_dir).as_posix()] = content_signature(path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError):
                # 读不出内容时仍占用路径，避免导入覆盖
                logger.exception("文章读取失败: %s", path)
                index[path.relative_to(self.articles_dir).as_posix()] = ""
        return index

    def preview_import(self, kind: str, text: str, files: list[tuple[str, bytes]], today: date, protected_paths: Iterable[str]) -> list[dict]:
        """Parse an import batch without writing anything."""
        items = parse_batch(kind, text, files, self._transfer_index(), today)
        return [{**item, "protected": bool(item["path"]) and is_path_protected(item["path"], protected_paths)} for item in items]

    async def preview_import_async(self, *args) -> list[dict]:
        """Run import parsing off the event loop."""
        return await run_in_threadpool(self.preview_import, *args)

    def import_articles(self, items: list[dict], protected_paths: Iterable[str]) -> dict:
        """Write confirmed import items; one failure does not stop the others."""
        created = overwritten = 0
        failed = []
        for item in items:
            try:
                path = normalize_article_path(item["path"])
                if not path.endswith(".md") or not PurePosixPath(path).stem:
                    raise ValueError("文章路径无效")
                if len(item["content"].encode("utf-8")) > MAX_ARTICLE_BYTES:
                    raise ValueError("单篇不能超过 2 MB")
                target = safe_path_under_root(self.articles_dir, path)
                target.parent.mkdir(parents=True, exist_ok=True)
                if item["mode"] == "rename":
                    siblings = {entry.relative_to(self.articles_dir.resolve()).as_posix() for entry in target.parent.glob("*.md")}
                    renamed = free_path(path, siblings)
                    # 私密规则可以只针对单个文件，换名后会变成公开
                    if is_path_protected(path, protected_paths) and not is_path_protected(renamed, protected_paths):
                        raise ValueError("另存后不再受私密保护，请改用覆盖或先调整受保护的目录")
                    target = safe_path_under_root(self.articles_dir, renamed)
                if item["mode"] == "overwrite":
                    existed = target.exists()
                    target.write_text(item["content"], encoding="utf-8")
                    overwritten += existed
                    created += not existed
                else:
                    # x 模式：预览之后新增的同名文章不会被覆盖
                    with target.open("x", encoding="utf-8") as stream:
                        stream.write(item["content"])
                    created += 1
            except FileExistsError:
                failed.append({"path": item["path"], "message": "已有同名文章"})
            except ValueError as exc:
                failed.append({"path": item["path"], "message": str(exc)})
            except OSError:
                logger.exception("导入写入失败: %s", item["path"])
                failed.append({"path": item["path"], "message": "写入失败"})
        return {"created": created, "overwritten": overwritten, "failed": failed}

    async def import_articles_async(self, items: list[dict], protected_paths: Iterable[str]) -> dict:
        """Run import writes off the event loop."""
        return await run_in_threadpool(self.import_articles, items, protected_paths)

    def export_articles(self, types: list[str], folder: str | None, include_protected: bool, protected_paths: Iterable[str]) -> bytes:
        """Pack the selected articles as a zip of original files."""
        paths = [item["path"] for item in self.list_articles(protected_paths, include_protected) if matches_export(item, types, folder)]
        if not paths:
            raise TransferError("没有符合条件的内容")
        return build_archive((path, (self.articles_dir / path).read_bytes()) for path in paths)

    async def export_articles_async(self, *args) -> bytes:
        """Run export packaging off the event loop."""
        return await run_in_threadpool(self.export_articles, *args)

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
