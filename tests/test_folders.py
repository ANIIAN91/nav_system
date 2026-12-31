"""Folders API tests"""
import pytest


@pytest.mark.asyncio
async def test_folder_crud(client, auth_headers, isolated_articles_dir):
    """Test creating, renaming and deleting folders"""
    create_response = await client.post(
        "/api/v1/folders?name=notes",
        headers=auth_headers
    )
    assert create_response.status_code == 200
    assert (isolated_articles_dir / "notes").exists()

    list_response = await client.get("/api/v1/folders", headers=auth_headers)
    assert list_response.status_code == 200
    folders = list_response.json()["folders"]
    assert any(folder["name"] == "notes" for folder in folders)

    rename_response = await client.put(
        "/api/v1/folders/notes",
        json={"new_name": "archive"},
        headers=auth_headers
    )
    assert rename_response.status_code == 200
    assert not (isolated_articles_dir / "notes").exists()
    assert (isolated_articles_dir / "archive").exists()

    delete_response = await client.delete(
        "/api/v1/folders/archive",
        headers=auth_headers
    )
    assert delete_response.status_code == 200
    assert not (isolated_articles_dir / "archive").exists()


@pytest.mark.asyncio
async def test_folder_list_includes_nested_directories(client, auth_headers, isolated_articles_dir):
    """Nested folders should be returned so the homepage manager can operate on them."""
    nested = isolated_articles_dir / "notes" / "weekly"
    nested.mkdir(parents=True)
    (nested / "hello.md").write_text("# Hello", encoding="utf-8")

    response = await client.get("/api/v1/folders", headers=auth_headers)

    assert response.status_code == 200
    assert response.json()["folders"] == [
        {"name": "notes", "path": "notes", "has_content": True, "article_count": 1, "protected": False, "inherited_protection": False},
        {"name": "notes/weekly", "path": "notes/weekly", "has_content": True, "article_count": 1, "protected": False, "inherited_protection": False},
    ]


@pytest.mark.asyncio
async def test_folder_api_rejects_root_delete(client, auth_headers, isolated_articles_dir):
    """Deleting a root folder alias should not delete the article root."""
    (isolated_articles_dir / "hello.md").write_text("# Hello", encoding="utf-8")

    response = await client.delete("/api/v1/folders/.", headers=auth_headers)

    assert response.status_code != 200
    assert isolated_articles_dir.exists()
    assert (isolated_articles_dir / "hello.md").exists()


async def _protect(client, auth_headers, path):
    response = await client.put("/api/v1/settings", json={"protected_article_paths": [path]}, headers=auth_headers)
    assert response.status_code == 200


async def _protected_paths(client, auth_headers):
    return (await client.get("/api/v1/settings/admin", headers=auth_headers)).json()["protected_article_paths"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "protected, name, new_name, expected",
    [
        ("secret", "secret", "diary", ["diary"]),
        ("top", "top/sub", "open", ["top", "open"]),
        ("secret/a.md", "secret", "diary", ["diary/a.md"]),
        ("other", "notes", "archive", ["other"]),
    ],
)
async def test_renaming_a_folder_keeps_its_privacy(client, auth_headers, isolated_articles_dir, protected, name, new_name, expected):
    """Private content stays private after a rename and public content stays public."""
    (isolated_articles_dir / name).mkdir(parents=True)
    (isolated_articles_dir / name / "a.md").write_text("# A", encoding="utf-8")
    await _protect(client, auth_headers, protected)

    response = await client.put(f"/api/v1/folders/{name}", json={"new_name": new_name}, headers=auth_headers)

    assert response.status_code == 200
    assert await _protected_paths(client, auth_headers) == expected
    anonymous = await client.get(f"/api/v1/articles/{new_name}/a.md")
    assert anonymous.status_code == (200 if protected == "other" else 401)


@pytest.mark.asyncio
async def test_failed_rename_leaves_protected_paths_unchanged(client, auth_headers, isolated_articles_dir):
    """A rejected rename must not change which paths are private."""
    for name in ("secret", "taken"):
        (isolated_articles_dir / name).mkdir()
    await _protect(client, auth_headers, "secret")

    response = await client.put("/api/v1/folders/secret", json={"new_name": "taken"}, headers=auth_headers)

    assert response.status_code == 400
    assert await _protected_paths(client, auth_headers) == ["secret"]


