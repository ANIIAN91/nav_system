// 首页内容区：顶部栏目、展示框，以及它们的开关、排序和宽度
import { refreshLenses } from "./glass-20261229.js";

const TABS = [
    { id: "all", label: "全部" },
    { id: "note", label: "笔记" },
    { id: "poem", label: "诗词" },
];
const PANEL_LABELS = { featured: "首屏诗词", notes: "最近笔记", poem_1: "诗词一", poem_2: "诗词二" };
const PANEL_WIDTHS = [4, 6, 8, 12];
const WIDTH_LABELS = { 4: "三分之一", 6: "一半", 8: "三分之二", 12: "整行" };
// 诗词按固定次序分配给展示框，拖动排序不会改变框里的内容
const POEM_PANELS = ["featured", "poem_1", "poem_2"];
const RECENT_NOTES = 5;
const POEM_PREVIEW_LINES = 6;
const ROW_HEIGHT = 4;
const PANEL_GAP = 24;

const state = {
    layout: null,
    articles: [],
    searchTerm: "",
    editing: false,
    tab: null,
    noteLabel: "笔记",
};
let options = {};
let sortable = null;
let panelObserver = null;
let saveQueue = Promise.resolve();
let layoutRevision = 0;
let savedLayout = null;
let hasUnsavedLayout = false;

function el(tag, className = "", text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    if (tag === "button") element.type = "button";
    return element;
}

function formatDate(timestamp) {
    if (!timestamp) return "";
    return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(timestamp * 1000));
}

export function poemByline(article) {
    return [article.dynasty, article.author].filter(Boolean).join(" ");
}

const tabLabel = (tab) => (tab.id === "note" ? state.noteLabel : tab.label);
const notes = () => state.articles.filter((article) => article.type !== "poem");
const poems = () => state.articles.filter((article) => article.type === "poem");

function createLock(article) {
    const lock = el("span", "lock-mark", "私密");
    lock.hidden = !article.protected;
    return lock;
}

function createNoteRow(article) {
    const row = el("button", "note-row");
    const title = el("span", "note-title", article.title);
    title.appendChild(createLock(article));
    row.appendChild(title);
    if (article.excerpt) row.appendChild(el("span", "note-excerpt", article.excerpt));
    row.appendChild(el("span", "note-date", formatDate(article.created_time)));
    row.addEventListener("click", () => options.openArticle(article));
    return row;
}

function createLines(lines, className) {
    const box = el("span", className);
    lines.forEach((line) => box.appendChild(el("span", "", line)));
    return box;
}

function createPoemCard(article, limit = Infinity) {
    const card = el("button", "poem-card glass frost");
    const title = el("span", "poem-title", article.title);
    title.appendChild(createLock(article));
    card.appendChild(title);
    const byline = poemByline(article);
    if (byline) card.appendChild(el("span", "poem-byline", byline));
    card.appendChild(createLines(article.lines.slice(0, limit), "poem-lines"));
    card.addEventListener("click", () => options.openArticle(article));
    return card;
}

function createFeatured(article) {
    const card = el("button", "featured glass");
    card.dataset.lens = "38";
    card.appendChild(el("span", "featured-title", article.title));
    const byline = poemByline(article);
    if (byline) card.appendChild(el("span", "featured-byline", byline));
    card.appendChild(createLines(article.lines, "featured-verse"));
    card.addEventListener("click", () => options.openArticle(article));
    return card;
}

function createNotesPanel(items) {
    const box = el("section", "notes-panel glass frost");
    box.appendChild(el("h2", "panel-title", `最近${state.noteLabel}`));
    items.slice(0, RECENT_NOTES).forEach((article) => box.appendChild(createNoteRow(article)));
    if (items.length > RECENT_NOTES && state.layout.tabs.note) {
        const more = el("button", "btn btn-secondary notes-more", "查看全部");
        more.addEventListener("click", () => selectTab("note"));
        box.appendChild(more);
    }
    return box;
}

function createEmpty(title, copy = "") {
    const box = el("section", "board-empty glass frost");
    box.appendChild(el("div", "empty-title", title));
    if (copy) box.appendChild(el("div", "empty-copy", copy));
    return box;
}

