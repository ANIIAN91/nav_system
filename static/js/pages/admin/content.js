import { endpoints } from "../../core/endpoints.js?v=20261229";
import { openModal } from "../../ui/modal.js";
import { showToast } from "../../ui/toast.js?v=20261103";
import {
    byId, escapeHtml, icon, iconButton, menu, options, request, searchBox, sideRow, types,
} from "./common.js";
import { closeDialog, confirmAction, dialog, inputField, privacySwitch } from "./dialogs.js";
import { initTransfer, openExport } from "./transfer-20261230.js";

let articles = [];
let folder = "";
let kind = "";
let query = "";

export function initContentTransfer(onImported) {
    initTransfer({ getArticles: () => articles, getFolder: () => folder, onImported });
}

export function resetFilters() {
    folder = "";
    kind = "";
    query = "";
}

export function selectedFolder() {
    return folder;
}

export function showSavedArticle(directory, type) {
    if (folder && directory !== folder && !directory.startsWith(folder + "/")) folder = directory;
    if (kind && kind !== type) kind = "";
    query = "";
}

export function deleteArticle(path, title, onDeleted) {
    confirmAction(`删除“${title}”？`, "删除后无法恢复。", "删除", async () => {
        await request(endpoints.articles.remove(path), { method: "DELETE" });
        showToast("已删除", "success");
        onDeleted();
    });
}

function checkEmpty(folders, name) {
    const item = folders.find((entry) => entry.name === name);
    if (!item) throw new Error("目录不存在，请刷新");
    if (item.has_content || item.article_count || folders.some((entry) => entry.name.startsWith(name + "/"))) {
        throw new Error("目录里还有内容，请先移走或删除");
    }
}

function folderDialog(folders, item, refresh) {
    const name = item?.name || "";
    dialog({
        title: item ? "编辑目录" : "新建目录",
        content: inputField("n", "名称", name, "required") +
            privacySwitch(item?.protected, item?.inherited_protection),
        submit: item ? "保存" : "新建",
        remove: item && (() => {
            checkEmpty(folders, name);
            confirmAction(`删除“${name}”？`, "", "删除", async () => {
                // 删除接口会递归删除，确认后再次核对目录内容。
                const latest = await request(endpoints.folders.list());
                checkEmpty(latest.folders, name);
                await request(endpoints.folders.remove(name), { method: "DELETE" });
                showToast("已删除", "success");
                refresh();
            });
        }),
        async onSubmit(data) {
            const next = data.n.trim();
            if (!next) throw new Error("请填写目录名称");
            const locked = Boolean(data.protected);
            if (item) {
                const json = { new_name: next };
                if (!toggle.disabled && locked !== item.protected) json.protected = locked;
                const result = await request(endpoints.folders.rename(name), { method: "PUT", json });
                if (folder === name || folder.startsWith(name + "/")) {
                    folder = result.new_name + folder.slice(name.length);
                }
            } else {
                const url = new URL(endpoints.folders.create(next), location.origin);
                if (locked) url.searchParams.set("protected", "true");
                const result = await request(url, { method: "POST" });
                folder = result.name;
            }
            closeDialog();
            showToast(item ? "已保存" : "已新建", "success");
            refresh();
        },
    });

    const toggle = byId("df").elements.namedItem("protected");
    const hint = byId("df").querySelector(".form-help");
    let checked = toggle.checked;
    byId("d-n").oninput = (event) => {
        const next = event.target.value.trim().replaceAll("\\", "/");
        const inherited = item?.inherited_protection ||
            folders.some((entry) => entry.protected && next.startsWith(entry.name + "/"));
        if (!toggle.disabled) checked = toggle.checked;
        toggle.disabled = inherited;
        toggle.checked = inherited || checked;
        hint.hidden = !inherited;
    };
}

