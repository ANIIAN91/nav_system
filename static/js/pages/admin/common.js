import { apiFetch } from "../../core/auth-session-20261229.js";
import { showToast } from "../../ui/toast.js?v=20261103";

const ICON_PATHS = {
    links: "M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1",
    content: "M5 3h7l3 3v11H5zM8 9h4M8 12.5h4",
    settings: "M3 6h7M14 6h3M3 14h3M10 14h7M12 4v4M8 12v4",
    logs: "M10 5.5V10l3 2M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14",
    home: "M3.5 9.5 10 4l6.5 5.5M5.5 8.5V16h9V8.5",
    search: "M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11M13.2 13.2 17 17",
    edit: "m4 16 .7-3.2L13 4.5l2.5 2.5-8.3 8.3z",
    del: "M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6",
    grip: "M8 5v.01M12 5v.01M8 10v.01M12 10v.01M8 15v.01M12 15v.01",
    more: "M5 10v.01M10 10v.01M15 10v.01",
    lock: "M6 9h8v7H6zM7.5 9V6.500a2.500 2.500 0 0 1 5 0V9",
    plus: "M10 4v12M4 10h12",
    back: "M12 4l-6 6 6 6",
};

export const types = { note: "笔记", poem: "诗词", quote: "句子" };
export const byId = (id) => document.getElementById(id);

export function escapeHtml(value) {
    const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(value ?? "").replace(/[&<>"']/g, (char) => entities[char]);
}

export function icon(name, className = "") {
    return `<svg class="icon i-${name} ${className}" viewBox="0 0 20 20" aria-hidden="true">
        <path d="${ICON_PATHS[name]}"/></svg>`;
}

export function iconButton(action, symbol, label, value = "") {
    return `<button class="ib" type="button" data-act="${action}" data-v="${escapeHtml(value)}"
        aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon(symbol)}</button>`;
}

export function searchBox(label, query) {
    return `<label class="search-box">${icon("search")}
        <input type="search" id="q" value="${escapeHtml(query)}" placeholder="${label}" aria-label="${label}">
    </label>`;
}

export function menu(items, label = "") {
    const summary = label
        ? `<summary class="btn btn-primary" role="button">${label}</summary>`
        : `<summary class="ib" role="button" aria-label="更多">${icon("more")}</summary>`;
    return `<details class="menu">${summary}<div class="pop">
        ${items.map(([action, text, value = ""]) =>
            `<button data-act="${action}" data-v="${escapeHtml(value)}">${escapeHtml(text)}</button>`
        ).join("")}
    </div></details>`;
}

export function options(items, selected) {
    return items.map(([value, label]) => `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>
        ${escapeHtml(label)}</option>`).join("");
}

export function sideRow(action, name, count, locked, selected) {
    const value = escapeHtml(name);
    return `<div class="row side-row ${selected ? "on" : ""}" data-n="${value}">
        <button class="main" data-act="${action}" data-v="${value}">
            <span class="t">${value || "全部目录"}</span>
            ${locked ? icon("lock", "lock") : ""}
            <span class="n">${count}</span>
        </button>
        ${!name ? '<span class="ib"></span>' : action === "cat"
            ? iconButton("cedit", "edit", "编辑分类", name)
            : iconButton("fedit", "edit", "编辑目录", name)}
    </div>`;
}

export async function request(url, options) {
    let response;
    try {
        response = await apiFetch(url, options);
    } catch {
        throw new Error("网络连接失败，请重试");
    }
    if (response.status === 401) throw new Error("请重新登录");
    const result = await response.json().catch(() => {
        throw new Error("读取数据失败，请重试");
    });
    if (!response.ok) {
        if (typeof result.detail === "string") throw new Error(result.detail);
        throw new Error(response.status === 422 ? "请检查填写的内容" : "操作失败，请重试");
    }
    return result;
}

export async function runAction(action, button) {
    if (button?.disabled) return;
    let locked = false;
    try {
        const task = action();
        if (!task?.then) return;
        if (button && !button.disabled) {
            locked = true;
            button.disabled = true;
        }
        await task;
    } catch (error) {
        showToast(error.message, "error");
    } finally {
        if (locked && button.isConnected) button.disabled = false;
    }
}
