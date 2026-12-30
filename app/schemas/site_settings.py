"""Site settings schemas."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import GITHUB_URL, VERSION

ALLOWED_LINK_SIZES = {"small", "medium", "large"}


HomePanelId = Literal["featured", "notes", "poem_1", "poem_2"]


class HomeTabs(BaseModel):
    """首页顶部栏目的开关。"""

    model_config = ConfigDict(extra="forbid")

    all: bool = True
    note: bool = True
    poem: bool = True

    @model_validator(mode="after")
    def require_one_tab(self) -> "HomeTabs":
        if not (self.all or self.note or self.poem):
            raise ValueError("至少保留一个栏目")
        return self


class HomePanel(BaseModel):
    """首页展示框：显示状态和宽度（12 栏网格中的栏数）。"""

    model_config = ConfigDict(extra="forbid")

    id: HomePanelId
    visible: bool = True
    width: Literal[4, 6, 8, 12]


def _default_panels() -> list[HomePanel]:
    return [
        HomePanel(id="featured", width=12),
        HomePanel(id="notes", width=8),
        HomePanel(id="poem_1", width=4),
        HomePanel(id="poem_2", width=4),
    ]


class HomeLayout(BaseModel):
    """首页布局，panels 的顺序即显示顺序。"""

    model_config = ConfigDict(extra="forbid")

    tabs: HomeTabs = Field(default_factory=HomeTabs)
    panels: list[HomePanel] = Field(default_factory=_default_panels)

    @field_validator("panels")
    @classmethod
    def require_every_panel_once(cls, value: list[HomePanel]) -> list[HomePanel]:
        if sorted(panel.id for panel in value) != sorted(HomePanelId.__args__):
            raise ValueError("每个展示框必须出现且只出现一次")
        return value


class PublicSiteSettingsBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    icp: str = ""
    copyright: str = ""
    article_page_title: str = "笔记"
    site_title: str = "个人主页导航"
    link_size: str = "medium"
    github_url: str = GITHUB_URL
    timezone: str = "Asia/Shanghai"
    # 私有模式：未登录访客看不到任何导航链接
    private_mode: bool = True
    home_layout: HomeLayout = Field(default_factory=HomeLayout)

    @field_validator("link_size")
    @classmethod
    def validate_link_size(cls, value: str) -> str:
        if value not in ALLOWED_LINK_SIZES:
            raise ValueError("link_size 必须是 small、medium 或 large")
        return value


class SiteSettingsBase(PublicSiteSettingsBase):
    protected_article_paths: list[str] = Field(default_factory=list)


class SiteSettingsUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    icp: str | None = None
    copyright: str | None = None
    article_page_title: str | None = None
    site_title: str | None = None
    link_size: str | None = None
    protected_article_paths: list[str] | None = None
    github_url: str | None = None
    timezone: str | None = None
    private_mode: bool | None = None
    home_layout: HomeLayout | None = None

    @field_validator("link_size")
    @classmethod
    def validate_optional_link_size(cls, value: str | None) -> str | None:
        if value is None:
            return value
        if value not in ALLOWED_LINK_SIZES:
            raise ValueError("link_size 必须是 small、medium 或 large")
        return value


class PublicSiteSettingsResponse(PublicSiteSettingsBase):
    version: str = VERSION


class SiteSettingsResponse(SiteSettingsBase):
    version: str = VERSION


class SiteSettingsUpdateResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str
    settings: SiteSettingsResponse
