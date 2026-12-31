"""Articles routes."""

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile

from app.api.dependencies.auth import get_current_user, require_auth
from app.api.http import raise_http_error
from app.application.errors import ApplicationError
from app.application.unit_of_work import SqlAlchemyUnitOfWork
from app.application.use_cases.content import (
    CreateArticleUseCase,
    DeleteArticleUseCase,
    ExportArticlesUseCase,
    GetArticleUseCase,
    ImportArticlesUseCase,
    ListArticlesUseCase,
    PreviewArticleImportUseCase,
    UpdateArticleUseCase,
)
from app.database import get_db
from app.schemas.article import (
    ArticleDetailResponse,
    ArticleExportRequest,
    ArticleImportPreviewResponse,
    ArticleImportRequest,
    ArticleImportResponse,
    ArticleListResponse,
    ArticleMutationResponse,
    ArticleSyncRequest,
    ArticleUpdateRequest,
)
from app.services.article_transfer import MAX_UPLOAD_BYTES
from app.services.frontmatter import ARTICLE_TYPES

FORM_OVERHEAD_BYTES = 5 * 1024 * 1024

router = APIRouter(prefix="/api/v1/articles", tags=["articles"])


@router.get("")
async def list_articles(
    current_user: str | None = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ArticleListResponse:
    """Get article list filtered by login status."""
    return await ListArticlesUseCase(SqlAlchemyUnitOfWork(db)).execute(include_protected=current_user is not None)


@router.get("/{path:path}")
async def get_article(
    path: str,
    current_user: str | None = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ArticleDetailResponse:
    """Get article content."""
    try:
        return await GetArticleUseCase(SqlAlchemyUnitOfWork(db)).execute(path, allow_protected=current_user is not None)
    except ApplicationError as exc:
        raise_http_error(exc)


@router.post("/sync")
async def sync_article(
    request: ArticleSyncRequest,
    username: str = Depends(require_auth),
    db: AsyncSession = Depends(get_db),
) -> ArticleMutationResponse:
    """Sync article content from external clients."""
    try:
        return await CreateArticleUseCase(SqlAlchemyUnitOfWork(db)).execute(
            path=request.path,
            content=request.content,
            title=request.title,
            frontmatter=request.frontmatter,
            overwrite=request.overwrite,
            username=username,
        )
    except ApplicationError as exc:
        raise_http_error(exc)


@router.post("/import/preview")
async def preview_import(
    request: Request,
    username: str = Depends(require_auth),
    db: AsyncSession = Depends(get_db),
) -> ArticleImportPreviewResponse:
    """Parse pasted text and uploaded files (form fields: kind, text, files) without saving them."""
    # 不用 Form/File 参数：它们会在验证登录之前读完整个请求体
    if int(request.headers.get("content-length") or 0) > MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES:
        raise HTTPException(status_code=413, detail="文件总大小不能超过 50 MB")
    form = await request.form()
    kind = form.get("kind", "quote")
    text = form.get("text", "")
    if kind not in ARTICLE_TYPES or not isinstance(text, str):
        raise HTTPException(status_code=422, detail="导入参数无效")
    uploads = []
    remaining = MAX_UPLOAD_BYTES
    for file in form.getlist("files"):
        if not isinstance(file, UploadFile):
            raise HTTPException(status_code=422, detail="导入参数无效")
        data = await file.read(remaining + 1)
        remaining -= len(data)
        if remaining < 0:
            raise HTTPException(status_code=413, detail="文件总大小不能超过 50 MB")
        uploads.append((file.filename or "", data))
    try:
        return await PreviewArticleImportUseCase(SqlAlchemyUnitOfWork(db)).execute(kind, text, uploads)
    except ApplicationError as exc:
        raise_http_error(exc)


@router.post("/import")
async def import_articles(
    request: ArticleImportRequest,
    username: str = Depends(require_auth),
    db: AsyncSession = Depends(get_db),
) -> ArticleImportResponse:
    """Save the items confirmed in the import preview."""
    return await ImportArticlesUseCase(SqlAlchemyUnitOfWork(db)).execute([item.model_dump() for item in request.items], username)


@router.post("/export")
async def export_articles(
    request: ArticleExportRequest,
    username: str = Depends(require_auth),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Download selected articles as a zip of Markdown files."""
    try:
        data = await ExportArticlesUseCase(SqlAlchemyUnitOfWork(db)).execute(request.types, request.folder, request.include_protected)
    except ApplicationError as exc:
        raise_http_error(exc)
    return Response(data, media_type="application/zip", headers={"Content-Disposition": 'attachment; filename="articles.zip"'})


@router.put("/{path:path}")
async def update_article(
    path: str,
    request: ArticleUpdateRequest,
    username: str = Depends(require_auth),
    db: AsyncSession = Depends(get_db),
) -> ArticleMutationResponse:
    """Edit article content."""
    try:
        return await UpdateArticleUseCase(SqlAlchemyUnitOfWork(db)).execute(
            path, request.content, username, request.body, request.fields, request.new_path
        )
    except ApplicationError as exc:
        raise_http_error(exc)


@router.delete("/{path:path}")
async def delete_article(
    path: str,
    username: str = Depends(require_auth),
    db: AsyncSession = Depends(get_db),
) -> ArticleMutationResponse:
    """Delete article."""
    try:
        return await DeleteArticleUseCase(SqlAlchemyUnitOfWork(db)).execute(path, username)
    except ApplicationError as exc:
        raise_http_error(exc)
