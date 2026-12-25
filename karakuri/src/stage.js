// El escenario de un juego en la página: el <canvas> debajo de la interfaz, el
// teclado y el ratón (o el dedo). Lo usan el juego que corre aquí (index.js) y el que
// corre en la máquina del servidor (remote.js).

import { keyName } from "../../trama/src/keys.js";
import { createPainter } from "./batch.js";

// Lo que el navegador haría con estas teclas (bajar la página, buscar...).
const STOLEN = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " ", "PageUp", "PageDown", "Home", "End", "Tab", "Backspace", "/", "'"];

/**
 * root: donde se pinta la interfaz; el juego va debajo. on: {key(nombre, pulsada),
 * move(x, y), button(pulsado, x, y), leave()}, en unidades de la ventana.
 */
export function mountStage(root, on) {
    const document = root.ownerDocument, canvas = document.createElement("canvas");
    canvas.className = "karakuri";
    canvas.style.cssText = "position:fixed;display:block;pointer-events:none";
    const painter = createPainter(canvas);
    root.before(canvas);
    root.style.touchAction = "none";   // el dedo es el ratón, no mueve la página

    const stop = new AbortController(), listen = (target, type, f) => target.addEventListener(type, f, { signal: stop.signal });
    const down = new Map();   // qué tecla se pulsó: al soltarla puede llamarse distinto (Shift)
    let placed = "", held = false;
    const at = (e) => { const r = root.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    listen(document, "keydown", (e) => {
        const focus = document.activeElement;
        if (e.isComposing || focus?.matches?.("input,textarea,select,[contenteditable]")) return;
        if (!e.ctrlKey && !e.metaKey && !e.altKey && STOLEN.includes(e.key) && !focus?.matches?.(":focus-visible")) e.preventDefault();
        if (e.repeat) return;
        const name = keyName(e);
        down.set(e.code || name, name);
        on.key(name, true);
    });
    listen(document, "keyup", (e) => {
        if (!e.key) return;
        const name = keyName(e);
        on.key(down.get(e.code || name) ?? name, false);
        down.delete(e.code || name);
    });
    listen(document, "pointermove", (e) => { if (e.isPrimary) on.move(...at(e)); });
    listen(root, "pointerdown", (e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        held = true;
        on.button(true, ...at(e));
    });
    for (const type of ["pointerup", "pointercancel"]) {
        listen(document, type, (e) => {
            if (!held || e.button > 0 || !e.isPrimary) return;
            held = false;
            on.button(false, ...at(e));
        });
    }
    // Al irse el foco no llegan los keyup: se suelta todo.
    listen(document.defaultView, "blur", () => { down.clear(); held = false; on.leave(); });

    return {
        /** width y height: el tamaño para el que se hizo la lista; box: dónde está root. */
        paint(batch, width, height, background, box = root.getBoundingClientRect()) {
            const ratio = globalThis.devicePixelRatio || 1;
            const w = Math.max(1, Math.round(box.width * ratio)), h = Math.max(1, Math.round(box.height * ratio));
            if (canvas.width !== w) canvas.width = w;
            if (canvas.height !== h) canvas.height = h;
            const css = `left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px`;
            if (css !== placed) {
                placed = css;
                Object.assign(canvas.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
            }
            painter.draw(batch, width, height, background);
        },
        close() {
            stop.abort();
            painter.close();
            canvas.remove();
        },
    };
}
