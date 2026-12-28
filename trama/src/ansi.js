// Texto con secuencias de la terminal (Trama/src/ansi.c): <text ansi> con
// sus colores y estilos SGR, y el cursor del plugin terminal (ESC[?8801;Nh y
// ESC[?8801l alrededor de su carácter). Lo demás (mover el cursor, títulos...) se salta.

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

const STYLES = { bold: false, dim: false, italic: false, underline: false, inverse: false, strike: false };
// Lo que pone y lo que quita cada número.
const SET = { 1: "bold", 2: "dim", 3: "italic", 7: "inverse", 9: "strike", 21: "underline" };
const UNSET = { 22: ["bold", "dim"], 23: ["italic"], 24: ["underline"], 27: ["inverse"], 29: ["strike"] };

/** Aplica los números de un SGR ("1;31") a {color, background, bold...}. */
function applySgr(theme, state, text) {
    // Con «:» van los detalles del anterior (4:3, 38:2::R:G:B): [[4, 3], [38, 2, 0, R, G, B]].
    const list = text.split(";").map((x) => x.split(":").map((n) => Number(n) || 0));
    for (let i = 0; i < list.length; i++) {
        const c = list[i][0], details = list[i].slice(1);
        if (c === 0) Object.assign(state, STYLES, { color: null, background: null });
        else if (c === 4) state.underline = !details.length || details[0] !== 0;
        else if (SET[c]) state[SET[c]] = true;
        else if (UNSET[c]) for (const name of UNSET[c]) state[name] = false;
        else if (c >= 30 && c <= 37) state.color = indexColor(theme, c - 30);
        else if (c >= 90 && c <= 97) state.color = indexColor(theme, c - 82);
        else if (c >= 40 && c <= 47) state.background = indexColor(theme, c - 40);
        else if (c >= 100 && c <= 107) state.background = indexColor(theme, c - 92);
        else if (c === 39) state.color = null;
        else if (c === 49) state.background = null;
        else if (c === 38 || c === 48 || c === 58) {
            const n = details.length ? details : list.slice(i + 1, i + 5).map((x) => x[0]);
            const at = details.length >= 5 ? 2 : 1;   // 38:2:ESPACIO:R:G:B
            let color;
            if (n[0] === 5 && n.length >= 2) color = indexColor(theme, n[1] & 255);
            else if (n[0] === 2 && n.length >= at + 3) color = [...n.slice(at, at + 3).map((x) => Math.min(255, x)), 255];
            else if (details.length) continue;
            else return;   // incompleta: el resto no se entiende
            if (!details.length) i += n[0] === 5 ? 2 : 4;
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

/**
 * Los trozos del texto: [{text, color, background, bold, dim, italic, underline, inverse, strike, cursor}]
 * (colores [r,g,b,a] o null; cursor: 0 no, 1 bloque, 2 subrayado, 3 barra, 4 bloque hueco).
 */
export function ansiPieces(theme, text) {
    const out = [], state = { color: null, background: null, ...STYLES, cursor: 0 };
    const push = (piece) => {
        const clean = piece.replace(CONTROL, "");
        if (clean) out.push({ text: clean, ...state });
    };
    let last = 0;
    for (const m of text.matchAll(ESCAPE)) {
        push(text.slice(last, m.index));
        last = m.index + m[0].length;
        if (m[2] === "m" && /^[0-9;:]*$/.test(m[1])) applySgr(theme, state, m[1]);
        else if (m[2] === "h" && /^\?8801;[1-4]$/.test(m[1])) state.cursor = Number(m[1].slice(-1));
        else if (m[2] === "l" && m[1] === "?8801") state.cursor = 0;
    }
    push(text.slice(last));
    return out;
}