function createSwitch(label, checked, onChange, disabled = false) {
    const wrapper = el("label", "switch");
    const input = el("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.checked = checked;
    input.disabled = disabled;
    input.addEventListener("change", () => onChange(input.checked));
    wrapper.append(input, el("span", "switch-track"), document.createTextNode(label));
    return wrapper;
}

// 修改后立即显示并依次保存；最后一次保存失败时恢复为服务端的布局
function changeLayout(mutate, focusKey = null) {
    const next = structuredClone(state.layout);
    mutate(next);
    state.layout = next;
    hasUnsavedLayout = true;
    layoutRevision += 1;
    const revision = layoutRevision;
    render();
    if (focusKey) document.querySelector(`[data-focus="${focusKey}"]`)?.focus();
    saveQueue = saveQueue.then(async () => {
        // 连续修改时只提交最后一次
        if (revision !== layoutRevision) return;
        const saved = await options.saveLayout(next);
        if (saved) savedLayout = next;
        // 保存期间又有修改时，以后一次的结果为准
        if (revision !== layoutRevision) return;
        hasUnsavedLayout = false;
        if (!saved) {
            state.layout = savedLayout;
            render();
        }
    });
}

function renderLayoutTools() {
    const container = document.getElementById("layout-tools");
    container.hidden = !state.editing;
    container.replaceChildren();
    if (!state.editing) return;

    const enabledTabs = TABS.filter((tab) => state.layout.tabs[tab.id]);
    const groups = [
        ["栏目", TABS.map((tab) => ({
            key: `tab-${tab.id}`,
            label: tabLabel(tab),
            checked: state.layout.tabs[tab.id],
            // 至少保留一个栏目
            disabled: enabledTabs.length === 1 && enabledTabs[0] === tab,
            apply: (layout, checked) => { layout.tabs[tab.id] = checked; },
        }))],
        ["展示框", Object.keys(PANEL_LABELS).map((id) => ({
            key: `panel-${id}`,
            label: PANEL_LABELS[id],
            checked: state.layout.panels.find((panel) => panel.id === id).visible,
            disabled: false,
            apply: (layout, checked) => { layout.panels.find((panel) => panel.id === id).visible = checked; },
        }))],
    ];
    groups.forEach(([title, items]) => {
        const group = el("fieldset", "layout-group");
        group.appendChild(el("legend", "", title));
        items.forEach((item) => {
            const control = createSwitch(item.label, item.checked, (checked) => {
                changeLayout((layout) => item.apply(layout, checked), item.key);
            }, item.disabled);
            control.querySelector("input").dataset.focus = item.key;
            group.appendChild(control);
        });
        container.appendChild(group);
    });
}

function renderTabs() {
    const container = document.getElementById("board-tabs");
    const enabled = TABS.filter((tab) => state.layout.tabs[tab.id]);
    if (!enabled.some((tab) => tab.id === state.tab)) state.tab = enabled[0].id;

    container.hidden = enabled.length < 2;
    container.style.setProperty("--tab-count", enabled.length);
    container.style.setProperty("--tab-index", enabled.findIndex((tab) => tab.id === state.tab));
    const existing = [...container.querySelectorAll("button")];
    if (existing.map((button) => button.dataset.tab).join() !== enabled.map((tab) => tab.id).join()) {
        existing.forEach((button) => button.remove());
        enabled.forEach((tab) => {
            const button = el("button");
            button.dataset.tab = tab.id;
            button.addEventListener("click", () => selectTab(tab.id));
            container.appendChild(button);
        });
    }
    container.querySelectorAll("button").forEach((button) => {
        button.textContent = tabLabel(TABS.find((tab) => tab.id === button.dataset.tab));
        button.setAttribute("aria-pressed", String(button.dataset.tab === state.tab));
    });
}

function selectTab(tab) {
    state.tab = tab;
    options.clearSearch();
    render();
    window.scrollTo({ top: 0 });
}

function movePanel(id, step) {
    changeLayout((layout) => {
        const visible = layout.panels.filter((panel) => panel.visible);
        const target = visible[visible.findIndex((panel) => panel.id === id) + step];
        if (!target) return;
        const from = layout.panels.findIndex((panel) => panel.id === id);
        const to = layout.panels.findIndex((panel) => panel.id === target.id);
        layout.panels.splice(to, 0, ...layout.panels.splice(from, 1));
    }, `move-${id}`);
}

function setPanelWidth(id, width) {
    changeLayout((layout) => { layout.panels.find((panel) => panel.id === id).width = width; }, `width-${id}`);
}

function createMoveHandle(panel) {
    const handle = el("button", "panel-move", "⠿");
    handle.dataset.focus = `move-${panel.id}`;
    handle.title = "拖动排序";
    handle.setAttribute("aria-label", `拖动${PANEL_LABELS[panel.id]}，也可按方向键移动`);
    handle.addEventListener("keydown", (event) => {
        const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        movePanel(panel.id, step);
    });
    return handle;
}

function createWidthHandle(panel, wrapper) {
    const handle = el("div", "panel-width");
    handle.tabIndex = 0;
    handle.dataset.focus = `width-${panel.id}`;
    handle.title = "拖动调整宽度";
    handle.setAttribute("role", "slider");
    handle.setAttribute("aria-label", `${PANEL_LABELS[panel.id]}宽度`);
    handle.setAttribute("aria-valuemin", "0");
    handle.setAttribute("aria-valuemax", String(PANEL_WIDTHS.length - 1));

    let width = panel.width;
    const show = () => {
        wrapper.style.setProperty("--panel-width", width);
        handle.setAttribute("aria-valuenow", String(PANEL_WIDTHS.indexOf(width)));
        handle.setAttribute("aria-valuetext", WIDTH_LABELS[width]);
    };
    show();

    handle.addEventListener("keydown", (event) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        const next = PANEL_WIDTHS[PANEL_WIDTHS.indexOf(width) + step];
        if (!next) return;
        event.preventDefault();
        setPanelWidth(panel.id, next);
    });
    handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        const left = wrapper.getBoundingClientRect().left;
        const boardWidth = wrapper.parentElement.clientWidth;
        const move = (moveEvent) => {
            const columns = ((moveEvent.clientX - left) / boardWidth) * 12;
            width = PANEL_WIDTHS.reduce((best, item) => (Math.abs(item - columns) < Math.abs(best - columns) ? item : best));
            show();
        };
        const finish = (endEvent) => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", finish);
            handle.removeEventListener("pointercancel", finish);
            if (endEvent.type === "pointercancel") {
                width = panel.width;
                show();
            } else if (width !== panel.width) {
                setPanelWidth(panel.id, width);
            }
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", finish);
        handle.addEventListener("pointercancel", finish);
    });
    return handle;
}

