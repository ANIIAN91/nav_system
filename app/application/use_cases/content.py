"""Markdown content and folder use cases."""

import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.application.errors import (
    BadRequestError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    StorageError,
    UnauthorizedError,
)
from app.application.ports import UnitOfWork
from app.core import is_path_protected, normalize_article_path
from app.schemas.site_settings import SiteSettingsUpdateRequest
from app.services.article_transfer import TransferError
from app.services.articles import ArticleAuthenticationRequiredError
from app.services.frontmatter import FieldEditError
from app.utils.cache import invalidate_settings_cache

logger = logging.getLogger(__name__)


DUPLICATE_ARTICLE = "该目录已有同名内容，请换一个标题"


async def _save_protected(uow: UnitOfWork, paths: list[str]) -> None:
    await uow.settings.update_settings(SiteSettingsUpdateRequest(protected_article_paths=paths))
    await uow.commit()
    invalidate_settings_cache()


@asynccontextmanager
async def _protect_during_change(uow: UnitOfWork, original: list[str], planned: list[str], final: list[str]):
    # 文件操作期间两处都保留保护。失败时恢复，成功后才移除失效或主动取消的规则。
    interim = list(dict.fromkeys(original + planned))
    if interim != original:
        await _save_protected(uow, interim)
    try:
        yield
    except Exception:
        if interim != original:
            await _save_protected(uow, original)
        raise
    if final != interim:
        await _save_protected(uow, final)


def _inherited(name: str, paths: list[str]) -> bool:
    return is_path_protected(name.rpartition("/")[0], paths)


class ListArticlesUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, include_protected: bool) -> dict:
        site_settings = await self.uow.settings.get_settings()
        articles = await self.uow.articles.list_articles_async(
            protected_paths=site_settings.get("protected_article_paths", []),
            include_protected=include_protected,
        )
        return {"articles": articles}


class GetArticleUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, path: str, allow_protected: bool) -> dict:
        site_settings = await self.uow.settings.get_settings()
        try:
            return await self.uow.articles.get_article_async(
                path,
                protected_paths=site_settings.get("protected_article_paths", []),
                allow_protected=allow_protected,
            )
        except ArticleAuthenticationRequiredError as exc:
            raise UnauthorizedError(str(exc)) from exc
        except ValueError as exc:
            raise ForbiddenError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise NotFoundError(str(exc)) from exc


class CreateArticleUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(
        self, path: str, content: str, title: str | None, frontmatter: dict | None,
        username: str, overwrite: bool = True,
    ) -> dict:
        try:
            result = await self.uow.articles.sync_article_async(path, content, title, frontmatter, overwrite)
        except FileExistsError as exc:
            raise ConflictError(DUPLICATE_ARTICLE) from exc
        except ValueError as exc:
            raise ForbiddenError(str(exc)) from exc

        await self.uow.logs.record_update("add", "article", result["title"] or "", f"路径: {result['path']}", username)
        await self.uow.commit()
        return result


class UpdateArticleUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(
        self, path: str, content: str | None, username: str, body: str | None = None,
        fields: dict[str, str] | None = None, new_path: str | None = None,
    ) -> dict:
        try:
            original = []
            renamed = []
            if new_path is not None:
                path = normalize_article_path(path)
                new_path = normalize_article_path(new_path)
                original = (await self.uow.settings.get_settings(use_cache=False))["protected_article_paths"]
                renamed = [new_path if item == path else item for item in original]
            async with _protect_during_change(self.uow, original, renamed, renamed):
                result = await self.uow.articles.update_article_async(path, content, body, fields, new_path)
        except FileExistsError as exc:
            raise ConflictError(DUPLICATE_ARTICLE) from exc
        except FieldEditError as exc:
            raise BadRequestError(str(exc)) from exc
        except ValueError as exc:
            raise ForbiddenError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise NotFoundError(str(exc)) from exc
        except OSError as exc:
            logger.exception("文章保存失败: %s", path)
            raise StorageError("文章保存失败，请重试") from exc

        await self.uow.logs.record_update("update", "article", result["title"], f"路径: {result['path']}", username)
        await self.uow.commit()
        if new_path is not None and new_path != path:
            # 文件和私密规则已生效，布局单独保存，失败时只回滚布局。
            try:
                await self._move_layout(path, new_path)
            except Exception:
                logger.exception("文章已移动，首页布局更新失败: %s", path)
                await self.uow.rollback()
                invalidate_settings_cache()
                warning = "文章已移动，但首页布局未能更新"
                result["warning"] = "。".join(filter(None, (result.get("warning"), warning)))
        return {"message": "文章已更新", **result}

    async def _move_layout(self, old_path: str, new_path: str) -> None:
        layout = (await self.uow.settings.get_settings(use_cache=False))["home_layout"]
        groups = (*layout["places"].values(), *layout["known"].values(), layout["sizes"], layout["hidden"])
        if not any(old_path in group for group in groups):
            return

        # 忽略目标路径的遗留记录，沿用原文章在各栏数下的位置和顺序。
        def move_cards(cards: dict) -> dict:
            return {
                new_path if path == old_path else path: value
                for path, value in cards.items() if path != new_path
            }

        def move_paths(paths: list[str]) -> list[str]:
            moved = []
            for path in paths:
                if path == old_path:
                    if new_path not in moved:
                        moved.append(new_path)
                elif path != new_path:
                    moved.append(path)
            return moved

        updated = {
            **layout,
            "places": {columns: move_cards(cards) for columns, cards in layout["places"].items()},
            "known": {columns: move_paths(paths) for columns, paths in layout["known"].items()},
            "sizes": move_cards(layout["sizes"]),
            "hidden": move_paths(layout["hidden"]),
        }
        await self.uow.settings.update_settings(SiteSettingsUpdateRequest(home_layout=updated))
        await self.uow.commit()
        invalidate_settings_cache()


class DeleteArticleUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, path: str, username: str) -> dict:
        try:
            result = await self.uow.articles.delete_article_async(path)
        except ValueError as exc:
            raise ForbiddenError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise NotFoundError(str(exc)) from exc

        await self.uow.logs.record_update("delete", "article", result["title"], f"路径: {result['path']}", username)
        await self.uow.commit()
        return {"message": "文章已删除", "path": result["path"], "title": result["title"]}


class PreviewArticleImportUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, kind: str, text: str, files: list[tuple[str, bytes]]) -> dict:
        site_settings = await self.uow.settings.get_settings()
        try:
            zone = ZoneInfo(site_settings["timezone"])
        except (ZoneInfoNotFoundError, ValueError):
            logger.warning("站点时区无效，导入日期按 UTC 计算: %s", site_settings["timezone"])
            zone = timezone.utc
        today = datetime.now(zone).date()
        try:
            items = await self.uow.articles.preview_import_async(kind, text, files, today, site_settings["protected_article_paths"])
        except TransferError as exc:
            raise BadRequestError(str(exc)) from exc
        return {"items": items}


class ImportArticlesUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, items: list[dict], username: str) -> dict:
        site_settings = await self.uow.settings.get_settings()
        result = await self.uow.articles.import_articles_async(items, site_settings["protected_article_paths"])
        if result["created"] or result["overwritten"]:
            details = f"新增 {result['created']} 篇，覆盖 {result['overwritten']} 篇"
            await self.uow.logs.record_update("add", "article", "批量导入", details, username)
            await self.uow.commit()
        return result


class ExportArticlesUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, types: list[str], folder: str | None, include_protected: bool) -> bytes:
        site_settings = await self.uow.settings.get_settings()
        try:
            return await self.uow.articles.export_articles_async(types, folder, include_protected, site_settings["protected_article_paths"])
        except TransferError as exc:
            raise BadRequestError(str(exc)) from exc


class ListFoldersUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self) -> dict:
        paths = (await self.uow.settings.get_settings())["protected_article_paths"]
        folders = await self.uow.folders.list_folders_async()
        for folder in folders:
            folder["protected"] = is_path_protected(folder["path"], paths)
            folder["inherited_protection"] = _inherited(folder["path"], paths)
        return {"folders": folders}


class CreateFolderUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, name: str, username: str, protected: bool = False) -> dict:
        try:
            paths = (await self.uow.settings.get_settings(use_cache=False))["protected_article_paths"]
            planned = [*paths, normalize_article_path(name)] if protected else paths
            async with _protect_during_change(self.uow, paths, planned, planned):
                folder = await self.uow.folders.create_folder_async(name)
        except (ValueError, FileExistsError) as exc:
            raise BadRequestError(str(exc)) from exc

        await self.uow.logs.record_update("add", "folder", folder["name"], "", username)
        await self.uow.commit()
        return {"message": "目录创建成功", "name": folder["name"]}


class RenameFolderUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def _rename(self, name: str, new_name: str, protected: bool | None) -> dict:
        paths = (await self.uow.settings.get_settings(use_cache=False))["protected_article_paths"]
        name = normalize_article_path(name)
        new_name = normalize_article_path(new_name)
        planned = self._rename_protected(paths, name, new_name)
        if protected is False and (_inherited(name, paths) or _inherited(new_name, planned)):
            raise BadRequestError("上级目录是私密的，请先调整上级目录")
        if protected and new_name not in planned:
            planned = [*planned, new_name]
        final = [path for path in planned if path != new_name] if protected is False else planned
        async with _protect_during_change(self.uow, paths, planned, final):
            return await self.uow.folders.rename_folder_async(name, new_name)

    @staticmethod
    def _rename_protected(protected: list[str], folder: str, new_folder: str) -> list[str]:
        """Protected paths after the rename: a private folder stays private wherever it moves."""
        if not folder or not new_folder:
            return protected
        renamed = [new_folder + path[len(folder):] if is_path_protected(path, [folder]) else path for path in protected]
        if is_path_protected(folder, protected) and not is_path_protected(new_folder, renamed):
            renamed.append(new_folder)
        return renamed

    async def execute(self, name: str, new_name: str, username: str, protected: bool | None = None) -> dict:
        try:
            result = await self._rename(name, new_name, protected)
        except ValueError as exc:
            raise BadRequestError(str(exc)) from exc
        except FileExistsError as exc:
            raise BadRequestError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise NotFoundError(str(exc)) from exc

        details = f"重命名为: {result['new_name']}" if result["old_name"] != result["new_name"] else "调整访问权限"
        await self.uow.logs.record_update("update", "folder", result["old_name"], details, username)
        await self.uow.commit()
        return {"message": "目录已更新", **result}


class DeleteFolderUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, name: str, username: str) -> dict:
        try:
            result = await self.uow.folders.delete_folder_async(name)
        except ValueError as exc:
            raise ForbiddenError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise NotFoundError(str(exc)) from exc

        await self.uow.logs.record_update("delete", "folder", result["name"], f"包含 {result['article_count']} 篇文章", username)
        await self.uow.commit()
        return {"message": "目录已删除"}
