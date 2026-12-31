import {
    apiFetch,
    fetchSessionUser,
    revokeSession,
    setUnauthorizedHandler,
} from "../core/auth-session-20261229.js";
import { endpoints } from "../core/endpoints.js?v=20261229";
import { initArticleSheet, maybeOpenArticleFromLocation, openArticleSheet } from "./home/article-sheet-20261230.js";
import { getMatchingArticles, initBoard, updateBoard } from "./home/board-20261230.js";
import { initCompose, openCompose } from "./home/compose-20261230.js";
import { initGlass } from "./home/glass-20261229.js";
import { closeModal, initModalSystem, openModal } from "../ui/modal.js";
import { initTheme, toggleTheme } from "../ui/theme.js";
import { showToast } from "../ui/toast.js?v=20261103";
import { initLoginForm, openLoginModal } from "../ui/login-form-20261230.js";
import { createLinkIcon, normalizeUrlInput } from "../ui/link-20261230.js";
import { deleteLinkWithUndo } from "../core/link-restore-20261230.js";

// 搜索无匹配时回车使用的搜索引擎
const SEARCH_ENGINE_URL = "https://www.bing.com/search?q=";

const state = {
    authenticated: false,
    username: null,
    editMode: false,
    pendingAdd: null,
    pendingAddFromBookmarklet: false,
    pendingCompose: false,
    links: { categories: [] },
    articles: [],
    settings: { link_size: "medium", protected_article_paths: [] },
    // 是否已取得包含私密文章的完整布局
    fullLayoutLoaded: false,
    // 侧栏中展开的分类；null 表示尚未初始化，默认展开第一个
    openCategories: null,
    searchTerm: "",
};

// URL protocol validation to prevent XSS via javascript: protocol
function isSafeUrl(url) {
    if (!url) return false;
    try {
        const parsed = new URL(url);
        return ['http:', 'https:', 'mailto:'].includes(parsed.protocol);
    } catch {
        return false;
    }
}

async function refreshSession() {
    const username = await fetchSessionUser();
    state.authenticated = Boolean(username);
    state.username = username;
}

function setStatusTone(element, tone = "muted") {
    if (!element) {
        return;
    }
    element.classList.remove("is-muted", "is-success", "is-error");
    element.classList.add(`is-${tone}`);
}

let unauthorizedLogoutPromise = null;

function getSearchTerm() {
    return (state.searchTerm || "").trim().toLowerCase();
}

function linkMatchesSearch(link, categoryName, searchTerm = getSearchTerm()) {
    if (!searchTerm) return true;
    return [link.title, link.url, categoryName]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(searchTerm));
}

function hasValidToken() {
    return state.authenticated;
}

function getVisibleCategories() {
    return state.links.categories.filter((cat) => !cat.auth_required || hasValidToken());
}

function getRenderableCategories() {
    const searchTerm = getSearchTerm();
    const visibleCategories = getVisibleCategories();

    if (searchTerm) {
        return visibleCategories
            .map((category) => ({
                ...category,
                links: category.links.filter((link) => linkMatchesSearch(link, category.name, searchTerm)),
            }))
            .filter((category) => category.links.length > 0);
    }

    return visibleCategories;
}