function createCloseButton(panel) {
    const button = el("button", "panel-close", "×");
    button.title = "关闭";
    button.setAttribute("aria-label", `关闭${PANEL_LABELS[panel.id]}`);
    button.addEventListener("click", () => {
        changeLayout((layout) => { layout.panels.find((item) => item.id === panel.id).visible = false; }, `panel-${panel.id}`);
    });
    return button;
}

function panelContents() {
    const contents = {};
    const noteItems = notes();
    if (noteItems.length) contents.notes = createNotesPanel(noteItems);
    const poemItems = poems();
    POEM_PANELS
        .filter((id) => state.layout.panels.find((panel) => panel.id === id).visible)
        .forEach((id, index) => {
            const article = poemItems[index];
            if (article) contents[id] = id === "featured" ? createFeatured(article) : createPoemCard(article, POEM_PREVIEW_LINES);
        });
    return contents;
}

// 按内容高度占用网格行，短框可以排在长框旁边
function measurePanel(content) {
    const panel = content.parentElement;
    if (panel) panel.style.setProperty("--panel-rows", Math.ceil((content.offsetHeight + PANEL_GAP) / ROW_HEIGHT));
    // 诗句放不下时淡出边缘，提示可以横向滚动
    const verse = content.querySelector(".featured-verse");
    verse?.classList.toggle("is-overflowing", verse.scrollWidth > verse.clientWidth + 1);
}

