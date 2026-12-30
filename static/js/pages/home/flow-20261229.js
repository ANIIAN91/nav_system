// 瀑布流：卡片位置计算、尺寸测量，以及拖动和调整大小的手势
// 横向以 12 栏为单位，纵向以 4px 的行为单位

export const COLUMNS = 12;
const ROW_HEIGHT = 4;
const GAP = 22;
const MIN_HEIGHT = 110;
const MAX_HEIGHT = 4000;
const MIN_WIDTH = 200;
const DRAG_THRESHOLD = 5;
// 竖排诗词的最小宽度和字号，放不下时用横排
const VERTICAL_MIN_WIDTH = 480;
const VERTICAL_MIN_FONT = 20;
const VERTICAL_AUTO_LINES = 8;

let dragging = false;
export const isDragging = () => dragging;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const columnWidth = (flow) => (flow.clientWidth + GAP) / COLUMNS;
const overlaps = (a, b) => a.c < b.c + b.w && b.c < a.c + a.w;
export const minColumns = (width) => Math.ceil(MIN_WIDTH / (width / COLUMNS));
export const byPosition = (a, b) => a.y - b.y || a.c - b.c;

// 已指定栏位的卡片贴到上方卡片下面；没有指定的找最靠上、其次最靠左的空位
// existing 为已经排好的位置，只计算新增的卡片
export function packCards(cards, existing = new Map()) {
    const placed = [...existing.values()].sort((a, b) => a.y - b.y);
    const positions = new Map(existing);
    cards.forEach((card) => {
        const w = Math.min(COLUMNS, card.w);
        let best = null;
        if (card.c !== undefined) {
            const slot = { c: clamp(card.c, 0, COLUMNS - w), w };
            best = { ...slot, y: placed.reduce((y, other) => (overlaps(slot, other) ? Math.max(y, other.y + other.r) : y), 0) };
        } else {
            for (let c = 0; c <= COLUMNS - w; c += 1) {
                const slot = { c, w };
                let y = 0;
                // placed 按 y 排序，遇到足够大的空隙即可停止
                for (const other of placed) {
                    if (other.y >= y + card.r) break;
                    if (overlaps(slot, other)) y = Math.max(y, other.y + other.r);
                }
                if (!best || y < best.y) best = { ...slot, y };
            }
        }
        const position = { id: card.id, r: card.r, ...best };
        let index = placed.length;
        while (index && placed[index - 1].y > position.y) index -= 1;
        placed.splice(index, 0, position);
        positions.set(card.id, position);
    });
    return positions;
}

export function applyPositions(flow, positions, skipId = null, cells = [...flow.children]) {
    cells.forEach((cell) => {
        const position = positions.get(cell.dataset.path);
        if (!position || position.id === skipId) return;
        cell.style.setProperty("--c", position.c);
        cell.style.setProperty("--y", position.y);
    });
    const bottom = [...positions.values()].reduce((max, position) => Math.max(max, position.y + position.r), 0);
    flow.style.height = `${bottom * ROW_HEIGHT}px`;
}

// 诗词字号由卡片宽高决定，保证竖排时最长一行完整显示
function poemLayout(cell) {
    const { longest, titleLength } = cell.dataset;
    const height = Number(cell.dataset.height);
    const lines = Number(cell.dataset.lines);
    const width = cell.clientWidth;
    const byHeight = height ? (height - 84) / Math.max(longest * 1.14, titleLength * 1.46) : 26;
    const byWidth = (width - 160) / (lines * 2 + 3);
    const font = Math.floor(Math.min(height ? 40 : 26, byHeight, byWidth));
    const vertical = (height > 0 || lines <= VERTICAL_AUTO_LINES) && width >= VERTICAL_MIN_WIDTH && font >= VERTICAL_MIN_FONT;
    return { cell, font, vertical };
}

// 按内容更新卡片占用的行数，返回是否有变化；先集中读取再集中写入，避免逐张触发重排
export function measureCells(cells) {
    cells.filter((cell) => cell.dataset.lines).map(poemLayout).forEach(({ cell, font, vertical }) => {
        cell.classList.toggle("is-vertical", vertical);
        cell.style.setProperty("--poem-size", `${font}px`);
    });
    const sizes = cells.map((cell) => {
        const card = cell.firstElementChild;
        const body = card.firstElementChild;
        return {
            cell,
            rows: Math.ceil((card.offsetHeight + GAP) / ROW_HEIGHT),
            clipped: Number(cell.dataset.height) > 0 && body.scrollHeight > body.clientHeight + 2,
        };
    });
    let changed = false;
    sizes.forEach(({ cell, rows, clipped }) => {
        changed ||= rows !== Number(cell.dataset.rows);
        cell.dataset.rows = rows;
        cell.style.setProperty("--rows", rows);
        cell.classList.toggle("is-clipped", clipped);
    });
    return changed;
}

function insertCard(others, index, card) {
    return packCards([...others.slice(0, index), card, ...others.slice(index)]);
}

// 朝窗口上下边缘拖动并靠近时滚动页面；起点就在边缘附近时，反方向拖动不滚动
function scrollNearEdge(y, startY) {
    let distance = 0;
    if (y < 100 && y < startY) distance = y - 100;
    else if (y > window.innerHeight - 90 && y > startY) distance = y - window.innerHeight + 90;
    if (distance) window.scrollBy(0, distance / 5);
}