function formatDisplayUrl(url) {
    if (!url) return "";
    try {
        const normalized = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(url) ? url : `https://${url}`;
        const parsed = new URL(normalized);
        const tail = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname.replace(/\/$/, "") : "";
        return `${parsed.host}${tail}`;
    } catch {
        return String(url).replace(/^https?:\/\//, "");
    }
}

function applySearch(term) {
    state.searchTerm = term;
    renderLinks();
    updateBoard({ searchTerm: getSearchTerm() });
}

function clearSearch() {
    document.getElementById("home-search-input").value = "";
    if (state.searchTerm) applySearch("");
}

function setDrawer(open) {
    document.body.classList.toggle("drawer-open", open);
    document.getElementById("menu-btn").setAttribute("aria-expanded", String(open));
}

async function api(url, options = {}) {
    const response = await apiFetch(url, options);
    if (response.status === 401) {
        throw new Error('登录已过期');
    }
    return response;
}


setUnauthorizedHandler(async () => {
    if (unauthorizedLogoutPromise) {
        await unauthorizedLogoutPromise;
        return;
    }
    if (!state.authenticated) {
        return;
    }

    unauthorizedLogoutPromise = (async () => {
        clearAuthState();
        updateUI();
        await refreshHomeData({ auth: false });
    })();

    try {
        await unauthorizedLogoutPromise;
    } finally {
        unauthorizedLogoutPromise = null;
    }
});

// 时钟
function updateClock() {
    const clock = document.getElementById('clock');
    if (!clock) return;

    // 获取时区设置，默认为北京时间 (Asia/Shanghai)
    const timezone = state.settings?.timezone || 'Asia/Shanghai';

    try {
        const now = new Date();
        const formatter = new Intl.DateTimeFormat('zh-CN', {
            timeZone: timezone,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        });
        clock.textContent = formatter.format(now);
    } catch (error) {
        // 如果时区无效，回退到本地时间
        const now = new Date();
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        clock.textContent = `${hours}:${minutes}`;
    }
}

// 初始化时钟
setInterval(updateClock, 1000);
updateClock();

// 更新 UI 状态
function updateUI() {
    const loginBtn = document.getElementById('login-btn');
    const logoutBtn = document.getElementById('logout-btn');
    const manageBtn = document.getElementById('manage-btn');
    const editModeBtn = document.getElementById('edit-mode-btn');

    editModeBtn.hidden = !state.authenticated;
    document.getElementById('compose-btn').hidden = !state.authenticated;
    if (state.authenticated) {
        loginBtn.hidden = true;
        logoutBtn.hidden = false;
        manageBtn.hidden = false;
        document.body.classList.add('logged-in');
    } else {
        loginBtn.hidden = false;
        logoutBtn.hidden = true;
        manageBtn.hidden = true;
        document.body.classList.remove('logged-in');
    }
}

// 加载导航链接
async function loadLinks(options = {}) {
    try {
        const response = await api(endpoints.links.list(), options);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        state.links = await response.json();
        renderLinks();
    } catch (error) {
        console.error('加载链接失败:', error);
        showToast('加载链接失败', 'error');
    }
}

async function loadArticles(options = {}) {
    try {
        const response = await api(endpoints.articles.list(), options);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        state.articles = data.articles || [];
        updateBoard({ articles: state.articles });
        await maybeOpenArticleFromLocation(state.articles);
    } catch (error) {
        console.error("加载文章失败:", error);
        showToast("加载内容失败", "error");
    }
}

async function refreshHomeData(options = {}) {
    await Promise.all([loadLinks(options), loadArticles(options), loadSettings(options)]);
}

// 安全地设置元素文本内容
function setTextContent(element, text) {
    element.textContent = text || '';
}

function createCategoryHead(category, isOpen) {
    const head = document.createElement('div');
    head.className = 'category-head';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'category-toggle';
    toggle.setAttribute('aria-expanded', String(isOpen));
    const name = document.createElement('span');
    name.className = 'category-name';
    name.textContent = category.name;
    toggle.appendChild(name);
    // 分类默认私有，只向管理员标记公开分类
    if (state.authenticated && !category.auth_required) {
        const badge = document.createElement('span');
        badge.className = 'auth-badge';
        badge.textContent = '公开';
        toggle.appendChild(badge);
    }
    toggle.addEventListener('click', () => {
        const open = !state.openCategories.has(category.name);
        state.openCategories[open ? 'add' : 'delete'](category.name);
        head.parentElement.classList.toggle('open', open);
        toggle.setAttribute('aria-expanded', String(open));
    });
    head.appendChild(toggle);

    if (state.editMode) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'mini-btn';
        editBtn.innerHTML = '&#9998;';
        editBtn.title = '编辑分类';
        editBtn.setAttribute('aria-label', `编辑分类「${category.name}」`);
        editBtn.addEventListener('click', () => openEditCategoryModal(category.name, category.auth_required));
        head.appendChild(editBtn);
    }
    return head;
}

