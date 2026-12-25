// La vista en la página: pone el HTML de view.js en el DOM y le pasa los
// eventos del navegador. Es el cliente de TramaWeb (server/src/web_client.c)
// sin servidor. Cada parte, en su archivo: morph.js (llevar el DOM al HTML
// nuevo), motion.js (layout, enter y exit), gestures.js (arrastrar), fields.js
// (los campos) y keys.js (el teclado y las ventanas modales).

import { BASE_CSS, rgba, rootCss } from "./render.js";
import { morphTree } from "./morph.js";
import { createMotion } from "./motion.js";
import { createGestures } from "./gestures.js";
import { listenFields } from "./fields.js";
import { listenKeys } from "./keys.js";

const MENU_CSS = [
    ".trama-menu{position:fixed;z-index:1000;min-width:160px;padding:4px;border-radius:8px;",
    "box-shadow:0 8px 24px rgba(0,0,0,.35);font:13px/1.2 system-ui,sans-serif}",
    ".trama-menu div{padding:6px 10px;border-radius:5px;cursor:default;white-space:nowrap}",
    ".trama-menu div.sep{height:1px;padding:0;margin:4px 2px;opacity:.4;background:currentColor}",
    ".trama-menu div.off{opacity:.45}",
].join("");

/** Todo el CSS que no depende del programa. */
export const PAGE_CSS = `${BASE_CSS}\n${MENU_CSS}`;

function injectCss(document) {
    if (document.getElementById("trama-css")) return;
    const style = document.createElement("style");
    style.id = "trama-css";
    style.textContent = PAGE_CSS;
    document.head.appendChild(style);
}

// ---------------------------------------------------------------- lienzos

function drawCanvases(root, view) {
    for (const box of root.querySelectorAll("[data-canvas]")) {
        let canvas = box.querySelector("canvas.trama-canvas");
        if (!canvas) {
            canvas = box.ownerDocument.createElement("canvas");
            canvas.className = "trama-canvas";
            box.appendChild(canvas);
        }
        const ratio = globalThis.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(box.clientWidth * ratio)), h = Math.max(1, Math.round(box.clientHeight * ratio));
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        const g = canvas.getContext("2d");
        if (!g) continue;
        g.setTransform(ratio, 0, 0, ratio, 0, 0);
        g.clearRect(0, 0, w, h);
        const p = view.canvasPoints(box.getAttribute("data-canvas"));
        const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        for (let i = 0; i + 4 < p.length; i += 5) {
            const rgb = Math.trunc(num(p[i + 3])) & 0xffffff;
            const alpha = Math.min(1, Math.max(0, num(p[i + 4])));
            g.fillStyle = `rgba(${rgb >> 16},${(rgb >> 8) & 255},${rgb & 255},${alpha})`;
            g.beginPath();
            g.arc(num(p[i]), num(p[i + 1]), Math.max(0, num(p[i + 2])), 0, Math.PI * 2);
            g.fill();
        }
    }
}

// ---------------------------------------------------------------- montar

/**
 * Monta la vista dentro de `container`. En el <body> ocupa la página entera (el
 * navegador es la ventana); en otro elemento, options.width y height son su
 * tamaño (como máximo). options.fullscreen: encima de todo. Devuelve {update, destroy, box}.
 */
