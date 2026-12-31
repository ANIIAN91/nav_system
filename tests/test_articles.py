"""Articles API tests"""
import pytest


@pytest.mark.asyncio
async def test_sync_article_and_fetch(client, auth_headers, isolated_articles_dir):
    """Test syncing an article creates a file and returns it via API"""
    response = await client.post(
        "/api/v1/articles/sync",
        json={
            "path": "notes/hello",
            "content": "# Hello\n\nBody text"
        },
        headers=auth_headers
    )
    assert response.status_code == 200

    data = response.json()
    assert data["path"] == "notes/hello.md"
    assert (isolated_articles_dir / "notes" / "hello.md").exists()

    list_response = await client.get("/api/v1/articles")
    assert list_response.status_code == 200
    articles = list_response.json()["articles"]
    assert any(article["path"] == "notes/hello.md" for article in articles)

    get_response = await client.get("/api/v1/articles/notes/hello.md")
    assert get_response.status_code == 200
    article = get_response.json()
    assert article["path"] == "notes/hello.md"
    assert "# Hello" in article["content"]
    assert "Body text" in article["html"]


@pytest.mark.asyncio
async def test_legacy_article_routes_redirect_to_home(client, auth_headers, isolated_articles_dir):
    response = await client.post(
        "/api/v1/articles/sync",
        json={"path": "notes/legacy", "content": "# Legacy"},
        headers=auth_headers,
    )
    assert response.status_code == 200

    list_page = await client.get("/articles", follow_redirects=False)
    detail_page = await client.get("/articles/notes/legacy.md", follow_redirects=False)

    assert list_page.status_code == 307
    assert list_page.headers["location"] == "/"
    assert detail_page.status_code == 307
    assert detail_page.headers["location"] == "/?article=notes%2Flegacy.md"


@pytest.mark.asyncio
async def test_exclusive_sync_and_legacy_overwrite(client, auth_headers, isolated_articles_dir):
    payload = {"path": "notes/hello", "content": "原文", "overwrite": False}
    url = "/api/v1/articles/sync"
    assert (await client.post(url, json=payload, headers=auth_headers)).status_code == 200
    payload["content"] = "覆盖"
    conflict = await client.post(url, json=payload, headers=auth_headers)
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "该目录已有同名内容，请换一个标题"
    path = isolated_articles_dir / "notes/hello.md"
    assert path.read_text() == "原文"
    del payload["overwrite"]
    assert (await client.post(url, json=payload, headers=auth_headers)).status_code == 200
    assert path.read_text() == "覆盖"


@pytest.mark.asyncio
async def test_edit_article_fields(client, auth_headers, isolated_articles_dir):
    path = isolated_articles_dir / "a.md"
    source = "---\r\n# 备注\r\ntype: quote\r\nauthor: '原名'\r\nextra: [1, 2]\r\n---\r\n\r\n正文\r\n"
    path.write_bytes(source.encode())
    url = "/api/v1/articles/a.md"
    data = (await client.get(url)).json()
    assert data["body"] == "正文\r\n"
    assert data["editable_fields"] and data["type"] == "quote"
    assert data["fields"] == {"title": "", "author": "原名", "dynasty": "", "source": ""}
    response = await client.put(url, json={"fields": {"author": "true"}}, headers=auth_headers)
    assert response.status_code == 200
    assert path.read_bytes() == source.replace("'原名'", '"true"').encode()
    for invalid in ({}, {"fields": {"tags": ""}}, {"content": "", "body": ""}, {"content": "", "fields": {}}):
        assert (await client.put(url, json=invalid, headers=auth_headers)).status_code == 422
    broken = "---\ntitle: [\n---\n正文"
    response = await client.put(url, json={"content": broken}, headers=auth_headers)
    assert response.json()["warning"]
    assert (await client.put(url, json={"fields": {"title": "标题"}}, headers=auth_headers)).status_code == 400
    assert path.read_text() == broken
    assert (await client.put(url, json={"body": "全文"}, headers=auth_headers)).status_code == 200
    assert path.read_text() == "全文"


