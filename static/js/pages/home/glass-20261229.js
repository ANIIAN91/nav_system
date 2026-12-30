// 玻璃材质与山水背景

// Chromium 才支持在 backdrop-filter 中引用 SVG 滤镜，其他浏览器使用普通模糊
const SUPPORTS_LENS = /Chrome\//.test(navigator.userAgent);
const SVG_NS = "http://www.w3.org/2000/svg";

const SCENE_BLUR_SCALE = 0.25;

let lensDefs = null;
let lensCounter = 0;
let lensObserver = null;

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
    updateSceneBlur(canvas);
}

// 卡片背后只有固定的山水图，预先模糊一次供所有卡片共用，避免滚动时逐张实时模糊
function updateSceneBlur(scene) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    // 不支持画布滤镜的浏览器（Safari）保留实时模糊
    if (!("filter" in context)) return;
    canvas.width = Math.ceil(window.innerWidth * SCENE_BLUR_SCALE);
    canvas.height = Math.ceil(window.innerHeight * SCENE_BLUR_SCALE);
    // 先铺一层未模糊的底图，否则边缘会变透明
    context.drawImage(scene, 0, 0, canvas.width, canvas.height);
    context.filter = `blur(${22 * SCENE_BLUR_SCALE}px) saturate(1.6)`;
    context.drawImage(scene, 0, 0, canvas.width, canvas.height);
    document.body.style.setProperty("--scene-blur", `url(${canvas.toDataURL()})`);
    document.body.classList.add("has-scene-blur");
}

// 位移图：中性灰处不偏移，越靠近边缘，背景取样越向内弯折
function createDisplacementMap(width, height, radius, bezel) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    const image = context.createImageData(width, height);
    const halfWidth = width / 2;
    const halfHeight = height / 2;

    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const dx = x + 0.5 - halfWidth;
            const dy = y + 0.5 - halfHeight;
            const cornerX = Math.abs(dx) - halfWidth + radius;
            const cornerY = Math.abs(dy) - halfHeight + radius;
            let normalX = 0;
            let normalY = 0;
            let distance;
            if (cornerX > 0 && cornerY > 0) {
                const length = Math.hypot(cornerX, cornerY);
                distance = length - radius;
                normalX = cornerX / length;
                normalY = cornerY / length;
            } else if (cornerX > cornerY) {
                distance = cornerX - radius;
                normalX = 1;
            } else {
                distance = cornerY - radius;
                normalY = 1;
            }
            const strength = distance > 0 ? 0 : Math.max(0, 1 + distance / bezel) ** 2;
            const offset = (y * width + x) * 4;
            image.data[offset] = 128 - Math.sign(dx) * normalX * strength * 127;
            image.data[offset + 1] = 128 - Math.sign(dy) * normalY * strength * 127;
            image.data[offset + 2] = 128;
            image.data[offset + 3] = 255;
        }
    }
    context.putImageData(image, 0, 0);
    return canvas.toDataURL();
}

function svgElement(name, attributes) {
    const element = document.createElementNS(SVG_NS, name);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
    return element;
}

function updateLens(element) {
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const size = `${width}x${height}`;
    if (!width || !height || element.dataset.lensSize === size) return;
    element.dataset.lensSize = size;

    if (!element.dataset.lensId) {
        lensCounter += 1;
        element.dataset.lensId = `lens-${lensCounter}`;
    }
    const id = element.dataset.lensId;
    const bezel = Number(element.dataset.lens);
    const radius = Math.min(parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0, width / 2, height / 2);
    const box = { x: 0, y: 0, width, height };
    const filter = svgElement("filter", {
        id,
        ...box,
        filterUnits: "userSpaceOnUse",
        primitiveUnits: "userSpaceOnUse",
        "color-interpolation-filters": "sRGB",
    });
    filter.append(
        svgElement("feImage", { href: createDisplacementMap(width, height, radius, bezel), ...box, result: "map" }),
        svgElement("feDisplacementMap", { in: "SourceGraphic", in2: "map", scale: bezel * 1.9, xChannelSelector: "R", yChannelSelector: "G" }),
    );
    document.getElementById(id)?.remove();
    lensDefs.appendChild(filter);
    element.style.setProperty("--lens", `url(#${id})`);
}

// 为新渲染的 [data-lens] 元素启用折射，并清理已移除元素的滤镜
export function refreshLenses() {
    if (!SUPPORTS_LENS || !lensObserver) return;
    lensObserver.disconnect();
    const active = new Set();
    document.querySelectorAll("[data-lens]").forEach((element) => {
        updateLens(element);
        lensObserver.observe(element);
        active.add(element.dataset.lensId);
    });
    [...lensDefs.children].forEach((filter) => {
        if (!active.has(filter.id)) filter.remove();
    });
}

// 边缘光跟随指针
function initPointerLight() {
    let frame = 0;
    window.addEventListener("pointermove", (event) => {
        if (frame || event.pointerType === "touch") return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const items = [...document.querySelectorAll(".glass")].map((element) => [element, element.getBoundingClientRect()])
                .filter(([, rect]) => rect.bottom > -50 && rect.top < window.innerHeight + 50);
            items.forEach(([element, rect]) => {
                element.style.setProperty("--light-x", `${event.clientX - rect.left}px`);
                element.style.setProperty("--light-y", `${event.clientY - rect.top}px`);
            });
        });
    }, { passive: true });
}

export function initGlass() {
    if (SUPPORTS_LENS) {
        const svg = svgElement("svg", { width: 0, height: 0, "aria-hidden": "true", style: "position:absolute" });
        lensDefs = svgElement("defs", {});
        svg.appendChild(lensDefs);
        document.body.appendChild(svg);

        let resizeTimer = 0;
        lensObserver = new ResizeObserver(() => {
            window.clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(() => document.querySelectorAll("[data-lens]").forEach(updateLens), 120);
        });
    }

    drawScene();
    new MutationObserver(drawScene).observe(document.documentElement, { attributeFilter: ["data-theme"] });
    let sceneTimer = 0;
    window.addEventListener("resize", () => {
        window.clearTimeout(sceneTimer);
        sceneTimer = window.setTimeout(drawScene, 120);
    });
    initPointerLight();
    refreshLenses();
}
