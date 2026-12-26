// Métodos de arreglos, textos y números (OP_CALL_METHOD), como
// kit/vm/src/engine/methods.c: a.map(f), s.split(","), n.toFixed(2)...
// Las funciones que reciben se llaman con (elemento, índice) mediante
// vm.call, así que valen funciones del programa, closures y nativas. Los
// textos se cuentan por caracteres (puntos de código), igual que for-in.

import {
    KDict, isCallable, truthy, valuesEqual, concatText, numberText, chars, charCount,
    compareText, hiddenField,
} from "./values.js";

export const toNumber = (v) => (typeof v === "number" ? v : v === true ? 1 : 0);

/** kv_to_int64: trunca y satura (NaN da 0). */
export function toInt(v) {
    const d = toNumber(v);
    if (Number.isNaN(d)) return 0;
    if (d >= 9223372036854775807) return Number.MAX_SAFE_INTEGER;
    if (d <= -9223372036854775808) return Number.MIN_SAFE_INTEGER;
    return Math.trunc(d);
}

/** a.length y s.length; el campo de un objeto; el elemento de un arreglo. */
export function pathStep(current, step) {
    if (typeof step === "number") {
        if (!Array.isArray(current)) return null;
        const v = current[toInt(step)];
        return v === undefined ? null : v;
    }
    const key = typeof step === "string" ? step : "";
    if (current instanceof KDict) return hiddenField(current, key) ? null : current.get(key);
    if (key === "length") {
        if (Array.isArray(current)) return current.length;
        if (typeof current === "string") return charCount(current);
    }
    return null;
}

const argAt = (args, i) => (i < args.length ? args[i] : null);

function needFunction(vm, method, f) {
    if (isCallable(f)) return true;
    vm.error(`${method}: the argument must be a function`);
    return false;
}

/** Índice estilo slice: negativo cuenta desde el final; recortado a [0, len]. */
function clampIndex(v, len, fallback) {
    if (typeof v !== "number") return fallback;
    let i = toInt(v);
    if (i < 0) i += len;
    if (i < 0) i = 0;
    if (i > len) i = len;
    return i;
}

/** Orden por defecto de sort: números, luego textos (por bytes), luego el resto. */
function defaultCompare(a, b) {
    const rank = (x) => (typeof x === "number" ? 0 : typeof x === "string" ? 1 : 2);
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return a < b ? -1 : a > b ? 1 : 0;
    if (ra === 1) return compareText(a, b);
    return 0;
}

/** Mezcla estable (como sort de JavaScript y el merge_sort de la VM en C). */
function mergeSort(items, cmp) {
    if (items.length < 2) return items;
    const mid = items.length >> 1;
    const left = mergeSort(items.slice(0, mid), cmp);
    const right = mergeSort(items.slice(mid), cmp);
    const out = [];
    let i = 0, j = 0;
    while (i < left.length && j < right.length) out.push(cmp(right[j], left[i]) < 0 ? right[j++] : left[i++]);
    while (i < left.length) out.push(left[i++]);
    while (j < right.length) out.push(right[j++]);
    return out;
}

// Texto de un valor para join: como al concatenar, pero null queda vacío.
const joinText = (v) => (v === null || v === undefined ? "" : concatText(v));