function createLinkRow(link, category) {
    const row = document.createElement('div');
    row.className = 'link-row';
    row.dataset.id = link.id || '';

    const anchor = document.createElement('a');
    anchor.className = 'link-item';
    anchor.href = isSafeUrl(link.url) ? link.url : '#';
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.title = formatDisplayUrl(link.url);
    const title = document.createElement('span');
    title.className = 'link-title';
    setTextContent(title, link.title);
    anchor.append(createLinkIcon(link), title);
    anchor.addEventListener('click', (e) => {
        // 编辑模式下点击不跳转，避免拖拽时误打开
        if (state.editMode) e.preventDefault();
    });
    row.appendChild(anchor);

    if (state.editMode) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'mini-btn edit-btn';
        editBtn.innerHTML = '&#9998;';
        editBtn.setAttribute('aria-label', `编辑「${link.title}」`);
        editBtn.addEventListener('click', () => openEditModal({
            id: link.id || '',
            title: link.title || '',
            url: link.url || '',
            icon: link.icon || '',
            category: category.name,
        }));
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'mini-btn delete-btn';
        deleteBtn.innerHTML = '&times;';
        deleteBtn.setAttribute('aria-label', `删除「${link.title}」`);
        deleteBtn.addEventListener('click', async () => {
            // 搜索结果只包含部分链接，撤销排序需要原分类的完整顺序。
            const original = state.links.categories.find((item) => item.name === category.name);
            deleteBtn.disabled = true;
            try {
                await deleteLinkWithUndo(link, original, loadLinks);
            } catch (error) {
                showToast(error.message, 'error');
            } finally {
                deleteBtn.disabled = false;
            }
        });
        row.append(editBtn, deleteBtn);
    }
    return row;
}

// 渲染侧栏的分类和链接
function renderLinks() {
    const container = document.getElementById('links-container');
    const searchTerm = getSearchTerm();
    const categories = getRenderableCategories();
    if (!state.openCategories && !searchTerm && categories.length > 0) {
        state.openCategories = new Set([categories[0].name]);
    }

    container.sortableInstance?.destroy();
    container.sortableInstance = null;
    container.replaceChildren();
    if (categories.length === 0) {
        container.appendChild(createLinksEmptyState(searchTerm));
        return;
    }

    categories.forEach((category, index) => {
        const isOpen = Boolean(searchTerm) || state.openCategories.has(category.name);
        const section = document.createElement('section');
        section.className = 'category';
        section.classList.toggle('open', isOpen);
        section.dataset.category = category.name;

        const list = document.createElement('div');
        list.className = `links-list size-${state.settings.link_size || 'medium'}`;
        category.links.forEach((link) => list.appendChild(createLinkRow(link, category)));
        // 标出回车会打开的那一项，与 openFirstSearchResult 一致
        if (searchTerm && index === 0) list.firstElementChild.classList.add('is-first-match');
        if (state.authenticated && !searchTerm) list.appendChild(createQuickAddElement(category.name));

        const fold = document.createElement('div');
        fold.className = 'category-fold';
        fold.appendChild(list);
        section.append(createCategoryHead(category, isOpen), fold);
        container.appendChild(section);
    });

    // 搜索结果不完整，不支持排序
    if (state.editMode && !searchTerm) initDragAndDrop();
}

function clearAuthState() {
    state.authenticated = false;
    state.username = null;
    state.fullLayoutLoaded = false;
    setEditMode(false);
    // 立即移除私密内容，不依赖随后的重新加载成功
    state.links = { categories: [] };
    state.articles = [];
    renderLinks();
    updateBoard({ articles: [] });
}

// 登出
async function logout({ revoke = true, silent = false } = {}) {
    if (revoke) {
        try {
            await revokeSession();
        } catch (error) {
            console.warn('调用登出接口失败:', error);
        }
    }

    clearAuthState();
    updateUI();
    await refreshHomeData({ auth: false });
    if (!silent) {
        showToast('已登出', 'success');
    }
}

