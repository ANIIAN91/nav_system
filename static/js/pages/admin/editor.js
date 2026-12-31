import { endpoints } from "../../core/endpoints.js?v=20261229";
import { showToast } from "../../ui/toast.js?v=20261103";
import { byId, iconButton, options, request, types } from "./common.js";
import { deleteArticle, selectedFolder, showSavedArticle } from "./content.js";
import { confirmAction } from "./dialogs.js";

const defaultFolders = { note: "notes", poem: "poems", quote: "quotes" };
const fieldLabels = { title: "标题", author: "作者", dynasty: "朝代", source: "出处" };

function filename(text) {
    const clean = text.replace(/[\\/:*?"<>|#\p{Cc}]/gu, "").trim();
    const encoder = new TextEncoder();
    let bytes = 0;
    let stem = "";
    for (const char of clean) {
        bytes += encoder.encode(char).length;
        if (bytes > 180) break;
        stem += char;
    }
    if (!stem || stem.startsWith(".")) throw new Error("文件名不能为空或以点开头，请调整内容");
    return stem.trimEnd() + ".md";
}

function localDate() {
    const date = new Date();
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((part) => String(part).padStart(2, "0")).join("-");
}

function buildFields(type, directory, folderPrivacy) {
    const input = (field) => {
        const label = fieldLabels[field];
        const id = field === "title" ? "et" : "e-" + field;
        return `<input id="${id}" data-field="${field}" placeholder="${label}" aria-label="${label}">`;
    };
    const names = new Set(["", ...folderPrivacy.keys(), directory]);
    const choices = [...names].map((name) => [name, (name || "根目录") + (folderPrivacy.get(name) ? " 🔒" : "")]);
    const primary = type === "quote" ? input("author") : input("title");
    const secondary = type === "poem" ? input("author") + input("dynasty") : input("source");
    return `<div class="inl">
        ${primary}
        <select id="ef" aria-label="目录">${options(choices, directory)}</select>
    </div>
    ${type === "note" ? "" : `<div class="inl">${secondary}</div>`}`;
}

export async function loadEditor({ panel, active, path, newKind, goBack }) {
    const [article, { folders }] = await Promise.all([
        path ? request(endpoints.articles.detail(path)) : null,
        request(endpoints.folders.list()),
    ]);
    if (!active()) return;
    const type = article?.type || newKind;
    const directory = path ? path.split("/").slice(0, -1).join("/") : selectedFolder() || defaultFolders[type];
    const editable = article?.editable_fields !== false;
    const folderPrivacy = new Map(folders.map((item) => [item.name, item.protected]));
    // 单文件规则随文章移动，只有依赖目录保护的文章才可能在移动后公开。
    const privateSource = path && editable && folderPrivacy.get(directory);
    const protectedPaths = privateSource ? (await request(endpoints.settings.admin())).protected_article_paths : [];
    if (!active()) return;
    const label = editable ? "正文" : "全文";
    const title = article?.fields.title || path.split("/").pop();
    panel.innerHTML = `
        <div class="head editor-head">
            ${iconButton("eback", "back", "返回列表")}
            <h1>${path ? "编辑" : "新建"}${types[type]}</h1>
            ${path ? `<a class="btn" href="/?article=${encodeURIComponent(path)}" target="_blank" rel="noopener">查看</a>
                <button class="btn btn-danger" data-act="edel">删除</button>` : ""}
            <button class="btn btn-primary" data-act="esave">${path ? "保存" : "发布"}</button>
        </div>
        <div class="edit">
            ${editable ? buildFields(type, directory, folderPrivacy) : ""}
            <textarea id="ex" aria-label="${label}" placeholder="${label}"></textarea>
        </div>`;
    const body = byId("ex");
    body.value = article?.body || "";
    const inputs = [...panel.querySelectorAll("[data-field]")];
    for (const input of inputs) input.value = article?.fields[input.dataset.field] || "";
    const readFields = () => Object.fromEntries(inputs.map((input) => [input.dataset.field, input.value]));
    // 输入控件会规范化换行，以控件初值作比较，未改动的字段由服务端原样保留。
    const initial = readFields();
    const originalBody = body.value;
    const folder = () => byId("ef")?.value ?? directory;
    const fullPath = (file) => folder() ? folder() + "/" + file : file;
    let saved = false;
    let busy = false;

    function changes() {
        const changes = {};
        if (body.value !== originalBody) changes.body = body.value;
        const fields = Object.entries(readFields()).filter(([key, value]) => value !== initial[key]);
        if (fields.length) changes.fields = Object.fromEntries(fields);
        if (folder() !== directory) changes.new_path = fullPath(path.split("/").pop());
        return changes;
    }

    function create() {
        const fields = readFields();
        for (const key of Object.keys(fields)) fields[key] = fields[key].trim();
        if (type !== "quote" && !fields.title) throw new Error("请填写标题");
        if (!body.value.trim()) throw new Error("请填写正文");
        const name = type === "quote" ? [...body.value.trim().split("\n")[0]].slice(0, 24).join("") : fields.title;
        const frontmatter = { type, ...fields, date: localDate() };
        return request(endpoints.articles.sync(), {
            method: "POST",
            json: { path: fullPath(filename(name)), content: body.value, overwrite: false, frontmatter },
        });
    }

    function finish() {
        saved = true;
        goBack();
    }

    function save() {
        if (busy || saved) return;
        const patch = changes();
        if (path && !Object.keys(patch).length) {
            finish();
            return;
        }
        if (patch.new_path && privateSource && !folderPrivacy.get(folder())
            && !protectedPaths.includes(path) && !protectedPaths.includes(patch.new_path)) {
            confirmAction("移到公开目录？", "移动后，不登录也能看到这篇内容。", "移动", () => submit(patch));
            return;
        }
        return submit(patch);
    }

    async function submit(patch) {
        if (busy || saved) return;
        busy = true;
        const controls = panel.querySelectorAll(".edit input, .edit textarea, .edit select, .head button");
        controls.forEach((control) => { control.disabled = true; });
        try {
            const result = path
                ? await request(endpoints.articles.update(path), { method: "PUT", json: patch })
                : await create();
            if (result.warning) showToast(result.warning, "error", 8000);
            else showToast(path ? "已保存" : "已发布", "success");
            showSavedArticle(folder(), type);
            finish();
        } finally {
            busy = false;
            controls.forEach((control) => { control.disabled = false; });
        }
    }

    return {
        dirty: () => !saved && Object.keys(changes()).length > 0,
        busy: () => busy,
        discard() { saved = true; },
        actions: {
            esave: save,
            edel: () => deleteArticle(path, title, finish),
        },
    };
}
