// Una app que pinta (un juego de Karakuri, o un Trama que no sabe mandar su
// documento): los fotogramas en un <canvas>, y el ratón y el teclado de vuelta.
// Los mensajes, en Trama/src/backend_remote.c.

import { keyName } from "../../trama/src/keys.js";
import { chunks } from "./page.js";

const CURSORS = ["default", "nwse-resize", "ew-resize", "ns-resize", "pointer", "text", "move", "wait", "not-allowed"];   // TramaCursor
const BUTTONS = [1, 2, 3, 4, 5];           // los de la página, en el orden de TramaButton
const STYLE = `.app{position:fixed;inset:0;touch-action:none}
.keys{position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;border:0;padding:0;resize:none;pointer-events:none}`;

/** send(tipo, números, texto). Devuelve {message(tipo, view, data, text), close}. */
export function pixels({ title, make, send }) {
    const life = new AbortController();
    const addEventListener = (type, f) => globalThis.addEventListener(type, f, { signal: life.signal });
    const style = make("style", { textContent: STYLE }, document.head);
    const canvas = make("canvas", { className: "app" }), paint = canvas.getContext("2d", { alpha: false });
    // Escribe en un campo que no se ve: así hay acentos, otros alfabetos y teclado en el móvil.
    const field = make("textarea", { className: "keys", autocapitalize: "off", autocomplete: "off", spellcheck: false, ariaLabel: title });
    field.setAttribute("autocorrect", "off");
    field.focus();

    // El ratón.
    const held = new Set();
    const at = (e) => [Math.floor(e.clientX), Math.floor(e.clientY)];
    const button = (type, e) => {
        const n = BUTTONS[e.button];
        if (!n) return;
        e.preventDefault();
        if (type === "D") { held.add(n); field.focus(); try { canvas.setPointerCapture(e.pointerId); } catch { /* ya soltado */ } } else held.delete(n);
        send(type, [...at(e), n]);
    };
    // Con otro botón ya pulsado, los siguientes llegan como movimiento.
    canvas.onpointermove = (e) => { if (e.button >= 0) button(e.buttons & [1, 4, 2, 8, 16][e.button] ? "D" : "U", e); else send("M", at(e)); };
    canvas.onpointerdown = (e) => button("D", e);
    canvas.onpointerup = (e) => button("U", e);
    canvas.onpointercancel = () => release();
    canvas.onpointerleave = () => { if (!held.size) send("M", [-1, -1]); };
    canvas.onmousedown = canvas.onmouseup = canvas.onauxclick = canvas.oncontextmenu = (e) => e.preventDefault();
    canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;   // un paso de rueda: 1, y hacia arriba positivo
        send("M", at(e));
        send("W", [(e.deltaX / unit) * 1000, (-e.deltaY / unit) * 1000]);
    }, { passive: false });

    // El teclado.
    const pressed = new Map();   // e.code -> nombre: al irse el foco se sueltan
    const flags = (e) => (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.repeat ? 8 : 0);
    const unknown = (e) => e.isComposing || !e.key || ["Dead", "Process", "Unidentified"].includes(e.key);
    // Las del navegador; Ctrl+V llega con «paste».
    const browsers = (e) => e.metaKey || ["F5", "F11", "F12"].includes(e.key) || (e.ctrlKey && e.key.toLowerCase() === "v");
    let shift = 0;
    addEventListener("keydown", (e) => {
        shift = e.shiftKey ? 1 : 0;
        if (unknown(e) || browsers(e)) return;
        const writes = [...e.key].length === 1 && (!e.ctrlKey && !e.altKey || e.getModifierState("AltGraph"));
        if (!writes) e.preventDefault();   // lo que se escribe llega con «input»
        pressed.set(e.code, keyName(e));
        send("K", [1, flags(e)], keyName(e));
    });
    addEventListener("keyup", (e) => {
        const key = pressed.get(e.code);
        if (key === undefined) return;
        pressed.delete(e.code);
        send("K", [0, flags(e)], key);
    });
    const write = () => {
        for (const c of chunks(field.value)) send("X", [], c);
        field.value = "";
    };
    field.addEventListener("input", (e) => { if (!e.isComposing) write(); });
    field.addEventListener("compositionend", write);
    addEventListener("paste", (e) => {
        e.preventDefault();
        send("V", [], e.clipboardData?.getData("text/plain") ?? "");
        send("K", [1, 2 | shift], "V");
        send("K", [0, 2 | shift], "V");
    });
    const release = () => {
        for (const n of held) send("U", [-1, -1, n]);
        for (const key of pressed.values()) send("K", [0, 0], key);
        held.clear();
        pressed.clear();
    };
    addEventListener("blur", release);
    addEventListener("focus", () => { field.focus(); });

    return {
        message(type, view, data) {
            if (type === "F") {
                const [width, height, x, y, w, h] = [0, 1, 2, 3, 4, 5].map((i) => view.getInt32(1 + i * 4, true));
                if (canvas.width !== width || canvas.height !== height) {
                    Object.assign(canvas, { width, height });
                    Object.assign(canvas.style, { width: `${width / devicePixelRatio}px`, height: `${height / devicePixelRatio}px` });
                }
                paint.putImageData(new ImageData(new Uint8ClampedArray(data, 25, w * h * 4), w, h), x, y);
                send("A");
            } else if (type === "C") canvas.style.cursor = CURSORS[view.getInt32(1, true)] ?? "default";
        },
        close() { life.abort(); for (const el of [canvas, field, style]) el.remove(); },
    };
}
