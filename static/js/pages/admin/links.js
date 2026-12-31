import { endpoints } from "../../core/endpoints.js?v=20261229";
import { deleteLinkWithUndo } from "../../core/link-restore-20261230.js";
import { createLinkIcon, normalizeUrlInput } from "../../ui/link-20261230.js";
import { showToast } from "../../ui/toast.js?v=20261103";
import { exportLinks, importLinks, showBookmarklet } from "./bookmarks.js";
import {
    byId, escapeHtml, icon, iconButton, menu, options, request, runAction, searchBox, sideRow,
} from "./common.js";
import { closeDialog, confirmAction, dialog, inputField, privacySwitch, selectField } from "./dialogs.js";

let selected = "";

async function fetchCategories() {
    // 链接列表允许匿名读取，单独核对会话，避免把过期会话当作没有分类。
    const [data] = await Promise.all([request(endpoints.links.list()), request(endpoints.auth.me())]);
    return data.categories;
}

function linkRow(link, category, searching) {
    let host = link.url;
    try {
        host = new URL(link.url).host || link.url;
    } catch {
        // 历史数据中的无效网址仍可打开编辑。
    }
    const row = document.createElement("div");
    row.className = "row item";
    row.dataset.id = link.id;
    row.innerHTML = `
        ${searching ? "" : `<span class="ib grip" aria-hidden="true">${icon("grip")}</span>`}
        <button class="main" data-act="ledit" data-v="${escapeHtml(link.id)}">
            <span class="two">
                <span class="t">${escapeHtml(link.title)}</span>
                <span class="sub">${escapeHtml(host)}</span>
            </span>
            ${searching ? `<span class="sub side-note">${escapeHtml(category)}</span>` : ""}
        </button>
        ${iconButton("ldel", "del", "删除", link.id)}`;
    row.querySelector(".main").prepend(createLinkIcon(link));
    return row;
}

async function fetchIcon() {
    const url = normalizeUrlInput(byId("d-u").value);
    if (!url) throw new Error("请先填写网址");
    const input = byId("d-i");
    const result = await request(endpoints.favicon.fetch(), { method: "POST", json: { url } });
    if (!result.icon) throw new Error(result.message || "未找到图标");
    input.value = result.icon;
}

