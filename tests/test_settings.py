"""Settings API tests."""

import pytest


@pytest.mark.asyncio
async def test_get_settings(client):
    """Test getting settings."""
    response = await client.get("/api/v1/settings")
    assert response.status_code == 200
    data = response.json()
    assert "site_title" in data
    assert "link_size" in data
    assert "version" in data
    assert "protected_article_paths" not in data


@pytest.mark.asyncio
async def test_get_admin_settings_requires_auth(client):
    """Full settings should not be publicly readable."""
    response = await client.get("/api/v1/settings/admin")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_update_settings_unauthenticated(client):
    """Test updating settings without authentication fails."""
    response = await client.put(
        "/api/v1/settings",
        json={"site_title": "New Title"},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_update_settings_authenticated(client, auth_headers):
    """Test updating settings with authentication."""
    response = await client.put(
        "/api/v1/settings",
        json={
            "site_title": "New Title",
            "link_size": "large",
            "icp": "ICP-TEST",
            "copyright": "2026",
            "article_page_title": "文章页",
            "protected_article_paths": ["private", "notes\\secret"],
            "github_url": "https://example.com/repo",
            "timezone": "Asia/Tokyo",
        },
        headers=auth_headers,
    )
    assert response.status_code == 200
    data = response.json()
    assert data["message"] == "设置已保存"
    assert data["settings"]["site_title"] == "New Title"
    assert data["settings"]["link_size"] == "large"
    assert data["settings"]["protected_article_paths"] == ["private", "notes/secret"]
    assert data["settings"]["github_url"] == "https://example.com/repo"
    assert data["settings"]["version"]
    assert "analytics_code" not in data["settings"]

    get_response = await client.get("/api/v1/settings")
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["site_title"] == "New Title"
    assert get_data["timezone"] == "Asia/Tokyo"
    assert "protected_article_paths" not in get_data
    assert "analytics_code" not in get_data

    admin_response = await client.get("/api/v1/settings/admin", headers=auth_headers)
    assert admin_response.status_code == 200
    admin_data = admin_response.json()
    assert admin_data["protected_article_paths"] == ["private", "notes/secret"]
    assert admin_data["timezone"] == "Asia/Tokyo"


@pytest.mark.asyncio
async def test_update_settings_rejects_unknown_fields(client, auth_headers):
    """Unknown payload fields should be rejected by the typed settings contract."""
    response = await client.put(
        "/api/v1/settings",
        json={"site_title": "New Title", "analytics_code": "<script>noop()</script>"},
        headers=auth_headers,
    )
    assert response.status_code == 422


def _layout(**changes):
    return {
        "tabs": {"all": True, "note": True, "poem": True, "quote": False},
        "places": {"4": {"notes/a.md": {"c": 4, "y": 12.5}, "private/日记.md": {"c": 0, "y": 0}}},
        "known": {"4": ["notes/a.md", "private/日记.md"]},
        "sizes": {"private/日记.md": {"w": 6, "h": 300}, "notes/a.md": {"w": 8, "h": 0}},
        "hidden": ["private/日记.md", "notes/b.md"],
        "modal_blur": 8,
        **changes,
    }


@pytest.mark.asyncio
async def test_home_layout_round_trip_hides_protected_paths_from_visitors(client, auth_headers, isolated_articles_dir):
    """Visitors get the saved layout without protected article paths; the owner gets all of it."""
    default = (await client.get("/api/v1/settings")).json()["home_layout"]
    assert default == {"tabs": {"all": True, "note": True, "poem": True, "quote": True}, "places": {}, "known": {}, "sizes": {}, "hidden": [], "modal_blur": 20}

    for path in ("notes/a.md", "notes/b.md", "private/日记.md"):
        (isolated_articles_dir / path).parent.mkdir(exist_ok=True)
        (isolated_articles_dir / path).write_text("正文", encoding="utf-8")
    layout = _layout()
    assert (await client.put("/api/v1/settings", json={"home_layout": layout})).status_code == 401
    payload = {"home_layout": layout, "protected_article_paths": ["private"]}
    assert (await client.put("/api/v1/settings", json=payload, headers=auth_headers)).status_code == 200
    await client.put("/api/v1/settings", json={"site_title": "Other"}, headers=auth_headers)

    assert (await client.get("/api/v1/settings/admin", headers=auth_headers)).json()["home_layout"] == layout
    public = await client.get("/api/v1/settings")
    assert public.json()["home_layout"] == _layout(
        places={"4": {"notes/a.md": {"c": 4, "y": 12.5}}},
        known={"4": ["notes/a.md"]},
        sizes={"notes/a.md": {"w": 8, "h": 0}},
        hidden=["notes/b.md"],
    )
    assert "日记" not in (await client.get("/")).text

    # 私密目录改名并更新规则后，布局中残留的旧路径也不公开
    (isolated_articles_dir / "private").rename(isolated_articles_dir / "secret")
    await client.put("/api/v1/settings", json={"protected_article_paths": ["secret"]}, headers=auth_headers)
    assert "日记" not in (await client.get("/api/v1/settings")).text


@pytest.mark.asyncio
@pytest.mark.parametrize("changes", [
    {"tabs": {"all": False, "note": False, "poem": False, "quote": False}},
    {"places": {"5": {}}},
    {"places": {"4": {"a.md": {"c": 12, "y": 0}}}},
    {"sizes": {"a.md": {"w": 13, "h": 0}}},
    {"sizes": {"a.md": {"w": 4, "h": 9000}}},
    {"modal_blur": -1},
    {"modal_blur": 41},
    {"video": True},
])
async def test_home_layout_rejects_invalid_values(client, auth_headers, changes):
    response = await client.put("/api/v1/settings", json={"home_layout": _layout(**changes)}, headers=auth_headers)
    assert response.status_code == 422
