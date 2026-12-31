// 笔记、诗词、句子的批量导入和导出
import { apiFetch, parseJson } from "../../core/auth-session-20261229.js";
import { endpoints } from "../../core/endpoints.js?v=20261229";
import { closeModal, openModal } from "../../ui/modal.js";
import { showToast } from "../../ui/toast.js?v=20261103";
import { articleByline } from "../../core/article-byline-20261230.js";

const TYPE_LABELS = { note: "笔记", poem: "诗词", quote: "句子" };
const EXAMPLES = {
    quote: "一行一条，出处可以不写：\n行到水穷处，坐看云起时。——王维《终南别业》\n天行健，君子以自强不息。——《周易》",
    poem: "每首之间用单独一行 --- 隔开：\n登鹳雀楼\n唐 王之涣\n白日依山尽，黄河入海流。\n欲穷千里目，更上一层楼。\n---\n下一首标题\n朝代 作者\n正文",
    note: "每篇之间用单独一行 --- 隔开，第一行是标题：\n周末的计划\n上午整理照片，下午去图书馆。\n---\n下一篇标题\n正文",
};
const STATUS_LABELS = { new: "可导入", duplicate: "内容重复" };
const CONFLICT_MODES = [["skip", "跳过"], ["rename", "另存一份"], ["overwrite", "覆盖原文"]];
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const state = { kind: "quote", files: [], items: [], busy: false };
let options = {};
let previewTimer = 0;
let previewRevision = 0;

const byId = (id) => document.getElementById(id);

function el(tag, className = "", text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

const selectedItems = () => state.items.filter((item) => item.mode !== "skip");

function renderSummary(message = "") {
    const count = selectedItems().length;
    const button = byId("import-submit");
    byId("import-summary").textContent = message || (state.items.length ? `共 ${state.items.length} 条，将导入 ${count} 条` : "");
    button.textContent = count ? `导入 ${count} 条` : "导入";
    button.disabled = state.busy || !count;
}

function createStatus(item, checkbox) {
    if (item.status !== "conflict") {
        const status = el("span", `import-status${item.status === "new" ? " is-ok" : ""}`, STATUS_LABELS[item.status] || item.message);
        return status;
    }
    const select = el("select", "import-mode");
    select.setAttribute("aria-label", `已有同名文章：${item.title}`);
    CONFLICT_MODES.forEach(([value, label]) => select.add(new Option(value === "skip" ? `同名，${label}` : label, value)));
    select.addEventListener("change", () => {
        item.mode = select.value;
        checkbox.checked = item.mode !== "skip";
        renderSummary();
    });
    checkbox.addEventListener("change", () => { select.value = item.mode; });
    return select;
}

function createItemRow(item) {
    const row = el("li", "import-item");
    const checkbox = el("input");
    checkbox.type = "checkbox";
    checkbox.checked = item.mode !== "skip";
    checkbox.disabled = item.status === "duplicate" || item.status === "invalid";
    checkbox.setAttribute("aria-label", `导入：${item.title}`);
    checkbox.addEventListener("change", () => {
        // 勾选同名文章时默认另存，不覆盖
        if (checkbox.checked) item.mode = item.status === "conflict" ? "rename" : "create";
        else item.mode = "skip";
        renderSummary();
    });
    const text = el("div", "import-item-text");
    text.appendChild(el("span", "import-item-title", item.title));
    const details = [TYPE_LABELS[item.type], articleByline(item), item.protected ? "私密" : "", item.status === "invalid" ? "" : item.message];
    text.appendChild(el("span", "import-item-meta", details.filter(Boolean).join(" · ")));
    row.append(checkbox, text, createStatus(item, checkbox));
    return row;
}

function renderItems() {
    byId("import-items").replaceChildren(...state.items.map(createItemRow));
    renderSummary();
}

function renderFiles() {
    const container = byId("import-files");
    container.replaceChildren(...state.files.map((file) => {
        const chip = el("button", "btn btn-secondary", `${file.name} ×`);
        chip.type = "button";
        chip.setAttribute("aria-label", `移除 ${file.name}`);
        chip.addEventListener("click", () => {
            state.files = state.files.filter((other) => other !== file);
            renderFiles();
            loadPreview();
        });
        return chip;
    }));
}

async function loadPreview() {
    window.clearTimeout(previewTimer);
    previewRevision += 1;
    const revision = previewRevision;
    byId("import-retry").hidden = true;
    const text = byId("import-text").value;
    state.items = [];
    if (!text.trim() && !state.files.length) {
        renderItems();
        return;
    }
    if (state.files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_BYTES) {
        renderItems();
        renderSummary("文件总大小不能超过 50 MB");
        return;
    }

    const body = new FormData();
    body.set("kind", state.kind);
    body.set("text", text);
    state.files.forEach((file) => body.append("files", file));
    renderSummary("正在识别…");
    try {
        const data = await parseJson(await apiFetch(endpoints.articles.importPreview(), { method: "POST", body }), "识别失败");
        if (revision !== previewRevision) return;
        state.items = data.items.map((item) => ({ ...item, mode: item.status === "new" ? "create" : "skip" }));
        renderItems();
    } catch (error) {
        if (revision !== previewRevision) return;
        renderItems();
        renderSummary(error.message);
        byId("import-retry").hidden = false;
    }
}

function schedulePreview() {
    // 输入变化后旧结果立即失效，避免导入与文本不一致的内容
    previewRevision += 1;
    state.items = [];
    renderItems();
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(loadPreview, 300);
}

function setKind(kind) {
    state.kind = kind;
    document.querySelectorAll("#import-kinds [data-kind]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.kind === kind));
    });
    byId("import-text").placeholder = EXAMPLES[kind];
}

