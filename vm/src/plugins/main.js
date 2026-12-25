// Plugin main (kit/vm/plugins/main/main.c): funciones sueltas en root
// (wait, check, number, time, date, type, env, args, exit...).
// env y args los da el anfitrión: host.env (objeto o función) y host.args.

import { fromJson, toJson } from "../json.js";
import { KDict, NativeFunction, UserFunction, Waiter, closureFunction } from "../values.js";

const NUMBER_CHARS = /^[0-9.eE+-]+$/;

/** number("12") == 12: el texto entero tiene que ser un número. */
function parseNumber(text) {
    const t = text.trim();
    if (!t) return null;
    if (!/[.eE]/.test(t) && /^[+-]?\d+$/.test(t)) {
        const whole = Number(t);
        if (Math.abs(whole) <= 9223372036854775807) return whole;
    }
    if (!NUMBER_CHARS.test(t)) return null;
    // strtod: [signo] dígitos [. dígitos] [e [signo] dígitos]
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return null;
    const value = Number(t);
    return Number.isFinite(value) ? value : null;
}

function dateParts(seconds, utc) {
    if (!Number.isFinite(seconds) || Math.abs(seconds) > 1e15) return null;
    const d = new Date(Math.floor(seconds) * 1000);
    const g = (local, universal) => (utc ? d[universal]() : d[local]());
    const year = g("getFullYear", "getUTCFullYear");
    const start = utc ? Date.UTC(year, 0, 1) : new Date(year, 0, 1).getTime();
    const today = utc ? Date.UTC(year, d.getUTCMonth(), d.getUTCDate())
        : new Date(year, d.getMonth(), d.getDate()).getTime();
    const parts = new KDict("tree");
    parts.put("year", year);
    parts.put("month", g("getMonth", "getUTCMonth") + 1);
    parts.put("day", g("getDate", "getUTCDate"));
    parts.put("hour", g("getHours", "getUTCHours"));
    parts.put("minute", g("getMinutes", "getUTCMinutes"));
    parts.put("second", g("getSeconds", "getUTCSeconds"));
    parts.put("weekday", g("getDay", "getUTCDay"));
    parts.put("yearday", Math.round((today - start) / 86400000) + 1);
    return parts;
}

const monotonic = () => (globalThis.performance ? performance.now() / 1000 : Date.now() / 1000);

/** Espera de `seconds` segundos: su resultado son esos segundos (como en C). */
function waitSeconds(seconds) {
    let timer;
    const w = new Waiter(new Promise((resolve) => { timer = setTimeout(() => resolve(seconds), Math.max(0, seconds) * 1000); }),
        { label: "time" });
    const cancel = w.cancel.bind(w);
    w.cancel = () => { const ok = cancel(); if (ok) clearTimeout(timer); return ok; };
    w.promise.finally?.(() => clearTimeout(timer));
    // Una espera que nadie mira no deja el proceso abierto (Node).
    timer?.unref?.();
    return w;
}

const isWaiter = (v) => v instanceof Waiter;

/** type(x): los mismos nombres que kvm_value_type en C. */
function typeName(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "boolean") return "boolean";
    if (typeof v === "number") return "number";
    if (typeof v === "string") return "string";
    if (v instanceof NativeFunction || v instanceof UserFunction || closureFunction(v)) return "function";
    if (Array.isArray(v)) return "array";
    if (v instanceof KDict) return "object";
    if (v instanceof Waiter) return "waiter";
    return "other";
}

const fns = {
    wait: (ctx, args) => {
        const seconds = args.length === 0 || args[0] === null ? 1 : args[0];
        if (typeof seconds !== "number") { ctx.vm.log("ERROR", "wait: the seconds must be a number"); return null; }
        return waitSeconds(Number.isFinite(seconds) ? Math.min(Math.max(seconds, 0), 365 * 24 * 3600) : 0);
    },
    check: (ctx, args) => (isWaiter(args[0]) ? args[0].state : null),
    result: (ctx, args) => (isWaiter(args[0]) && args[0].state === "done" ? args[0].result : null),
    cancel: (ctx, args) => (isWaiter(args[0]) ? args[0].cancel() : false),

    // En C bloquea la VM; aquí la VM espera sola, sin parar la página.
    wait_for: (ctx, args) => {
        const w = args[0];
        if (!isWaiter(w)) return null;
        const seconds = typeof args[1] === "number" ? args[1] : -1;
        if (w.done) return w.result;
        let timer;
        const limit = seconds < 0 ? null
            : new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.min(seconds, 2 ** 31 / 1000 - 1) * 1000); });
        const result = w.promise.then(() => w.result);
        return new Waiter((limit ? Promise.race([result, limit]) : result).finally(() => clearTimeout(timer)),
            { auto: true, label: "wait_for" });
    },

    to_json: (ctx, args) => toJson(args[0] ?? null),
    from_json: (ctx, args) => fromJson(args[0]),

    now: () => monotonic(),
    number: (ctx, args) => {
        const v = args[0] ?? null;
        if (typeof v === "number") return v;
        if (typeof v === "string") return parseNumber(v);
        return null;
    },
    time: () => Date.now() / 1000,
    date: (ctx, args) => {
        const given = args[0] ?? null;
        let seconds;
        if (typeof given === "number") seconds = given;
        else if (given === null) seconds = Math.floor(Date.now() / 1000);
        else { ctx.vm.log("ERROR", "date: the time must be a number of seconds (like time())"); return null; }
        return dateParts(seconds, args[1] === true);
    },
    exit: (ctx, args) => {
        let code = args.length === 0 || args[0] === null ? 0 : args[0];
        if (typeof code !== "number" || !Number.isFinite(code) || code < 0 || code > 255) {
            ctx.vm.log("ERROR", "exit: the code must be a number from 0 to 255");
            code = 1;
        }
        ctx.vm.exit(Math.trunc(code));
        return null;
    },
    type: (ctx, args) => typeName(args[0]),
    env: (ctx, args) => {
        if (typeof args[0] !== "string") { ctx.vm.log("ERROR", "env: the name must be a string"); return null; }
        const env = ctx.vm.host.env;
        const value = typeof env === "function" ? env(args[0]) : env?.[args[0]];
        return typeof value === "string" ? value : null;
    },
    args: (ctx) => (Array.isArray(ctx.vm.host.args) ? ctx.vm.host.args.map(String) : []),
    open_file: (ctx, args) => {
        const read = ctx.vm.host.readFile;
        if (typeof args[0] !== "string") { ctx.vm.log("ERROR", "open_file: the path must be a string"); return null; }
        if (!read) { ctx.vm.log("ERROR", "open_file is not available in this VM"); return null; }
        return new Waiter(Promise.resolve(read(args[0])).catch(() => null), { label: "file" });
    },
};

// Alias en español, como KFN_ALIAS.
Object.assign(fns, {
    espera: fns.wait, salir: fns.exit, tipo: fns.type, verificar: fns.check,
    resultado: fns.result, terminar: fns.cancel, abrir_archivo: fns.open_file,
    esperar_watcher: fns.wait_for,
});

export default { name: "main", global: true, functions: fns };
