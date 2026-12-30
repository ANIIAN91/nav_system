"""Batch import and export tests."""

import io
import zipfile
from datetime import date

import pytest

from app.services.article_transfer import TransferError, parse_text
from app.services.articles import ArticleService
from app.services.frontmatter import split_frontmatter

TODAY = date(2026, 12, 29)
IMPORT = "/api/v1/articles/import"
PREVIEW = f"{IMPORT}/preview"
EXPORT = "/api/v1/articles/export"


def _parsed(kind, text):
    return [split_frontmatter(entry["content"]) for entry in parse_text(kind, text, TODAY)]


def _zip(files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def _preview(service, kind="note", text="", files=(), protected=()):
    return service.preview_import(kind, text, list(files), TODAY, protected)


def test_quotes_are_split_by_line_with_optional_source():
    result = _parsed("quote", "大漠孤烟直，长河落日圆。——王维《使至塞上》\r\n\n自强不息。—— 《周易》\n海内存知己。--王勃\n没有出处——也行，对吧。\n一句话")
    assert [(meta.get("author"), meta.get("source"), body.strip()) for meta, body in result] == [
        ("王维", "使至塞上", "大漠孤烟直，长河落日圆。"),
        (None, "周易", "自强不息。"),
        ("王勃", None, "海内存知己。"),
        (None, None, "没有出处——也行，对吧。"),
        (None, None, "一句话"),
    ]
    assert all(meta["type"] == "quote" and meta["date"] == TODAY for meta, _ in result)


def test_quote_attribution_is_not_guessed_from_ordinary_dashes():
    text = "他沉默了很久——谁也没有说话\n用 git commit --amend 修改\n海内存知己，天涯若比邻——王勃\n人生得意须尽欢。\n——李白《将进酒》"
    entries = parse_text("quote", text, TODAY)
    parsed = [split_frontmatter(entry["content"]) for entry in entries]
    assert [(body.strip(), meta.get("author"), meta.get("source")) for meta, body in parsed] == [
        ("他沉默了很久——谁也没有说话", None, None),
        ("用 git commit --amend 修改", None, None),
        ("海内存知己，天涯若比邻", "王勃", None),
        ("人生得意须尽欢。", "李白", "将进酒"),
    ]
    assert [entry["message"] for entry in entries] == ["", "", "请核对作者", ""]


def test_note_indentation_and_poem_stanzas_are_kept():
    [(meta, note)] = _parsed("note", "\n# 部署\n\n- 一\n    - 二\n\n```\n    code\n\nend\n```\n")
    assert meta["title"] == "部署"
    assert note == "- 一\n    - 二\n\n```\n    code\n\nend\n```\n"
    [(_, poem)] = _parsed("poem", "如梦令\n作者：李清照\n上阕\n\n  下阕")
    assert poem == "上阕\n\n下阕\n"


@pytest.mark.parametrize("byline", ["唐 王之涣", "[唐] 王之涣", "〔唐〕王之涣", "唐·王之涣", "唐代：王之涣", "王之涣〔唐代〕"])
def test_poems_are_split_by_separator_and_byline_is_recognized(byline):
    result = parse_text("poem", f"登鹳雀楼\n{byline}\n白日依山尽，黄河入海流。\n欲穷千里目，更上一层楼。\n---\n无题\n唐突的一行，不是作者。\n---\n", TODAY)
    meta, body = split_frontmatter(result[0]["content"])
    assert (meta["title"], meta["author"], meta["dynasty"]) == ("登鹳雀楼", "王之涣", "唐")
    assert body == "白日依山尽，黄河入海流。\n欲穷千里目，更上一层楼。\n"
    assert len(result) == 2
    assert result[1]["message"] == "未识别到作者"


def test_titles_with_yaml_syntax_survive():
    [(meta, body)] = _parsed("note", "计划: [一] # 二\n第一段\n第二段")
    assert meta["title"] == "计划: [一] # 二"
    assert body == "第一段\n第二段\n"


def test_preview_reports_duplicates_conflicts_and_invalid_items(isolated_articles_dir):
    service = ArticleService()
    service.sync_article("notes/周计划", "---\ntitle: 周计划\n---\n旧内容")
    service.sync_article("elsewhere/x", "---\ntype: quote\nauthor: 某人\n---\n一句话")
    before = sorted(isolated_articles_dir.rglob("*"))

    notes = _preview(service, "note", "周计划\n新内容\n---\n周计划\n旧内容\n---\n周计划\n第三份\n---\n只有标题")
    assert [(item["status"], item["path"]) for item in notes] == [
        ("conflict", "notes/周计划.md"), ("duplicate", "notes/周计划.md"), ("new", "notes/周计划-3.md"), ("invalid", ""),
    ]
    assert notes[3]["message"] == "缺少正文"
    assert _preview(service, "poem", "只有标题")[0]["type"] == "poem"
    # 出处不同但文字相同的句子也算重复
    assert [item["status"] for item in _preview(service, "quote", "一句话\n另一句\n另一句")] == ["duplicate", "new", "duplicate"]
    assert sorted(isolated_articles_dir.rglob("*")) == before


def test_files_keep_their_original_text_and_protected_flag(isolated_articles_dir):
    original = "---\ntype: poem\ntitle: 静夜思\nauthor: 李白\ntags: [a, b]\n---\n\n床前明月光，\n疑是地上霜。\n"
    archive = _zip({"private/静夜思.md": original, "assets/a.png": b"x", "__MACOSX/a.md": "x", ".obsidian/b.md": "x", "../bad.md": "正文"})
    items = _preview(ArticleService(), files=[("a.zip", archive), ("周记.md", "正文".encode()), ("句子.txt", "甲\n乙".encode("gbk")), ("c.docx", b"x")], protected=["private"])
    assert [(item["title"], item["status"], item["path"], item["protected"]) for item in items] == [
        ("静夜思", "new", "private/静夜思.md", True),
        ("a.png", "invalid", "", False),
        ("bad", "invalid", "", False),
        ("周记", "new", "notes/周记.md", False),
        ("甲", "new", "notes/甲.md", False),
        ("c.docx", "invalid", "", False),
    ]
    assert items[0]["content"] == original


def test_zip_names_without_utf8_flag_are_recovered(isolated_articles_dir):
    # 旧版 Windows 压缩工具按 GBK 写入文件名且不设标记
    raw = _zip({"AAAA.md": "正文"}).replace(b"AAAA.md", "诗词".encode("gbk") + b".md")
    assert _preview(ArticleService(), files=[("a.zip", raw)])[0]["path"] == "诗词.md"


def test_bad_or_oversized_archives_are_rejected(isolated_articles_dir, monkeypatch):
    with pytest.raises(TransferError, match="无法解压"):
        _preview(ArticleService(), files=[("a.zip", b"not a zip")])
    monkeypatch.setattr("app.services.article_transfer.MAX_UPLOAD_BYTES", 10)
    with pytest.raises(TransferError, match="解压后"):
        _preview(ArticleService(), files=[("a.zip", _zip({"a.md": "x" * 20}))])


def test_import_never_overwrites_unless_requested(isolated_articles_dir):
    service = ArticleService()
    service.sync_article("notes/a", "原文")
    result = service.import_articles([
        {"path": "notes/a.md", "content": "新1", "mode": "create"},
        {"path": "notes/a.md", "content": "新2", "mode": "rename"},
        {"path": "../x.md", "content": "x", "mode": "create"},
        {"path": "notes/a.txt", "content": "x", "mode": "create"},
        {"path": "poems/b.md", "content": "诗", "mode": "create"},
    ], [])
    assert (result["created"], result["overwritten"]) == (2, 0)
    assert [item["path"] for item in result["failed"]] == ["notes/a.md", "../x.md", "notes/a.txt"]
    assert (isolated_articles_dir / "notes/a.md").read_text(encoding="utf-8") == "原文"
    assert (isolated_articles_dir / "notes/a-2.md").read_text(encoding="utf-8") == "新2"

    assert service.import_articles([{"path": "notes/a.md", "content": "覆盖", "mode": "overwrite"}], [])["overwritten"] == 1
    assert (isolated_articles_dir / "notes/a.md").read_text(encoding="utf-8") == "覆盖"


def test_saving_a_copy_never_makes_a_protected_article_public(isolated_articles_dir):
    service = ArticleService()
    service.sync_article("notes/a", "原文")
    item = {"path": "notes/a.md", "content": "私密新稿", "mode": "rename"}
    assert service.import_articles([item], ["notes/a.md"])["failed"]
    assert [path.name for path in isolated_articles_dir.rglob("*.md")] == ["a.md"]
    assert service.import_articles([item], ["notes"])["created"] == 1


def test_two_new_versions_of_one_article_can_both_be_kept(isolated_articles_dir):
    service = ArticleService()
    service.sync_article("notes/a", "---\ntitle: a\n---\n原文")
    items = _preview(service, "note", "a\n第二版\n---\na\n第三版")
    assert [(item["status"], item["path"]) for item in items] == [("conflict", "notes/a.md"), ("new", "notes/a-3.md")]
    result = service.import_articles([{**items[0], "mode": "rename"}, {**items[1], "mode": "create"}], [])
    assert (result["created"], result["failed"]) == (2, [])


def test_long_names_are_shortened(isolated_articles_dir):
    service = ArticleService()
    items = _preview(service, "note", f"{'长' * 300}/a:b\n正文")
    assert service.import_articles([{"path": items[0]["path"], "content": items[0]["content"], "mode": "create"}], [])["created"] == 1


@pytest.mark.asyncio
async def test_transfer_requires_login(client, isolated_articles_dir):
    assert (await client.post(PREVIEW, data={"text": "一句话"})).status_code == 401
    assert (await client.post(IMPORT, json={"items": [{"path": "a.md", "content": "x"}]})).status_code == 401
    assert (await client.post(EXPORT, json={"types": ["note"]})).status_code == 401


@pytest.mark.asyncio
async def test_export_and_reimport_round_trip(client, auth_headers, isolated_articles_dir):
    await client.put("/api/v1/settings", json={"protected_article_paths": ["private"]}, headers=auth_headers)
    preview = await client.post(PREVIEW, data={"kind": "quote", "text": "甲。——某人《某书》\n乙。"}, headers=auth_headers)
    assert preview.status_code == 200
    items = [{"path": item["path"], "content": item["content"]} for item in preview.json()["items"]]
    assert (await client.post(IMPORT, json={"items": items}, headers=auth_headers)).json() == {"created": 2, "overwritten": 0, "failed": []}
    for path, content in {"private/日记": "私密", "notes/a/b": "笔记", "notesx/c": "其他"}.items():
        await client.post("/api/v1/articles/sync", json={"path": path, "content": content}, headers=auth_headers)

    listed = {item["path"]: item for item in (await client.get("/api/v1/articles")).json()["articles"]}
    quote = listed["quotes/甲.md"]
    assert (quote["type"], quote["title"], quote["lines"], quote["author"], quote["source"]) == ("quote", "甲。", ["甲。"], "某人", "某书")

    async def names(**selection):
        response = await client.post(EXPORT, json={"types": ["note", "quote"], **selection}, headers=auth_headers)
        assert response.status_code == 200, response.text
        return response.content, set(zipfile.ZipFile(io.BytesIO(response.content)).namelist())

    assert (await names(folder="notes"))[1] == {"notes/a/b.md"}
    assert "private/日记.md" not in (await names())[1]
    data, everything = await names(include_protected=True)
    assert everything == {"private/日记.md", "notes/a/b.md", "notesx/c.md", "quotes/甲.md", "quotes/乙.md"}
    assert (await client.post(EXPORT, json={"types": ["poem"]}, headers=auth_headers)).status_code == 400

    again = await client.post(PREVIEW, files={"files": ("all.zip", data)}, headers=auth_headers)
    assert {item["status"] for item in again.json()["items"]} == {"duplicate"}
    (isolated_articles_dir / "notes/a/b.md").unlink()
    again = await client.post(PREVIEW, files={"files": ("all.zip", data)}, headers=auth_headers)
    assert [item["path"] for item in again.json()["items"] if item["status"] == "new"] == ["notes/a/b.md"]
