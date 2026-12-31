import { closeModal, openModal } from "../../ui/modal.js";
import { byId, escapeHtml, options, runAction } from "./common.js";

const modal = byId("dlg");
const form = byId("df");
const triggers = new WeakMap();

function topModal() {
    return [...document.querySelectorAll(".modal.active")].at(-1);
}

function updateFocusScope() {
    const active = topModal();
    document.querySelector(".shell").inert = Boolean(active);
    document.querySelector(".adm-tabs").inert = Boolean(active);
    document.querySelectorAll(".modal.active").forEach((item) => {
        item.inert = item !== active;
    });
}

export function initDialogs() {
    document.querySelectorAll(".modal").forEach((item) => {
        item.addEventListener("modal:open", () => {
            if (!triggers.has(item)) triggers.set(item, document.activeElement);
            updateFocusScope();
            const control = item.querySelector("input:not([type=file]), textarea, select, .foot button");
            (control || item.querySelector(".close")).focus();
        });
        item.addEventListener("modal:close", () => {
            const trigger = triggers.get(item);
            triggers.delete(item);
            item.inert = false;
            updateFocusScope();
            if (trigger?.isConnected && !trigger.disabled && trigger !== document.body) {
                trigger.focus({ preventScroll: true });
            } else {
                const parent = topModal();
                (parent?.querySelector("input:enabled, textarea, button:enabled") || byId("panel")).focus({ preventScroll: true });
            }
        });
        item.addEventListener("click", (event) => {
            if (event.target === item || event.target.closest(".close")) dismiss(item);
        });
    });

    document.addEventListener("keydown", (event) => {
        const active = topModal();
        if (event.key === "Escape") {
            if (active) dismiss(active);
            else closeMenus();
        }
        if (event.key !== "Tab" || !active) return;
        const controls = [...active.querySelectorAll("button, a[href], input, select, textarea")]
            .filter((element) => !element.disabled && !element.closest("[inert]") && element.getClientRects().length);
        const start = controls[0];
        const end = controls.at(-1);
        if (!controls.includes(document.activeElement) || document.activeElement === (event.shiftKey ? start : end)) {
            event.preventDefault();
            (event.shiftKey ? end : start)?.focus();
        }
    });
    document.addEventListener("click", (event) => {
        const menu = event.target.closest(".menu");
        if (event.target.closest(".pop")) menu.querySelector("summary").focus();
        closeMenus(event.target.closest(".pop") ? null : menu);
    }, true);
}

function dismiss(item) {
    if (!item.querySelector('[aria-busy="true"]')) closeModal(item);
}

function closeMenus(except = null) {
    document.querySelectorAll(".menu[open]").forEach((menu) => {
        if (menu !== except) menu.open = false;
    });
}

export function closeDialogs() {
    [...document.querySelectorAll(".modal.active")].reverse().forEach(closeModal);
    closeMenus();
}

export function closeDialog() {
    closeModal(modal);
}

export function dialog({ title, content, submit, danger, remove, extra = "", onSubmit }) {
    byId("dt").textContent = title;
    const footer = submit ? `<div class="foot ${remove ? "" : "r"}">
        ${remove ? '<button type="button" class="btn btn-danger" data-act="ddel">删除</button>' : ""}
        <button type="submit" class="btn ${danger ? "btn-danger" : "btn-primary"}">${submit}</button>
        ${extra}
    </div>` : "";
    form.innerHTML = content + footer;
    form.querySelector("[data-act=ddel]")?.addEventListener("click", (event) => runAction(remove, event.currentTarget));
    form.onsubmit = (event) => {
        event.preventDefault();
        if (!onSubmit || form.getAttribute("aria-busy") === "true") return;
        const data = Object.fromEntries(new FormData(form));
        const controls = [...form.querySelectorAll("button:enabled")];
        form.setAttribute("aria-busy", "true");
        controls.forEach((control) => { control.disabled = true; });
        runAction(() => onSubmit(data, event.submitter?.value)).finally(() => {
            form.removeAttribute("aria-busy");
            controls.forEach((control) => { control.disabled = false; });
        });
    };
    openModal(modal);
}

export function confirmAction(title, message, submit, action) {
    dialog({
        title,
        content: message ? `<p>${escapeHtml(message)}</p>` : "",
        submit,
        danger: true,
        async onSubmit() {
            await action();
            if (modal.classList.contains("active")) closeDialog();
        },
    });
}

export function inputField(name, label, value = "", attributes = "") {
    return `<div class="form-group">
        <label for="d-${name}">${label}</label>
        <input id="d-${name}" name="${name}" value="${escapeHtml(value)}" ${attributes}>
    </div>`;
}

export function selectField(name, label, items, selected) {
    return `<div class="form-group">
        <label for="d-${name}">${label}</label>
        <select id="d-${name}" name="${name}">${options(items, selected)}</select>
    </div>`;
}

export function privacySwitch(checked, inherited = false) {
    return `<div class="form-group">
        <label class="sw">登录后可见
            <input type="checkbox" name="protected" ${checked ? "checked" : ""} ${inherited ? "disabled" : ""}>
        </label>
        <small class="form-help" ${inherited ? "" : "hidden"}>上级目录是私密的</small>
    </div>`;
}
