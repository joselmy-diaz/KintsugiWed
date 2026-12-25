// Lo que se mueve entre un HTML y el siguiente: layout (el sitio y el tamaño
// cambian con un muelle), enter-expand, exit-* y trama.replay. Las demás
// entradas y las transiciones son CSS (render.js).

import { PRESENCE_TRANSFORMS } from "./render.js";

const px = (n) => `${n}px`;
const rectOf = (el) => el.getBoundingClientRect();

/** `over`: una capa encima de la vista, donde se despide lo que se quita. */
export function createMotion(root, over) {
    const running = new WeakMap();   // elemento → su animación de layout
    let before = new Map(), fresh = [];

    const expand = (el) => {
        const side = el.dataset.expand, size = rectOf(el)[side];
        const fixed = { overflow: "hidden", flex: "0 0 auto" };
        const zero = { [side]: "0px", [`min-${side}`]: "0px" };
        const camel = side === "height" ? "minHeight" : "minWidth";
        el.animate([{ ...fixed, [side]: zero[side], [camel]: "0px", [side === "height" ? "paddingBlock" : "paddingInline"]: "0px" },
            { ...fixed, [side]: px(size), [camel]: "0px" }], { duration: Number(el.dataset.ms) || 300, easing: el.dataset.ease });
    };

    const slide = (el, old, parent) => {
        const now = rectOf(el), mode = el.dataset.layout;
        // Lo que ya mueve quien lo contiene no se cuenta dos veces.
        const dx = old.left - now.left - parent.x, dy = old.top - now.top - parent.y;
        const moves = mode !== "size" && Math.hypot(dx, dy) > 0.5;
        const grows = mode !== "position" && Math.hypot(old.width - now.width, old.height - now.height) > 0.5;
        if (!moves && !grows) return { x: 0, y: 0 };
        const from = {}, to = {};
        if (moves) { from.transform = `translate(${px(dx)},${px(dy)})`; to.transform = "none"; }
        if (grows) {
            for (const [name, side] of [["Width", "width"], ["Height", "height"]]) {
                for (const property of [side, `min${name}`, `max${name}`]) { from[property] = px(old[side]); to[property] = px(now[side]); }
            }
        }
        running.set(el, el.animate([from, to], { duration: Number(el.dataset.ms) || 300, easing: el.dataset.ease }));
        return moves ? { x: dx, y: dy } : { x: 0, y: 0 };
    };

    return {
        /** Antes de cambiar el DOM: dónde está cada cosa. */
        before(skip) {
            before = new Map();
            fresh = [];
            for (const el of root.querySelectorAll("[data-layout]")) if (!skip(el)) before.set(el, rectOf(el));
        },
        added(el) {
            for (const inner of [el, ...el.querySelectorAll("[data-expand]")]) if (inner.dataset?.expand) fresh.push(inner);
        },
        /** Quita un elemento; con exit-*, se queda encima hasta que acaba de salir. */
        remove(el, parent) {
            const exit = el.nodeType === 1 && el.dataset.exit;
            if (!exit) { parent.removeChild(el); return; }
            const [name, duration, ...ease] = exit.split(" ");
            const box = rectOf(el), base = rectOf(over);
            parent.removeChild(el);
            for (const inner of [el, ...el.querySelectorAll("*")]) {
                for (const attribute of ["data-n", "data-ev", "data-key", "id", "data-modal"]) inner.removeAttribute(attribute);
            }
            Object.assign(el.style, { position: "fixed", inset: "auto", margin: "0", left: px(box.left - base.left),
                top: px(box.top - base.top), width: px(box.width), height: px(box.height), pointerEvents: "none", animation: "none" });
            over.appendChild(el);
            const end = { opacity: 0 };
            if (PRESENCE_TRANSFORMS[name]) end.transform = PRESENCE_TRANSFORMS[name];
            const animation = el.animate([{}, end], { duration: Number(duration), easing: ease.join(" "), fill: "forwards" });
            animation.onfinish = animation.oncancel = () => el.remove();
        },
        /** Con el DOM nuevo: cada uno viene de donde estaba. */
        after(skip) {
            for (const el of before.keys()) running.get(el)?.cancel();
            const moved = new Map();
            for (const [el, old] of before) {
                if (!el.isConnected || !el.dataset.layout || skip(el)) continue;
                let parent = { x: 0, y: 0 };
                for (let up = el.parentElement; up && up !== root; up = up.parentElement) if (moved.has(up)) { parent = moved.get(up); break; }
                const own = slide(el, old, parent);
                moved.set(el, { x: own.x + parent.x, y: own.y + parent.y });
            }
            for (const el of fresh) if (el.isConnected) expand(el);
        },
        /** Vuelve a empezar animate-* y enter-* de un id y de lo que tiene dentro. */
        replay(id) {
            for (const el of root.querySelectorAll("[data-key]")) {
                if (el.dataset.key !== id) continue;
                const all = [el, ...el.querySelectorAll("*")].filter((inner) => inner.style?.animation);
                const styles = all.map((inner) => inner.getAttribute("style"));
                for (const inner of all) inner.style.animation = "none";
                void el.offsetWidth;   // que el navegador lo note
                all.forEach((inner, i) => inner.setAttribute("style", styles[i]));
                for (const inner of [el, ...el.querySelectorAll("[data-expand]")]) if (inner.dataset.expand) expand(inner);
            }
        },
    };
}
