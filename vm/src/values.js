// Valores de la VM de Kintsugi en JavaScript: el equivalente de DataCore.
//
// - null, true, false y los números son los de JavaScript. Un número entero
//   (Number.isInteger) hace de TYPE_NUM y el resto de TYPE_NUMFL: la única
//   diferencia con la VM en C es un double con valor entero (2.0), que aquí
//   se trata como un entero (al imprimirlo dentro de un arreglo, "2" y no
//   "2" con %g: igual, salvo a partir de 1e6).
// - Los textos son strings de JavaScript, pero se cuentan y se cortan por
//   puntos de código, como la VM en C los cuenta por caracteres UTF-8.
// - Los arreglos son Array; los objetos, KDict (árbol: claves ordenadas como
//   strcmp; tabla: en el orden en que se añadieron).
// - Funciones: UserFunction (cuerpo en el bytecode) y NativeFunction
//   (fn(ctx, args, self), como las kfn_ de los plugins).

/** Compara como strcmp sobre UTF-8: por puntos de código. */
export function compareText(a, b) {
    if (a === b) return 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        const x = a.codePointAt(i), y = b.codePointAt(i);
        if (x !== y) return x < y ? -1 : 1;
        if (x > 0xffff) i++;
    }
    return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}

/** Objeto de Kintsugi: árbol (claves ordenadas) o tabla (orden de llegada). */
export class KDict {
    constructor(kind = "tree") {
        this.kind = kind;           // "tree" (AVL) o "table" (hash)
        this.map = new Map();
        this.sortedKeys = null;     // caché de las claves ordenadas (árbol)
        this.epoch = 0;             // sube al añadir o quitar claves
    }
    static from(entries, kind = "tree") {
        const d = new KDict(kind);
        for (const [k, v] of entries) d.put(k, v);
        return d;
    }
    get size() { return this.map.size; }
    has(key) { return this.map.has(key); }
    get(key) { const v = this.map.get(key); return v === undefined ? null : v; }
    put(key, value) {
        if (!this.map.has(key)) { this.sortedKeys = null; this.epoch++; }
        this.map.set(key, value);
    }
    delete(key) {
        if (this.map.delete(key)) { this.sortedKeys = null; this.epoch++; return true; }
        return false;
    }
    keys() {
        if (this.kind !== "tree") return [...this.map.keys()];
        if (!this.sortedKeys) this.sortedKeys = [...this.map.keys()].sort(compareText);
        return this.sortedKeys;
    }
    *entries() { for (const k of this.keys()) yield [k, this.map.get(k)]; }
}

/** Función del programa: su cuerpo empieza en `offset` con OP_ENTER. */
export class UserFunction {
    constructor(offset, params, name = "") {
        this.offset = offset;
        this.params = params;
        this.name = name;
    }
}

/** Función nativa (plugin): fn(ctx, args, self) devuelve un valor. */
export class NativeFunction {
    constructor(fn, name = "") {
        this.fn = fn;
        this.name = name;
    }
}

/**
 * Espera (waiter): lo que devuelve una función que tarda (wait, daemon.wait,
 * una petición a la red). `await` la cambia por su resultado. Con auto, la
 * VM espera sola tras la llamada (como las esperas automáticas en C).
 */
/** Con el que falla la promesa de una espera para que el programa reciba el error donde
 *  esperaba: el de un `throw` (`thrown`, su valor) o, sin él, uno de la VM. */
export class ScriptError extends Error {
    constructor(message, thrown) { super(message); this.thrown = thrown; }
}

export class Waiter {
    constructor(promise, { auto = false, label = "waiter" } = {}) {
        this.state = "pending";
        this.result = null;
        this.auto = auto;
        this.label = label;
        this.promise = Promise.resolve(promise).then(
            (value) => { if (this.state === "pending") { this.state = "done"; this.result = toValue(value); } },
            (error) => {
                if (this.state === "pending") { this.state = "cancelled"; this.result = null; }
                this.error = error;
            });
    }
    cancel() {
        if (this.state !== "pending") return false;
        this.state = "cancelled";
        return true;
    }
    get done() { return this.state !== "pending"; }
}

export class KTime {
    constructor(sec, nsec) { this.sec = sec; this.nsec = nsec; }
}

export class KEntry {
    constructor(key, value) { this.key = key; this.value = value; }
}

// ---------------------------------------------------------------- tipos

export function kindName(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return "bool";
    if (typeof v === "number") return "number";
    if (typeof v === "string") return "string";
    if (Array.isArray(v)) return "array";
    if (v instanceof KDict) return v.kind;
    if (v instanceof NativeFunction) return "function";
    if (v instanceof UserFunction) return "user_function";
    if (v instanceof Uint8Array) return "buffer";
    if (v instanceof KTime) return "time";
    if (v instanceof KEntry) return "entry";
    if (v instanceof Waiter) return "waiter";
    return "object";
}

/** El closure ({__call: función, __env: [...]}) o null. */
export function closureFunction(v) {
    if (!(v instanceof KDict)) return null;
    const fn = v.get("__call");
    return fn instanceof UserFunction ? fn : null;
}

/** Los campos internos de un closure (vm_hidden_field): un programa no los ve. */
export const hiddenField = (object, key) =>
    (key === "__call" || key === "__env") && closureFunction(object) !== null && Array.isArray(object.get("__env"));

export const isClosure = (v) => closureFunction(v) !== null && Array.isArray(v.get("__env"));

export function isCallable(v) {
    if (v instanceof UserFunction || v instanceof NativeFunction) return true;
    if (!(v instanceof KDict)) return false;
    const c = v.get("__call");
    return c instanceof UserFunction || c instanceof NativeFunction;
}

