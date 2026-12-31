import { endpoints } from "../../core/endpoints.js?v=20261229";
import { showToast } from "../../ui/toast.js?v=20261103";
import { byId, escapeHtml, options, request } from "./common.js";
import { closeDialog, dialog } from "./dialogs.js";

const TIMEZONES = [
    ["Asia/Shanghai", "中国 - 北京时间 (UTC+8)"],
    ["Asia/Tokyo", "日本 - 东京 (UTC+9)"],
    ["Asia/Seoul", "韩国 - 首尔 (UTC+9)"],
    ["Asia/Hong_Kong", "中国 - 香港 (UTC+8)"],
    ["Asia/Taipei", "中国 - 台北 (UTC+8)"],
    ["Asia/Singapore", "新加坡 (UTC+8)"],
    ["Asia/Bangkok", "泰国 - 曼谷 (UTC+7)"],
    ["Asia/Dubai", "阿联酋 - 迪拜 (UTC+4)"],
    ["Europe/London", "英国 - 伦敦 (UTC+0)"],
    ["Europe/Paris", "法国 - 巴黎 (UTC+1)"],
    ["Europe/Berlin", "德国 - 柏林 (UTC+1)"],
    ["Europe/Moscow", "俄罗斯 - 莫斯科 (UTC+3)"],
    ["America/New_York", "美国 - 纽约 (UTC-5)"],
    ["America/Chicago", "美国 - 芝加哥 (UTC-6)"],
    ["America/Denver", "美国 - 丹佛 (UTC-7)"],
    ["America/Los_Angeles", "美国 - 洛杉矶 (UTC-8)"],
    ["America/Toronto", "加拿大 - 多伦多 (UTC-5)"],
    ["America/Vancouver", "加拿大 - 温哥华 (UTC-8)"],
    ["Australia/Sydney", "澳大利亚 - 悉尼 (UTC+10)"],
    ["Australia/Melbourne", "澳大利亚 - 墨尔本 (UTC+10)"],
    ["Pacific/Auckland", "新西兰 - 奥克兰 (UTC+12)"],
];

const SIZES = [["small", "小"], ["medium", "中"], ["large", "大"]];

export function applyBlur(value) {
    document.documentElement.style.setProperty("--modal-blur", `${value}px`);
}

function group(id, label, control) {
    return `<div class="form-group"><label for="s-${id}">${label}</label>${control}</div>`;
}

function range(id, value) {
    return `<input type="range" id="${id}" min="0" max="40" value="${Number(value)}" aria-label="虚化强度">`;
}