// 链接区的空状态：区分私有模式、尚无分类和搜索无结果
function createLinksEmptyState(searchTerm) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'empty-state';

    let title = '没有匹配的导航项';
    let copy = '换一个搜索词试试。';
    let withLogin = false;
    if (!searchTerm && getVisibleCategories().length === 0) {
        if (state.authenticated) {
            title = '还没有分类';
            copy = '在「管理」中添加分类，或导入浏览器书签。';
        } else if (state.settings.private_mode !== false) {
            title = '私有模式已开启';
            copy = '登录后查看导航。';
            withLogin = true;
        } else {
            title = '暂无公开链接';
            copy = '登录后可查看全部导航。';
            withLogin = true;
        }
    }

    const titleEl = document.createElement('div');
    titleEl.className = 'empty-title';
    titleEl.textContent = title;
    const copyEl = document.createElement('div');
    copyEl.className = 'empty-copy';
    copyEl.textContent = copy;
    emptyEl.appendChild(titleEl);
    emptyEl.appendChild(copyEl);

    if (withLogin) {
        const loginBtn = document.createElement('button');
        loginBtn.type = 'button';
        loginBtn.className = 'btn btn-secondary empty-action';
        loginBtn.textContent = '登录';
        loginBtn.addEventListener('click', openLoginModal);
        emptyEl.appendChild(loginBtn);
    }
    return emptyEl;
}

// 分类末尾的“添加链接”
function createQuickAddElement(categoryName) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link-add';
    button.textContent = '+ 添加链接';
    button.title = `添加链接到「${categoryName}」`;
    button.addEventListener('click', () => openQuickAddModal(categoryName));
    return button;
}

function openQuickAddModal(categoryName, prefill = {}) {
    document.getElementById('quick-add-form').reset();
    const categorySelect = document.getElementById('quick-add-category');
    categorySelect.innerHTML = '';
    state.links.categories.forEach(cat => {
        const option = document.createElement('option');
        option.value = cat.name;
        option.textContent = cat.name;
        categorySelect.appendChild(option);
    });
    if (categoryName) categorySelect.value = categoryName;
    document.getElementById('quick-add-url').value = prefill.url || '';
    document.getElementById('quick-add-title').value = prefill.title || '';
    openModal('quick-add-modal');
    document.getElementById('quick-add-url').focus();
}

// 快速添加：只需网址，标题和图标由服务端自动获取
async function quickAddLink(category, url, title) {
    const submitBtn = document.getElementById('quick-add-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = title ? '添加中...' : '正在获取标题和图标...';
    try {
        const response = await api(endpoints.links.create(category), {
            method: 'POST',
            body: JSON.stringify({ title: title || null, url: normalizeUrlInput(url), icon: null, fetch_icon: true })
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.detail || '添加失败');
        }
        const data = await response.json();
        closeModal('quick-add-modal');
        state.openCategories?.add(category);
        await loadLinks();
        showToast(`已添加「${data.link.title}」`, 'success');
        // 由书签小工具打开的小窗口，添加完成后自动关闭
        if (state.pendingAddFromBookmarklet && window.opener) {
            window.setTimeout(() => window.close(), 800);
        }
    } catch (error) {
        showToast(error.message, 'error');
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = '添加';
    }
}

// 书签小工具：/?add=<url>&title=<title>
function readPendingAdd() {
    const params = new URLSearchParams(window.location.search);
    const url = params.get('add');
    if (!url) return null;
    const title = (params.get('title') || '').slice(0, 200);
    // 只移除书签小工具的参数，保留 ?article= 等其他参数
    params.delete('add');
    params.delete('title');
    const query = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (query ? `?${query}` : ''));
    return { url, title };
}

function openPendingAdd() {
    if (!state.pendingAdd) return;
    const prefill = state.pendingAdd;
    state.pendingAdd = null;
    if (state.links.categories.length === 0) {
        showToast('请先在「管理」中添加一个分类', 'error');
        return;
    }
    openQuickAddModal(null, prefill);
}

// 随手发：/?compose=1 打开后直接进入输入框
function readPendingCompose() {
    const params = new URLSearchParams(window.location.search);
    return params.get('compose') === '1';
}

async function startCompose() {
    // 私密目录只在管理设置中返回
    if (!await loadAdminSettings()) return;
    openCompose();
}

async function openPendingCompose() {
    if (!state.pendingCompose) return;
    state.pendingCompose = false;
    await startCompose();
}