/** Falsos: null, false, 0 y "" (vm_truthy). */
export function truthy(v) {
    if (v === null || v === undefined || v === false) return false;
    if (typeof v === "number") return v !== 0;
    if (typeof v === "string") return v.length > 0;
    return true;
}

/** Igualdad de == (vm_values_equal): números por valor, textos por contenido. */
export function valuesEqual(a, b) {
    if (typeof a === "number" && typeof b === "number") return a === b;
    if (typeof a === "string" && typeof b === "string") return a === b;
    return a === b;
}

/** Un valor de JavaScript cualquiera como valor de Kintsugi (JSON, plugins). */
export function toValue(x) {
    if (x === undefined || x === null) return null;
    if (typeof x === "boolean" || typeof x === "number" || typeof x === "string") return x;
    if (typeof x === "bigint") return Number(x);
    if (Array.isArray(x)) return x.map(toValue);
    if (x instanceof KDict || x instanceof UserFunction || x instanceof NativeFunction ||
        x instanceof Waiter || x instanceof Uint8Array || x instanceof KTime) return x;
    if (typeof x === "function") return new NativeFunction((ctx, args) => toValue(x(...args)), x.name);
    if (typeof x === "object") {
        const d = new KDict();
        for (const [k, v] of Object.entries(x)) if (v !== undefined) d.put(k, toValue(v));
        return d;
    }
    return null;
}

/** Valor de Kintsugi a JavaScript plano (para JSON y la red). */
export function toPlain(v) {
    if (Array.isArray(v)) return v.map(toPlain);
    if (isClosure(v)) return null;
    if (v instanceof KDict) {
        const o = {};
        for (const [k, x] of v.entries()) o[k] = toPlain(x);
        return o;
    }
    if (v instanceof UserFunction || v instanceof NativeFunction || v instanceof Waiter) return null;
    return v === undefined ? null : v;
}

// ---------------------------------------------------------------- textos

/** Puntos de código de un texto (los "caracteres" de Kintsugi). */
export const chars = (s) => Array.from(s);
export const charCount = (s) => {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0xdc00 || c > 0xdfff) n++;   // los bajos de un par no cuentan
    }
    return n;
};

/**
 * Número como en JavaScript pero sin notación científica (kv_number_text):
 * enteros exactos tal cual y, si no, los dígitos justos para volver al mismo
 * double.
 */
export function numberText(n) {
    if (Number.isNaN(n)) return "NaN";
    if (!Number.isFinite(n)) return n < 0 ? "-Infinity" : "Infinity";
    if (n > -9007199254740992 && n < 9007199254740992 && Number.isInteger(n)) {
        return Object.is(n, -0) ? "0" : String(n);
    }
    if (Number.isInteger(n)) return BigInt(n).toString();   // fuera de 2^53: todos sus dígitos
    let digits = 1;
    for (; digits < 17; digits++) if (Number(n.toPrecision(digits)) === n) break;
    const text = n.toPrecision(digits);
    if (!text.includes("e")) return text;
    const exponent = Math.floor(Math.log10(Math.abs(n)));
    const decimals = digits - 1 - exponent;
    return n.toFixed(Math.max(0, Math.min(100, decimals)));
}

/** printf("%g"): 6 cifras significativas, sin ceros de más. */
export function formatG(x) {
    if (Number.isNaN(x)) return x < 0 ? "-nan" : "nan";
    if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
    if (x === 0) return Object.is(x, -0) ? "-0" : "0";
    const exp = x.toExponential(5);                 // d.ddddde±x, ya redondeado
    const e = Number(exp.slice(exp.indexOf("e") + 1));
    const strip = (s) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
    if (e < -4 || e >= 6) {
        const mantissa = strip(exp.slice(0, exp.indexOf("e")));
        const sign = e < 0 ? "-" : "+";
        const digits = String(Math.abs(e)).padStart(2, "0");
        return `${mantissa}e${sign}${digits}`;
    }
    return strip(x.toFixed(5 - e));
}

/** Texto de un valor al concatenarlo con + (vm_concat_text). */
export function concatText(v) {
    if (v === true) return "true";
    if (v === false) return "false";
    if (typeof v === "number") return numberText(v);
    if (typeof v === "string") return v;
    return `[${kindName(v)}]`;
}

/** Como dc_printf: lo que imprime console.log para arreglos y objetos. */
export function printValue(v, depth = 0) {
    if (depth > 32) return "…";
    if (v === null || v === undefined) return "null";
    if (v === true) return "true";
    if (v === false) return "false";
    if (typeof v === "number") return Number.isInteger(v) ? numberText(v) : formatG(v);
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return "[" + v.map((x) => printValue(x, depth + 1)).join(", ") + "]";
    if (isClosure(v)) return "<function>";   // sin lo que captura
    if (v instanceof KDict) {
        const parts = [];
        for (const [k, x] of v.entries()) parts.push(`${k}: ${printValue(x, depth + 1)}`);
        return "{" + parts.join(", ") + "}";
    }
    if (v instanceof NativeFunction) return "<Function Object>";
    if (v instanceof UserFunction) return `<UserFunction @${v.offset}>`;
    if (v instanceof Uint8Array) return `<Buffer ${v.length} bytes>`;
    if (v instanceof KTime) return `Time(sec: ${v.sec}, nsec: ${v.nsec})`;
    if (v instanceof KEntry) return `${v.key}: ${printValue(v.value, depth + 1)}`;
    if (v instanceof Waiter) return "<waiter>";
    return `<${kindName(v)}>`;
}

/** Lo que imprime console.log: textos tal cual, números como numberText. */
export function displayText(v) {
    if (typeof v === "string") return v;
    if (typeof v === "number") return numberText(v);
    return printValue(v);
}
