"""Folder schemas."""

from pydantic import BaseModel, Field


class FolderRenameRequest(BaseModel):
    new_name: str
    protected: bool | None = None


class FolderSummary(BaseModel):
    name: str
    path: str
    protected: bool
    inherited_protection: bool
    has_content: bool
    article_count: int = 0


class FolderListResponse(BaseModel):
    folders: list[FolderSummary] = Field(default_factory=list)