export async function loadLinks({ panel, active }) {
    let categories = await fetchCategories();
    if (!active()) return;
    let query = "";
    let listSort;
    let categorySort;
    let revision = 0;
    const categoryByName = (name) => categories.find((category) => category.name === name);

    async function refresh() {
        if (!active()) return;
        const ticket = ++revision;
        try {
            const updated = await fetchCategories();
            if (!active() || ticket !== revision) return;
            categories = updated;
            const trigger = document.activeElement;
            render();
            if (trigger?.dataset.act && !trigger.isConnected) {
                const replacement = [...panel.querySelectorAll("[data-act]")].find((button) =>
                    button.dataset.act === trigger.dataset.act && button.dataset.v === trigger.dataset.v && button.offsetWidth);
                replacement?.focus({ preventScroll: true });
            }
        } catch (error) {
            if (active() && ticket === revision) {
                destroy();
                panel.innerHTML = `<div class="none" role="alert">刷新失败，${escapeHtml(error.message)}<br>
                    <button class="btn" data-act="retry">重试</button></div>`;
            }
        }
    }

    function select(name) {
        selected = name;
        query = "";
        render();
    }

    function destroy() {
        listSort?.destroy();
        categorySort?.destroy();
        listSort = categorySort = null;
    }

    function sortable(container, isCategory) {
        return Sortable.create(container, {
            animation: 160,
            draggable: isCategory ? ".side-row" : ".item",
            handle: isCategory ? ".main" : ".grip",
            delay: isCategory ? 120 : 0,
            delayOnTouchOnly: true,
            onEnd({ oldIndex, newIndex }) {
                if (oldIndex === newIndex) return;
                const ids = [...container.children].map(({ dataset }) => isCategory ? dataset.n : dataset.id);
                const endpoint = isCategory ? endpoints.categories : endpoints.links;
                container.inert = true;
                runAction(async () => {
                    try {
                        await request(endpoint.batchReorder(), { method: "POST", json: { ids } });
                        showToast("顺序已保存", "success");
                    } finally {
                        await refresh();
                    }
                });
            },
        });
    }

    function renderList() {
        const list = byId("list");
        const search = query.trim().toLowerCase();
        listSort?.destroy();
        listSort = null;
        byId("cats").querySelectorAll(".row").forEach((row) => {
            row.classList.toggle("on", !search && row.dataset.n === selected);
        });
        list.replaceChildren();
        list.scrollTop = 0;
        if (!categories.length) {
            list.innerHTML = `<div class="none">请先添加分类<br><button class="btn" data-act="cadd">添加分类</button></div>`;
            return;
        }
        for (const category of categories) {
            if (!search && category.name !== selected) continue;
            for (const link of category.links) {
                if (search && ![link.title, link.url].some((text) => text.toLowerCase().includes(search))) continue;
                list.append(linkRow(link, category.name, Boolean(search)));
            }
        }
        if (!list.childElementCount) {
            list.innerHTML = search ? '<div class="none">没有找到链接</div>' :
                '<div class="none">这个分类还没有链接<br><button class="btn" data-act="ladd">添加链接</button></div>';
        } else if (!search) {
            listSort = sortable(list, false);
        }
    }

    function render() {
        destroy();
        if (!categoryByName(selected)) selected = categories[0]?.name || "";
        const choices = categories.map(({ name, links, auth_required }) =>
            [name, `${name}（${links.length}）${auth_required ? "🔒" : ""}`]);
        panel.innerHTML = `
            <div class="head">
                <h1>链接</h1>${searchBox("搜索链接", query)}
                ${menu([["imp", "导入"], ["exp", "导出"], ["mark", "书签小工具"]])}
                <button class="btn btn-primary" data-act="ladd">添加链接</button>
            </div>
            <div class="pick">
                <select data-pick="cat" aria-label="分类">${options(choices, selected)}</select>
                ${selected ? iconButton("cedit", "edit", "编辑分类", selected) : ""}
                ${iconButton("cadd", "plus", "添加分类")}
            </div>
            <div class="split">
                <div class="col">
                    <div id="cats">${categories.map(({ name, links, auth_required }) =>
                        sideRow("cat", name, links.length, auth_required, name === selected)).join("")}</div>
                    <button class="add-row" data-act="cadd">添加分类</button>
                </div>
                <div class="col" id="list"></div>
            </div>`;
        byId("q").oninput = (event) => {
            query = event.target.value;
            renderList();
        };
        panel.querySelector("[data-pick=cat]").onchange = (event) => select(event.target.value);
        categorySort = sortable(byId("cats"), true);
        renderList();
    }

    function categoryDialog(category) {
        dialog({
            title: category ? "编辑分类" : "添加分类",
            content: inputField("n", "名称", category?.name, "required") + privacySwitch(category?.auth_required ?? true),
            submit: category ? "保存" : "添加",
            remove: category && (() => {
                if (categories.length === 1) throw new Error("至少保留一个分类");
                confirmAction(`删除“${category.name}”？`, `其中的 ${category.links.length} 个链接会一起删除。`, "删除", async () => {
                    await request(endpoints.categories.detail(category.name), { method: "DELETE" });
                    await refresh();
                });
            }),
            async onSubmit(data) {
                const name = data.n.trim();
                if (!name || /[\\/]/.test(name)) throw new Error("请填写有效的分类名称");
                const url = category ? endpoints.categories.detail(category.name) : endpoints.categories.create();
                await request(url, {
                    method: category ? "PUT" : "POST",
                    json: { name, auth_required: Boolean(data.protected) },
                });
                if (!category || selected === category.name) selected = name;
                query = "";
                closeDialog();
                showToast(category ? "已保存" : "已添加", "success");
                await refresh();
            },
        });
    }

    function lookup(id) {
        const category = categories.find((item) => item.links.some((link) => link.id === id));
        return { category, link: category.links.find((item) => item.id === id) };
    }

    function removeLink(id) {
        const { link, category } = lookup(id);
        return deleteLinkWithUndo(link, category, refresh);
    }

    function linkDialog(id) {
        if (!categories.length) {
            showToast("请先添加分类");
            categoryDialog();
            return;
        }
        const { link, category } = id ? lookup(id) : {};
        const url = inputField("u", "网址", link?.url, 'required inputmode="url"');
        const title = inputField("t", "标题", link?.title, link ? "required" : 'placeholder="自动获取"');
        const choices = categories.map(({ name }) => [name, name]);
        const categoryField = selectField("c", "分类", choices, category?.name || selected);
        const iconField = `<div class="form-group">
            <label for="d-i">图标</label>
            <div class="inl">
                <input id="d-i" name="i" value="${escapeHtml(link?.icon)}" placeholder="文件名">
                <button type="button" class="btn" data-act="icon">自动获取</button>
            </div>
        </div>`;
        dialog({
            title: link ? "编辑链接" : "添加链接",
            content: link ? title + url + categoryField + iconField : url + title + categoryField,
            submit: link ? "保存" : "添加",
            extra: link ? "" : '<button type="submit" class="btn add-again" value="again">添加并继续</button>',
            remove: link && (async () => {
                await removeLink(id);
                closeDialog();
            }),
            async onSubmit(data, mode) {
                const url = link && data.u === link.url ? link.url : normalizeUrlInput(data.u);
                const title = data.t.trim();
                if (!url || (link && !title)) throw new Error("请填写完整");
                const checkDuplicate = !link || url !== link.url || data.c !== category.name;
                if (checkDuplicate && categoryByName(data.c).links.some((item) => item.id !== id && item.url === url)) {
                    throw new Error("这个分类里已有该网址");
                }
                if (link) {
                    await request(endpoints.links.detail(id), {
                        method: "PUT", json: { title, url, icon: data.i.trim() || null, category: data.c },
                    });
                } else {
                    await request(endpoints.links.create(data.c), {
                        method: "POST", json: { title: title || null, url, fetch_icon: true },
                    });
                }
                selected = data.c;
                query = "";
                if (mode === "again") {
                    byId("d-u").value = "";
                    byId("d-t").value = "";
                    byId("d-u").focus();
                } else {
                    closeDialog();
                }
                showToast(link ? "已保存" : "已添加", "success");
                await refresh();
            },
        });
    }

    render();
    return {
        destroy,
        actions: {
            cat: select,
            cadd: () => categoryDialog(),
            cedit: (name) => categoryDialog(categoryByName(name)),
            ladd: () => linkDialog(),
            ledit: linkDialog,
            ldel: removeLink,
            icon: fetchIcon,
            imp: () => importLinks(refresh),
            exp: exportLinks,
            mark: showBookmarklet,
        },
    };
}
