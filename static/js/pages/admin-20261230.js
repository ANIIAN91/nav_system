import { setUnauthorizedHandler } from "../core/auth-session-20261229.js";
import { initLoginForm, openLoginModal } from "../ui/login-form-20261230.js";
import { initTheme, toggleTheme } from "../ui/theme.js";
import { showToast } from "../ui/toast.js?v=20261103";
import { initGlass } from "./home/glass-20261229.js";
import { byId, escapeHtml, icon, runAction } from "./admin/common.js";
import { closeDialogs, confirmAction, initDialogs } from "./admin/dialogs.js";
import { loadLinks } from "./admin/links.js";
import { initContentTransfer, loadContent, resetFilters } from "./admin/content.js";
import { loadEditor } from "./admin/editor.js";
import { applyBlur, loadSettings } from "./admin/settings.js";
import { loadLogs } from "./admin/logs.js";

const pages = {
    links: ["链接", loadLinks],
    content: ["内容", loadContent],
    settings: ["设置", loadSettings],
    logs: ["记录", loadLogs],
};
const panel = byId("panel");
let page = {};
let revision = 0;
let position = history.state?.position ?? 0;
let current = location.hash || "#links";
let newKind = null;
let restoring = false;

function renderNav(section) {
    document.querySelectorAll("[data-nav]").forEach((nav) => {
        nav.innerHTML = Object.entries(pages).map(([key, [label]]) =>
            `<a href="#${key}" ${key === section ? 'class="on" aria-current="page"' : ""}>
                ${icon(key)}<span>${label}</span>
            </a>`
        ).join("");
    });
}

function renderTheme() {
    const light = document.documentElement.dataset.theme === "light";
    document.querySelectorAll("[data-act=theme]").forEach((button) => {
        button.textContent = light ? "☀" : "☾";
    });
}

async function renderPage() {
    const ticket = ++revision;
    const active = () => ticket === revision;
    page.destroy?.();
    page = {};
    const [, section, encodedPath] = current.match(/^#(content)\/edit(?:\/(.+))?$/) || [];
    const editing = section && (encodedPath || newKind);
    const name = section || current.slice(1);
    if (!Object.hasOwn(pages, name) || (section && !editing)) {
        navigate(section ? "#content" : "#links", { replace: true });
        return;
    }
    renderNav(name);
    panel.innerHTML = '<div class="none" role="status">正在加载…</div>';
    try {
        const load = editing ? loadEditor : pages[name][1];
        const loaded = await load({
            panel, active, navigate, newKind,
            path: encodedPath ? decodeURIComponent(encodedPath) : "",
            reload: () => active() && renderPage(),
            goBack: returnToContent,
        });
        if (active()) page = loaded;
    } catch (error) {
        if (!active()) return;
        panel.innerHTML = `<div class="none" role="alert">加载失败，${escapeHtml(error.message)}<br>
            <button class="btn" data-act="retry">重试</button></div>`;
    }
}

function enter(hash, index, kind = null) {
    current = hash;
    position = index;
    newKind = kind;
    closeDialogs();
    renderPage();
}

function navigate(hash, { replace = false, kind = null } = {}) {
    const next = replace ? position : position + 1;
    const fromList = current === "#content" && hash.startsWith("#content/edit");
    history[replace ? "replaceState" : "pushState"]({ position: next, fromList }, "", hash);
    enter(hash, next, kind);
}

function returnToContent() {
    if (history.state?.fromList) history.back();
    else navigate("#content", { replace: true });
}

function guard(action) {
    if (page.busy?.() || document.querySelector('.modal.active [aria-busy="true"]')) return;
    if (!page.dirty?.()) {
        action();
        return;
    }
    confirmAction("放弃未保存的修改？", "", "放弃", () => {
        page.discard?.();
        action();
    });
}

// 浏览器后退时先回到编辑页所在的历史记录，确认后再执行原来的跳转。
window.addEventListener("popstate", (event) => {
    if (restoring) {
        restoring = false;
        return;
    }
    const hash = location.hash || "#links";
    const next = event.state?.position ?? position + 1;
    if (!event.state) history.replaceState({ position: next }, "", hash);
    if (page.dirty?.() || page.busy?.() || document.querySelector('.modal.active [aria-busy="true"]')) {
        const delta = next - position;
        if (!delta) {
            history.replaceState({ position }, "", current);
            guard(() => navigate(hash));
            return;
        }
        restoring = true;
        history.go(-delta);
        guard(() => history.go(delta));
        return;
    }
    enter(hash, next);
});

window.addEventListener("beforeunload", (event) => {
    if (page.dirty?.()) {
        event.preventDefault();
        event.returnValue = true;
    }
});

document.addEventListener("click", (event) => {
    const link = event.target.closest("[data-nav] a, [data-act=home]");
    if (link) {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (link.hash === current) return;
        guard(() => {
            if (link.dataset.act === "home") location.assign("/");
            else navigate(link.hash);
        });
        return;
    }
    const button = event.target.closest("[data-act]");
    if (!button) return;
    const { act, v } = button.dataset;
    if (act === "theme") {
        toggleTheme();
        renderTheme();
    } else if (act === "retry") {
        renderPage();
    } else if (act === "eback") {
        guard(returnToContent);
    } else if (act === "tofold") {
        guard(() => {
            resetFilters();
            navigate("#content");
        });
    } else if (page.actions?.[act]) {
        runAction(() => page.actions[act](v), button);
    }
});

initTheme();
renderTheme();
document.querySelector(".adm-top [data-act=home]").innerHTML = icon("home");
applyBlur(document.querySelector(".shell").dataset.blur);
initDialogs();
initLoginForm(() => showToast("已登录，请重新操作", "success"));
setUnauthorizedHandler(openLoginModal);
initContentTransfer(() => {
    if (current === "#content") return renderPage();
});
history.replaceState({ ...history.state, position }, "", current);
renderPage();
initGlass();
