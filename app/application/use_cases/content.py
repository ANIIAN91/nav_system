"""Markdown content and folder use cases."""

import logging
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.application.errors import BadRequestError, ForbiddenError, NotFoundError, UnauthorizedError
from app.application.ports import UnitOfWork
from app.core import is_path_protected, normalize_article_path
from app.schemas.site_settings import SiteSettingsUpdateRequest
from app.services.article_transfer import TransferError
from app.services.articles import ArticleAuthenticationRequiredError
from app.utils.cache import invalidate_settings_cache

logger = logging.getLogger(__name__)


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

    async def execute(self, path: str, content: str, title: str | None, frontmatter: dict | None, username: str) -> dict:
        try:
            result = await self.uow.articles.sync_article_async(path=path, content=content, title=title, frontmatter=frontmatter)
        except ValueError as exc:
            raise ForbiddenError(str(exc)) from exc

        await self.uow.logs.record_update("add", "article", result["title"] or "", f"路径: {result['path']}", username)
        await self.uow.commit()
        return result


class UpdateArticleUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, path: str, content: str, username: str) -> dict:
        try:
            result = await self.uow.articles.update_article_async(path, content)
        except ValueError as exc:
            raise ForbiddenError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise NotFoundError(str(exc)) from exc

        await self.uow.logs.record_update("update", "article", result["title"], f"路径: {result['path']}", username)
        await self.uow.commit()
        return {"message": "文章已更新", **result}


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
        return {"folders": await self.uow.folders.list_folders_async()}


class CreateFolderUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, name: str, username: str) -> dict:
        try:
            folder = await self.uow.folders.create_folder_async(name)
        except (ValueError, FileExistsError) as exc:
            raise BadRequestError(str(exc)) from exc

        await self.uow.logs.record_update("add", "folder", folder["name"], "", username)
        await self.uow.commit()
        return {"message": "目录创建成功", "name": folder["name"]}


class RenameFolderUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def _rename(self, name: str, new_name: str) -> dict:
        protected = (await self.uow.settings.get_settings(use_cache=False))["protected_article_paths"]
        renamed = self._rename_protected(protected, normalize_article_path(name), normalize_article_path(new_name))
        if renamed != protected:
            # 先保护新位置再移动文件，私密内容不会短暂公开
            await self._save_protected([*protected, *renamed])
        try:
            result = await self.uow.folders.rename_folder_async(name, new_name)
        except Exception:
            if renamed != protected:
                await self._save_protected(protected)
            raise
        if renamed != protected:
            await self._save_protected(renamed)
        return result

    async def _save_protected(self, paths: list[str]) -> None:
        await self.uow.settings.update_settings(SiteSettingsUpdateRequest(protected_article_paths=paths))
        await self.uow.commit()
        invalidate_settings_cache()

    @staticmethod
    def _rename_protected(protected: list[str], folder: str, new_folder: str) -> list[str]:
        """Protected paths after the rename: a private folder stays private wherever it moves."""
        if not folder or not new_folder:
            return protected
        renamed = [new_folder + path[len(folder):] if is_path_protected(path, [folder]) else path for path in protected]
        if is_path_protected(folder, protected) and not is_path_protected(new_folder, renamed):
            renamed.append(new_folder)
        return renamed

    async def execute(self, name: str, new_name: str, username: str) -> dict:
        try:
            result = await self._rename(name, new_name)
        except ValueError as exc:
            raise BadRequestError(str(exc)) from exc
        except FileExistsError as exc:
            raise BadRequestError(str(exc)) from exc
        except FileNotFoundError as exc:
            raise NotFoundError(str(exc)) from exc

        await self.uow.logs.record_update("update", "folder", result["old_name"], f"重命名为: {result['new_name']}", username)
        await self.uow.commit()
        return {"message": "目录重命名成功", "old_name": result["old_name"], "new_name": result["new_name"]}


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