function arrayMethod(vm, a, name, args) {
    const f = argAt(args, 0);
    const call = (item, i) => vm.call(f, [item, i]);
    // Los recorridos llegan hasta aquí: lo que la función añada no se recorre.
    const len = a.length;
    switch (name) {
        case "push": for (const x of args) a.push(x); return [true, a.length];
        case "pop": return [true, a.length ? a.pop() : null];
        case "shift": return [true, a.length ? a.shift() : null];
        case "unshift": a.unshift(...args); return [true, a.length];
        case "map": {
            if (!needFunction(vm, "map", f)) return [true, null];
            const out = [];
            for (let i = 0; i < len && i < a.length; i++) out.push(call(a[i], i));
            return [true, out];
        }
        case "filter": {
            if (!needFunction(vm, "filter", f)) return [true, null];
            const out = [];
            for (let i = 0; i < len && i < a.length; i++) { const item = a[i]; if (truthy(call(item, i))) out.push(item); }
            return [true, out];
        }
        case "forEach": {
            if (!needFunction(vm, "forEach", f)) return [true, null];
            for (let i = 0; i < len && i < a.length; i++) call(a[i], i);
            return [true, null];
        }
        case "find": case "findIndex": case "some": case "every": {
            if (!needFunction(vm, name, f)) return [true, null];
            const every = name === "every";
            let hit = -1;
            for (let i = 0; i < len && i < a.length && hit < 0; i++) if (truthy(call(a[i], i)) !== every) hit = i;
            if (name === "find") return [true, hit >= 0 ? a[hit] : null];
            if (name === "findIndex") return [true, hit];
            return [true, every ? hit < 0 : hit >= 0];
        }
        case "reduce": {
            if (!needFunction(vm, "reduce", f)) return [true, null];
            let i = 0, acc;
            if (args.length >= 2) acc = args[1];
            else if (a.length > 0) { acc = a[0]; i = 1; }
            else return [true, null];
            for (; i < len && i < a.length; i++) acc = vm.call(f, [acc, a[i], i]);
            return [true, acc];
        }
        case "join": {
            const sep = typeof f === "string" ? f : ",";
            return [true, a.map(joinText).join(sep)];
        }
        case "includes": case "$has": case "indexOf": {
            let hit = -1;   // (valor, desde = 0); desde < 0 cuenta desde el final
            for (let i = clampIndex(argAt(args, 1), len, 0); i < len && hit < 0; i++) if (valuesEqual(a[i], f)) hit = i;
            return [true, name === "indexOf" ? hit : hit >= 0];
        }
        case "slice": {
            const from = clampIndex(argAt(args, 0), a.length, 0);
            const to = clampIndex(argAt(args, 1), a.length, a.length);
            return [true, a.slice(from, Math.max(from, to))];
        }
        case "concat": {
            const out = a.slice();
            for (const x of args) Array.isArray(x) ? out.push(...x) : out.push(x);
            return [true, out];
        }
        case "entries": case "$entries": return [true, a.map((x, i) => [i, x])];
        case "at": {   // negativo, desde el final; fuera, null
            let i = typeof f === "number" ? toInt(f) : 0;
            if (i < 0) i += len;
            return [true, i >= 0 && i < len ? a[i] : null];
        }
        case "splice": {   // (desde, cuántos, ...nuevos): da los que quitó
            const from = clampIndex(f, len, 0);
            let count = typeof args[1] === "number" ? toInt(args[1]) : len;
            if (!args.length || count < 0) count = 0;
            return [true, a.splice(from, Math.min(count, len - from), ...args.slice(2))];
        }
        case "flat": return [true, a.flat(1)];
        case "reverse": a.reverse(); return [true, a];
        case "sort": {
            const cmp = isCallable(f)
                ? (x, y) => { const r = vm.call(f, [x, y]); const d = typeof r === "number" ? r : 0; return d < 0 ? -1 : d > 0 ? 1 : 0; }
                : defaultCompare;
            const sorted = mergeSort(a.slice(), cmp);
            for (let i = 0; i < sorted.length && i < a.length; i++) a[i] = sorted[i];
            return [true, a];
        }
        default: return [false, null];
    }
}

/** Mayúsculas y minúsculas solo en ASCII, como la VM en C. */
function asciiCase(s, upper) {
    let out = "";
    for (const ch of s) {
        const c = ch.charCodeAt(0);
        if (upper && c >= 97 && c <= 122) out += String.fromCharCode(c - 32);
        else if (!upper && c >= 65 && c <= 90) out += String.fromCharCode(c + 32);
        else out += ch;
    }
    return out;
}

/** Dónde está t en s desde el carácter `from` (find_text), en unidades de JavaScript, o -1. */
function findText(s, t, from) {
    if (t === null) return -1;
    const start = typeof from === "number" ? clampIndex(from, charCount(s), 0) : 0;
    const at = start ? chars(s).slice(0, start).join("").length : 0;
    return s.indexOf(t, at);
}

const PAD_MAX = 64 * 1024 * 1024, REPEAT_MAX = 256 * 1024 * 1024;

