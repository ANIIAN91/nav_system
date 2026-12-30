"""add home layout to site settings

Revision ID: 20261229_00
Revises: 20261103_00
Create Date: 2026-12-29 00:00:00
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = "20261229_00"
down_revision = "20261103_00"
branch_labels = None
depends_on = None


def _site_settings_columns() -> set[str]:
    inspector = sa.inspect(op.get_bind())
    if "site_settings" not in inspector.get_table_names():
        return set()
    return {column["name"] for column in inspector.get_columns("site_settings")}


def upgrade() -> None:
    columns = _site_settings_columns()
    if not columns or "home_layout_json" in columns:
        return

    with op.batch_alter_table("site_settings") as batch_op:
        batch_op.add_column(sa.Column("home_layout_json", sa.Text(), nullable=False, server_default=""))

    # 该标题现在用于笔记栏目，只替换未改过的旧默认值
    op.execute("UPDATE site_settings SET article_page_title = '笔记' WHERE article_page_title = '文章'")


def downgrade() -> None:
    if "home_layout_json" not in _site_settings_columns():
        return

    with op.batch_alter_table("site_settings") as batch_op:
        batch_op.drop_column("home_layout_json")
