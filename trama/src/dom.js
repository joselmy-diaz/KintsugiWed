// La vista en la página: pone el HTML de view.js en el DOM y le pasa los
// eventos del navegador. Cada parte, en su archivo: morph.js (llevar el DOM al HTML
// nuevo), motion.js (layout, enter y exit), gestures.js (arrastrar), fields.js
// (los campos) y keys.js (el teclado y las ventanas modales).

import { BASE_CSS, rgba, rootCss } from "./render.js";
import { morphParts, morphTree } from "./morph.js";
import { createMotion } from "./motion.js";
import { createGestures } from "./gestures.js";
import { listenFields, syncFields } from "./fields.js";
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
        const id = box.getAttribute("data-canvas"), l = view.canvasPoints(id, "lines"), p = view.canvasPoints(id);
        const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
        const color = (rgb, alpha) => {
            const c = Math.trunc(num(rgb)) & 0xffffff;
            return `rgba(${c >> 16},${(c >> 8) & 255},${c & 255},${Math.min(1, Math.max(0, num(alpha)))})`;
        };
        for (let i = 0; i + 6 < l.length; i += 7) {
            g.strokeStyle = color(l[i + 5], l[i + 6]);
            g.lineWidth = Math.max(0.5, num(l[i + 4]));
            g.beginPath();
            g.moveTo(num(l[i]), num(l[i + 1]));
            g.lineTo(num(l[i + 2]), num(l[i + 3]));
            g.stroke();
        }
        for (let i = 0; i + 4 < p.length; i += 5) {
            g.fillStyle = color(p[i + 3], p[i + 4]);
            g.beginPath();
            g.arc(num(p[i]), num(p[i + 1]), Math.max(0, num(p[i + 2])), 0, Math.PI * 2);
            g.fill();
        }
    }
}

/** trama.copy. Sin https (ni 127.0.0.1) el navegador no da navigator.clipboard. */
function copyText(document, text) {
    const clipboard = globalThis.navigator?.clipboard;
    if (clipboard) { clipboard.writeText(text).catch(() => {}); return true; }
    const focused = document.activeElement, area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    focused?.focus?.();
    return done;
}

// ---------------------------------------------------------------- cambios

/**
 * Los trozos de la página que cambian entre dos dibujos ({html, chunks} de
 * render.js), con `top` el elemento que enseña el primero: [{el, html}], o
 * null si no se puede saber dónde están.
 */
export function changedParts(top, before, after) {
    const parts = [];
    const text = (html, c) => html.slice(c.start, c.end);
    const visit = (el, a, b) => {
        if (text(before.html, a) === text(after.html, b)) return true;
        const same = a.children?.length > 0 && b.children?.length > 0 &&
            before.html.slice(a.start, a.children[0].start) === after.html.slice(b.start, b.children[0].start);
        // Si algo más vive ahí (o falta), sus sitios no son los del HTML.
        if (same && el.childNodes.length !== a.children.length) return false;
        // Hijo a hijo, si están en su sitio; si no (una lista desplazada), shifted.
        const list = same ? shifted(el, a, b) : null;
        if (!list && same && a.children.length === b.children.length) return a.children.every((child, i) => visit(el.childNodes[i], child, b.children[i]));
        if (list) parts.push(list);
        else parts.push({ el, html: text(after.html, b) });
        return true;
    };
    // Una lista que se desplazó (la rueda en un editor, una fila más o menos): los
    // hijos con el mismo HTML, en el mismo orden, se quedan; entre dos de esos, los
    // que tienen la misma etiqueta se miran por dentro; el resto se quita o se crea.
    // Solo sin claves (data-key), que el morph tiene que poder seguir.
    let broken = false;
    const opening = (html, c) => html.slice(c.start, c.children?.length ? c.children[0].start : c.end);
    const shifted = (el, a, b) => {
        const olds = a.children.map((c) => text(before.html, c)), news = b.children.map((c) => text(after.html, c));
        const where = new Map();
        olds.forEach((html, i) => { if (!where.has(html)) where.set(html, []); where.get(html).push(i); });
        const keep = new Array(news.length).fill(-1), inside = new Array(news.length).fill(false);
        let last = -1;
        let moved = 0, still = 0;
        news.forEach((html, j) => {
            const at = where.get(html)?.find((i) => i > last);
            if (at !== undefined) { keep[j] = at; last = at; if (at === j) still++; else moved++; }
        });
        // Con las mismas posiciones, desplazar solo si se aprovecha más que yendo hijo a hijo.
        if (olds.length === news.length && moved <= olds.filter((html, i) => html === news[i]).length - still) return null;
        // Entre dos que se quedan: por orden, los de la misma etiqueta.
        let from = 0;
        for (let j = 0; j <= news.length; j++) {
            if (j < news.length && keep[j] < 0) continue;
            const until = j < news.length ? keep[j] : olds.length;
            let i = from, start = j - 1;
            while (start >= 0 && keep[start] < 0) start--;
            for (let k = start + 1; k < j; k++) {
                while (i < until && opening(before.html, a.children[i]) !== opening(after.html, b.children[k])) i++;
                if (i >= until) break;
                keep[k] = i; inside[k] = true; i++;
            }
            if (j < news.length) from = keep[j] + 1;
        }
        const kept = keep.filter((i) => i >= 0).length;
        if (kept < Math.max(1, Math.min(olds.length, news.length) / 2)) return null;
        const keyed = (html) => html.includes("data-key=");
        const used = new Set(keep);
        if (olds.some((html, i) => !used.has(i) && keyed(html)) || news.some((html, j) => keep[j] < 0 && keyed(html))) return null;
        for (let j = 0; j < news.length; j++) {
            if (inside[j] && !visit(el.childNodes[keep[j]], a.children[keep[j]], b.children[j])) broken = true;
        }
        return { el, list: keep.map((i, j) => (i >= 0 ? el.childNodes[i] : news[j])), gone: [...el.childNodes].filter((_, i) => !used.has(i)) };
    };
    const whole = visit(top, before.chunks, after.chunks);
    return whole && !broken ? parts : null;
}