@pytest.mark.asyncio
async def test_move_article_conflict_and_private_rule(client, auth_headers, isolated_articles_dir):
    source = isolated_articles_dir / "a.md"
    source.write_text("原稿")
    target = isolated_articles_dir / "notes/a.md"
    target.parent.mkdir()
    target.write_text("已有文章")
    saved = await client.put(
        "/api/v1/settings", headers=auth_headers,
        json={"protected_article_paths": ["a.md", "other"], "home_layout": {"known": {"4": ["a.md"]}}},
    )
    layout = saved.json()["settings"]["home_layout"]
    payload = {"new_path": "notes/a.md", "body": "新稿"}
    url = "/api/v1/articles/a.md"
    response = await client.put(url, headers=auth_headers, json=payload)
    assert response.status_code == 409
    assert source.read_text() == "原稿" and target.read_text() == "已有文章"
    assert (await client.get("/api/v1/settings/admin", headers=auth_headers)).json()["home_layout"] == layout
    assert (await client.get(url)).status_code == 401
    assert (await client.get("/api/v1/articles/notes/a.md")).status_code == 200
    target.unlink()
    response = await client.put(url, headers=auth_headers, json=payload)
    assert response.status_code == 200
    assert target.read_text() == "新稿" and not source.exists()
    settings = (await client.get("/api/v1/settings/admin", headers=auth_headers)).json()
    assert settings["protected_article_paths"] == ["notes/a.md", "other"]
    assert settings["home_layout"]["known"] == {"4": ["notes/a.md"]}
    assert (await client.get("/api/v1/articles/notes/a.md")).status_code == 401
    assert (await client.get("/api/v1/articles")).json()["articles"] == []
    assert (await client.put("/api/v1/articles/notes/a.md", headers=auth_headers, json={"new_path": "a.md"})).status_code == 200
    assert source.read_text() == "新稿"


@pytest.mark.asyncio
async def test_move_article_migrates_latest_layout(client, auth_headers, isolated_articles_dir, monkeypatch):
    from app.infrastructure.repositories import FileArticleRepository

    old, new = "a.md", "notes/a.md"
    (isolated_articles_dir / old).write_text("正文")
    position = {"c": 4, "y": 12.5}
    other = {"c": 0, "y": 0}
    size = {"w": 8, "h": 320}
    layout = {
        "tabs": {"all": True, "note": True, "poem": False, "quote": True},
        "places": {
            "4": {new: other, "b.md": other, old: position, "c.md": other},
            "6": {old: other, new: position},
            "12": {"b.md": other, new: position},
        },
        "known": {"4": [new, "b.md", old, "c.md"], "6": [old, new], "12": ["sub/a.md", old]},
        "sizes": {new: {"w": 4, "h": 0}, "b.md": size, old: size},
        "hidden": ["b.md", old, "sub/a.md", new, old],
        "modal_blur": 8,
    }
    move = FileArticleRepository.update_article_async

    async def move_and_change_layout(*args, **kwargs):
        result = await move(*args, **kwargs)
        # 模拟移动期间另一个页面刚保存的布局。
        response = await client.put("/api/v1/settings", headers=auth_headers, json={"home_layout": layout})
        assert response.status_code == 200
        return result

    monkeypatch.setattr(FileArticleRepository, "update_article_async", move_and_change_layout)
    response = await client.put(f"/api/v1/articles/{old}", headers=auth_headers, json={"new_path": new})
    assert response.status_code == 200
    updated = (await client.get("/api/v1/settings/admin", headers=auth_headers)).json()["home_layout"]
    assert updated == {
        **layout,
        "places": {"4": {"b.md": other, new: position, "c.md": other}, "6": {new: other}, "12": {"b.md": other}},
        "known": {"4": ["b.md", new, "c.md"], "6": [new], "12": ["sub/a.md", new]},
        "sizes": {"b.md": size, new: size},
        "hidden": ["b.md", new, "sub/a.md"],
    }
    assert list(updated["places"]["4"]) == ["b.md", new, "c.md"]
    assert list(updated["sizes"]) == ["b.md", new]


