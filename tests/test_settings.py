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


def _layout(**tabs):
    return {
        "tabs": {"all": True, "note": True, "poem": True, **tabs},
        "panels": [
            {"id": "notes", "visible": True, "width": 6},
            {"id": "poem_2", "visible": False, "width": 4},
            {"id": "featured", "visible": True, "width": 12},
            {"id": "poem_1", "visible": True, "width": 6},
        ],
    }


@pytest.mark.asyncio
async def test_home_layout_round_trip_is_public_and_kept_by_other_updates(client, auth_headers):
    """Visitors see the saved layout, and saving other settings keeps it."""
    default = (await client.get("/api/v1/settings")).json()["home_layout"]
    assert [panel["id"] for panel in default["panels"]] == ["featured", "notes", "poem_1", "poem_2"]

    layout = _layout(poem=False)
    assert (await client.put("/api/v1/settings", json={"home_layout": layout})).status_code == 401
    response = await client.put("/api/v1/settings", json={"home_layout": layout}, headers=auth_headers)
    assert response.status_code == 200
    await client.put("/api/v1/settings", json={"site_title": "Other"}, headers=auth_headers)
    assert (await client.get("/api/v1/settings")).json()["home_layout"] == layout


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["no_tabs", "missing_panel", "duplicate_panel", "bad_width", "unknown_panel"])
async def test_home_layout_rejects_invalid_values(client, auth_headers, case):
    layout = _layout()
    if case == "no_tabs":
        layout["tabs"] = {"all": False, "note": False, "poem": False}
    elif case == "missing_panel":
        layout["panels"].pop()
    elif case == "duplicate_panel":
        layout["panels"][0]["id"] = "featured"
    elif case == "bad_width":
        layout["panels"][0]["width"] = 5
    else:
        layout["panels"][0]["id"] = "video"
    response = await client.put("/api/v1/settings", json={"home_layout": layout}, headers=auth_headers)
    assert response.status_code == 422