export function mountDom(container, view, options = {}) {
    const document = container.ownerDocument;
    injectCss(document);
    // Lo que ya dibujó el servidor (static.js) se aprovecha: es la misma vista.
    const served = container.querySelector(":scope > .trama-root[data-server]");
    const root = served ?? document.createElement("div");
    root.className = "trama-root";
    const bodyLike = container === document.body;
    root.style.cssText = rootCss(view.theme);
    if (options.fullscreen) {
        root.style.cssText += ";position:fixed;inset:0;width:100vw;height:100vh;z-index:1";
    } else if (!bodyLike && options.width > 0 && options.height > 0) {
        root.style.width = `min(100%, ${options.width}px)`;
        root.style.height = `${options.height}px`;
        root.style.maxHeight = "100%";
    } else {
        root.style.width = bodyLike ? "100vw" : "100%";
        root.style.height = bodyLike ? "100vh" : "100%";
    }
    if (bodyLike) {
        document.body.style.margin = "0";
        document.body.style.background = root.style.background;
    }
    if (!served) container.appendChild(root);
    if (options.layer) {   // debajo de la interfaz: un juego
        options.layer.mount(root);
        root.style.background = "transparent";
        root.style.zIndex = "1";
    }
    // Encima de la vista: lo que se arrastra y lo que se despide.
    const over = document.createElement("div");
    over.className = "trama-root";
    over.style.cssText = "position:fixed;inset:0;pointer-events:none;overflow:visible;z-index:2";
    over.style.color = root.style.color;
    container.appendChild(over);

    const report = (e) => view.vm.log("ERROR", `trama: ${e?.message || e}`);
    const send = (name, nodes, value) => {
        try { view.dispatch(name, nodes, value); } catch (e) { report(e); }
    };
    const listeners = [];
    const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); listeners.push([target, type, fn, opts]); };
    const motion = createMotion(root, over);
    const gestures = createGestures(root, over, send, on);
    const keys = listenKeys(root, send, on);
    listenFields(root, view, on, report);

    const apply = () => {
        const template = document.createElement("template");
        template.innerHTML = view.html;
        const focused = root.contains(document.activeElement) ? document.activeElement : null;
        motion.before(gestures.busy);
        morphTree(root, template.content, motion);
        gestures.reapply();
        motion.after(gestures.busy);
        // Mover un elemento en el DOM le quita el foco.
        if (focused?.isConnected && document.activeElement !== focused) focused.focus();
        keys.update();
        drawCanvases(root, view);
        for (const video of root.querySelectorAll("video[data-autoplay]")) {
            // Aún sin su archivo (screen/src/html.js lo pide a la app): fallaría.
            if (video.tramaStarted || video.src.startsWith("data:")) continue;
            video.tramaStarted = true;
            // Los navegadores bloquean el autoplay con sonido: entonces se silencia.
            video.play()?.catch?.(() => { video.muted = true; video.play().catch(() => {}); });
        }
    };

    /** La primera vez, sobre el HTML del servidor: lo que se escribió mientras tanto se queda. */
    const adopt = () => {
        const at = (el) => (el && root.contains(el) ? el.getAttribute("data-n") : null);
        const find = (n) => root.querySelector(`[data-n="${n}"]`);
        const typed = [...root.querySelectorAll("input,textarea")]
            .filter((el) => (el.type === "checkbox" ? el.checked !== el.defaultChecked : el.value !== el.defaultValue))
            .map((el) => ({ n: at(el), value: el.value, checked: el.checked }));
        const focused = at(document.activeElement);
        apply();
        root.removeAttribute("id");
        root.removeAttribute("data-server");
        document.getElementById("trama-first")?.remove();
        for (const { n, value, checked } of typed) {
            const el = find(n);
            if (!el) continue;
            if (el.type === "checkbox") el.checked = checked; else el.value = value;
            el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        if (focused !== null && at(document.activeElement) !== focused) find(focused)?.focus();
    };

    // Todos los elementos bajo el cursor que escuchan `name`, de fuera hacia dentro.
    const targets = (start, name, except) => {
        const found = [];
        for (let el = start; el && el !== root; el = el.parentElement) {
            const events = el.getAttribute && el.getAttribute("data-ev");
            if (events && ` ${events} `.includes(` ${name} `) && !(except && el.contains(except))) {
                found.unshift(el.getAttribute("data-n"));
            }
        }
        return found;
    };
    const pointer = (e, name) => { const nodes = targets(e.target, name, null); if (nodes.length) send(name, nodes); };

    on(root, "click", (e) => {
        closeMenu();
        const link = e.target.closest?.("a[href]");
        if (link && root.contains(link)) {
            if (e.ctrlKey || e.metaKey || e.shiftKey) return;   // en otra pestaña: del navegador
            // Con onClick manda el programa; href es para cuando no hay JavaScript.
            for (let el = e.target; el; el = el === link ? null : el.parentElement) if (el.matches('[data-ev~="onClick"]')) e.preventDefault();
        }
        pointer(e, "onClick");
    });
    // Un formulario que atiende el programa (onClick en su botón u onSubmit) no se envía.
    on(root, "submit", (e) => {
        if (e.submitter?.matches('[data-ev~="onClick"]') || e.target.querySelector('[data-ev~="onSubmit"]')) e.preventDefault();
    });
    on(root, "pointerdown", (e) => { if (e.button === 0) pointer(e, "onmousedown"); });
    on(root, "pointerup", (e) => { if (e.button === 0) pointer(e, "onmouseup"); });
    on(root, "mouseover", (e) => {
        const nodes = targets(e.target, "onhover", e.relatedTarget);
        if (nodes.length) send("onhover", nodes);
    });
    let lastWheel = 0, wheel = { dx: 0, dy: 0 };
    on(root, "wheel", (e) => {
        // Como SDL: en muescas, y hacia arriba es positivo.
        const unit = e.deltaMode === 0 ? 100 : e.deltaMode === 1 ? 3 : 1;
        wheel.dx += e.deltaX / unit;
        wheel.dy -= e.deltaY / unit;
        const t = Date.now();
        if (t - lastWheel < 120) return;
        lastWheel = t;
        const nodes = targets(e.target, "onwheel", null), turned = wheel;
        wheel = { dx: 0, dy: 0 };
        if (nodes.length) send("onwheel", nodes, turned);
    }, { passive: true });
    on(document, "keydown", (e) => { if (e.key === "Escape") closeMenu(); });

    let measurer = null;
    // Menú del clic derecho: el del elemento más interior con menu={...} o el de la ventana.
    let menuBox = null;
    const closeMenu = () => { menuBox?.remove(); menuBox = null; };
    on(root, "contextmenu", (e) => {
        closeMenu();
        let index = null;
        for (let el = e.target; el && el !== root; el = el.parentElement) {
            if (el.hasAttribute && el.hasAttribute("data-menu")) { index = el.getAttribute("data-n"); break; }
        }
        // Una app de la máquina (screen/) contesta después.
        const items = view.openMenu(index);
        if (items instanceof Promise) { e.preventDefault(); items.then((list) => showMenu(list, e)); return; }
        if (items.length) { e.preventDefault(); showMenu(items, e); }
    });
    const showMenu = (items, at) => {
        closeMenu();
        if (!items.length) return;
        const { theme } = view;
        menuBox = document.createElement("div");
        menuBox.className = "trama-menu";
        menuBox.style.background = rgba(theme.colors.context_background);
        menuBox.style.color = rgba(theme.colors.context_text);
        items.forEach((item, i) => {
            const row = document.createElement("div");
            if (item.separator) row.className = "sep";
            else {
                row.textContent = item.label;
                if (item.disabled) row.className = "off";
                else {
                    row.addEventListener("mouseenter", () => { row.style.background = rgba(theme.colors.context_highlight); });
                    row.addEventListener("mouseleave", () => { row.style.background = ""; });
                    row.addEventListener("click", (ev) => { ev.stopPropagation(); closeMenu(); view.chooseMenu(i); });
                }
            }
            menuBox.appendChild(row);
        });
        document.body.appendChild(menuBox);
        const { innerWidth, innerHeight } = globalThis;
        menuBox.style.left = `${Math.min(at.clientX, innerWidth - menuBox.offsetWidth - 4)}px`;
        menuBox.style.top = `${Math.min(at.clientY, innerHeight - menuBox.offsetHeight - 4)}px`;
    };
    on(document, "pointerdown", (e) => { if (menuBox && !menuBox.contains(e.target)) closeMenu(); });

    // sm:, md:... usan el ancho de la vista; onresize llega a los <ui>.
    let observer = null;
    if (globalThis.ResizeObserver) {
        let timer = 0;
        observer = new ResizeObserver(() => {
            view.resize(Math.round(root.clientWidth));
            drawCanvases(root, view);
            clearTimeout(timer);
            timer = setTimeout(() => send("resize", []), 150);
        });
        observer.observe(root);
    }

    if (served) adopt(); else apply();
    view.resize(Math.round(root.clientWidth));
    return {
        update: apply,
        /** Los colores de alrededor, con el tema de ahora. */
        recolor: () => {
            const { background, color, colorScheme } = Object.assign(document.createElement("i"), { style: rootCss(view.theme) }).style;
            Object.assign(root.style, { background: options.layer ? "transparent" : background, color, colorScheme });
            over.style.color = color;
            if (bodyLike) document.body.style.background = background;
        },
        box: () => {
            const r = root.getBoundingClientRect();
            return { x: r.left, y: r.top, width: r.width, height: r.height };
        },
        measure: (text, size, mono) => {
            const g = (measurer ??= document.createElement("canvas").getContext("2d"));
            const style = globalThis.getComputedStyle(root);
            g.font = `${size}px ${mono ? style.getPropertyValue("--mono") : style.fontFamily}`;
            const m = g.measureText(text);
            return { width: m.width, height: m.fontBoundingBoxAscent + m.fontBoundingBoxDescent };
        },
        replay: motion.replay,
        destroy: (gone = false) => {
            closeMenu();
            if (gone) root.remove();   // si no, se queda lo último que se vio
            over.remove();
            observer?.disconnect();
            for (const [target, type, fn, opts] of listeners) target.removeEventListener(type, fn, opts);
        },
    };
}
