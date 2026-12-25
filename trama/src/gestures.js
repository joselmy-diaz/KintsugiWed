// Arrastrar (drag), cambiar el tamaño (resize) y arrastrar y soltar
// (draggable y sus zonas), como drag_*, apply_resize y dnd_* de ui.c. Lo
// movido y el tamaño se recuerdan por elemento y se ponen otra vez cuando
// llega HTML nuevo (reapply).

import { easeCss, easeDuration } from "./markup.js";

const SLOP = 3;            // píxeles antes de que un clic sea un arrastre
const GRIP = 10;           // lo que mide la zona de agarre de resize
const RESIZE_MIN = 24;
const CONTROLS = "button,input,textarea,[data-selectable]";
const px = (n) => `${n}px`;
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
const rubber = (v, low, high) => (v < low ? low - (low - v) * 0.3 : v > high ? high + (v - high) * 0.3 : v);
const RETURN = { duration: easeDuration("snappy", 450), easing: easeCss("snappy") };

/** send(nombre, [data-n], campos): un evento para la vista. on(objeto, tipo, f): escuchar hasta destroy. */
export function createGestures(root, over, send, on) {
    const document = root.ownerDocument;
    const offsets = new WeakMap(), sizes = new WeakMap();
    let current = null;      // el gesto en marcha
    let swallow = false;     // el clic que llega al soltar no cuenta

    const place = (el) => {
        const offset = offsets.get(el), size = sizes.get(el);
        if (offset) el.style.transform = `translate(${px(offset.x)},${px(offset.y)})`;
        if (size) {
            for (const side of ["width", "height"]) {
                if (size[side] === undefined) continue;
                el.style[side] = px(size[side]);
                el.style.flex = "0 0 auto";
                if (side === "width") el.style.maxWidth = "none";
            }
        }
        if (current?.el === el && current.ghost) el.style.visibility = "hidden";
    };

    const listens = (el, name) => (el?.getAttribute("data-ev") || "").split(" ").includes(name);
    const fire = (el, name, fields) => { if (el?.isConnected && listens(el, name)) send(name, [el.getAttribute("data-n")], fields); };

    // ------------------------------------------------------------ resize

    /** Por dónde se agarraría: {el, x, y} o null (el más interior gana). */
    const gripAt = (e) => {
        for (let el = e.target; el && el !== root.parentElement; el = el.parentElement) {
            const mode = el.dataset?.resize;
            if (!mode) continue;
            const r = el.getBoundingClientRect();
            const x = mode !== "y" && e.clientX > r.right - GRIP && e.clientX <= r.right;
            const y = mode !== "x" && e.clientY > r.bottom - GRIP && e.clientY <= r.bottom;
            if (x || y) return { el, x, y };
        }
        return null;
    };
    const cursor = (grip) => {
        if (!grip) root.removeAttribute("data-cursor");
        else root.setAttribute("data-cursor", grip.x && grip.y ? "nwse" : grip.x ? "ew" : "ns");
    };
    const startResize = (e, grip) => {
        const r = grip.el.getBoundingClientRect(), view = root.getBoundingClientRect();
        return {
            el: grip.el,
            move(ev) {
                const size = { ...(sizes.get(grip.el) || {}) };
                if (grip.x) size.width = clamp(r.width + ev.clientX - e.clientX, RESIZE_MIN, Math.max(RESIZE_MIN, view.right - r.left));
                if (grip.y) size.height = clamp(r.height + ev.clientY - e.clientY, RESIZE_MIN, Math.max(RESIZE_MIN, view.bottom - r.top));
                sizes.set(grip.el, size);
                place(grip.el);
            },
            end() {
                const now = grip.el.getBoundingClientRect();
                fire(grip.el, "onresize", { width: now.width, height: now.height });
                cursor(null);
            },
        };
    };

    // ------------------------------------------------------------ drag

    const startDrag = (e, el) => {
        const from = offsets.get(el) || { x: 0, y: 0 }, mode = el.dataset.drag;
        const position = globalThis.getComputedStyle(el).position;
        // Que se vea entero dentro de la ventana (fixed) o de su padre (absolute).
        const area = position === "fixed" ? root : position === "absolute" ? el.parentElement : null;
        let bounds = null;
        if (area) {
            const a = area.getBoundingClientRect(), r = el.getBoundingClientRect();
            const xs = [from.x - (r.left - a.left), from.x + a.right - r.right], ys = [from.y - (r.top - a.top), from.y + a.bottom - r.bottom];
            bounds = { x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)] };
        }
        let speed = { x: 0, y: 0 }, last = { x: from.x, y: from.y, t: e.timeStamp };
        return {
            el,
            move(ev) {
                const next = { x: mode === "y" ? from.x : from.x + ev.clientX - e.clientX, y: mode === "x" ? from.y : from.y + ev.clientY - e.clientY };
                if (bounds) for (const axis of ["x", "y"]) next[axis] = rubber(next[axis], ...bounds[axis]);
                const dt = (ev.timeStamp - last.t) / 1000;
                if (dt > 0) {
                    const k = 1 - Math.exp(-dt / 0.05);
                    for (const axis of ["x", "y"]) speed[axis] += ((next[axis] - last[axis]) / dt - speed[axis]) * k;
                    last = { ...next, t: ev.timeStamp };
                }
                offsets.set(el, next);
                place(el);
            },
            end(ev) {
                // Sigue con su impulso (lo que recorrería en 0,15 s) y se queda dentro.
                if (ev.timeStamp - last.t > 80) speed = { x: 0, y: 0 };
                const at = offsets.get(el), to = { x: at.x + speed.x * 0.15, y: at.y + speed.y * 0.15 };
                if (bounds) for (const axis of ["x", "y"]) to[axis] = clamp(to[axis], ...bounds[axis]);
                offsets.set(el, to);
                place(el);
                el.animate([{ transform: `translate(${px(at.x)},${px(at.y)})` }, { transform: `translate(${px(to.x)},${px(to.y)})` }], RETURN);
            },
        };
    };

    // ------------------------------------------------------------ arrastrar y soltar

    const accepts = (zone, type) => {
        const accept = zone.dataset.zone.split(" ").filter(Boolean);
        return !accept.length || (type !== "" && accept.includes(type));
    };

    const startDnd = (e, el) => {
        const r = el.getBoundingClientRect(), base = over.getBoundingClientRect();
        const grab = { x: e.clientX - r.left, y: e.clientY - r.top };
        const ghost = el.cloneNode(true);
        let zones = [];   // las que lo aceptan bajo el ratón, de dentro afuera
        for (const inner of [ghost, ...ghost.querySelectorAll("*")]) {
            for (const name of ["id", "data-n", "data-ev", "data-key"]) inner.removeAttribute(name);
        }
        ghost.setAttribute("data-dragging", "");
        Object.assign(ghost.style, { position: "fixed", inset: "auto", margin: "0", width: px(r.width), height: px(r.height), animation: "none" });
        const info = (ev, dropped) => {
            const view = root.getBoundingClientRect(), id = (node) => node?.getAttribute("data-key") ?? "";
            return { data: el.dataset.draggable ?? "", source: id(el), type: el.dataset.type ?? "", target: id(zones[0]), dropped,
                x: ev.clientX - view.left, y: ev.clientY - view.top };
        };
        const gesture = {
            el, ghost,
            begin(ev) {
                over.appendChild(ghost);
                el.style.visibility = "hidden";
                fire(el, "ondragstart", info(ev, false));
            },
            move(ev) {
                ghost.style.left = px(ev.clientX - grab.x - base.left);
                ghost.style.top = px(ev.clientY - grab.y - base.top);
                const found = [];
                for (let up = document.elementFromPoint(ev.clientX, ev.clientY); up && root.contains(up); up = up.parentElement) {
                    if (up.dataset.zone !== undefined && !el.contains(up) && accepts(up, el.dataset.type ?? "")) found.push(up);
                }
                const [was, now] = [zones[0], found[0]];
                for (const zone of zones) if (!found.includes(zone)) zone.removeAttribute("data-drop");
                zones = found;
                gesture.reapply();
                if (was !== now) {
                    if (was) fire(was, "ondragleave", info(ev, false));
                    if (now) fire(now, "ondragenter", info(ev, false));
                }
            },
            reapply() { for (const zone of zones) zone.setAttribute("data-drop", ""); },
            end(ev, cancelled) {
                const fields = info(ev, !cancelled && zones.length > 0);
                for (const zone of zones) zone.removeAttribute("data-drop");
                if (fields.dropped) fire(zones[0], "ondrop", fields);
                fire(el, "ondragend", fields);
                goHome(el, ghost);
            },
        };
        return gesture;
    };

    // Lo soltado vuelve a su sitio (el nuevo, si el programa lo cambió) cuando
    // la vista ya se ha vuelto a pintar.
    const returning = new Set();
    const goHome = (el, ghost) => {
        returning.add(el);
        el.style.visibility = "hidden";
        const finish = () => { returning.delete(el); ghost.remove(); el.style.visibility = ""; };
        setTimeout(() => {
            if (!el.isConnected) { finish(); return; }
            const to = el.getBoundingClientRect(), from = ghost.getBoundingClientRect();
            ghost.removeAttribute("data-dragging");
            const animation = ghost.animate([{ transform: "none" }, { transform: `translate(${px(to.left - from.left)},${px(to.top - from.top)})` }],
                { ...RETURN, fill: "forwards" });
            animation.onfinish = animation.oncancel = finish;
        }, 50);
    };

    // ------------------------------------------------------------ el ratón

    // Lo que se coge al pulsar aquí: [elemento, empezar], el más interior.
    const grabbed = (e) => {
        for (let el = e.target; el && el !== root; el = el.parentElement) {
            const start = el.dataset?.draggable !== undefined ? startDnd : el.dataset?.drag ? startDrag : null;
            if (!start) continue;
            // Con un drag-handle dentro (que no sea de otro), solo se coge por él.
            const handles = [...el.querySelectorAll("[data-handle]")].filter((h) => h.closest("[data-drag],[data-draggable]") === el);
            if (handles.length) return handles.some((h) => h.contains(e.target)) ? [el, start] : null;
            // Un control de dentro no lo mueve.
            const control = e.target.closest(CONTROLS);
            return control && control !== el && el.contains(control) ? null : [el, start];
        }
        return null;
    };

    on(root, "pointerdown", (e) => {
        swallow = false;
        if (e.button !== 0 || current) return;
        const grip = gripAt(e);
        if (grip) {
            e.preventDefault();
            current = { ...startResize(e, grip), id: e.pointerId, active: true };
            return;
        }
        const grab = grabbed(e);
        if (grab) current = { el: grab[0], start: () => grab[1](e, grab[0]), x: e.clientX, y: e.clientY, id: e.pointerId, active: false };
    });
    on(document, "pointermove", (e) => {
        if (!current) { if (e.buttons === 0 && root.contains(e.target)) cursor(gripAt(e)); return; }
        if (e.pointerId !== current.id) return;
        if (!current.active) {
            if (Math.hypot(e.clientX - current.x, e.clientY - current.y) <= SLOP) return;
            const { id } = current;
            current = Object.assign(current.start(), { id, active: true });
            current.begin?.(e);
            document.getSelection?.()?.removeAllRanges();
        }
        e.preventDefault();
        current.move(e);
    });
    const release = (cancelled) => (e) => {
        if (!current || e.pointerId !== current.id) return;
        const gesture = current;
        current = null;
        if (!gesture.active) return;
        swallow = !cancelled;
        gesture.end(e, cancelled);
    };
    on(document, "pointerup", release(false));
    on(document, "pointercancel", release(true));
    on(root, "click", (e) => { if (swallow) { swallow = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);

    return {
        /** ¿Lo lleva el ratón? (entonces no se anima su sitio) */
        busy: (el) => (current?.active && current.el === el) || returning.has(el),
        /** Tras poner HTML nuevo: lo movido, los tamaños y las zonas. */
        reapply() {
            for (const el of root.querySelectorAll("[data-drag],[data-resize],[data-draggable]")) {
                place(el);
                if (returning.has(el)) el.style.visibility = "hidden";
            }
            current?.reapply?.();
        },
    };
}