function renderPanels(board) {
    const contents = panelContents();
    const visible = state.layout.panels.filter((panel) => panel.visible);
    const shown = visible.filter((panel) => contents[panel.id] || state.editing);
    if (!shown.length) {
        if (state.editing) board.appendChild(createEmpty("展示框已全部关闭", "用上方开关重新打开。"));
        else if (!state.articles.length) board.appendChild(createEmpty("还没有内容", options.isAuthenticated() ? "在「管理 → 文章管理」中新建笔记或诗词。" : ""));
        return;
    }

    const grid = el("div", "panel-grid");
    shown.forEach((panel) => {
        const wrapper = el("div", "panel");
        wrapper.dataset.panel = panel.id;
        wrapper.style.setProperty("--panel-width", panel.width);
        const content = contents[panel.id] || createEmpty(PANEL_LABELS[panel.id], "有内容后会显示在这里。");
        content.classList.add("panel-content");
        wrapper.appendChild(content);
        if (state.editing) {
            wrapper.append(createMoveHandle(panel), createCloseButton(panel), createWidthHandle(panel, wrapper));
        }
        grid.appendChild(wrapper);
    });
    board.appendChild(grid);
    grid.querySelectorAll(".panel-content").forEach((content) => {
        measurePanel(content);
        panelObserver.observe(content);
    });

    if (state.editing) {
        sortable = new window.Sortable(grid, {
            animation: 180,
            handle: ".panel-move",
            draggable: ".panel",
            ghostClass: "panel-ghost",
            onEnd: () => {
                const order = [...grid.children].map((item) => item.dataset.panel);
                const moved = new Set(order);
                changeLayout((layout) => {
                    // 只重排当前显示的框，已关闭的框保留原位置
                    const byId = new Map(layout.panels.map((panel) => [panel.id, panel]));
                    layout.panels = layout.panels.map((panel) => (moved.has(panel.id) ? byId.get(order.shift()) : panel));
                });
            },
        });
    }
}

function renderList(board, noteItems, poemItems) {
    if (poemItems.length) {
        const grid = el("div", "poem-grid");
        poemItems.forEach((article) => grid.appendChild(createPoemCard(article)));
        board.appendChild(grid);
    }
    if (noteItems.length) {
        const list = el("section", "notes-panel glass frost");
        noteItems.forEach((article) => list.appendChild(createNoteRow(article)));
        board.appendChild(list);
    }
}

export function getMatchingArticles(term = state.searchTerm) {
    if (!term) return [];
    return state.articles.filter((article) => (
        [article.title, article.category, article.path, article.author, article.dynasty, article.excerpt, ...article.lines]
            .some((value) => value && value.toLowerCase().includes(term))
    ));
}

function render() {
    if (!state.layout) return;
    sortable?.destroy();
    sortable = null;
    panelObserver.disconnect();
    renderLayoutTools();
    renderTabs();

    const board = document.getElementById("board");
    board.replaceChildren();
    if (state.searchTerm) {
        const matches = getMatchingArticles();
        if (matches.length) {
            renderList(board, matches.filter((item) => item.type !== "poem"), matches.filter((item) => item.type === "poem"));
        } else {
            board.appendChild(createEmpty("没有匹配的笔记或诗词"));
        }
    } else if (state.tab === "all") {
        renderPanels(board);
    } else {
        const isNote = state.tab === "note";
        const items = isNote ? notes() : poems();
        if (items.length) renderList(board, isNote ? items : [], isNote ? [] : items);
        else board.appendChild(createEmpty(isNote ? `还没有${state.noteLabel}` : "还没有诗词"));
    }
    refreshLenses();
}

export function updateBoard({ layout, ...changes }) {
    Object.assign(state, changes);
    if (layout) {
        savedLayout = layout;
        if (!hasUnsavedLayout) state.layout = layout;
    }
    render();
}

export function initBoard(config) {
    options = config;
    panelObserver = new ResizeObserver((entries) => entries.forEach((entry) => measurePanel(entry.target)));
}