function articleRow(article) {
    const date = new Date(article.created_time * 1000).toLocaleDateString("sv-SE").slice(5);
    return `<div class="row item">
        <button class="main" data-act="aedit" data-v="${escapeHtml(article.path)}">
            <span class="two">
                <span class="t">${escapeHtml(article.title)}</span>
                <span class="sub">${types[article.type]} · ${escapeHtml(article.category || "根目录")}</span>
            </span>
            ${article.protected ? icon("lock", "lock") : ""}
            <span class="sub">${escapeHtml(date)}</span>
        </button>
        ${iconButton("adel", "del", "删除", article.path)}
    </div>`;
}

function renderList() {
    const list = byId("list");
    const search = query.trim().toLowerCase();
    const matches = articles.filter((article) => {
        if (kind && article.type !== kind) return false;
        if (folder && !article.path.startsWith(folder + "/")) return false;
        if (!search) return true;
        const contains = (text) => text.toLowerCase().includes(search);
        return [article.title, article.author, article.source, article.dynasty, article.excerpt].some(contains)
            || article.lines.some(contains);
    });
    list.scrollTop = 0;
    list.innerHTML = matches.length ? "" : '<div class="none">没有内容</div>';
    let count = 0;
    function appendBatch() {
        const rows = matches.slice(count, count + 60);
        list.insertAdjacentHTML("beforeend", rows.map(articleRow).join(""));
        count += rows.length;
        if (count >= matches.length) list.onscroll = null;
    }
    list.onscroll = () => {
        if (list.scrollHeight - list.scrollTop - list.clientHeight < 1000) appendBatch();
    };
    appendBatch();
}

export async function loadContent({ panel, active, navigate, reload }) {
    const [data, { folders }] = await Promise.all([
        request(endpoints.articles.list()), request(endpoints.folders.list()),
    ]);
    if (!active()) return;
    articles = data.articles.sort((left, right) => right.created_time - left.created_time);
    if (!folders.some((item) => item.name === folder)) folder = "";

    function render() {
        const kinds = [["", "全部"], ...Object.entries(types)];
        const choices = [["", "全部目录"], ...folders.map((item) =>
            [item.name, item.name + (item.protected ? " 🔒" : "")])];
        panel.innerHTML = `
            <div class="head">
                <h1>内容</h1>
                <div class="seg">${kinds.map(([value, label]) =>
                    `<button class="${kind === value ? "on" : ""}" data-act="kind" data-v="${value}">${label}</button>`
                ).join("")}</div>
                ${searchBox("搜索内容", query)}
                ${menu([["aimp", "批量导入"], ["aexp", "导出"]])}
                ${menu(Object.entries(types).map(([type, label]) => ["anew", label, type]), "新建")}
            </div>
            <div class="pick">
                <select data-pick="fold" aria-label="目录">${options(choices, folder)}</select>
                ${folder ? iconButton("fedit", "edit", "编辑目录", folder) : ""}
                ${iconButton("fadd", "plus", "新建目录")}
            </div>
            <div class="split">
                <div class="col">
                    ${sideRow("fold", "", articles.length, false, !folder)}
                    ${folders.map((item) => sideRow("fold", item.name, item.article_count,
                        item.protected, item.name === folder)).join("")}
                    <button class="add-row" data-act="fadd">新建目录</button>
                </div>
                <div class="col" id="list"></div>
            </div>`;
        byId("q").oninput = (event) => {
            query = event.target.value;
            renderList();
        };
        panel.querySelector("[data-pick=fold]").onchange = (event) => selectFolder(event.target.value);
        renderList();
    }

    function selectFolder(value) {
        folder = value;
        render();
    }

    render();
    return {
        actions: {
            fold: selectFolder,
            kind(value) {
                kind = value;
                render();
            },
            fadd: () => folderDialog(folders, null, reload),
            fedit: (name) => folderDialog(folders, folders.find((item) => item.name === name), reload),
            anew: (type) => navigate("#content/edit", { kind: type }),
            aedit: (path) => navigate("#content/edit/" + encodeURIComponent(path)),
            adel: (path) => deleteArticle(path, articles.find((item) => item.path === path).title, reload),
            aimp: () => openModal("article-import-modal"),
            aexp: openExport,
        },
    };
}
