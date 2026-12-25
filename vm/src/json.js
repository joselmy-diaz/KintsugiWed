// to_json y from_json (kit/vm/src/utils/json.c): JSON en una línea. Las
// funciones y las esperas se escriben como null, y las claves van en el orden
// del objeto.

import { KDict, isClosure, numberText, toValue } from "./values.js";

const MAX_DEPTH = 64;

// Como JSON.stringify, pero también el 0x7f y los controles con \u00xx.
const ESCAPES = { '"': '\\"', "\\": "\\\\", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
const quote = (s) => `"${s.replace(/["\\\x00-\x1f\x7f]/g,
    (c) => ESCAPES[c] || `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;

export function toJson(v, depth = 0) {
    if (depth > MAX_DEPTH || v === null || v === undefined) return "null";
    if (typeof v === "boolean") return String(v);
    if (typeof v === "number") return Number.isFinite(v) ? numberText(v) : "null";
    if (typeof v === "string") return quote(v);
    if (Array.isArray(v)) return `[${v.map((x) => toJson(x, depth + 1)).join(",")}]`;
    if (v instanceof KDict && !isClosure(v)) {
        return `{${[...v.entries()].map(([k, x]) => `${quote(k)}:${toJson(x, depth + 1)}`).join(",")}}`;
    }
    return "null";
}

const tooDeep = (x, depth = 0) => depth > MAX_DEPTH ||
    (x !== null && typeof x === "object" && Object.values(x).some((y) => tooDeep(y, depth + 1)));

/** El valor de un texto JSON, o null si no lo es. */
export function fromJson(text) {
    if (typeof text !== "string") return null;
    try {
        const value = JSON.parse(text);
        return tooDeep(value) ? null : toValue(value);
    } catch {
        return null;
    }
}
