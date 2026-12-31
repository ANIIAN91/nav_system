import { apiFetch, parseJson } from "./auth-session-20261229.js";
import { endpoints } from "./endpoints.js?v=20261229";
import { showToast } from "../ui/toast.js?v=20261103";

// 撤销时新建的链接会有新标识。排序前重新读取分类，保留删除后新增的链接。
async function restoreLink(link, category, refresh) {
    try {
        const response = await apiFetch(endpoints.links.create(category.name), {
            method: "POST",
            json: { title: link.title, url: link.url, icon: link.icon || null },
        });
        const { link: restored } = await parseJson(response, "撤销失败");
        const { categories } = await parseJson(await apiFetch(endpoints.links.list()), "读取分类失败");
        const current = categories.find((item) => item.name === category.name);
        if (!current) throw new Error("找不到原分类");
        const remaining = new Set(current.links.map((item) => item.id));
        const ids = category.links.map((item) => item.id === link.id ? restored.id : item.id)
            .filter((id) => remaining.delete(id));
        ids.push(...remaining);
        if (ids.length > 1) {
            const sorted = await apiFetch(endpoints.links.batchReorder(), { method: "POST", json: { ids } });
            await parseJson(sorted, "链接已恢复，排序失败");
        }
        showToast(`已恢复「${link.title}」`, "success");
    } catch (error) {
        showToast(error.message, "error");
    } finally {
        await refresh();
    }
}

export async function deleteLinkWithUndo(link, category, refresh) {
    const response = await apiFetch(endpoints.links.detail(link.id), { method: "DELETE" });
    await parseJson(response, "删除失败");
    showToast(`已删除「${link.title}」`, "info", 6000, {
        label: "撤销",
        onClick: () => restoreLink(link, category, refresh),
    });
    await refresh();
}
