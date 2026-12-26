#!/usr/bin/env node
// Lo que tardan el servidor de C y el nuevo, uno detrás de otro para que no se estorben.
// Los dos, tres veces por turnos; se queda la mediana de cada medida.   uso: node measure.js
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { C, NEW, ask, cpu, memory, processes, setup, sleep, start, stop } from "./lib.js";

const ROUNDS = Number(process.env.ROUNDS || 3), place = setup();
const at = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];
const call = (name, ...args) => JSON.stringify({ name, args });
const good = (r, what) => { if (r.status !== 200 && r.status !== 304) throw new Error(`${what}: ${r.status} ${r.body.toString().slice(0, 300)}`); return r; };

/** `n` veces, una detrás de otra. Da los milisegundos de cada una. */
async function each(n, f) { const out = []; for (let i = 0; i < n; i++) out.push(good(await f(), "each").ms); return out; }
/** Como un navegador: seis a la vez. */
async function six(jobs) { const left = [...jobs]; await Promise.all(Array.from({ length: 6 }, async () => { while (left.length) await left.shift()(); })); }

/** Lo que pide el navegador al abrir partinIde: la página, el código (siguiendo sus import), el .kbc, los módulos y los iconos. */
async function open(s, etags) {
    const from = performance.now();
    let count = 0;
    const get = async (path) => {
        count++;
        const r = good(await ask(s, "GET", path, etags.has(path) ? { "If-None-Match": etags.get(path) } : {}), path);
        if (r.headers.etag && r.headers.etag !== '""') etags.set(path, r.headers.etag);
        if (r.status === 200) etags.set(`body ${path}`, r.body.toString());
        return etags.get(`body ${path}`);
    };
    const html = await get("/partinide"), page = performance.now() - from, version = /"version":"([^"]+)"/.exec(html)?.[1];
    const seen = new Set([/from "(\/_web\/[^"]+)"/.exec(html)[1]]);
    for (let level = [...seen]; level.length;) {
        const next = [];
        await six(level.map((path) => async () => {
            for (const [, to] of (await get(path)).matchAll(/^(?:import|export)[^;]*?from "(\.[^"]+)"/gm)) {
                const url = new URL(to, `http://x${path}`).pathname;
                if (!seen.has(url)) { seen.add(url); next.push(url); }
            }
        }));
        level = next;
    }
    await get("/partinide/_app.kbc".replace("/partinide", "/_app/partinide"));
    const module = async (body) => { count++; return JSON.parse(good(await ask(s, "POST", "/_app/partinide/_module/computer", {}, body), body).body).value; };
    const where = await module(call("place"));
    await module(call("boot", where.root, where.config, []));
    const icons = readdirSync(join(place.share, "kintsugi/apps/partinide/files/assets/icons/dark")).slice(0, 30);
    // Con la versión en la dirección, la segunda vez el navegador no pregunta por ellos.
    if (!etags.has("icons")) await six(icons.map((name) => () => get(`/_app/partinide/assets/icons/dark/${name}?v=${version}`)));
    etags.set("icons", "1");
    return { ms: performance.now() - from, page, count };
}

async function measure(command) {
    rmSync(join(place.share, "kintsugi/compiled"), { recursive: true, force: true });   // lo guardado de la ronda anterior
    const out = {}, begun = performance.now(), s = await start(command, place, ["--apps"]);
    out["start, until it prints the link (ms)"] = performance.now() - begun;
    await sleep(300);
    out["memory, just started (MB)"] = memory(processes(s));
    const module = (body, path = "/uses/_module/files") => ask(s, "POST", path, {}, body), icon = () => ask(s, "GET", "/hello/icon.svg");
    if (place.partinide) {
        const etags = new Map(), first = await open(s, etags), second = await open(s, etags);
        out["partinIde, first time (ms)"] = first.ms;
        out["  its page: compiling (ms)"] = first.page;
        out["  requests"] = first.count;
        out["partinIde, again (ms)"] = second.ms;
        out["  its page, again (ms)"] = second.page;
    }
    good(await ask(s, "GET", "/uses"), "/uses");
    out["module, first call: starts it (ms)"] = good(await module(call("echo", 1)), "module").ms;
    await each(30, icon);   // para entrar en calor
    const icons = await each(400, icon), modules = await each(300, () => module(call("echo", "x")));
    out["an icon, median (ms)"] = at(icons, 0.5); out["an icon, p95 (ms)"] = at(icons, 0.95);
    out["a module, median (ms)"] = at(modules, 0.5); out["a module, p95 (ms)"] = at(modules, 0.95);
    const big = JSON.stringify({ name: "echo", args: ["x".repeat(1 << 20)] });
    out["a module, 1 MB there and back (ms)"] = at(await each(7, () => module(big)), 0.5);
    // 50 a la vez, mezcladas.
    const whole = [], one = [];
    for (let k = 0; k < 10; k++) {
        const from = performance.now();
        one.push(...(await Promise.all(Array.from({ length: 50 }, (_, i) => i % 5 === 0 ? module(call("echo", i)) : ask(s, "GET", i % 2 ? "/hello/icon.svg" : "/_web/vm/src/vm.js")))).map((r) => good(r, "50").ms));
        whole.push(performance.now() - from);
    }
    out["50 at the same time, all (ms)"] = at(whole, 0.5); out["  each, p95 (ms)"] = at(one, 0.95);
    // Un módulo ocupado 1,5 s; y una página que se compila.
    let busy = true;
    const slow = module(call("slow", 1.5)).then((r) => { busy = false; return good(r, "slow"); }), during = [];
    await sleep(50);
    while (busy) { during.push(good(await icon(), "icon").ms); await sleep(3); }
    out["an icon while a module is busy, p95 (ms)"] = at(during, 0.95); out["  the slowest (ms)"] = at(during, 1);
    if (!((await slow).ms > 1400)) throw new Error("the slow module was not slow");
    await sleep(500);
    const pids = processes(s), before = cpu(pids);
    out["memory, after all this (MB)"] = memory(pids);
    await sleep(3000);
    out["CPU at rest (% of a core)"] = (cpu(pids) - before) / 30;
    if (!await stop(s)) throw new Error("it does not stop");
    if (place.partinide) {
        const again = await start(command, place, ["--apps"]), third = await open(again, new Map());
        out["partinIde, first time after a restart (ms)"] = third.ms;
        out["  its page, after a restart (ms)"] = third.page;
        await stop(again);
    }
    return out;
}

try {
    if (!existsSync(NEW)) throw new Error(`${NEW} does not exist`);
    const all = { C: [], new: [] };
    for (let i = 0; i < ROUNDS; i++) for (const [name, command] of i % 2 ? [["new", NEW], ["C", C]] : [["C", C], ["new", NEW]]) all[name].push(await measure(command));
    console.log(`${"".padEnd(44)}${"C".padStart(10)}${"new".padStart(10)}${"times".padStart(9)}`);
    for (const what of Object.keys(all.C[0])) {
        const [a, b] = [all.C, all.new].map((rounds) => at(rounds.map((r) => r[what]), 0.5));
        console.log(`${what.padEnd(44)}${a.toFixed(2).padStart(10)}${b.toFixed(2).padStart(10)}${(a > 0 ? `x${(b / a).toFixed(1)}` : "").padStart(9)}`);
    }
} catch (e) {
    console.log(`FAIL  ${e.stack}`);
    process.exitCode = 1;
}
place.clean();