function trackPointer(event, { onMove, onEnd }) {
    const { pointerId } = event;
    const move = (next) => {
        if (next.pointerId === pointerId) onMove(next);
    };
    const end = (next) => {
        if (next.pointerId !== pointerId) return;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        onEnd(next.type === "pointerup");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
}

function createOutline(parent) {
    const outline = document.createElement("div");
    outline.className = "flow-outline";
    parent.appendChild(outline);
    return outline;
}

// 卡片跟随指针，其他卡片让位；onEnd 收到新位置，取消或没有移动时收到 null
export function startDrag(event, { flow, cell, positions, onEnd }) {
    const id = cell.dataset.path;
    const card = positions.get(id);
    const others = [...positions.values()].filter((other) => other.id !== id).sort(byPosition);
    const settled = packCards(others);
    const column = columnWidth(flow);
    const start = { x: event.clientX, y: event.clientY, scroll: window.scrollY };
    let pointer = { x: start.x, y: start.y };
    let active = false;
    let target = "";
    let result = null;
    let outline = null;

    const update = () => {
        if (!active) return;
        scrollNearEdge(pointer.y, start.y);
        const dx = pointer.x - start.x;
        const dy = pointer.y - start.y + window.scrollY - start.scroll;
        cell.style.translate = `${dx}px ${dy}px`;

        const moved = { ...card, c: clamp(Math.round(card.c + dx / column), 0, COLUMNS - card.w) };
        const top = card.y + dy / ROW_HEIGHT;
        let index = 0;
        others.forEach((other, order) => {
            const position = settled.get(other.id);
            if (overlaps(position, moved) && position.y + position.r / 2 < top) index = order + 1;
        });
        if (target !== `${moved.c},${index}`) {
            target = `${moved.c},${index}`;
            result = insertCard(others, index, moved);
            applyPositions(flow, result, id);
            const slot = result.get(id);
            Object.assign(outline.style, {
                left: `${slot.c * column}px`,
                top: `${slot.y * ROW_HEIGHT}px`,
                width: `${slot.w * column - GAP}px`,
                height: `${slot.r * ROW_HEIGHT - GAP}px`,
            });
        }
        requestAnimationFrame(update);
    };

    trackPointer(event, {
        onMove: (next) => {
            pointer = { x: next.clientX, y: next.clientY };
            if (active || Math.hypot(pointer.x - start.x, pointer.y - start.y) <= DRAG_THRESHOLD) return;
            active = true;
            dragging = true;
            document.body.classList.add("is-dragging");
            cell.classList.add("is-floating");
            outline = createOutline(flow);
            update();
        },
        onEnd: (completed) => {
            const wasActive = active;
            active = false;
            dragging = false;
            if (wasActive) {
                document.body.classList.remove("is-dragging");
                outline.remove();
            }
            onEnd(completed && wasActive ? result : null, wasActive);
        },
    });
}

// 拖动时只显示新大小的外框，松手才应用；edge 为 right、bottom 或 corner
export function startResize(event, { flow, cell, edge, size, onEnd }) {
    event.preventDefault();
    const box = cell.firstElementChild.getBoundingClientRect();
    const column = columnWidth(flow);
    const startScroll = window.scrollY;
    const next = { w: size.w, h: Math.round(box.height) };
    let pointer = { x: event.clientX, y: event.clientY };
    let active = true;
    let moved = false;
    const outline = createOutline(cell);

    const measure = () => {
        if (edge !== "bottom") next.w = clamp(Math.round((pointer.x - box.left + GAP) / column), minColumns(flow.clientWidth), COLUMNS);
        if (edge !== "right") next.h = clamp(Math.round(pointer.y - box.top + window.scrollY - startScroll), MIN_HEIGHT, MAX_HEIGHT);
    };
    const update = () => {
        if (!active) return;
        if (moved) {
            if (edge !== "right") scrollNearEdge(pointer.y, event.clientY);
            measure();
        }
        outline.style.width = `${next.w * column - GAP}px`;
        outline.style.height = `${next.h}px`;
        requestAnimationFrame(update);
    };
    dragging = true;
    update();

    trackPointer(event, {
        onMove: (move) => {
            pointer = { x: move.clientX, y: move.clientY };
            moved = true;
        },
        onEnd: (completed) => {
            active = false;
            dragging = false;
            outline.remove();
            if (moved) measure();
            // 只改宽度时保留原来的高度设置
            onEnd(completed && moved ? { w: next.w, h: edge === "right" ? size.h : next.h } : null);
        },
    });
}

export function resizeByKey(cell, size, key) {
    const flow = cell.parentElement;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[key];
    if (!step) return null;
    const [columns, height] = step;
    return {
        w: clamp(size.w + columns, minColumns(flow.clientWidth), COLUMNS),
        h: height ? clamp(cell.firstElementChild.offsetHeight + height, MIN_HEIGHT, MAX_HEIGHT) : size.h,
    };
}

// 方向键移动：上下与相邻卡片换位，左右移动一栏
export function moveByKey(positions, id, key) {
    const card = positions.get(id);
    const others = [...positions.values()].filter((other) => other.id !== id).sort(byPosition);
    if (key === "ArrowLeft" || key === "ArrowRight") {
        const c = card.c + (key === "ArrowLeft" ? -1 : 1);
        if (c < 0 || c > COLUMNS - card.w) return null;
        return insertCard(others, others.filter((other) => byPosition(other, card) < 0).length, { ...card, c });
    }
    if (key === "ArrowUp") {
        const index = others.findLastIndex((other) => overlaps(other, card) && other.y < card.y);
        return index < 0 ? null : insertCard(others, index, card);
    }
    if (key === "ArrowDown") {
        const index = others.findIndex((other) => overlaps(other, card) && other.y > card.y);
        return index < 0 ? null : insertCard(others, index + 1, card);
    }
    return null;
}