function getPrivateFolder() {
    return (state.settings.protected_article_paths || []).find((path) => path && !path.endsWith('.md')) || '';
}

// 编辑模式：显示编辑/删除按钮并启用拖拽排序
function setEditMode(enabled) {
    state.editMode = enabled;
    document.body.classList.toggle('edit-mode', enabled);
    const editModeBtn = document.getElementById('edit-mode-btn');
    if (editModeBtn) {
        editModeBtn.textContent = enabled ? '完成' : '编辑';
        editModeBtn.classList.toggle('is-active', enabled);
    }
    updateBoard({ editing: enabled });
}

// 搜索框回车：依次打开首个匹配的链接、笔记、诗词或句子，都没有时使用搜索引擎
function openFirstSearchResult() {
    const term = (state.searchTerm || '').trim();
    if (!term) return;
    const link = getRenderableCategories()[0]?.links[0];
    const [article] = getMatchingArticles();
    if (link) {
        if (isSafeUrl(link.url)) window.open(link.url, '_blank', 'noopener');
    } else if (article) {
        openArticleSheet(article);
    } else {
        window.open(SEARCH_ENGINE_URL + encodeURIComponent(term), '_blank', 'noopener');
    }
}

// 更新链接
async function updateLink(id, title, url, icon, category) {
    try {
        const response = await api(endpoints.links.detail(id), {
            method: 'PUT',
            body: JSON.stringify({ title, url, icon: icon || null, category: category || null })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            const errorMessage = errorData.detail || `更新失败 (HTTP ${response.status})`;
            throw new Error(errorMessage);
        }

        loadLinks();
        closeModal('edit-modal');
        showToast('链接更新成功', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

// 删除链接
async function deleteLink(id) {
    if (!confirm('确定要删除这个链接吗？')) return;

    try {
        const response = await api(endpoints.links.detail(id), {
            method: 'DELETE'
        });

        if (!response.ok) {
            throw new Error('删除失败');
        }

        loadLinks();
        closeModal('edit-modal');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

// 删除分类
async function deleteCategory(name) {
    if (!confirm(`确定要删除分类 "${name}" 及其所有链接吗？`)) return;

    try {
        const response = await api(endpoints.categories.detail(name), {
            method: 'DELETE'
        });

        if (!response.ok) {
            throw new Error('删除失败');
        }

        // 重新加载链接
        await loadLinks();

        state.openCategories?.delete(name);
    } catch (error) {
        showToast(error.message, 'error');
    }
}

function openEditModal(data) {
    document.getElementById('edit-link-id').value = data.id;
    document.getElementById('edit-link-title').value = data.title;
    document.getElementById('edit-link-url').value = data.url;
    document.getElementById('edit-link-icon').value = data.icon;

    // 填充分类选择器
    const categorySelect = document.getElementById('edit-link-category');
    categorySelect.innerHTML = '';
    state.links.categories.forEach(cat => {
        const option = document.createElement('option');
        option.value = cat.name;
        option.textContent = cat.name;
        if (cat.name === data.category) {
            option.selected = true;
        }
        categorySelect.appendChild(option);
    });

    openModal('edit-modal');
}

// 从网页获取图标（通用函数）
async function fetchFaviconGeneric(url, iconInputId, statusElId) {
    const statusEl = document.getElementById(statusElId);
    const iconInput = document.getElementById(iconInputId);

    if (!url) {
        statusEl.textContent = '请先输入 URL';
        return;
    }

    try {
        statusEl.textContent = '正在获取图标...';
        setStatusTone(statusEl, 'muted');

        const response = await api(endpoints.favicon.fetch(), {
            method: 'POST',
            body: JSON.stringify({ url })
        });

        if (!response.ok) {
            throw new Error('获取失败');
        }

        const data = await response.json();
        if (data.icon) {
            iconInput.value = data.icon;
            statusEl.textContent = '图标获取成功: ' + data.icon;
            setStatusTone(statusEl, 'success');
        } else {
            statusEl.textContent = data.message || '未找到图标';
            setStatusTone(statusEl, 'error');
        }
    } catch (error) {
        statusEl.textContent = '获取失败: ' + error.message;
        setStatusTone(statusEl, 'error');
    }
}

// 更新分类
async function updateCategory(oldName, newName, authRequired) {
    try {
        const response = await api(endpoints.categories.detail(oldName), {
            method: 'PUT',
            body: JSON.stringify({ name: newName, auth_required: authRequired })
        });

        if (!response.ok) {
            const data = await response.json();
            throw new Error(data.detail || '更新失败');
        }

        if (state.openCategories?.delete(oldName)) state.openCategories.add(newName);
        await loadLinks();

        closeModal('edit-category-modal');
        showToast('分类更新成功', 'success');
    } catch (error) {
        showToast(error.message, 'error');
    }
}

// 打开编辑分类弹窗
function openEditCategoryModal(name, authRequired) {
    document.getElementById('edit-category-old-name').value = name;
    document.getElementById('edit-category-name').value = name;
    document.getElementById('edit-category-auth').checked = authRequired;
    openModal('edit-category-modal');
}

// 调整链接顺序
async function reorderLink(id, direction) {
    try {
        const response = await api(endpoints.links.reorder(id), {
            method: 'POST',
            body: JSON.stringify({ direction })
        });
        if (!response.ok) throw new Error('移动失败');
        loadLinks();
    } catch (error) {
        console.error('移动链接失败:', error);
    }
}

function showModalBlur(value) {
    document.documentElement.style.setProperty('--modal-blur', `${value}px`);
}

// 加载站点设置
async function loadSettings(options = {}) {
    try {
        // 公开设置不含私密文章的布局，登录后读取完整设置
        const isAdmin = state.authenticated;
        const url = isAdmin ? endpoints.settings.admin() : endpoints.settings.get();
        const response = await api(url, options);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const settings = await response.json();

        state.fullLayoutLoaded = isAdmin && state.authenticated;
        // 保存到状态
        state.settings = settings;

        // 更新网站标题
        if (settings.site_title) {
            document.title = settings.site_title;
        }

        const siteBrandEl = document.getElementById("site-brand");
        if (siteBrandEl) {
            siteBrandEl.textContent = settings.site_title || "ANIAN";
        }

        // 更新备案信息显示
        const icpEl = document.getElementById('icp-info');
        if (icpEl) {
            let footerText = '';
            if (settings.copyright) footerText += settings.copyright;
            if (settings.icp) footerText += (footerText ? ' | ' : '') + settings.icp;
            icpEl.textContent = footerText || '';
        }

        // 更新 GitHub 链接显示
        const githubEl = document.getElementById('github-link');
        if (githubEl && settings.github_url) {
            githubEl.innerHTML = '';
            const githubLink = document.createElement('a');
            githubLink.className = 'footer-link';
            githubLink.href = isSafeUrl(settings.github_url) ? settings.github_url : '#';
            githubLink.target = '_blank';
            githubLink.rel = 'noopener noreferrer';

            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('width', '16');
            svg.setAttribute('height', '16');
            svg.setAttribute('viewBox', '0 0 16 16');
            svg.setAttribute('fill', 'currentColor');
            svg.classList.add('footer-link-icon');

            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z');

            svg.appendChild(path);
            githubLink.appendChild(svg);
            githubLink.appendChild(document.createTextNode(' GitHub'));
            githubEl.appendChild(githubLink);
        }

        // 重新渲染以应用链接大小、私有模式提示和首页布局
        renderLinks();
        showModalBlur(settings.home_layout.modal_blur);
        updateBoard({ layout: settings.home_layout, noteLabel: settings.article_page_title });

        // 更新时钟以应用时区设置
        updateClock();

        return settings;
    } catch (error) {
        console.error('加载设置失败:', error);
        showToast('加载站点设置失败', 'error');
        return {};
    }
}

async function loadAdminSettings() {
    try {
        const response = await api(endpoints.settings.admin());
        const settings = await response.json();
        state.settings = { ...state.settings, ...settings };
        return settings;
    } catch (error) {
        console.error('加载管理设置失败:', error);
        showToast('加载管理设置失败: ' + error.message, 'error');
        return null;
    }
}

// 保存首页布局，返回是否成功
async function saveHomeLayout(layout) {
    try {
        // 公开布局缺少私密文章，用它保存会丢失这些卡片的设置
        if (!state.fullLayoutLoaded) throw new Error("首页布局尚未加载完成，请刷新页面后再编辑");
        const response = await api(endpoints.settings.update(), {
            method: 'PUT',
            body: JSON.stringify({ home_layout: layout })
        });
        if (!response.ok) throw new Error('首页布局保存失败');
        return true;
    } catch (error) {
        showToast(error.message, 'error');
        return false;
    }
}

// 事件绑定
document.addEventListener('DOMContentLoaded', async () => {
    // 初始化
    initTheme();
    initModalSystem();
    initGlass();
    initBoard({
        openArticle: openArticleSheet,
        saveLayout: saveHomeLayout,
        clearSearch,
        isAuthenticated: () => state.authenticated,
    });
    initArticleSheet();
    const url = new URL(window.location.href);
    const returnToAdmin = url.searchParams.get("login") === "admin";
    const adminUrl = "/admin" + url.hash;
    if (returnToAdmin) {
        url.searchParams.delete("login");
        history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    initLoginForm(async (username) => {
        if (returnToAdmin) {
            window.location.replace(adminUrl);
            return;
        }
        state.authenticated = true;
        state.username = username;
        updateUI();
        await refreshHomeData();
        openPendingAdd();
        await openPendingCompose();
    });
    state.pendingAdd = readPendingAdd();
    state.pendingAddFromBookmarklet = Boolean(state.pendingAdd);
    state.pendingCompose = readPendingCompose();
    initCompose({
        start: startCompose,
        getPrivateFolder,
        onChanged: loadArticles,
        onSessionExpired: () => {
            state.pendingCompose = true;
            closeModal('compose-modal');
            openLoginModal();
        },
    });
    await refreshSession();
    if (returnToAdmin) {
        if (state.authenticated) {
            window.location.replace(adminUrl);
            return;
        }
        openLoginModal();
    }
    updateUI();
    await refreshHomeData();
    if (state.pendingAdd) {
        if (state.authenticated) {
            openPendingAdd();
        } else {
            openLoginModal();
        }
    }
    if (state.pendingCompose) {
        if (state.authenticated) {
            await openPendingCompose();
        } else {
            openLoginModal();
        }
    }

    document.getElementById('menu-btn').addEventListener('click', () => setDrawer(true));
    document.getElementById('scrim').addEventListener('click', () => setDrawer(false));

    // 编辑模式按钮
    document.getElementById('edit-mode-btn')?.addEventListener('click', () => {
        setEditMode(!state.editMode);
        renderLinks();
    });

    const searchInput = document.getElementById("home-search-input");
    if (searchInput) {
        searchInput.addEventListener("input", (event) => {
            applySearch(event.target.value);
        });
        searchInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                openFirstSearchResult();
            } else if (event.key === "Escape") {
                clearSearch();
                searchInput.blur();
            }
        });
    }

    document.addEventListener("keydown", (event) => {
        const activeTag = document.activeElement?.tagName;
        if (event.key === "Escape") setDrawer(false);
        const isTypingContext = ["INPUT", "TEXTAREA", "SELECT"].includes(activeTag);

        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
            event.preventDefault();
            setDrawer(true);
            searchInput?.focus();
            searchInput?.select();
            return;
        }

        if (state.authenticated && !isTypingContext && !event.metaKey && !event.ctrlKey && !event.altKey
            && event.key.toLowerCase() === "n" && !document.querySelector(".modal.active")) {
            event.preventDefault();
            startCompose();
            return;
        }

        if (!isTypingContext && event.key === "/") {
            event.preventDefault();
            setDrawer(true);
            searchInput?.focus();
        }
    });

    // 登录按钮
    document.getElementById('login-btn')?.addEventListener('click', openLoginModal);

    // 登出按钮
    document.getElementById('logout-btn')?.addEventListener('click', () => logout());

    // 快速添加表单
    document.getElementById('quick-add-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const category = document.getElementById('quick-add-category').value;
        const url = document.getElementById('quick-add-url').value;
        const title = document.getElementById('quick-add-title').value.trim();
        quickAddLink(category, url, title);
    });

    // 编辑链接表单
    document.getElementById('edit-link-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const id = document.getElementById('edit-link-id').value;
        const title = document.getElementById('edit-link-title').value;
        const url = document.getElementById('edit-link-url').value;
        const icon = document.getElementById('edit-link-icon').value;
        const category = document.getElementById('edit-link-category').value;
        updateLink(id, title, url, icon, category);
    });

    // 删除链接按钮
    document.getElementById('delete-link-btn')?.addEventListener('click', () => {
        const id = document.getElementById('edit-link-id').value;
        deleteLink(id);
    });

    // 链接上移按钮
    document.getElementById('link-move-up-btn')?.addEventListener('click', async () => {
        const id = document.getElementById('edit-link-id').value;
        await reorderLink(id, 'up');
        closeModal('edit-modal');
    });

    // 链接下移按钮
    document.getElementById('link-move-down-btn')?.addEventListener('click', async () => {
        const id = document.getElementById('edit-link-id').value;
        await reorderLink(id, 'down');
        closeModal('edit-modal');
    });

    // 主题切换
    document.getElementById('theme-toggle')?.addEventListener('click', toggleTheme);

    // 获取图标按钮（编辑链接）
    document.getElementById('edit-fetch-icon-btn')?.addEventListener('click', () => {
        const url = document.getElementById('edit-link-url').value;
        fetchFaviconGeneric(url, 'edit-link-icon', 'edit-fetch-icon-status');
    });

    // 编辑分类表单
    document.getElementById('edit-category-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const oldName = document.getElementById('edit-category-old-name').value;
        const newName = document.getElementById('edit-category-name').value;
        const authRequired = document.getElementById('edit-category-auth').checked;
        updateCategory(oldName, newName, authRequired);
    });

    // 删除分类按钮（在编辑弹窗中）
    document.getElementById('delete-category-modal-btn')?.addEventListener('click', () => {
        const name = document.getElementById('edit-category-old-name').value;
        if (confirm(`确定要删除分类 "${name}" 及其所有链接吗？`)) {
            deleteCategory(name);
            closeModal('edit-category-modal');
        }
    });
});