function stringMethod(vm, s, name, args) {
    const a0 = argAt(args, 0);
    const t = typeof a0 === "string" ? a0 : null;
    switch (name) {
        case "toUpperCase": return [true, asciiCase(s, true)];
        case "toLowerCase": return [true, asciiCase(s, false)];
        case "trim": return [true, s.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "")];
        case "split": return [true, !t ? chars(s) : s.split(t)];
        case "entries": case "$entries": return [true, chars(s).map((ch, i) => [i, ch])];
        case "includes": case "$has": return [true, findText(s, t, argAt(args, 1)) >= 0];
        case "startsWith": return [true, t !== null && s.startsWith(t)];
        case "endsWith": return [true, t !== null && s.endsWith(t)];
        case "indexOf": {
            const hit = findText(s, t, argAt(args, 1));
            return [true, hit < 0 ? -1 : charCount(s.slice(0, hit))];
        }
        case "slice": {
            const cs = chars(s);
            const from = clampIndex(a0, cs.length, 0);
            const to = clampIndex(argAt(args, 1), cs.length, cs.length);
            return [true, cs.slice(from, Math.max(from, to)).join("")];
        }
        case "replace": case "replaceAll": {
            const a1 = argAt(args, 1);
            const withText = typeof a1 === "string" ? a1 : typeof a1 === "number" ? numberText(a1) : "";
            if (!t) return [true, s];
            return [true, name === "replaceAll" ? s.split(t).join(withText) : s.replace(t, () => withText)];
        }
        case "repeat": {
            const n = typeof a0 === "number" ? toInt(a0) : 0;
            if (n > 0 && s.length * n > REPEAT_MAX) {
                vm.error(`repeat: the text would be too long (${n} × ${new TextEncoder().encode(s).length} bytes)`);
                return [true, null];
            }
            return [true, n > 0 ? s.repeat(n) : ""];
        }
        // padStart(ancho, relleno = " "): hasta `ancho` caracteres.
        case "padStart": case "padEnd": {
            const missing = (typeof a0 === "number" ? toInt(a0) : 0) - charCount(s);
            const a1 = argAt(args, 1);
            const fill = chars(typeof a1 === "string" ? a1 : " ");
            if (missing > PAD_MAX) {
                vm.error(`${name}: the text would be too long (${missing} characters)`);
                return [true, null];
            }
            if (missing <= 0 || !fill.length) return [true, s];
            const pad = fill.join("").repeat(Math.floor(missing / fill.length)) + fill.slice(0, missing % fill.length).join("");
            return [true, name === "padStart" ? pad + s : s + pad];
        }
        default: return [false, null];
    }
}

function numberMethod(n, name, args) {
    if (name !== "toFixed") return [false, null];
    const d = argAt(args, 0);
    let digits = typeof d === "number" ? toInt(d) : 0;
    digits = Math.max(0, Math.min(20, digits));
    // Mitades hacia fuera ((2.5).toFixed(0) es "3"), como la VM en C.
    const scale = 10 ** digits;
    const rounded = Math.abs(n * scale) < 1e15 ? Math.sign(n) * Math.round(Math.abs(n) * scale) / scale : n;
    return [true, rounded.toFixed(digits)];
}

// o.keys() y o.values(): si el objeto tiene un campo que se llama igual, gana
// el campo (lo mira quien llama).
// $entries (for (k, v in o)) y $has (k in o) los llama el compilador: con $ no chocan con un campo.
function objectMethod(object, name, args) {
    if (name === "has" || name === "$has") {
        const key = argAt(args, 0);
        return [true, typeof key === "string" && object.has(key) && !hiddenField(object, key)];
    }
    const visible = () => object.keys().filter((k) => !hiddenField(object, k));
    if (name === "entries" || name === "$entries") return [true, visible().map((k) => [k, object.get(k)])];
    if (name === "without") return [true, KDict.from(visible().filter((k) => !args.includes(k)).map((k) => [k, object.get(k)]))];
    if (name !== "keys" && name !== "values") return [false, null];
    const keys = object.keys().filter((k) => !hiddenField(object, k));
    return [true, name === "keys" ? keys : keys.map((k) => object.get(k))];
}

/** [true, resultado] si self (arreglo, texto, número u objeto) tiene ese método. */
export function builtinMethod(vm, self, name, args) {
    if (Array.isArray(self)) return arrayMethod(vm, self, name, args);
    if (typeof self === "string") return stringMethod(vm, self, name, args);
    if (typeof self === "number") return numberMethod(self, name, args);
    if (self instanceof KDict) return objectMethod(self, name, args);
    return [false, null];
}
