// Números escritos como printf en C ("%g", "%.3g") y leídos como strtof:
// el CSS y los atributos tienen que salir igual que en Trama (C).

/** printf("%.Ng"): N cifras significativas, sin ceros de más. */
export function formatG(x, precision = 6) {
    if (Number.isNaN(x)) return "nan";
    if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
    if (x === 0) return Object.is(x, -0) ? "-0" : "0";
    const p = Math.max(1, precision);
    const exp = x.toExponential(p - 1);
    const e = Number(exp.slice(exp.indexOf("e") + 1));
    const strip = (s) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
    if (e < -4 || e >= p) {
        const mantissa = strip(exp.slice(0, exp.indexOf("e")));
        return `${mantissa}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
    }
    return strip(x.toFixed(Math.max(0, p - 1 - e)));
}

/** "%g" de un float de C (los atributos de Trama se leen con strtof). */
export const formatF = (x) => formatG(Math.fround(x));

const FLOAT = /^[ \t\n\r\f\v]*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** strtof del texto entero (`*end == '\0'`): el número, o null si no lo es. */
export function parseFloatText(text) {
    if (typeof text !== "string" || !FLOAT.test(text)) return null;
    return Math.fround(Number(text));
}

/** strtoul del texto entero: el número, o null. */
export function parseUnsigned(text) {
    if (typeof text !== "string" || !/^[ \t]*\+?\d+$/.test(text)) return null;
    return Number(text);
}

/** Como dc_kind_name para los mensajes de error. */
export function kindOf(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return "bool";
    if (typeof v === "number") return Number.isInteger(v) ? "int" : "double";
    if (typeof v === "string") return "string";
    if (Array.isArray(v)) return "array";
    return v?.kind || v?.constructor?.name || "object";
}

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Texto seguro dentro de HTML (contenido y atributos). */
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