@pytest.mark.asyncio
async def test_folder_privacy_inheritance_and_disabling(client, auth_headers, isolated_articles_dir):
    created = await client.post("/api/v1/folders?name=top&protected=true", headers=auth_headers)
    assert created.status_code == 200
    child = isolated_articles_dir / "top/sub"
    child.mkdir()
    (child / "a.md").write_text("子目录")
    (child.parent / "b.md").write_text("单篇")
    (child.parent / "c.md").write_text("普通")
    folders = (await client.get("/api/v1/folders", headers=auth_headers)).json()["folders"]
    assert [(item["protected"], item["inherited_protection"], item["article_count"]) for item in folders] == [
        (True, False, 3), (True, True, 1),
    ]
    assert (await client.get("/api/v1/articles")).json()["articles"] == []
    response = await client.put("/api/v1/folders/top/sub", headers=auth_headers, json={"new_name": "top/sub", "protected": False})
    assert response.status_code == 400
    assert response.json()["detail"] == "上级目录是私密的，请先调整上级目录"
    await client.put("/api/v1/settings", headers=auth_headers, json={"protected_article_paths": ["top", "top/sub", "top/b.md"]})
    response = await client.put("/api/v1/folders/top", headers=auth_headers, json={"new_name": "top", "protected": False})
    assert response.status_code == 200
    assert await _protected_paths(client, auth_headers) == ["top/sub", "top/b.md"]
    assert [a["path"] for a in (await client.get("/api/v1/articles")).json()["articles"]] == ["top/c.md"]
    response = await client.delete("/api/v1/folders/top", headers=auth_headers)
    assert response.status_code == 200
    assert not (isolated_articles_dir / "top").exists()


@pytest.mark.asyncio
@pytest.mark.parametrize("rename", [True, False])
@pytest.mark.parametrize("private", [True, False])
async def test_folder_privacy_order(client, auth_headers, isolated_articles_dir, monkeypatch, rename, private):
    from app.infrastructure.repositories import FileFolderRepository

    folder = isolated_articles_dir / "notes"
    folder.mkdir()
    (folder / "a.md").write_text("测试")
    if not private:
        await _protect(client, auth_headers, "notes")
    target = "new" if rename else "notes"
    original = FileFolderRepository.rename_folder_async

    async def check_during_move(repository, old, new):
        if rename:
            paths = await _protected_paths(client, auth_headers)
            assert new in paths
            if not private:
                assert old in paths
        return await original(repository, old, new)

    monkeypatch.setattr(FileFolderRepository, "rename_folder_async", check_during_move)
    response = await client.put("/api/v1/folders/notes", headers=auth_headers, json={"new_name": target, "protected": private})
    assert response.status_code == 200
    assert await _protected_paths(client, auth_headers) == ([target] if private else [])
    assert (await client.get(f"/api/v1/articles/{target}/a.md")).status_code == (401 if private else 200)


@pytest.mark.asyncio
async def test_failed_private_create_and_rename_restore_rules(client, auth_headers, isolated_articles_dir):
    for name in ("existing", "other"):
        (isolated_articles_dir / name).mkdir()
    await _protect(client, auth_headers, "untouched")
    assert (await client.post("/api/v1/folders?name=existing&protected=true", headers=auth_headers)).status_code == 400
    assert await _protected_paths(client, auth_headers) == ["untouched"]
    response = await client.put("/api/v1/folders/other", headers=auth_headers, json={"new_name": "existing", "protected": True})
    assert response.status_code == 400
    assert await _protected_paths(client, auth_headers) == ["untouched"]


@pytest.mark.asyncio
async def test_folder_list_distinguishes_non_markdown_files_from_empty(client, auth_headers, isolated_articles_dir):
    folder = isolated_articles_dir / "notes"
    folder.mkdir()
    url = "/api/v1/folders"
    empty = (await client.get(url, headers=auth_headers)).json()["folders"][0]
    assert not empty["has_content"]
    (folder / "attachment.txt").write_text("附件")
    nonempty = (await client.get(url, headers=auth_headers)).json()["folders"][0]
    assert nonempty["article_count"] == 0
    assert nonempty["has_content"]
