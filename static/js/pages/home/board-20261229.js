// 首页内容区：顶部栏目、瀑布流卡片，以及它们的开关、位置和大小
import {
    applyPositions,
    byPosition,
    COLUMNS,
    isDragging,
    measureCells,
    minColumns,
    moveByKey,
    packCards,
    resizeByKey,
    startDrag,
    startResize,
} from "./flow-20261229.js";

const TABS = [
    { id: "all", label: "全部" },
    { id: "note", label: "笔记" },
    { id: "poem", label: "诗词" },
    { id: "quote", label: "句子" },
];
const BATCH = 24;
// 下滑时每帧补充的张数，分散到多帧以免停顿
const MORE_BATCH = 6;
const PRELOAD_PX = 1800;
const POEM_PREVIEW_LINES = 8;
const HIDDEN_LABEL_LENGTH = 12;

const state = {
    layout: null,
    articles: [],
    searchTerm: "",
    editing: false,
    tab: null,
    noteLabel: "笔记",
};
let options = {};
let items = [];
let positions = new Map();
let shownCount = BATCH;
let showHidden = false;
// 拖动结束后浏览器仍会触发一次点击，需要忽略
let ignoreClick = false;
let cardObserver = null;
let endObserver = null;
let boardWidth = 0;
let saveQueue = Promise.resolve();
let layoutRevision = 0;
let savedLayout = null;
let hasUnsavedLayout = false;

const board = () => document.getElementById("board");
const flowElement = () => document.getElementById("flow");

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

// 诗词显示“朝代 作者”，句子显示“作者《出处》”
export function articleByline(article) {
    if (article.type === "quote") return `${article.author || ""}${article.source ? `《${article.source}》` : ""}`;
    return [article.dynasty, article.author].filter(Boolean).join(" ");
}

const tabLabel = (tab) => (tab.id === "note" ? state.noteLabel : tab.label);

// 默认宽度随可用空间变化，同时决定使用哪一份位置记录；boardWidth 每次渲染只读取一次
function defaultColumns() {
    if (boardWidth >= 920) return 4;
    return boardWidth >= 700 ? 6 : COLUMNS;
}
const canResize = () => defaultColumns() < COLUMNS;
const canMove = () => state.editing && state.tab === "all" && !state.searchTerm;

function cardSize(path) {
    const size = canResize() ? state.layout.sizes[path] : null;
    return size ? { w: Math.max(minColumns(boardWidth), size.w), h: size.h } : { w: defaultColumns(), h: 0 };
}

const usesSavedPlaces = () => state.tab === "all" && !state.searchTerm;
const savedPlaces = () => (usesSavedPlaces() ? state.layout.places[defaultColumns()] : null);

export function getMatchingArticles(term = state.searchTerm) {
    if (!term) return [];
    return visibleArticles().filter((article) => (
        [article.title, article.category, article.path, article.author, article.dynasty, article.source, article.excerpt, ...article.lines]
            .some((value) => value && value.toLowerCase().includes(term))
    ));
}

function visibleArticles() {
    const hidden = new Set(state.layout?.hidden);
    return state.articles.filter((article) => !hidden.has(article.path));
}

// 摆放过以后：新内容在最前，摆过的按保存的位置，其余按时间接在后面
function orderedArticles() {
    if (state.searchTerm) return getMatchingArticles();
    const articles = visibleArticles();
    if (state.tab !== "all") return articles.filter((article) => article.type === state.tab);
    // 当前宽度还没有摆放过时，沿用其他宽度的次序
    const { places: allPlaces, known: allKnown } = state.layout;
    const columns = allPlaces[defaultColumns()] ? defaultColumns() : Object.keys(allPlaces)[0];
    const places = allPlaces[columns];
    if (!places) return articles;
    const known = new Set(allKnown[columns]);
    const isNew = (article) => !known.has(article.path);
    const placed = articles.filter((article) => !isNew(article) && places[article.path]);
    placed.sort((a, b) => byPosition(places[a.path], places[b.path]));
    return [...articles.filter(isNew), ...placed, ...articles.filter((article) => !isNew(article) && !places[article.path])];
}

function createLines(lines, className) {
    const box = el("span", className);
    lines.forEach((line) => box.appendChild(el("span", "", line)));
    return box;
}

