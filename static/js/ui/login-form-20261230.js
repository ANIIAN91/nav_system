import {
    apiFetch,
    cleanupLegacyCredentialStorage,
    clearRememberedUsername,
    loadSavedUsername,
    parseJson,
    setRememberedUsername,
} from "../core/auth-session-20261229.js";
import { endpoints } from "../core/endpoints.js?v=20261229";
import { closeModal, openModal } from "./modal.js";

const byId = (id) => document.getElementById(id);

export function openLoginModal() {
    if (byId("login-modal").classList.contains("active")) return;
    const username = loadSavedUsername();
    byId("username").value = username || "";
    byId("remember-credentials").checked = Boolean(username);
    byId("login-error").textContent = "";
    openModal("login-modal");
    byId(username ? "password" : "username").focus();
}

export function initLoginForm(onLogin) {
    cleanupLegacyCredentialStorage();
    const form = byId("login-form");
    const submit = form.querySelector("button[type=submit]");
    byId("login-modal").addEventListener("modal:close", () => {
        byId("password").value = "";
    });
    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        const username = byId("username").value;
        const remember = byId("keep-logged-in").checked;
        byId("login-error").textContent = "";
        try {
            const response = await apiFetch(endpoints.auth.login(), {
                method: "POST",
                json: { username, password: byId("password").value, remember },
                auth: false,
            });
            await parseJson(response, "登录失败");
            if (byId("remember-credentials").checked) setRememberedUsername(username);
            else clearRememberedUsername();
            closeModal("login-modal");
            await onLogin(username);
        } catch (error) {
            byId("login-error").textContent = error.message;
        } finally {
            submit.disabled = false;
        }
    });
}