/** Aplica las listas de changedParts: quita lo que no sigue, crea lo nuevo; lo que se queda no se mueve. */
export function applyLists(lists, parse, { remove, added }) {
    for (const { el, list, gone } of lists) {
        for (const old of gone) remove(old, el);
        let cursor = el.firstChild;
        for (const item of list) {
            if (typeof item !== "string") {
                // Lo que se despide (una animación de salida) sigue ahí un momento: se salta.
                while (cursor && cursor !== item && gone.includes(cursor)) cursor = cursor.nextSibling;
                if (cursor === item) cursor = cursor.nextSibling;
                continue;
            }
            const made = parse(item).firstChild;
            el.insertBefore(made, cursor);
            if (made.nodeType === 1) added(made);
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

    const parse = (html) => {
        const template = document.createElement("template");
        template.innerHTML = html;
        return template.content;
    };
    // Lo que hay en la página: {html, chunks} y `el`, el elemento que lo enseña.
    // Puede haber más cosas en root (una capa): solo se toca ese elemento.
    let shown = null;
    const change = () => {
        const next = view.chunks ? { html: view.html, chunks: view.chunks, el: null } : null;
        const top = shown?.el?.parentNode === root ? shown.el : null;
        const parts = top && next ? changedParts(top, shown, next) : null;
        shown = null;
        const lists = parts?.filter((p) => p.list) ?? [];
        const whole = parts?.filter((p) => !p.list) ?? [];
        if (parts && morphParts(root, whole.map(({ el, html }) => ({ el, to: parse(html).firstChild })), motion)) applyLists(lists, parse, motion);
        else {
            const content = parse(view.html);
            if (!top || content.childNodes.length !== 1 || !morphParts(root, [{ el: top, to: content.firstChild }], motion)) {
                morphTree(root, content, motion);
            }
        }
        if (next) next.el = top?.parentNode === root ? top : root.firstElementChild;
        shown = next;
    };
    // <scroll stick="bottom">: sigue al final mientras la persona no suba (tramaUp).
    const stick = () => {
        for (const el of root.querySelectorAll("[data-stick]")) if (!el.tramaUp) el.scrollTop = el.scrollHeight;
    };
    on(root, "scroll", ({ target: el }) => {
        if (el.dataset?.stick) el.tramaUp = el.scrollHeight - el.clientHeight - el.scrollTop > 1.5;
    }, { capture: true, passive: true });
    on(root, "load", stick, { capture: true });   // una imagen que llega alarga lo de dentro
    // onend: a una ventana del final, una vez por cada alto de lo de dentro (tramaTold).
    let endsAsked = false;
    const ends = () => {
        if (endsAsked) return;
        endsAsked = true;
        requestAnimationFrame(() => {
            endsAsked = false;
            for (const el of root.querySelectorAll('.s[data-ev~="onend"]')) {
                const height = el.scrollHeight, view = el.clientHeight;
                // Con lazy, el alto cambia al acercarse a cada hijo: cuenta cuántos elementos hay.
                const has = el.matches("[data-lazy]") || el.querySelector("[data-lazy]") ? `n${el.getElementsByTagName("*").length}` : height;
                if (height - view - el.scrollTop > view) el.tramaTold = null;   // se alejó: otra vez, al volver
                else if (view > 0 && el.tramaTold !== has) { el.tramaTold = has; send("onend", [Number(el.dataset.n)]); }
            }
        });
    };
    on(root, "scroll", ends, { capture: true, passive: true });
    on(root, "load", ends, { capture: true });
    const apply = () => {
        const focused = root.contains(document.activeElement) ? document.activeElement : null;
        motion.before(gestures.busy);
        change();
        syncFields(root, view);
        gestures.reapply();
        motion.after(gestures.busy);
        // Mover un elemento en el DOM le quita el foco.
        if (focused?.isConnected && document.activeElement !== focused) focused.focus();
        stick();
        ends();
        keys.update();
        drawCanvases(root, view);
        for (const video of root.querySelectorAll("video[data-autoplay]")) {
            if (video.tramaStarted) continue;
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

    // onmousedown, onmouseup y onmousemove, de cualquier botón, con el sitio en la vista.
    // Lo que se pulsó sigue recibiendo move y up aunque el ratón salga de él.
    const BUTTONS = ["left", "middle", "right"];
    let held = [], lastPlace = "";
    const placeFields = (e) => {
        const box = root.getBoundingClientRect();
        return { x: Math.round(e.clientX - box.left), y: Math.round(e.clientY - box.top), ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
    };
    const mouseEvent = (e, name, button) => {
        const nodes = root.contains(e.target) ? targets(e.target, name, null) : [];
        for (const el of held) {
            if (el.isConnected && !el.contains(e.target) && el.matches(`[data-ev~="${name}"]`)) nodes.push(el.getAttribute("data-n"));
        }
        // El derecho y el central, solo a quien también tiene onmousemove (como Trama).
        const all = name === "onmousemove" || button === "left" ? nodes
            : nodes.filter((n) => root.querySelector(`[data-n="${n}"]`)?.matches('[data-ev~="onmousemove"]'));
        if (all.length) send(name, all, { ...placeFields(e), button });
    };

    on(root, "click", (e) => {
        closeMenu();
        const link = e.target.closest?.("a[href]");
        if (link && root.contains(link)) {
            if (e.ctrlKey || e.metaKey || e.shiftKey) return;   // en otra pestaña: del navegador
            // Con onClick manda el programa; href es para cuando no hay JavaScript.
            for (let el = e.target; el; el = el === link ? null : el.parentElement) if (el.matches('[data-ev~="onClick"]')) e.preventDefault();
            // Una dirección de este mismo programa: se cambia de ruta sin cargar otra página.
            if (!e.defaultPrevented && !e.altKey && view.routes?.follows(new URL(link.href))) e.preventDefault();
        }
        pointer(e, "onClick");
    });
    // Un formulario que atiende el programa (onClick en su botón u onSubmit) no se envía.
    on(root, "submit", (e) => {
        if (e.submitter?.matches('[data-ev~="onClick"]') || e.target.querySelector('[data-ev~="onSubmit"]')) e.preventDefault();
    });
    on(root, "pointerdown", (e) => {
        if (!BUTTONS[e.button]) return;
        held = [...root.querySelectorAll('[data-ev~="onmouseup"],[data-ev~="onmousemove"]')].filter((el) => el.contains(e.target));
        mouseEvent(e, "onmousedown", BUTTONS[e.button]);
    });
    on(document, "pointerup", (e) => {
        if (BUTTONS[e.button]) mouseEvent(e, "onmouseup", BUTTONS[e.button]);
        if (!e.buttons) held = [];
    });
    on(document, "pointercancel", () => { held = []; });
    on(document, "pointermove", (e) => {
        const place = `${e.clientX},${e.clientY}`;
        if (place === lastPlace) return;
        lastPlace = place;
        mouseEvent(e, "onmousemove", e.buttons & 1 ? "left" : e.buttons & 4 ? "middle" : e.buttons & 2 ? "right" : "");
    });
    on(root, "mouseover", (e) => {
        const nodes = targets(e.target, "onhover", e.relatedTarget);
        if (nodes.length) send("onhover", nodes);
    });
    // Una vez por fotograma: el ratón y sobre todo el panel táctil mandan muchos más.
    let turning = 0, lastWheel = 0, wheel = { dx: 0, dy: 0 }, lastEvent = null;
    const nextFrame = globalThis.requestAnimationFrame ?? ((f) => setTimeout(f, 16));
    on(root, "wheel", (e) => {
        // Como SDL: en muescas, y hacia arriba es positivo.
        const unit = e.deltaMode === 0 ? 100 : e.deltaMode === 1 ? 3 : 1;
        if (e.timeStamp - lastWheel > 300 && !turning) wheel = { dx: 0, dy: 0 };   // lo que sobró de otro gesto
        lastWheel = e.timeStamp;
        lastEvent = e;
        wheel.dx += e.deltaX / unit;
        wheel.dy -= e.deltaY / unit;
        // Menos de un tercio de muesca (una línea) se junta con lo siguiente.
        if (turning || Math.max(Math.abs(wheel.dx), Math.abs(wheel.dy)) < 0.33) return;
        turning = nextFrame(() => {
            turning = 0;
            // Si lo que había bajo el ratón ya no está (se volvió a dibujar), lo que hay ahora.
            const { target, clientX, clientY } = lastEvent;
            const at = root.contains(target) ? target : document.elementFromPoint(clientX, clientY);
            const nodes = root.contains(at) ? targets(at, "onwheel", null) : [], turned = wheel;
            wheel = { dx: 0, dy: 0 };
            if (nodes.length) send("onwheel", nodes, { ...turned, ...placeFields(lastEvent) });
            view.flushNow?.();   // en este mismo fotograma
        });
    }, { passive: true });
    on(document, "keydown", (e) => { if (e.key === "Escape") closeMenu(); });

    // trama.mouse. En la captura: antes de que un elemento lo atienda o lo pare.
    const mouse = { x: 0, y: 0, down: false, shift: false };
    const follow = (e) => {
        const box = root.getBoundingClientRect();
        Object.assign(mouse, { x: Math.round(e.clientX - box.left), y: Math.round(e.clientY - box.top), down: (e.buttons & 1) === 1, shift: e.shiftKey });
    };
    for (const type of ["pointerdown", "pointermove", "pointerup"]) on(document, type, follow, { capture: true });
    on(document, "pointercancel", () => { mouse.down = false; }, { capture: true });
    for (const type of ["keydown", "keyup"]) on(document, type, (e) => { mouse.shift = e.shiftKey; }, { capture: true });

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
        const items = view.openMenu(index);
        // Un elemento con menu={...} que no da nada: lo enseña el programa a su manera.
        if (items.length || index !== null) { e.preventDefault(); showMenu(items, e); }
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
            stick();
            ends();
            drawCanvases(root, view);
            clearTimeout(timer);
            timer = setTimeout(() => send("resize", []), 150);
        });
        observer.observe(root);
    }

    // Lo que cambió un evento se pone en la página al acabar (en window, lo último
    // que lo oye), sin esperar al fotograma siguiente.
    for (const type of ["keydown", "keyup", "click", "pointerdown", "pointerup", "input", "contextmenu", "paste"]) {
        on(document.defaultView, type, () => view.flushNow?.());
    }

    if (served) adopt(); else apply();
    view.resize(Math.round(root.clientWidth));
    return {
        update: apply,
        /** trama.scroll: el <scroll> de ese id, a "top", "bottom" o esos píxeles. */
        scroll: (id, to) => {
            const el = root.querySelector(`.s[data-key="${CSS.escape(id)}"]`);
            if (!el) return;
            el.scrollTop = to === "top" ? 0 : to === "bottom" ? el.scrollHeight : to;
            if (el.dataset.stick) el.tramaUp = el.scrollHeight - el.clientHeight - el.scrollTop > 1.5;
        },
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
        mouse: () => mouse,
        copy: (text) => copyText(document, text),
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
