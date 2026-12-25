// Plugin parallel (kit/vm/plugins/parallel.c). Aquí todo corre en el mismo
// hilo: cada trabajo va en una VM propia (vm.fork) y se turna con los demás y
// con la página, así que da lo mismo que en C (lo que un trabajo cambia no
// vuelve al script, se puede cancelar), pero no va más rápido.

import { KDict, UserFunction, Waiter, closureFunction } from "../values.js";

const TURN = 100_000;   // instrucciones seguidas de un trabajo
const MAX_DEPTH = 32;

/** ¿Son solo datos (lo que se puede copiar a otro núcleo)? */
function plainData(v, depth = 0) {
    if (depth > MAX_DEPTH) return false;
    if (v === null || v === undefined || typeof v !== "object") return true;
    if (Array.isArray(v)) return v.every((x) => plainData(x, depth + 1));
    if (!(v instanceof KDict) || v.has("__call")) return false;
    return v.keys().every((k) => plainData(v.get(k), depth + 1));
}

function copy(v) {
    if (Array.isArray(v)) return v.map(copy);
    if (v instanceof KDict) return KDict.from([...v.entries()].map(([k, x]) => [k, copy(x)]), v.kind);
    return v;
}

/** Las globales de un trabajo: las que son datos (copiadas) y las funciones del programa. */
function globalsFor(vm) {
    const globals = new KDict("table");
    for (const [k, v] of vm.globals.entries()) {
        if (v instanceof UserFunction) globals.put(k, v);
        else if (plainData(v)) globals.put(k, copy(v));
    }
    return globals;
}

function cores(vm) {
    const n = vm.host.cores || globalThis.navigator?.hardwareConcurrency || 1;
    return Math.max(1, Math.min(64, Math.trunc(n)));
}

/** Prepara y lanza el trabajo; devuelve la espera (o null con el error dicho). */
function start(ctx, name, fn, items, args) {
    const { vm } = ctx;
    const fail = (text) => { vm.log("ERROR", `parallel.${name}: ${text}`); return null; };
    if (!(fn instanceof UserFunction) && !closureFunction(fn)) return fail("expects a function of the script");
    if (fn instanceof KDict && !plainData(fn.get("__env"))) {
        return fail("the function captures something that is not data (a function or a module)");
    }
    if (!plainData(items) || !plainData(args)) {
        return fail("only data (numbers, text, arrays and objects) can go to another core");
    }
    const jobs = items ? items.map((item, i) => [copy(item), i]) : [copy(args)];
    const results = new Array(jobs.length).fill(null);
    let next = 0, cancelled = false;
    const stop = () => cancelled || vm.life.ended;
    const worker = async (own) => {
        while (next < jobs.length && !stop()) {
            const at = next++;
            // Lo que captura el closure, una copia para cada trabajo.
            const call = fn instanceof KDict ? KDict.from([["__call", fn.get("__call")], ["__env", copy(fn.get("__env"))]]) : fn;
            results[at] = await own.callTask(call, jobs[at], { budget: TURN, stop });
        }
    };
    const workers = Array.from({ length: Math.min(cores(vm), jobs.length) }, () => vm.fork(globalsFor(vm)));
    // En el turno siguiente: el script sigue enseguida, como con otro núcleo.
    const done = Promise.resolve().then(() => Promise.all(workers.map(worker))).then(() => (items ? results : results[0]));
    const waiter = new Waiter(done, { label: "parallel" });
    const cancel = waiter.cancel.bind(waiter);
    waiter.cancel = () => { cancelled = true; return cancel(); };
    return waiter;
}

export default {
    name: "parallel",
    functions: {
        map: (ctx, args) => {
            if (!Array.isArray(args[0])) { ctx.vm.log("ERROR", "parallel.map: expects a list and a function"); return null; }
            return start(ctx, "map", args[1] ?? null, args[0], null);
        },
        run: (ctx, args) => {
            const list = args[1] ?? null;
            if (list !== null && !Array.isArray(list)) {
                ctx.vm.log("ERROR", "parallel.run: the arguments go in a list: parallel.run(fn, [a, b])");
                return null;
            }
            return start(ctx, "run", args[0] ?? null, null, list || []);
        },
        cores: (ctx) => cores(ctx.vm),
    },
};
