// 随手发：发布一条句子、一首诗词或一篇笔记
import { apiFetch, parseJson } from "../../core/auth-session-20261229.js";
import { endpoints } from "../../core/endpoints.js?v=20261229";
import { closeModal, openModal } from "../../ui/modal.js";
import { showToast } from "../../ui/toast.js?v=20261103";

const UNDO_DURATION = 6000;
const PLACEHOLDERS = {
    quote: "写一句话，回车发布\n可加出处：——作者《出处》",
    poem: "标题\n朝代 作者\n正文",
    note: "标题\n正文",
};
const byId = (id) => document.getElementById(id);

let options = {};
let busy = false;

let kind = "quote";

function setKind(value) {
    kind = value;
    document.querySelectorAll("#compose-kinds [data-kind]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.kind === kind));
    });
    const input = byId("compose-text");
    input.placeholder = PLACEHOLDERS[kind];
    // 句子用回车发布；诗词和笔记需要换行
    input.enterKeyHint = kind === "quote" ? "send" : "enter";
    showError();
    render();
}

function render() {
    const text = byId("compose-text").value.trim();
    const button = byId("compose-submit");
    button.textContent = busy ? "发布中…" : "发布";
    button.disabled = busy || !text;
}

function showError(message = "") {
    byId("compose-error").textContent = message;
}

export function openCompose() {
    const folder = options.getPrivateFolder();
    byId("compose-private-group").hidden = !folder;
    if (!folder) byId("compose-private").checked = false;
    setKind(kind);
    openModal("compose-modal");
    byId("compose-text").focus();
}

function withSuffix(path) {
    return path.replace(/\.md$/, `-${Date.now().toString(36)}.md`);
}

async function request(url, init) {
    try {
        return await apiFetch(url, init);
    } catch {
        throw new Error("网络连接失败，内容还在，请重试");
    }
}

async function undo(path, text, isPrivate, publishedKind) {
    try {
        await parseJson(await request(endpoints.articles.remove(path), { method: "DELETE" }), "撤销失败");
        await options.onChanged();
        byId("compose-text").value = text;
        byId("compose-private").checked = isPrivate;
        kind = publishedKind;
        openCompose();
    } catch (error) {
        showToast(error.message, "error");
    }
}

async function publish() {
    const text = byId("compose-text").value.trim();
    if (busy || !text) return;
    const isPrivate = byId("compose-private").checked;
    const publishedKind = kind;
    busy = true;
    showError();
    render();
    try {
        const form = new FormData();
        form.append("kind", publishedKind);
        // 诗词和笔记中的 --- 在批量导入时是分篇符，这里始终只发一篇
        form.append("text", publishedKind === "quote" ? text : text.replace(/^[ \t]*---[ \t]*$/gm, "***"));
        const preview = await request(endpoints.articles.importPreview(), { method: "POST", body: form });
        if (preview.status === 401) return options.onSessionExpired();
        const { items } = await parseJson(preview, "发布失败");
        if (items.length > 1) throw new Error("句子一次发一条，多行内容请选择诗词或笔记");
        const [item] = items;
        if (item.status === "duplicate") throw new Error("这条内容已经发布过");
        if (item.status === "invalid") throw new Error(item.message === "缺少正文" ? "第一行是标题，请从第二行开始写正文" : item.message || "内容无法发布");

        let path = item.status === "conflict" ? withSuffix(item.path) : item.path;
        if (isPrivate) path = `${options.getPrivateFolder()}/${withSuffix(path.split("/").pop())}`;
        // 写入具体时间，同一天发布的内容按先后排列
        const content = item.content.replace(/^date: .*$/m, `date: ${new Date().toISOString()}`);
        const saved = await request(endpoints.articles.importItems(), { method: "POST", json: { items: [{ path, content }] } });
        if (saved.status === 401) return options.onSessionExpired();
        const result = await parseJson(saved, "发布失败");
        if (result.failed.length) throw new Error(result.failed[0].message);

        byId("compose-form").reset();
        kind = "quote";
        closeModal("compose-modal");
        showToast(isPrivate ? "已私密发布" : "已发布", "success", UNDO_DURATION, { label: "撤销", onClick: () => undo(path, text, isPrivate, publishedKind) });
        await options.onChanged();
    } catch (error) {
        showError(error.message);
    } finally {
        busy = false;
        render();
    }
}

export function initCompose(config) {
    options = config;
    byId("compose-btn").addEventListener("click", options.start);
    byId("compose-kinds").addEventListener("click", (event) => {
        const button = event.target.closest("[data-kind]");
        if (!button || busy) return;
        setKind(button.dataset.kind);
        byId("compose-text").focus();
    });
    byId("compose-text").addEventListener("input", () => { showError(); render(); });
    byId("compose-text").addEventListener("keydown", (event) => {
        // 输入法选词时的回车不发布
        if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        if (kind !== "quote" && !event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        publish();
    });
    byId("compose-form").addEventListener("submit", (event) => {
        event.preventDefault();
        publish();
    });
}
