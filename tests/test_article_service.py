"""Article service tests."""

from datetime import datetime, timezone

import pytest

from app.services.articles import ArticleAuthenticationRequiredError, ArticleService


def test_list_articles_filters_protected_paths(isolated_articles_dir):
    """Anonymous users should not see protected articles."""
    (isolated_articles_dir / "public").mkdir()
    (isolated_articles_dir / "private").mkdir()
    (isolated_articles_dir / "public" / "hello.md").write_text("# Hello", encoding="utf-8")
    (isolated_articles_dir / "private" / "secret.md").write_text("# Secret", encoding="utf-8")

    service = ArticleService()
    public_articles = service.list_articles(["private"], include_protected=False)
    all_articles = service.list_articles(["private"], include_protected=True)

    assert [article["path"] for article in public_articles] == ["public/hello.md"]
    assert sorted(article["path"] for article in all_articles) == ["private/secret.md", "public/hello.md"]


def test_get_article_blocks_protected_path_for_anonymous_user(isolated_articles_dir):
    """Protected paths should require authentication."""
    (isolated_articles_dir / "private").mkdir()
    (isolated_articles_dir / "private" / "secret.md").write_text("secret", encoding="utf-8")

    with pytest.raises(ArticleAuthenticationRequiredError):
        ArticleService().get_article("private/secret.md", ["private"], allow_protected=False)


def test_sync_article_rejects_path_escape(isolated_articles_dir):
    """Traversal attempts should be rejected."""
    with pytest.raises(ValueError):
        ArticleService().sync_article("../secret", "bad")


def test_sync_and_render_article_round_trip(isolated_articles_dir):
    """Synced article content should be readable and sanitized."""
    service = ArticleService()
    result = service.sync_article(
        "notes/hello",
        "# Hello\n\n<script>alert(1)</script>\n\nBody",
        frontmatter={"title": "Hello"},
    )
    article = service.get_article("notes/hello.md", [], allow_protected=True)

    assert result["path"] == "notes/hello.md"
    assert "---\ntitle: Hello\n---" in (isolated_articles_dir / "notes" / "hello.md").read_text(encoding="utf-8")
    assert "<script>" not in article["html"]
    assert "Body" in article["html"]


@pytest.mark.asyncio
async def test_article_async_facade_uses_threadpool(monkeypatch):
    """Async article facade should dispatch sync work through the threadpool helper."""
    service = ArticleService()
    captured = {}

    def fake_sync(path, protected_paths, allow_protected):
        captured["args"] = (path, protected_paths, allow_protected)
        return {"path": path}

    async def fake_run_in_threadpool(func, *args):
        captured["func"] = func
        return func(*args)

    monkeypatch.setattr(service, "get_article", fake_sync)
    monkeypatch.setattr("app.services.articles.run_in_threadpool", fake_run_in_threadpool)

    result = await service.get_article_async("notes/hello.md", ["private"], True)

    assert captured["func"] == fake_sync
    assert captured["args"] == ("notes/hello.md", ["private"], True)
    assert result == {"path": "notes/hello.md"}


POEM = """---
type: poem
title: 山居秋暝
author: 王维
dynasty: 唐
date: 2026-12-20
---

空山新雨后，天气晚来秋。
明月松间照，清泉石上流。
"""


def test_poem_frontmatter_drives_summary_and_stays_out_of_html(isolated_articles_dir):
    (isolated_articles_dir / "poem.md").write_text(POEM, encoding="utf-8")
    service = ArticleService()

    [summary] = service.list_articles([], include_protected=False)
    detail = service.get_article("poem.md", [], allow_protected=False)

    assert (summary["type"], summary["title"], summary["author"], summary["dynasty"]) == ("poem", "山居秋暝", "王维", "唐")
    assert summary["lines"] == ["空山新雨后，天气晚来秋。", "明月松间照，清泉石上流。"]
    assert datetime.fromtimestamp(summary["created_time"], timezone.utc).date().isoformat() == "2026-12-20"
    assert "dynasty" not in detail["html"]
    assert "<br" in detail["html"]
    assert detail["content"] == POEM


def test_note_without_frontmatter_uses_file_name_and_plain_excerpt(isolated_articles_dir):
    path = isolated_articles_dir / "周记.md"
    path.write_text("# 标题\n\n先看 **重点** 和 [链接](https://example.com)，A & B。", encoding="utf-8")

    [summary] = ArticleService().list_articles([], include_protected=False)

    assert (summary["type"], summary["title"]) == ("note", "周记")
    assert "重点" in summary["excerpt"] and "A & B" in summary["excerpt"]
    assert not any(mark in summary["excerpt"] for mark in ("标题", "**", "https://", "<"))
    assert summary["created_time"] == pytest.approx(path.stat().st_mtime)


def test_summary_updates_after_article_edit(isolated_articles_dir):
    service = ArticleService()
    service.sync_article("a", "---\ntitle: 旧标题\n---\n正文")
    assert service.list_articles([], False)[0]["title"] == "旧标题"
    service.update_article("a.md", "---\ntitle: 更新后的标题\n---\n正文")
    assert service.list_articles([], False)[0]["title"] == "更新后的标题"


@pytest.mark.parametrize("content", ["---\ntitle: [\n---\n正文", "---\n正文\n\n---\n后文", "---\ndate: 2026-13-40\n---\n正文", "---\n---\n正文"])
def test_unusual_frontmatter_does_not_break_listing(isolated_articles_dir, content):
    (isolated_articles_dir / "odd.md").write_text(content, encoding="utf-8")
    service = ArticleService()
    assert len(service.list_articles([], include_protected=False)) == 1
    assert "正文" in service.get_article("odd.md", [], allow_protected=False)["html"]


@pytest.mark.parametrize("value", ["!!timestamp foo", "!!bool x", "[" * 3000])
def test_broken_frontmatter_values_are_reported_without_breaking_listing(isolated_articles_dir, value):
    service = ArticleService()
    result = service.sync_article("bad", f"---\ntitle: {value}\n---\n正文")
    assert result["warning"]
    assert [item["title"] for item in service.list_articles([], False)] == ["bad"]
    assert service.sync_article("good", "---\ntitle: 好\n---\n正文")["warning"] is None


def test_unreadable_entries_do_not_break_listing(isolated_articles_dir):
    (isolated_articles_dir / "gbk.md").write_bytes("中文".encode("gbk"))
    (isolated_articles_dir / "folder.md").mkdir()
    (isolated_articles_dir / "image.md").write_text(f"![x](data:image/png;base64,{'A' * 5000})\n\n图后文字", encoding="utf-8")
    items = {item["path"]: item for item in ArticleService().list_articles([], False)}
    assert set(items) == {"gbk.md", "image.md"}
    assert items["image.md"]["excerpt"] == "图后文字"


def test_sync_script_frontmatter_dates_are_json_safe(tmp_path):
    from scripts.sync_articles import ArticleSyncer

    syncer = ArticleSyncer.__new__(ArticleSyncer)
    frontmatter, body = syncer.parse_frontmatter("---\ndate: 2026-12-20\n---\n正文")
    assert frontmatter == {"date": "2026-12-20"}
    assert body == "正文"
