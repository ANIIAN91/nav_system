import { endpoints } from "../../core/endpoints.js?v=20261229";
import { showToast } from "../../ui/toast.js?v=20261103";
import { byId, request } from "./common.js";
import { closeDialog, dialog, selectField } from "./dialogs.js";

function initBookmarklet() {
    const bookmarklet = document.getElementById('bookmarklet-link');
    if (!bookmarklet) return;
    const addUrl = `${window.location.origin}/?add=`;
    bookmarklet.href = `javascript:(()=>{window.open('${addUrl}'+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title),'nav_add','width=520,height=640')})()`;
    bookmarklet.addEventListener('click', (e) => {
        e.preventDefault();
        showToast('请把按钮拖到浏览器书签栏后再使用', 'info');
    });
}

// 解析浏览器导出的书签 HTML（Netscape Bookmark 格式），按所在文件夹分类
function parseBookmarksHtml(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const categories = new Map();
    doc.querySelectorAll('a[href]').forEach(anchor => {
        const url = (anchor.getAttribute('href') || '').trim();
        if (!/^https?:\/\//i.test(url)) return;
        const folder = anchor.closest('dl')?.parentElement?.querySelector(':scope > h3');
        const rawName = (folder?.textContent || '').trim().replace(/[\/\\]/g, '-');
        const name = rawName.slice(0, 100) || '书签';
        if (!categories.has(name)) categories.set(name, []);
        categories.get(name).push({
            title: (anchor.textContent || '').trim().slice(0, 200) || url,
            url,
        });
    });
    return {
        categories: [...categories].map(([name, links]) => ({ name, auth_required: true, links })),
    };
}


export function showBookmarklet() {
    dialog({
        title: "书签小工具",
        content: `<p class="bookmark-help">把按钮拖到浏览器书签栏，在任意网页点击即可收藏。</p>
            <a id="bookmarklet-link" class="btn btn-secondary" href="#">收藏到导航</a>`,
    });
    initBookmarklet();
}

async function readImportFile(file, format) {
    if (!file?.name) throw new Error("请选择文件");
    if (file.size > 10 * 1024 * 1024) throw new Error("文件过大，最大支持 10 MB");
    if (format === "bookmarks") {
        if (!/\.html?$/i.test(file.name)) throw new Error("请选择浏览器导出的书签 HTML 文件");
        const data = parseBookmarksHtml(await file.text());
        if (!data.categories.length) throw new Error("文件中没有找到 http/https 书签");
        return data;
    }
    if (file.type !== "application/json" && !/\.json$/i.test(file.name)) {
        throw new Error("请选择有效的 JSON 文件");
    }
    try {
        const data = JSON.parse(await file.text());
        const entries = format === "sunpanel" ? data.icons : (data.data ?? data).categories;
        if (Array.isArray(entries)) return data;
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
    }
    throw new Error("文件格式有误，请检查来源");
}

export function importLinks(refresh) {
    const formats = [["bookmarks", "浏览器书签"], ["native", "本站导出文件"], ["sunpanel", "SunPanel"]];
    dialog({
        title: "导入链接",
        content: selectField("format", "来源", formats, "bookmarks") + `
            <div class="form-group"><label class="drop">
                <span id="file-name">选择文件</span>
                <input id="import-file" name="file" type="file" accept=".html,.htm">
            </label></div>`,
        submit: "导入",
        async onSubmit({ file, format }) {
            const data = await readImportFile(file, format);
            const result = await request(endpoints.links.importData(), {
                method: "POST",
                json: { data, format: format === "bookmarks" ? "native" : format },
            });
            closeDialog();
            showToast(result.message, "success");
            await refresh();
        },
    });
    const input = byId("import-file");
    byId("d-format").onchange = (event) => {
        input.accept = event.target.value === "bookmarks" ? ".html,.htm" : ".json";
        input.value = "";
        byId("file-name").textContent = "选择文件";
    };
    input.onchange = () => {
        byId("file-name").textContent = input.files[0]?.name || "选择文件";
    };
}

export async function exportLinks() {
    const data = await request(endpoints.links.exportData());
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `homepage-links-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
}