@pytest.mark.asyncio
@pytest.mark.parametrize("destination,hidden", [("notes/a.md", ["sub/a.md", "notes/a.md"]), ("./a.md", ["a.md"])])
async def test_move_article_skips_unnecessary_layout_writes(
    client, auth_headers, isolated_articles_dir, monkeypatch, destination, hidden,
):
    from unittest.mock import AsyncMock

    from app.infrastructure.repositories import SqlAlchemySettingsRepository

    (isolated_articles_dir / "a.md").write_text("原稿")
    saved = await client.put("/api/v1/settings", headers=auth_headers, json={"home_layout": {"hidden": hidden}})
    assert saved.status_code == 200
    update = AsyncMock()
    monkeypatch.setattr(SqlAlchemySettingsRepository, "update_settings", update)
    response = await client.put(
        "/api/v1/articles/a.md", headers=auth_headers, json={"new_path": destination, "body": "新稿"},
    )
    assert response.status_code == 200
    assert (isolated_articles_dir / destination).read_text() == "新稿"
    update.assert_not_awaited()


@pytest.mark.asyncio
async def test_layout_failure_preserves_moved_private_article(client, auth_headers, isolated_articles_dir, monkeypatch):
    from app.infrastructure.repositories import SqlAlchemySettingsRepository

    (isolated_articles_dir / "a.md").write_text("原稿")
    await client.put(
        "/api/v1/settings", headers=auth_headers,
        json={"protected_article_paths": ["a.md"], "home_layout": {"hidden": ["a.md"]}},
    )
    update = SqlAlchemySettingsRepository.update_settings

    async def fail_layout_write(self, payload):
        result = await update(self, payload)
        if payload.home_layout is not None:
            raise RuntimeError("布局保存失败")
        return result

    monkeypatch.setattr(SqlAlchemySettingsRepository, "update_settings", fail_layout_write)
    response = await client.put(
        "/api/v1/articles/a.md", headers=auth_headers, json={"new_path": "notes/a.md", "body": "新稿"},
    )
    assert response.status_code == 200
    assert "首页布局" in response.json()["warning"]
    assert not (isolated_articles_dir / "a.md").exists()
    assert (isolated_articles_dir / "notes/a.md").read_text() == "新稿"
    settings = (await client.get("/api/v1/settings/admin", headers=auth_headers)).json()
    assert settings["home_layout"]["hidden"] == ["a.md"]
    assert settings["protected_article_paths"] == ["notes/a.md"]
    assert (await client.get("/api/v1/articles/notes/a.md")).status_code == 401


@pytest.mark.asyncio
async def test_private_article_move_rolls_back_on_unlink_failure(client, auth_headers, isolated_articles_dir, monkeypatch):
    from pathlib import Path

    source = isolated_articles_dir / "secret.md"
    source.write_text("原文")
    target = isolated_articles_dir / "notes/secret.md"
    await client.put("/api/v1/settings", headers=auth_headers, json={"protected_article_paths": ["secret.md"]})
    original = Path.unlink

    def fail_source_unlink(path, *args, **kwargs):
        if path == source:
            assert target.read_text() == "修改"
            raise PermissionError("无法删除原文")
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", fail_source_unlink)
    response = await client.put(
        "/api/v1/articles/secret.md", headers=auth_headers, json={"body": "修改", "new_path": "notes/secret.md"}
    )
    assert response.status_code == 500
    assert response.json()["detail"] == "文章保存失败，请重试"
    assert source.read_text() == "原文"
    assert not list(target.parent.iterdir())
    assert (await client.get("/api/v1/articles/secret.md")).status_code == 401
    settings = (await client.get("/api/v1/settings/admin", headers=auth_headers)).json()
    assert settings["protected_article_paths"] == ["secret.md"]
