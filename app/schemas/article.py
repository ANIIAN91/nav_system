"""Article schemas."""

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

ArticleType = Literal["note", "poem", "quote"]


class ArticleSyncRequest(BaseModel):
    path: str
    content: str
    title: Optional[str] = None
    tags: list[str] = Field(default_factory=list)
    frontmatter: Optional[dict[str, Any]] = None


class ArticleUpdateRequest(BaseModel):
    content: str


class ArticleSummary(BaseModel):
    path: str
    title: str
    category: Optional[str] = None
    protected: bool = False
    created_time: float
    type: ArticleType = "note"
    excerpt: str = ""
    author: str = ""
    dynasty: str = ""
    source: str = ""
    # 诗词和句子按行返回正文，笔记为空
    lines: list[str] = Field(default_factory=list)


class ArticleListResponse(BaseModel):
    articles: list[ArticleSummary] = Field(default_factory=list)


class ArticleDetailResponse(BaseModel):
    path: str
    content: str
    html: str


class ArticleMutationResponse(BaseModel):
    message: str
    path: str
    title: Optional[str] = None
    warning: Optional[str] = None


class ArticleImportCandidate(BaseModel):
    type: ArticleType
    title: str
    author: str = ""
    dynasty: str = ""
    source: str = ""
    path: str
    content: str
    status: Literal["new", "duplicate", "conflict", "invalid"]
    message: str = ""
    protected: bool = False


class ArticleImportPreviewResponse(BaseModel):
    items: list[ArticleImportCandidate]


class ArticleImportItem(BaseModel):
    path: str
    content: str = Field(min_length=1)
    # create 遇到同名时报错，rename 另存一份，overwrite 覆盖原文
    mode: Literal["create", "rename", "overwrite"] = "create"


class ArticleImportRequest(BaseModel):
    items: list[ArticleImportItem] = Field(min_length=1, max_length=2000)


class ArticleImportFailure(BaseModel):
    path: str
    message: str


class ArticleImportResponse(BaseModel):
    created: int
    overwritten: int
    failed: list[ArticleImportFailure] = Field(default_factory=list)


class ArticleExportRequest(BaseModel):
    types: list[ArticleType] = Field(min_length=1)
    # 为空时导出全部目录
    folder: Optional[str] = None
    include_protected: bool = False