function setBusy(busy) {
    state.busy = busy;
    byId("import-submit").setAttribute("aria-busy", String(busy));
    byId("article-import-modal").querySelectorAll("input, select, textarea, .import-kinds button, #import-files button").forEach((control) => {
        control.toggleAttribute("inert", busy);
    });
    renderSummary(busy ? "正在导入…" : "");
}

async function submitImport() {
    const items = selectedItems();
    const overwriteCount = items.filter((item) => item.mode === "overwrite").length;
    if (state.busy || !items.length) return;
    if (overwriteCount && !window.confirm(`将覆盖 ${overwriteCount} 篇已有文章，原文无法恢复。确定继续吗？`)) return;

    setBusy(true);
    try {
        const response = await apiFetch(endpoints.articles.importItems(), {
            method: "POST",
            json: { items: items.map(({ path, content, mode }) => ({ path, content, mode })) },
        });
        const result = await parseJson(response, "导入失败");
        await options.onImported();
        const total = result.created + result.overwritten;
        if (result.failed.length) {
            const [first] = result.failed;
            showToast(`已导入 ${total} 条，${result.failed.length} 条失败：${first.path} ${first.message}`, "error", 8000);
            setBusy(false);
            await loadPreview();
            return;
        }
        showToast(`已导入 ${total} 条`, "success");
        setBusy(false);
        resetImport();
        closeModal("article-import-modal");
    } catch (error) {
        setBusy(false);
        showToast(`导入失败: ${error.message}`, "error");
    }
}

function resetImport() {
    window.clearTimeout(previewTimer);
    previewRevision += 1;
    byId("import-text").value = "";
    state.files = [];
    state.items = [];
    renderFiles();
    renderItems();
}

function exportSelection() {
    const folder = byId("export-folder").value;
    return {
        types: [...document.querySelectorAll("#export-types input:checked")].map((input) => input.value),
        folder: folder === "*" ? null : folder,
        include_protected: byId("export-protected").checked,
    };
}

// 与服务端的筛选规则一致，只用于显示数量
function matchesSelection(article, { types, folder, include_protected: includeProtected }) {
    const category = article.category || "";
    return types.includes(article.type)
        && (includeProtected || !article.protected)
        && (folder === null || category === folder || Boolean(folder && category.startsWith(`${folder}/`)));
}

function renderExportCount() {
    const selection = exportSelection();
    const count = options.getArticles().filter((article) => matchesSelection(article, selection)).length;
    byId("export-submit").textContent = count ? `导出 ${count} 篇` : "导出";
    const submit = byId("export-submit");
    submit.disabled = !count || submit.getAttribute("aria-busy") === "true";
}

export function openExport() {
    const folders = new Set();
    options.getArticles().forEach(({ category }) => {
        const parts = (category || "").split("/").filter(Boolean);
        parts.forEach((_, index) => folders.add(parts.slice(0, index + 1).join("/")));
        if (!parts.length) folders.add("");
    });
    byId("export-folder").replaceChildren(
        new Option("全部目录", "*"),
        ...[...folders].sort((a, b) => a.localeCompare(b, "zh-CN")).map((folder) => new Option(folder || "未分类", folder)),
    );
    byId("export-folder").value = options.getFolder() && folders.has(options.getFolder()) ? options.getFolder() : "*";
    byId("export-protected").checked = false;
    renderExportCount();
    openModal("article-export-modal");
}

async function submitExport() {
    const button = byId("export-submit");
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
        const response = await apiFetch(endpoints.articles.exportItems(), { method: "POST", json: exportSelection() });
        if (!response.ok) await parseJson(response, "导出失败");
        const url = URL.createObjectURL(await response.blob());
        const link = el("a");
        link.href = url;
        link.download = `articles-${new Date().toLocaleDateString("sv-SE")}.zip`;
        link.click();
        URL.revokeObjectURL(url);
        closeModal("article-export-modal");
    } catch (error) {
        showToast(`导出失败: ${error.message}`, "error");
    } finally {
        button.removeAttribute("aria-busy");
        renderExportCount();
    }
}

export function initTransfer(config) {
    options = config;
    setKind(state.kind);
    renderItems();
    byId("import-kinds").addEventListener("click", (event) => {
        const button = event.target.closest("[data-kind]");
        if (!button) return;
        setKind(button.dataset.kind);
        loadPreview();
    });
    byId("import-text").addEventListener("input", schedulePreview);
    byId("import-file-input").addEventListener("change", (event) => {
        state.files.push(...event.target.files);
        event.target.value = "";
        renderFiles();
        loadPreview();
    });
    byId("import-retry").addEventListener("click", loadPreview);
    byId("import-submit").addEventListener("click", submitImport);

    byId("article-export-form").addEventListener("change", renderExportCount);
    byId("article-export-form").addEventListener("submit", (event) => {
        event.preventDefault();
        submitExport();
    });
}
