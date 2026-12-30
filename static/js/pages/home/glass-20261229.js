// 山水背景与玻璃边缘光

// 模糊图不含细节，用较小的画布即可
const BLUR_SCALE = 0.25;
// 卡片后方清晰与柔和画面之间的过渡宽度
const SOFT_EDGE = 90;
// 边缘光的最大半径，更远的卡片不需要更新
const LIGHT_RADIUS = 420;
const SCROLL_IDLE_MS = 140;

const PALETTES = {
    light: {
        sky: ["#8fc0cc", "#c9e0da", "#e7eddc"],
        halo: "rgba(255, 248, 220, 0.85)",
        orb: "#fffbea",
        ridges: [["#86b3bd", "#bdd6cc"], ["#4d91ab", "#9cc7b0"], ["#2478a0", "#67ad91"], ["#17618c", "#3f9076"], ["#0f4a70", "#2b7463"]],
        contour: (step) => `rgba(240, 250, 232, ${0.34 - step * 0.034})`,
        mist: ["rgba(236, 244, 232, 0)", "rgba(236, 244, 232, 0.62)"],
    },
    dark: {
        sky: ["#071722", "#0d2b3a", "#1a4650"],
        halo: "rgba(247, 232, 190, 0.42)",
        orb: "#f8ebc8",
        ridges: [["#1d4a5c", "#1b4450"], ["#17506a", "#175048"], ["#0f4260", "#135245"], ["#0b3047", "#0e4038"], ["#071f2e", "#0a2c2a"]],
        contour: (step) => `rgba(160, 215, 205, ${0.13 - step * 0.012})`,
        mist: ["rgba(120, 175, 180, 0)", "rgba(120, 175, 180, 0.2)"],
    },
};

function createRandom(seed) {
    let value = seed;
    return () => {
        value = (value * 16807) % 2147483647;
        return value / 2147483647;
    };
}

function drawScene() {
    const canvas = document.getElementById("scene");
    const context = canvas?.getContext("2d");
    if (!context) return;

    const width = window.innerWidth;
    const height = window.innerHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const palette = PALETTES[document.documentElement.dataset.theme] || PALETTES.dark;
    const random = createRandom(11);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    context.scale(ratio, ratio);

    const vertical = (top, bottom, colors) => {
        const gradient = context.createLinearGradient(0, top, 0, bottom);
        colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
        return gradient;
    };

    context.fillStyle = vertical(0, height, palette.sky);
    context.fillRect(0, 0, width, height);

    // 窄屏时日月会落在诗句后面，减淡以保证文字清晰
    const narrow = width <= 820;
    const orb = { x: width * (narrow ? 0.6 : 0.8), y: height * 0.25, r: Math.min(width, height) * 0.062 };
    const halo = context.createRadialGradient(orb.x, orb.y, orb.r * 0.6, orb.x, orb.y, orb.r * 6);
    halo.addColorStop(0, palette.halo);
    halo.addColorStop(1, "rgba(255, 248, 220, 0)");
    context.fillStyle = halo;
    context.fillRect(0, 0, width, height);
    context.globalAlpha = narrow ? 0.35 : 1;
    context.fillStyle = palette.orb;
    context.beginPath();
    context.arc(orb.x, orb.y, orb.r, 0, Math.PI * 2);
    context.fill();
    context.globalAlpha = 1;

    palette.ridges.forEach(([top, low], layer) => {
        const base = height * (0.44 + layer * 0.135);
        const amplitude = height * (0.2 - layer * 0.012);
        const count = Math.round(width / (300 - layer * 18)) + 2;
        const peaks = Array.from({ length: count }, (_, index) => ({
            x: (width * (index + random() * 0.8 - 0.4)) / (count - 1),
            h: amplitude * (0.45 + random() * 0.85),
            w: (width / count) * (0.42 + random() * 0.4),
        }));
        const phase = [random() * 9, random() * 9, random() * 9];
        const ridge = (x) => {
            const peak = peaks.reduce((max, p) => Math.max(max, p.h * Math.exp(-((Math.abs(x - p.x) / p.w) ** 1.55))), 0);
            return base - peak - Math.sin(x * 0.021 + phase[0]) * 7 - Math.sin(x * 0.057 + phase[1]) * 3.5 - Math.sin(x * 0.13 + phase[2]) * 1.4;
        };

        context.beginPath();
        context.moveTo(0, height);
        for (let x = 0; x <= width + 4; x += 4) context.lineTo(x, ridge(x));
        context.lineTo(width, height);
        context.closePath();
        context.fillStyle = vertical(base - amplitude, base + height * 0.16, [top, low]);
        context.fill();

        context.save();
        context.clip();
        context.lineWidth = 1;
        for (let step = 1; step < 9; step += 1) {
            context.strokeStyle = palette.contour(step);
            context.beginPath();
            for (let x = 0; x <= width + 6; x += 6) {
                context.lineTo(x, ridge(x) + step * step * 1.5 + step * 6 + Math.sin(x * 0.03 + step) * step * 0.9);
            }
            context.stroke();
        }
        context.fillStyle = vertical(base, base + height * 0.15, palette.mist);
        context.fillRect(0, base - 1, width, height);
        context.restore();
    });
    softenScene(canvas, context);
}