export async function loadSettings({ panel, active }) {
    let [settings, { folders }] = await Promise.all([
        request(endpoints.settings.admin()), request(endpoints.folders.list()),
    ]);
    if (!active()) return;
    const directories = new Set(folders.map((item) => item.name));
    const removed = new Set();
    let discarded = false;
    let busy = false;

    function field(id, key, label, choices) {
        const attributes = `id="s-${id}" data-s="${key}"`;
        const value = settings[key];
        return group(id, label, choices
            ? `<select ${attributes}>${options(choices, value)}</select>`
            : `<input ${attributes} value="${escapeHtml(value)}">`);
    }

    const zones = TIMEZONES.some(([name]) => name === settings.timezone)
        ? TIMEZONES : [...TIMEZONES, [settings.timezone, settings.timezone]];
    panel.innerHTML = `
        <div class="head"><h1>设置</h1></div>
        <div class="scroll">
            <div class="set"><h2>站点</h2><div>
                ${field("title", "site_title", "网站标题")}
                ${field("notes", "article_page_title", "笔记栏目标题")}
                ${field("tz", "timezone", "时区", zones)}
                ${field("icp", "icp", "备案号")}
                ${field("copy", "copyright", "版权信息")}
                ${field("gh", "github_url", "GitHub 地址")}
            </div></div>
            <div class="set"><h2>外观</h2><div>
                ${field("size", "link_size", "链接大小", SIZES)}
                ${group("blur", '弹窗背景虚化 <output id="bo" for="s-blur"></output>', `
                    <div class="inl">
                        ${range("s-blur", settings.home_layout.modal_blur)}
                        <button class="btn" data-act="blur">预览</button>
                    </div>`)}
            </div></div>
            <div class="set"><h2>访问权限</h2><div class="form-group">
                <label class="sw">登录后才能看到链接
                    <input type="checkbox" data-s="private_mode" ${settings.private_mode ? "checked" : ""}>
                </label>
                <div class="sw">私密目录
                    <button class="btn" data-act="tofold">${folders.filter((item) => item.protected).length} 个</button>
                </div>
                <div id="other-rules"></div>
            </div></div>
            <div class="set"><h2>同步</h2><div>
                ${group("tok", "API Token", `<div class="inl">
                    <input id="s-tok" readonly>
                    <button class="btn" data-act="tgen">生成</button>
                    <button class="btn" data-act="tcopy" hidden>复制</button>
                </div>`)}
            </div></div>
        </div>
        <div class="bar">
            <span class="sp" role="status"></span>
            <button class="btn btn-primary" data-act="ssave" disabled>保存</button>
        </div>`;

    const controls = [...panel.querySelectorAll("[data-s]")];
    const blur = byId("s-blur");
    const submit = panel.querySelector("[data-act=ssave]");
    const scroll = panel.querySelector(".scroll");

    function renderRules() {
        const paths = settings.protected_article_paths.filter((path) => !directories.has(path));
        const container = byId("other-rules");
        container.hidden = !paths.length;
        container.innerHTML = paths.map((path) => `
            <div class="sw rule">
                <span>${escapeHtml(path)}</span>
                <button class="btn" data-act="rule" data-v="${escapeHtml(path)}">${removed.has(path) ? "恢复" : "移除"}</button>
            </div>`).join("");
    }

    function changes() {
        const updates = {};
        for (const input of controls) {
            const key = input.dataset.s;
            const value = input.type === "checkbox" ? input.checked : input.value;
            if (value !== settings[key]) updates[key] = value;
        }
        return updates;
    }

    const blurChanged = () => Number(blur.value) !== settings.home_layout.modal_blur;
    const dirty = () => !discarded && Boolean(blurChanged() || removed.size || Object.keys(changes()).length);
    function update() {
        const modified = dirty();
        byId("bo").textContent = blur.value;
        applyBlur(blur.value);
        submit.disabled = busy || !modified;
        panel.querySelector(".sp").textContent = modified ? "有未保存的修改" : "";
    }

    function preview() {
        dialog({
            title: "弹窗背景虚化",
            content: `<div class="form-group">${range("pb", blur.value)}</div>`,
            submit: "完成",
            onSubmit: closeDialog,
        });
        byId("pb").oninput = (event) => {
            blur.value = event.target.value;
            update();
        };
    }

    async function save() {
        if (busy || !dirty()) return;
        busy = true;
        scroll.inert = true;
        update();
        try {
            const json = changes();
            if (blurChanged() || removed.size) {
                const latest = await request(endpoints.settings.admin());
                if (blurChanged()) json.home_layout = { ...latest.home_layout, modal_blur: Number(blur.value) };
                if (removed.size) {
                    json.protected_article_paths = latest.protected_article_paths.filter((path) => !removed.has(path));
                }
            }
            const result = await request(endpoints.settings.update(), { method: "PUT", json });
            settings = result.settings;
            for (const input of controls) {
                if (input.type === "checkbox") input.checked = settings[input.dataset.s];
                else input.value = settings[input.dataset.s];
            }
            blur.value = settings.home_layout.modal_blur;
            removed.clear();
            renderRules();
            showToast("已保存", "success");
        } finally {
            busy = false;
            scroll.inert = false;
            update();
        }
    }

    scroll.oninput = update;
    renderRules();
    update();
    return {
        dirty,
        busy: () => busy,
        discard() {
            discarded = true;
            applyBlur(settings.home_layout.modal_blur);
        },
        actions: {
            ssave: save,
            blur: preview,
            rule(path) {
                if (!removed.delete(path)) removed.add(path);
                renderRules();
                update();
            },
            async tgen() {
                const result = await request(endpoints.auth.apiToken(), { method: "POST" });
                if (!active()) return;
                byId("s-tok").value = result.access_token;
                panel.querySelector("[data-act=tcopy]").hidden = false;
                showToast("已生成", "success");
            },
            async tcopy() {
                try {
                    await navigator.clipboard.writeText(byId("s-tok").value);
                    showToast("已复制", "success");
                } catch {
                    byId("s-tok").select();
                    throw new Error("复制失败，请手动复制");
                }
            },
        },
    };
}