// 编辑模式下拖动排序分类和分类内的链接
function initDragAndDrop() {
    const sortableOptions = {
        animation: 150,
        ghostClass: 'sortable-ghost',
        chosenClass: 'sortable-chosen',
        dragClass: 'sortable-drag',
        // 触屏需长按才拖动，避免滑动侧栏时误排序
        delay: 200,
        delayOnTouchOnly: true,
        touchStartThreshold: 5,
    };
    const container = document.getElementById('links-container');
    container.sortableInstance = new Sortable(container, {
        ...sortableOptions,
        handle: '.category-toggle',
        draggable: '.category',
        onEnd: () => batchReorderCategories([...container.querySelectorAll('.category')].map((item) => item.dataset.category)),
    });
    container.querySelectorAll('.links-list').forEach((list) => {
        new Sortable(list, {
            ...sortableOptions,
            handle: '.link-item',
            draggable: '.link-row',
            onEnd: () => batchReorderLinks([...list.querySelectorAll('.link-row')].map((item) => item.dataset.id)),
        });
    });
}

// 批量排序链接
async function batchReorderLinks(linkIds) {
    try {
        const response = await api(endpoints.links.batchReorder(), {
            method: 'POST',
            body: JSON.stringify({ ids: linkIds })
        });

        if (!response.ok) {
            throw new Error('排序失败');
        }

        // 刷新链接列表
        await loadLinks();
    } catch (error) {
        console.error('批量排序链接失败:', error);
        showToast('排序失败: ' + error.message, 'error');
    }
}

// 批量排序分类
async function batchReorderCategories(categoryNames) {
    try {
        const response = await api(endpoints.categories.batchReorder(), {
            method: 'POST',
            body: JSON.stringify({ ids: categoryNames })
        });

        if (!response.ok) {
            throw new Error('排序失败');
        }

        // 刷新链接列表
        await loadLinks();
    } catch (error) {
        console.error('批量排序分类失败:', error);
        showToast('排序失败: ' + error.message, 'error');
    }
}