function createCard(article, size) {
    const card = el("button", `flow-card glass frost is-${article.type}`);
    const body = el("span", "flow-card-body");
    const title = el("span", "flow-card-title", article.title);
    const byline = articleByline(article);
    if (article.type === "quote") {
        body.appendChild(createLines(article.lines, "flow-card-quote"));
        if (byline) body.appendChild(el("span", "flow-card-meta", byline));
    } else if (article.type === "poem") {
        const lines = size.h ? article.lines : article.lines.slice(0, POEM_PREVIEW_LINES);
        body.appendChild(title);
        if (byline) body.appendChild(el("span", "flow-card-meta", byline));
        body.appendChild(createLines(lines, "flow-card-lines"));
        if (lines.length < article.lines.length) body.appendChild(el("span", "flow-card-meta flow-card-more", "展开全文"));
    } else {
        body.appendChild(title);
        if (article.excerpt) body.appendChild(el("span", "flow-card-excerpt", article.excerpt));
        body.appendChild(el("span", "flow-card-meta", formatDate(article.created_time)));
    }
    if (article.protected) (article.type === "quote" ? body.lastElementChild : title).appendChild(el("span", "lock-mark", "私密"));
    card.appendChild(body);
    return card;
}

function createCell(article) {
    const size = cardSize(article.path);
    const cell = el("div", "flow-cell");
    cell.dataset.path = article.path;
    cell.dataset.height = size.h;
    cell.style.setProperty("--w", size.w);
    if (size.h) {
        cell.classList.add("is-sized");
        cell.style.setProperty("--h", `${size.h}px`);
    }
    if (article.type === "poem" && article.lines.length) {
        cell.dataset.lines = article.lines.length;
        cell.dataset.longest = Math.max(...article.lines.map((line) => line.length));
        cell.dataset.titleLength = article.title.length;
    }
    cell.appendChild(createCard(article, size));
    if (state.editing) addCellControls(cell, article);
    return cell;
}

function addControl(cell, tag, className, action, label, text = "") {
    const control = el(tag, className, text);
    control.dataset.action = action;
    if (label) {
        control.title = label;
        control.setAttribute("aria-label", `${label}：${cell.dataset.name}`);
    }
    if (tag === "button") control.dataset.focus = `${action}:${cell.dataset.path}`;
    cell.appendChild(control);
}

