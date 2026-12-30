"""Site settings schemas."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import GITHUB_URL, VERSION

ALLOWED_LINK_SIZES = {"small", "medium", "large"}


class HomeTabs(BaseModel):
    """首页顶部栏目的开关。"""

    model_config = ConfigDict(extra="forbid")

    all: bool = True
    note: bool = True
    poem: bool = True
    quote: bool = True

    @model_validator(mode="after")
    def require_one_tab(self) -> "HomeTabs":
        if not (self.all or self.note or self.poem or self.quote):
            raise ValueError("至少保留一个栏目")
        return self


class CardPlace(BaseModel):
    """卡片位置：c 为 12 栏中的起始栏，y 为纵向次序坐标。"""

    model_config = ConfigDict(extra="forbid")

    c: int = Field(ge=0, le=11)
    y: float = Field(ge=-1, le=10_000_000)


class CardSize(BaseModel):
    """卡片大小：w 为栏数，h 为像素高度，0 表示随内容。"""

    model_config = ConfigDict(extra="forbid")

    w: int = Field(ge=1, le=12)
    h: int = Field(ge=0, le=4000)


class HomeLayout(BaseModel):
    """首页布局，卡片以文章路径标识。"""

    model_config = ConfigDict(extra="forbid")

    tabs: HomeTabs = Field(default_factory=HomeTabs)
    # 按卡片默认栏数分别保存：宽屏 4、中等宽度 6、手机 12
    places: dict[Literal["4", "6", "12"], dict[str, CardPlace]] = Field(default_factory=dict)
    # 上次摆放时已有的文章，不在其中的视为新内容，排在最前
    known: dict[Literal["4", "6", "12"], list[str]] = Field(default_factory=dict)
    sizes: dict[str, CardSize] = Field(default_factory=dict)
    hidden: list[str] = Field(default_factory=list)
    # 弹窗打开时背景的模糊半径（像素），0 为不虚化
    modal_blur: int = Field(default=20, ge=0, le=40)

    def restricted_to(self, paths: set[str]) -> "HomeLayout":
        """Return a copy that only mentions the given article paths."""
        return HomeLayout(
            tabs=self.tabs,
            places={key: {path: place for path, place in cards.items() if path in paths} for key, cards in self.places.items()},
            known={key: [path for path in known if path in paths] for key, known in self.known.items()},
            sizes={path: size for path, size in self.sizes.items() if path in paths},
            hidden=[path for path in self.hidden if path in paths],
            modal_blur=self.modal_blur,
        )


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
