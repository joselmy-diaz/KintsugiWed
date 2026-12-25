// Texto con secuencias de la terminal (Trama/src/ansi.c): <text ansi> con
// sus colores SGR. Lo demás (mover el cursor, títulos...) se salta.

import { adjust } from "./theme.js";

// Los 8 colores básicos, del tema.
const BASIC = ["muted", "danger", "success", "warning", "primary", "secondary", "accent", "text"];
const STEPS = [0, 95, 135, 175, 215, 255];

function indexColor(theme, index) {
    if (index < 16) {
        const color = theme.colors[BASIC[index % 8]];
        if (index < 8) return color;
        // Los «brillantes» se alejan del fondo.
        const [r, g, b] = theme.colors.canvas;
        return adjust(color, r * 0.299 + g * 0.587 + b * 0.114 < 128 ? 0.3 : -0.3);
    }
    if (index < 232) {
        const i = index - 16;
        return [STEPS[Math.floor(i / 36)], STEPS[Math.floor(i / 6) % 6], STEPS[i % 6], 255];
    }
    const gray = 8 + 10 * (index - 232);
    return [gray, gray, gray, 255];
}

/** Aplica los números de un SGR ("1;31") a {color, background, inverse}. */
function applySgr(theme, state, text) {
    const n = text.split(/[;:]/).map((x) => Number(x) || 0);
    for (let i = 0; i < n.length; i++) {
        const c = n[i];
        if (c === 0) { state.color = state.background = null; state.inverse = false; }
        else if (c === 7 || c === 27) state.inverse = c === 7;
        else if (c >= 30 && c <= 37) state.color = indexColor(theme, c - 30);
        else if (c >= 90 && c <= 97) state.color = indexColor(theme, c - 82);
        else if (c >= 40 && c <= 47) state.background = indexColor(theme, c - 40);
        else if (c >= 100 && c <= 107) state.background = indexColor(theme, c - 92);
        else if (c === 39) state.color = null;
        else if (c === 49) state.background = null;
        else if (c === 38 || c === 48 || c === 58) {
            let color;
            if (n[i + 1] === 5 && i + 2 < n.length) { color = indexColor(theme, n[i + 2] & 255); i += 2; }
            else if (n[i + 1] === 2 && i + 4 < n.length) {
                color = [...n.slice(i + 2, i + 5).map((x) => Math.min(255, x)), 255];
                i += 4;
            } else return;   // incompleta: el resto no se entiende
            if (c === 38) state.color = color;
            if (c === 48) state.background = color;
        }
    }
}

// CSI, cadenas (OSC, DCS...) y ESC con una letra.
// eslint-disable-next-line no-control-regex
const ESCAPE = /\x1b(?:\[([0-?]*)[ -/]*([@-~])?|\](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\|$)|[P_^X](?:[^\x1b]|\x1b(?!\\))*(?:\x1b\\|$)|[^[\]P_^X]|$)/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b-\x1f]/g;

/** Los trozos del texto: [{text, color, background, inverse}] (colores [r,g,b,a] o null). */
export function ansiPieces(theme, text) {
    const out = [], state = { color: null, background: null, inverse: false };
    const push = (piece) => {
        const clean = piece.replace(CONTROL, "");
        if (clean) out.push({ text: clean, ...state });
    };
    let last = 0;
    for (const m of text.matchAll(ESCAPE)) {
        push(text.slice(last, m.index));
        last = m.index + m[0].length;
        if (m[2] === "m" && /^[0-9;:]*$/.test(m[1])) applySgr(theme, state, m[1]);
    }
    push(text.slice(last));
    return out;
}