function addCellControls(cell, article) {
    cell.dataset.name = article.title;
    if (canMove()) addControl(cell, "button", "flow-knob flow-move", "move", "拖动，或按方向键移动", "⠿");
    addControl(cell, "button", "flow-knob flow-hide", "hide", "隐藏", "×");
    if (!canResize()) return;
    if (state.layout.sizes[article.path]) addControl(cell, "button", "flow-knob flow-reset", "reset", "", "恢复大小");
    addControl(cell, "div", "flow-edge flow-edge-right", "resize-right", "");
    addControl(cell, "div", "flow-edge flow-edge-bottom", "resize-bottom", "");
    addControl(cell, "button", "flow-corner", "resize-corner", "拖动或按方向键调整大小");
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
    if (focusKey) [...document.querySelectorAll("[data-focus]")].find((item) => item.dataset.focus === focusKey)?.focus({ preventScroll: true });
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

// 记录当前所有卡片的位置；此后出现的文章视为新内容
function savePlaces(layout, next) {
    const places = { ...layout.places[defaultColumns()] };
    next.forEach(({ id, c, y }) => { places[id] = { c, y }; });
    layout.places[defaultColumns()] = places;
    const existing = new Set(state.articles.map((article) => article.path));
    layout.known[defaultColumns()] = [...existing];
    // 清理已删除文章的记录
    [...Object.values(layout.places), layout.sizes].forEach((records) => {
        Object.keys(records).forEach((path) => { if (!existing.has(path)) delete records[path]; });
    });
    layout.hidden = layout.hidden.filter((path) => existing.has(path));
}

function resizeCard(path, size, focusKey = null) {
    changeLayout((layout) => {
        layout.sizes[path] = size;
        if (!usesSavedPlaces()) return;
        savePlaces(layout, positions);
        // 与同一行的卡片冲突时优先留在原处
        const place = layout.places[defaultColumns()][path];
        place.y = Math.max(-1, place.y - 0.5);
        place.c = Math.min(place.c, COLUMNS - size.w);
    }, focusKey);
}

function renderLayoutTools() {
    const container = document.getElementById("layout-tools");
    container.hidden = !state.editing;
    container.replaceChildren();
    if (!state.editing) return;

    const enabledTabs = TABS.filter((tab) => state.layout.tabs[tab.id]);
    TABS.forEach((tab) => {
        const control = createSwitch(tabLabel(tab), state.layout.tabs[tab.id], (checked) => {
            changeLayout((layout) => { layout.tabs[tab.id] = checked; }, `tab-${tab.id}`);
            // 至少保留一个栏目
        }, enabledTabs.length === 1 && enabledTabs[0] === tab);
        control.querySelector("input").dataset.focus = `tab-${tab.id}`;
        container.appendChild(control);
    });

    const hiddenPaths = new Set(state.layout.hidden);
    const hidden = state.articles.filter((article) => hiddenPaths.has(article.path));
    const hiddenButton = el("button", "btn btn-secondary", `已隐藏 ${hidden.length}`);
    hiddenButton.id = "layout-hidden";
    hiddenButton.disabled = !hidden.length;
    hiddenButton.setAttribute("aria-expanded", String(showHidden && hidden.length > 0));
    hiddenButton.addEventListener("click", () => {
        showHidden = !showHidden;
        renderLayoutTools();
        document.getElementById("layout-hidden").focus();
    });
    const resetButton = el("button", "btn btn-secondary", "恢复默认");
    resetButton.id = "layout-reset";
    resetButton.addEventListener("click", () => {
        if (!window.confirm("确定恢复默认布局吗？卡片的位置、大小和隐藏设置都会清除。")) return;
        changeLayout((layout) => {
            Object.assign(layout, { places: {}, known: {}, sizes: {}, hidden: [] });
            TABS.forEach((tab) => { layout.tabs[tab.id] = true; });
        });
    });
    container.append(hiddenButton, resetButton);

    if (showHidden && hidden.length) {
        const list = el("div", "layout-hidden-list");
        hidden.forEach((article) => {
            const name = article.title.length > HIDDEN_LABEL_LENGTH ? `${article.title.slice(0, HIDDEN_LABEL_LENGTH)}…` : article.title;
            const button = el("button", "btn btn-secondary", `恢复「${name}」`);
            button.addEventListener("click", () => {
                changeLayout((layout) => { layout.hidden = layout.hidden.filter((path) => path !== article.path); });
            });
            list.appendChild(button);
        });
        container.appendChild(list);
    }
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
    shownCount = BATCH;
    options.clearSearch();
    render();
    window.scrollTo({ top: 0 });
}

function arrange() {
    const flow = flowElement();
    if (!flow || isDragging()) return;
    positions = packCards(cardSpecs([...flow.children]));
    applyPositions(flow, positions);
}

function cardSpecs(cells) {
    const places = savedPlaces();
    return cells.map((cell) => ({
        id: cell.dataset.path,
        w: Number(cell.style.getPropertyValue("--w")),
        r: Number(cell.dataset.rows),
        c: places?.[cell.dataset.path]?.c,
    }));
}

function showCards(count) {
    const flow = flowElement();
    const previous = flow.children.length;
    const cells = items.slice(previous, count).map(createCell);
    flow.append(...cells);
    measureCells(cells);
    cells.forEach((cell) => cardObserver.observe(cell.firstElementChild));
    shownCount = Math.max(shownCount, flow.children.length);
    if (isDragging() || positions.size !== previous) {
        arrange();
        return;
    }
    positions = packCards(cardSpecs(cells), positions);
    applyPositions(flow, positions, null, cells);
}

function showMoreCards() {
    const flow = flowElement();
    if (!flow || isDragging() || flow.children.length >= items.length) return;
    showCards(flow.children.length + MORE_BATCH);
    // 一批不足以填满窗口时继续加载
    requestAnimationFrame(() => {
        if (document.getElementById("board-end")?.getBoundingClientRect().top < window.innerHeight + PRELOAD_PX) showMoreCards();
    });
}

function emptyMessage() {
    if (state.searchTerm) return createEmpty("没有匹配的内容");
    if (!state.articles.length) return createEmpty("还没有内容", options.isAuthenticated() ? "在「管理 → 文章管理」中新建或批量导入。" : "");
    if (state.tab !== "all") return createEmpty(`还没有${tabLabel(TABS.find((tab) => tab.id === state.tab))}`);
    return createEmpty("卡片已全部隐藏", state.editing ? "点上方「已隐藏」可以恢复。" : "");
}

function render() {
    if (!state.layout) return;
    const scrollTop = window.scrollY;
    boardWidth = board().clientWidth;
    cardObserver.disconnect();
    endObserver.disconnect();
    renderLayoutTools();
    renderTabs();

    items = orderedArticles();
    positions = new Map();
    if (items.length) {
        const flow = el("div", canMove() ? "flow is-movable" : "flow");
        flow.id = "flow";
        const end = el("div", "board-end");
        end.id = "board-end";
        board().replaceChildren(flow, end);
        showCards(shownCount);
        endObserver.observe(end);
    } else {
        board().replaceChildren(emptyMessage());
    }
    window.scrollTo({ top: scrollTop, behavior: "instant" });
}

function handleClick(event) {
    if (ignoreClick) {
        ignoreClick = false;
        return;
    }
    const cell = event.target.closest(".flow-cell");
    if (!cell) return;
    const { path } = cell.dataset;
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "hide") changeLayout((layout) => { layout.hidden.push(path); });
    else if (action === "reset") changeLayout((layout) => { delete layout.sizes[path]; });
    else if (!action && event.target.closest(".flow-card")) options.openArticle(state.articles.find((article) => article.path === path));
}

