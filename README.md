# Nav System

![Python](https://img.shields.io/badge/Python-3.11-blue)
![FastAPI](https://img.shields.io/badge/FastAPI-0.104-009688)
![SQLite](https://img.shields.io/badge/SQLite-Alembic-07405E)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED)
![License](https://img.shields.io/badge/License-MIT-green)

Nav System 是一个基于 `FastAPI + Jinja2 + Vanilla JS + SQLite` 的个人导航与 Markdown 文章系统。它适合部署为个人主页、知识库入口、书签导航站，支持分类链接、文章管理、目录保护、访问日志、Docker 部署和 Obsidian/脚本同步。

- Demo: <https://navsystem-navsystem.up.railway.app/>
- 预览账号: `admin / admin123`
- Docker 镜像: `aniian/nav-system:latest`

## 目录

- [特性](#特性)
- [快速开始](#快速开始)
- [配置](#配置)
- [本地开发](#本地开发)
- [Docker 部署](#docker-部署)
- [数据与迁移](#数据与迁移)
- [同步客户端](#同步客户端)
- [API 约定](#api-约定)
- [项目结构](#项目结构)
- [测试与 CI](#测试与-ci)
- [安全与隐私](#安全与隐私)
- [维护建议](#维护建议)
- [License](#license)

## 特性

- 分类导航、链接管理、导入导出（原生 JSON、SunPanel、浏览器书签 HTML；同一分类中重复的网址自动跳过）
- 私有模式（默认开启）：未登录访客看不到任何导航链接；新建分类默认“需要登录才可见”，只有公开分类显示“公开”标记
- 快速添加：分类末尾的“添加链接”只需粘贴网址，标题和图标由服务端自动获取
- 书签小工具：“管理 → 链接 → … → 书签小工具”中的按钮拖到书签栏，浏览任意网页时一键收藏当前页
- 编辑模式：侧栏底部“编辑”后显示编辑/删除按钮并可拖拽排序，删除后可在提示中撤销；平时点击卡片只会打开链接
- 左侧导航栏放搜索和链接分类，中间以瀑布流展示笔记、诗词和句子；搜索同时匹配链接、笔记、诗句和出处，回车打开首个结果，无匹配时用 Bing 搜索；`/` 或 Ctrl/⌘K 聚焦
- 首页布局可调：编辑模式下拖动卡片换位置，拖右边、下边或右下角调整大小，也可单独隐藏卡片、开关“全部 / 笔记 / 诗词 / 句子”栏目；访客看到同样的布局
- 随手发：登录后点“+”或按 `N`，选择句子、诗词或笔记直接发布，可撤销；`/?compose=1` 打开后直接进入输入框，可添加到手机主屏幕
- 笔记、诗词、句子可批量导入（粘贴文字或选择 `.md`、`.txt`、`.zip`，预览后写入）和导出（按类型、目录打包原始 Markdown）
- 玻璃材质界面与深浅两套山水背景；模糊效果在绘制背景时一次算好，滚动时不重画（Safari 使用实时模糊）；弹窗打开时背景虚化，程度可在站点设置中调整
- 分类在侧栏中展开和收起；手机端侧栏收为抽屉
- 界面截图见 `assets/screenshots/`
- Markdown 文章浏览、编辑、目录管理和同步
- 目录级文章保护，受保护目录只对登录用户开放
- 管理后台设置、访问日志、更新日志
- HttpOnly Cookie 会话（可“保持登录”）、服务端登出撤销、登录限流；插件和脚本使用 Bearer Token
- 自动 favicon 获取和本地图标缓存；图标文件名为基于 `SECRET_KEY` 的哈希，不暴露收藏的域名
- Obsidian 插件同步与 Python 批量同步脚本
- Docker 入口自动执行 Alembic 数据库迁移

## 快速开始

### 使用 Docker Compose

```bash
cp .env.example .env
mkdir -p articles data static/icons
docker compose up -d --build
```

启动后访问：

```text
http://localhost:8001
```

### 使用已发布镜像

```bash
cp .env.example .env
mkdir -p articles data static/icons

docker run -d \
  --name nav-system \
  -p 8001:8000 \
  --env-file .env \
  -v $(pwd)/articles:/app/articles \
  -v $(pwd)/data:/app/data \
  -v $(pwd)/static/icons:/app/static/icons \
  --restart unless-stopped \
  aniian/nav-system:latest
```

## 配置

最少需要在 `.env` 中配置：

```env
SECRET_KEY=generate-a-random-32-char-string-here
ADMIN_USERNAME=admin
ADMIN_PASSWORD=change_this_password
```

也可以使用 `ADMIN_PASSWORD_HASH` 代替明文 `ADMIN_PASSWORD`。

常用环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | `sqlite+aiosqlite:///./data/nav_system.db` | 数据库连接字符串 |
| `SECRET_KEY` | 无 | JWT 签名密钥，生产环境必须使用随机强密钥 |
| `ADMIN_USERNAME` | 无 | 管理员用户名 |
| `ADMIN_PASSWORD` | 无 | 管理员明文密码 |
| `ADMIN_PASSWORD_HASH` | 无 | 管理员密码哈希，优先用于生产部署 |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `43200` | 登录 token 有效期，默认 30 天 |
| `MAX_LOGIN_ATTEMPTS` | `5` | 登录窗口内最大失败次数 |
| `LOGIN_WINDOW_SECONDS` | `300` | 登录限流统计窗口 |
| `LOCKOUT_SECONDS` | `900` | 登录锁定时间 |
| `ENABLE_LOG_CLEANUP` | `true` | 是否启用应用内日志清理任务 |
| `LOG_CLEANUP_INTERVAL_SECONDS` | `21600` | 日志清理间隔，默认 6 小时 |
| `MAX_VISIT_RECORDS` | `1000` | 访问日志保留数量 |
| `MAX_UPDATE_RECORDS` | `500` | 更新日志保留数量 |
| `SKIP_MIGRATIONS` | `false` | Docker 入口是否跳过 Alembic 迁移 |
| `FAVICON_PUBLIC_FALLBACK` | `false` | 网站本身取不到图标时，是否使用 DuckDuckGo/Google 图标服务兜底（会把域名发给第三方） |

## 本地开发

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

cp .env.example .env
python -m alembic upgrade head
uvicorn app.main:app --reload
```

默认开发地址：

```text
http://localhost:8000
```

运行测试：

```bash
pytest
```

## Docker 部署

容器内监听端口是 `8000`。推荐挂载三个目录：

| 宿主机目录 | 容器目录 | 用途 |
| --- | --- | --- |
| `./articles` | `/app/articles` | Markdown 文章 |
| `./data` | `/app/data` | SQLite 数据库和备份 |
| `./static/icons` | `/app/static/icons` | favicon 缓存 |

常用管理命令：

```bash
docker logs -f nav-system
docker stop nav-system
docker start nav-system
docker rm -f nav-system
```

升级镜像：

```bash
docker pull aniian/nav-system:latest
docker rm -f nav-system
docker run -d \
  --name nav-system \
  -p 8001:8000 \
  --env-file .env \
  -v $(pwd)/articles:/app/articles \
  -v $(pwd)/data:/app/data \
  -v $(pwd)/static/icons:/app/static/icons \
  --restart unless-stopped \
  aniian/nav-system:latest
```

挂载目录不变时，升级不会迁移或覆盖文章、数据库和图标缓存。新容器启动时会自动执行最新数据库迁移。

从按域名保存图标的旧版本升级后，建议执行一次图标迁移，把 `github_com.png` 这类旧文件改为哈希文件名并更新数据库（先用 `--dry-run` 预览）：

```bash
docker exec nav-system python -m scripts.migrate_icon_names --dry-run
docker exec nav-system python -m scripts.migrate_icon_names
```

脚本只处理被链接引用、且文件名与该链接域名对应的旧图标；手动指定的图标文件不受影响。哈希依赖 `SECRET_KEY`，请保持其固定不变。

## 数据与迁移

数据库 schema 由 Alembic 管理。Docker 入口默认执行：

```bash
alembic upgrade head
```

这意味着：

- 空库首次启动会自动创建表结构
- 旧版本升级会自动执行迁移
- 应用启动阶段不再使用 `create_all()` 隐式建表
- 只有外部流程已经保证迁移时，才应该设置 `SKIP_MIGRATIONS=true`

当前设置模型使用单行 typed 表 `site_settings`，主要字段包括：

- `site_title`
- `article_page_title`
- `icp`
- `copyright`
- `link_size`
- `timezone`
- `github_url`
- `protected_article_paths_json`
- `home_layout_json`（`20261229_00` 迁移新增，保存首页栏目开关、展示框顺序和宽度）
- `private_mode`（`20261103_00` 迁移新增，默认开启；可在“管理 → 设置 → 访问权限”关闭）

旧的 key-value `settings` 表、`app/models/setting.py` 和 `app/schemas/setting.py` 兼容层已移除。旧部署升级到当前版本时，需要执行 `alembic upgrade head`，让迁移链完成数据迁移和旧表删除。

如果数据库中同时存在已写入的 `site_settings` 和旧 `settings`，迁移会拒绝继续，避免在双写状态下静默丢失配置。

## 笔记、诗词与句子

文章开头的 YAML 属性决定展示方式，不写时按笔记处理，标题取文件名，日期取文件修改时间：

```markdown
---
type: poem
title: 山居秋暝
author: 王维
dynasty: 唐
date: 2026-12-20
---

空山新雨后，天气晚来秋。
明月松间照，清泉石上流。
```

`type` 可填 `note`、`poem` 或 `quote`；句子不需要标题，可用 `author` 和 `source` 写作者与出处。关闭首页栏目或隐藏卡片只影响显示，不限制访问；不公开的内容应放进私密目录。在“管理 → 内容”中新建或编辑目录时开启“登录后可见”，子目录一并生效。

从“管理 → 内容 → …”选择批量导入或导出。

- 句子一行一条，末尾可写 `——作者《出处》`；诗词和笔记用单独一行 `---` 隔开，第一行是标题，诗词第二行可写 `朝代 作者`
- `.md` 按文件中的 `type` 导入并保留原文，`.zip` 保留压缩包内的目录；内容相同的自动跳过，同名文章可选择跳过、另存或覆盖
- 单个文件不超过 2 MB，一次不超过 50 MB、2000 条；不导入图片附件
- 导出默认不含私密内容，需要时勾选“包含私密内容”

## 同步客户端

### Python 批量同步

脚本入口：

```text
scripts/sync_articles.py
```

示例：

```bash
python scripts/sync_articles.py \
  --vault /path/to/obsidian/vault \
  --api http://localhost:8001 \
  --token YOUR_JWT_TOKEN
```

常用参数：

| 参数 | 说明 |
| --- | --- |
| `--target` | 目标目录前缀 |
| `--pattern` | 自定义匹配模式 |
| `--exclude` | 排除模式 |
| `--force` | 强制重传 |
| `--test` | 仅测试连接 |

共享 API 契约在 `scripts/nav_client.py` 中维护。

### Obsidian 插件

插件目录：

```text
obsidian-plugin/
```

配置项：

- 服务地址
- JWT Token
- 默认同步路径
- 自动同步开关

共享 API 契约在 `obsidian-plugin/api.js` 中维护。Token 在“管理 → 设置 → 同步”中点击“生成”获取（`POST /api/v1/auth/token`），有效期同 `ACCESS_TOKEN_EXPIRE_MINUTES`。

## API 约定

登录后点击首页“管理”进入独立页面 `/admin`，可切换链接、内容、设置和记录。页面仅接受有效的会话 Cookie，未登录时以 303 跳转到 `/?login=admin`，登录后返回原栏目。管理页不缓存，也不计入访问记录。

数据接口统一使用 `/api/v1` 前缀。

| 分组 | 路径 |
| --- | --- |
| 认证 | `/api/v1/auth/*` |
| 导航 | `/api/v1/links/*`、`/api/v1/categories/*` |
| 文章 | `/api/v1/articles/*`、`/api/v1/folders/*` |
| favicon | `/api/v1/favicon/*` |
| 设置 | `/api/v1/settings`、`/api/v1/settings/admin` |
| 日志 | `/api/v1/logs/*` |

访问约束：

- `GET /api/v1/settings` 是公开接口，只返回页面展示需要的站点设置
- `GET /api/v1/settings/admin` 需要有效 JWT，返回管理页需要的完整设置
- 公开设置接口不会返回 `protected_article_paths_json` 对应的受保护目录列表
- 设置写入、日志、导入导出、文章与目录管理接口都需要有效 JWT

### 文章与目录

- `POST /api/v1/articles/sync` 默认覆盖同名文件，兼容现有脚本和插件。管理页新建时传 `overwrite: false`，同名返回 409。
- `GET /api/v1/articles/{path}` 返回全文、渲染结果、正文 `body`、类型 `type`、属性 `fields` 和 `editable_fields`。属性包括标题、作者、朝代和出处。属性格式有误时正文即全文。
- `PUT /api/v1/articles/{path}` 可传全文 `content`，或仅传有改动的 `body` 和 `fields`。属性为空字符串时删除该字段。属性格式有误时传 `fields` 返回 400。可单独或同时传 `new_path` 移动文章，单文件私密规则随之移动，目标已存在时返回 409。
- `GET /api/v1/folders` 返回目录是否非空 `has_content`、含子目录的文章数量、实际私密状态 `protected` 和继承状态 `inherited_protection`。新建私密目录用 `POST /api/v1/folders?name=notes&protected=true`。
- `PUT /api/v1/folders/{name}` 提交 `new_name` 和可选的 `protected`。保持原名可只改权限。上级私密时不能单独公开子目录。
- 管理页只允许删除空目录。直接调用 `DELETE /api/v1/folders/{name}` 会递归删除目录及其内容。

## 项目结构

```text
nav_system/
├── app/
│   ├── api/                 # API 注册、依赖和错误响应映射
│   ├── application/         # 用例层和端口定义
│   ├── core/                # 路径、URL 等共享基础规则
│   ├── domain/              # 领域对象和领域服务
│   ├── infrastructure/      # 仓储与基础设施适配
│   ├── models/              # SQLAlchemy 模型
│   ├── routers/             # FastAPI API 路由
│   ├── services/            # 业务服务与兼容服务
│   └── web/                 # Jinja 页面路由
├── alembic/                 # 数据库迁移
├── articles/                # Markdown 文章目录
├── obsidian-plugin/         # Obsidian 同步插件
├── scripts/                 # 同步、备份、日志清理脚本
├── static/                  # 前端静态资源
├── templates/               # Jinja 模板
├── tests/                   # Pytest 测试
├── Dockerfile
└── docker-compose.yml
```

首页模板为 `templates/index.html`，管理页使用 `templates/admin.html` 和 `static/css/admin-20261230.css`。共用登录框和管理页导入导出弹窗位于 `templates/partials/`。

```text
static/js/
├── core/                    # 会话、接口地址、链接撤销、文章署名
├── ui/                      # 弹窗、主题、提示、登录表单、链接图标
└── pages/
    ├── home-20261229.js      # 首页入口
    ├── home/                # 内容区布局、玻璃材质、文章浮页和随手发
    ├── admin-20261230.js    # 管理页入口与路由
    └── admin/               # 链接、内容、编辑器、导入导出、设置和记录
```

## 测试与 CI

CI 当前校验：

- 空库可以直接执行 `alembic upgrade head`
- 测试通过
- 客户端业务代码不重新硬编码 `/api/v1/...`
- 首页模板不回退到旧 `static/js/main.js`
- 独立文章页前端不被重新引入
- legacy settings model/schema 不被重新引入

本地执行：

```bash
pytest
```

## 安全与隐私

- 生产环境必须更换 `SECRET_KEY` 和管理员密码
- 推荐使用 `ADMIN_PASSWORD_HASH`，减少明文密码暴露面
- 生产环境建议放在 HTTPS 反向代理后
- 不要提交真实 `.env`、数据库、个人文章、备份文件或图标缓存
- 默认 `.gitignore` 已排除 `.env`、`data/`、`articles/`、`static/icons/` 和常见密钥文件
- 前端只提供“记住用户名”，不保存密码，也不在 `localStorage` 保存 Token
- 浏览器登录态保存在 HttpOnly、SameSite=Lax 的 Cookie 中；勾选“保持登录”时有效期由 `ACCESS_TOKEN_EXPIRE_MINUTES` 控制（默认 30 天），否则关闭浏览器即失效
- Cookie 会话发起的写请求必须带 `X-Nav-Request: 1` 请求头，用于防范跨站请求伪造
- 私有模式默认开启，未登录访客拿不到任何导航链接

## 维护建议

- 定期备份 `data/` 与 `articles/`
- 保留 Alembic 迁移链，避免旧部署升级时缺表或丢配置
- 每次升级前先拉取新镜像，再用原有挂载目录重建容器
- 默认应用内日志清理保持开启；只有已有外部调度时再关闭

手动清理日志：

```bash
docker exec nav-system python scripts/cleanup_logs.py
docker exec nav-system python scripts/cleanup_logs.py --max-visits 2000 --max-updates 1000
```

## License

MIT