function blurScene(scene, radius, saturation) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    canvas.width = Math.ceil(window.innerWidth * BLUR_SCALE);
    canvas.height = Math.ceil(window.innerHeight * BLUR_SCALE);
    // 先铺一层未模糊的底图，否则边缘会变透明
    context.drawImage(scene, 0, 0, canvas.width, canvas.height);
    context.filter = `blur(${radius * BLUR_SCALE}px) saturate(${saturation})`;
    context.drawImage(scene, 0, 0, canvas.width, canvas.height);
    context.filter = "none";
    return canvas;
}

// 模糊只在绘制背景时计算一次：侧栏使用模糊图，卡片后方的山水直接画得柔和，滚动时不需要重画
function softenScene(scene, context) {
    // 不支持画布滤镜的浏览器（Safari）保留实时模糊
    if (!("filter" in context)) return;
    const width = window.innerWidth;
    const { style, classList } = document.body;
    style.setProperty("--scene-blur", `url(${blurScene(scene, 5, 1.55).toDataURL()})`);
    style.setProperty("--side-x", `${document.getElementById("side").offsetLeft}px`);

    const soft = blurScene(scene, 14, 1.4);
    const softContext = soft.getContext("2d");
    const left = document.querySelector(".board-main").getBoundingClientRect().left;
    const right = document.querySelector(".board-main").getBoundingClientRect().right;
    const mask = softContext.createLinearGradient(0, 0, soft.width, 0);
    const stop = (x, alpha) => mask.addColorStop(Math.min(1, Math.max(0, x / width)), `rgba(0, 0, 0, ${alpha})`);
    stop(left - SOFT_EDGE, left > SOFT_EDGE ? 0 : 1);
    stop(left, 1);
    stop(right, 1);
    stop(right + SOFT_EDGE, right < width - SOFT_EDGE ? 0 : 1);
    softContext.globalCompositeOperation = "destination-in";
    softContext.fillStyle = mask;
    softContext.fillRect(0, 0, soft.width, soft.height);
    context.drawImage(soft, 0, 0, width, window.innerHeight);
    classList.add("has-scene-blur");
}

// 边缘光跟随指针；滚动时暂停，停下后按新位置更新一次
function initPointerLight() {
    const lit = new Set();
    let pointer = null;
    let frame = 0;
    let scrollTimer = 0;

    const update = () => {
        frame = 0;
        if (scrollTimer || !pointer) return;
        const items = [...document.querySelectorAll(".glass")].map((element) => [element, element.getBoundingClientRect()]);
        items.forEach(([element, rect]) => {
            const near = pointer.x > rect.left - LIGHT_RADIUS && pointer.x < rect.right + LIGHT_RADIUS
                && pointer.y > rect.top - LIGHT_RADIUS && pointer.y < rect.bottom + LIGHT_RADIUS
                && rect.bottom > 0 && rect.top < window.innerHeight;
            // 刚离开范围的再更新一次，让光移出卡片
            if (!near && !lit.delete(element)) return;
            if (near) lit.add(element);
            element.style.setProperty("--light-x", `${Math.round(pointer.x - rect.left)}px`);
            element.style.setProperty("--light-y", `${Math.round(pointer.y - rect.top)}px`);
        });
    };
    const schedule = () => { frame ||= requestAnimationFrame(update); };

    window.addEventListener("pointermove", (event) => {
        if (event.pointerType === "touch") return;
        pointer = { x: event.clientX, y: event.clientY };
        schedule();
    }, { passive: true });
    window.addEventListener("scroll", () => {
        window.clearTimeout(scrollTimer);
        scrollTimer = window.setTimeout(() => {
            scrollTimer = 0;
            schedule();
        }, SCROLL_IDLE_MS);
    }, { passive: true });
}

export function initGlass() {
    drawScene();
    new MutationObserver(drawScene).observe(document.documentElement, { attributeFilter: ["data-theme"] });
    let sceneTimer = 0;
    window.addEventListener("resize", () => {
        window.clearTimeout(sceneTimer);
        sceneTimer = window.setTimeout(drawScene, 120);
    });
    initPointerLight();
}
