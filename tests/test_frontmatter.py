import pytest

from app.services.frontmatter import FieldEditError, article_editor_data, edit_article_content, split_frontmatter


@pytest.mark.parametrize("text", ["2026-12-30", "0123", "true", "甲: 乙 # '丙' \"丁\"", "第一行\n第二行", "《中文》"])
def test_field_roundtrip(text):
    result = edit_article_content("原文", fields={"title": text})
    assert split_frontmatter(result) == ({"title": text}, "原文")


def test_patch_changes_only_selected_lines():
    source = (
        "\ufeff---\r\n# 备注\r\ntype: poem\r\ntitle: |- # 标题\r\n  旧\r\n  标题\r\n"
        "author: '李白' # 作者\r\nextra:\r\n  title: 其他\r\ndynasty: 唐\r\n# 日期\r\n"
        "date: 2024-03-01\r\n---\r\n\r\n\r\n正文\r\n第二行\r\n"
    )
    result = edit_article_content(source, "正文\n第二行\n", {"title": "新", "author": "李白", "dynasty": "", "source": "诗集"})
    assert result == (
        source.replace("|- # 标题\r\n  旧\r\n  标题", '"新" # 标题')
        .replace("dynasty: 唐\r\n", "")
        .replace("2024-03-01", '2024-03-01\r\nsource: "诗集"')
    )
    assert edit_article_content(result, body="新正文") == result.split("正文")[0] + "新正文"


@pytest.mark.parametrize("header", ["title: [", "- list", "无效: :"])
def test_malformed_fields_require_full_text(header):
    source = f"---\n{header}\n---\n\n原文"
    assert article_editor_data(source)["body"] == source
    assert not article_editor_data(source)["editable_fields"]
    with pytest.raises(FieldEditError):
        edit_article_content(source, fields={"title": "新"})
    assert edit_article_content(source, body="替换全文") == "替换全文"


def test_empty_fields_and_inline_mapping():
    assert edit_article_content("正文", fields={"title": ""}) == "正文"
    edited = edit_article_content("---\n{title: a, type: note}\n---", "正文", {"title": "", "author": "甲"})
    assert split_frontmatter(edited) == ({"type": "note", "author": "甲"}, "正文")


def test_removing_multiline_field_preserves_comments():
    source = "---\ntitle: | # 备注\n  第一行\n  第二行\n# 作者\nauthor: 甲\n---\n\n正文"
    edited = edit_article_content(source, fields={"title": ""})
    assert edited == "---\n # 备注\n# 作者\nauthor: 甲\n---\n\n正文"
    assert split_frontmatter(edited) == ({"author": "甲"}, "正文")


def test_replace_final_field_in_flow_mapping():
    source = "---\n{type: poem, title: 原文}\n---\n正文"
    edited = edit_article_content(source, fields={"title": "", "author": "新名"})
    assert split_frontmatter(edited) == ({"type": "poem", "author": "新名"}, "正文")
