import { endpoints } from "../../core/endpoints.js?v=20261229";
import { showToast } from "../../ui/toast.js?v=20261103";
import { escapeHtml, request } from "./common.js";
import { confirmAction } from "./dialogs.js";

const actions = { add: "添加", update: "修改", delete: "删除", move: "移动" };
const targets = { link: "链接", category: "分类", article: "文章", folder: "目录", settings: "设置" };
let selected = "visits";

function logTable(visits, rows) {
    if (!rows.length) return '<div class="none">暂无记录</div>';
    const labels = visits ? ["时间", "IP", "页面"] : ["时间", "操作", "类型", "名称", "详情"];
    return `<table>
        <thead><tr>${labels.map((label) => `<th>${label}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((row) => {
            const cells = visits ? [row.time, row.ip, row.path] : [
                row.time, actions[row.action] || row.action, targets[row.target_type] || row.target_type,
                row.target_name, row.details,
            ];
            return `<tr>${cells.map((cell, index) =>
                `<td class="${index === cells.length - 1 ? "w" : ""}">${escapeHtml(cell)}</td>`
            ).join("")}</tr>`;
        }).join("")}</tbody>
    </table>`;
}

export async function loadLogs({ panel, active, reload }) {
    const visits = selected === "visits";
    const data = await request(visits ? endpoints.logs.visits(200) : endpoints.logs.updates(200));
    if (!active()) return;
    const rows = visits ? data.visits : data.updates;
    panel.innerHTML = `
        <div class="head">
            <h1>记录</h1>
            <div class="seg">
                <button class="${visits ? "on" : ""}" data-act="log" data-v="visits">访问</button>
                <button class="${visits ? "" : "on"}" data-act="log" data-v="ups">更新</button>
            </div>
            <button class="btn btn-danger" data-act="lclear" ${rows.length ? "" : "hidden"}>清空</button>
        </div>
        <div class="scroll">${logTable(visits, rows)}</div>`;
    return {
        actions: {
            log(value) {
                selected = value;
                reload();
            },
            lclear() {
                confirmAction(`清空${visits ? "访问" : "更新"}记录？`, "清空后无法恢复。", "清空", async () => {
                    await request(visits ? endpoints.logs.clearVisits() : endpoints.logs.clearUpdates(), { method: "DELETE" });
                    showToast("已清空", "success");
                    reload();
                });
            },
        },
    };
}
