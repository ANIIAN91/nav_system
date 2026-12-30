"""Settings use cases."""

from app.application.ports import UnitOfWork
from app.schemas.site_settings import HomeLayout, SiteSettingsUpdateRequest


class GetSettingsUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self) -> dict:
        site_settings = await self.uow.settings.get_settings()
        public = await self.uow.settings.get_public_settings()
        articles = await self.uow.articles.list_articles_async(site_settings["protected_article_paths"], include_protected=False)
        layout = HomeLayout.model_validate(public["home_layout"])
        # 布局以文章路径标识卡片，只返回访客本来就能看到的文章，已删除或改名的私密文章也不会留下路径
        return {**public, "home_layout": layout.restricted_to({article["path"] for article in articles}).model_dump()}


class GetAdminSettingsUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self) -> dict:
        return await self.uow.settings.get_settings()


class UpdateSettingsUseCase:
    def __init__(self, uow: UnitOfWork):
        self.uow = uow

    async def execute(self, payload: SiteSettingsUpdateRequest) -> dict:
        settings_dict = await self.uow.settings.update_settings(payload)
        await self.uow.commit()
        return {"message": "设置已保存", "settings": settings_dict}
