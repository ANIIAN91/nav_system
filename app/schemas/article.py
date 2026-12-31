"""Article schemas."""

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, model_validator

ArticleType = Literal["note", "poem", "quote"]


class ArticleSyncRequest(BaseModel):
    path: str
    content: str
    title: Optional[str] = None
    overwrite: bool = True
    tags: list[str] = Field(default_factory=list)
    frontmatter: Optional[dict[str, Any]] = None


ArticleField = Literal["title", "author", "dynasty", "source"]


class ArticleUpdateRequest(BaseModel):
    content: str | None = None
    body: str | None = None
    fields: dict[ArticleField, str] | None = None
    new_path: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def validate_changes(self) -> "ArticleUpdateRequest":
        if self.content is not None and (self.body is not None or self.fields is not None):
            raise ValueError("全文和分项修改不能同时提交")
        if self.content is None and self.body is None and not self.fields and self.new_path is None:
            raise ValueError("请提供要修改的内容或新路径")
        return self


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
    body: str
    editable_fields: bool
    type: ArticleType
    fields: dict[ArticleField, str]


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