function handlePointerDown(event) {
    ignoreClick = false;
    const cell = event.target.closest(".flow-cell");
    if (!state.editing || !cell || event.button !== 0 || isDragging()) return;
    const flow = flowElement();
    const { path } = cell.dataset;
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action?.startsWith("resize-")) {
        startResize(event, {
            flow,
            cell,
            edge: action.slice("resize-".length),
            size: cardSize(path),
            onEnd: (size) => { if (size && flow.isConnected) resizeCard(path, size); },
        });
        return;
    }
    // 触屏只能从左上角拖动，其余位置留给页面滚动
    const fromCard = !action && event.pointerType !== "touch";
    if (!canMove() || (action !== "move" && !fromCard)) return;
    startDrag(event, {
        flow,
        cell,
        positions,
        onEnd: (next, wasMoved) => {
            if (!wasMoved) return;
            ignoreClick = true;
            window.setTimeout(() => { ignoreClick = false; });
            if (next && flow.isConnected) changeLayout((layout) => savePlaces(layout, next));
            else render();
        },
    });
}

function handleKeyDown(event) {
    const control = event.target.closest(".flow-move, .flow-corner");
    if (!control || !event.key.startsWith("Arrow")) return;
    event.preventDefault();
    const cell = control.closest(".flow-cell");
    const { path } = cell.dataset;
    if (control.dataset.action === "move") {
        const next = moveByKey(positions, path, event.key);
        if (next) changeLayout((layout) => savePlaces(layout, next), control.dataset.focus);
    } else {
        const size = resizeByKey(cell, cardSize(path), event.key);
        if (size) resizeCard(path, size, control.dataset.focus);
    }
}

// 虚化度与布局存在一起，经同一队列保存，避免互相覆盖；返回是否成功
export async function saveModalBlur(value) {
    if (state.layout.modal_blur === value) return true;
    changeLayout((layout) => { layout.modal_blur = value; });
    await saveQueue;
    return savedLayout.modal_blur === value;
}

export function updateBoard({ layout, ...changes }) {
    if (changes.searchTerm !== undefined && changes.searchTerm !== state.searchTerm) shownCount = BATCH;
    Object.assign(state, changes);
    if (layout) {
        savedLayout = layout;
        if (!hasUnsavedLayout) state.layout = layout;
    }
    render();
}

export function initBoard(config) {
    options = config;
    cardObserver = new ResizeObserver((entries) => {
        const cells = entries.filter((entry) => entry.target.isConnected).map((entry) => entry.target.parentElement);
        if (measureCells(cells)) requestAnimationFrame(arrange);
    });
    endObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) showMoreCards();
    }, { rootMargin: `${PRELOAD_PX}px` });

    const container = board();
    container.addEventListener("click", handleClick);
    container.addEventListener("pointerdown", handlePointerDown);
    container.addEventListener("keydown", handleKeyDown);
    // 宽度变化可能改变默认栏数和竖排条件，需要重新生成卡片
    let resizeTimer = 0;
    new ResizeObserver(() => {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => { if (container.clientWidth !== boardWidth && !isDragging()) render(); }, 120);
    }).observe(container);
}
