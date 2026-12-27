#!/usr/bin/env node
// maxSteps cuenta todo lo que ejecuta el programa: también lo de dentro de un
// map (hasta uno que se llama a sí mismo), un sort, un try o parallel.
//
// uso: node run_limit.js [kintsugictl]

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VM } from "../src/index.js";
import { kintsugictl } from "./paths.js";

const cli = kintsugictl(process.argv[2]), work = mkdtempSync(join(tmpdir(), "limitjs-"));
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };

// Si algo no se corta dentro de un map, el hilo no vuelve: lo dice otro proceso
// (el tiempo de la prueba en ctest). Lo que se queda esperando, aquí.
const late = setTimeout(() => { console.log("FAIL: a program did not stop"); process.exit(1); }, 20000);

async function run(code, options) {
    const file = join(work, "app.pz");
    writeFileSync(file, code);
    execFileSync(cli, ["-i", file], { cwd: work, stdio: "pipe" });
    let out = "";
    const errors = [];
    const vm = new VM({ write: (t) => { out += t; }, log: (level, t) => { if (level === "ERROR") errors.push(t); } });
    vm.load(readFileSync(join(work, "app.pz.kbc")));
    const ok = await vm.run(options);
    return { vm, ok, out: out.replace(/\x1b\[[0-9;]*m/g, "").trim(), errors, over: errors.filter((t) => t.includes("ran more than 20000 instructions")).length };
}

const endless = {
    "a loop": `while (true) {}`,
    "a loop inside map": `[1].map((x) => { while (true) {} });`,
    "a map that calls itself": `var a = [1, 2]; function f(x) { return a.map(f); } f(1);`,
    "a sort that calls itself": `var a = [3, 1, 2]; function f(x, y) { a.slice(0).sort(f); return 1; } f(1, 2);`,
    "errors that are caught": `while (true) { try { [1].map((x) => { throw "no"; }); } catch (e) {} }`,
    "a loop inside parallel": `!# import "parallel"\nawait parallel.map([1, 2], (x) => { while (true) {} });`,
};
for (const [what, code] of Object.entries(endless)) {
    const r = await run(code + `\nconsole.log("after");`, { maxSteps: 20000 });
    check(r.ok === false && r.over === 1 && r.out === "", `${what}: ok ${r.ok}, said ${r.over} times, printed "${r.out}"`);
}

// Lo que se ejecuta dentro de un map cuenta lo que gasta, no más: 100 llamadas caben.
const short = `var n = 0; for i in 100 { [1, 2].map((x) => { n += x; }); } console.log(n);`;
const enough = await run(short, { maxSteps: 20000 });
check(enough.ok && enough.out === "300" && !enough.errors.length, `a short program fits: ${enough.out} ${enough.errors}`);
const few = await run(short, { maxSteps: 1000 });
check(!few.ok && few.errors.length === 1, `and does not with fewer: ${few.errors}`);

// Sin tope, y las llamadas de después (los eventos de una página) no gastan del tope.
check((await run(short)).out === "300", "without a limit");
const page = await run(`function click() { var s = 0; for i in 5000 { s += 1; } return s; }\nclick();`, { maxSteps: 90000 });
const click = () => page.vm.call(page.vm.functions.at(-1));
check(page.ok && [1, 2, 3].every(() => click() === 5000), `calls after the program: ${page.ok} ${click()} ${page.errors}`);

clearTimeout(late);
rmSync(work, { recursive: true, force: true });
console.log(`run_limit: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
