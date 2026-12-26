#!/usr/bin/env node
// Una llamada mata el módulo con otras detrás: solo falla ella; las demás se contestan, en un
// proceso nuevo, y ninguna se ejecuta dos veces.   uso: node lost.js
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI, NEW, ask, setup, sleep, start, stop } from "./lib.js";

const place = setup(), log = join(place.dir, "data/log"), module = join(place.dir, "files.pz");
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"}  ${what}`); if (!ok) failed++; };
writeFileSync(module, `!# module
!# export die, note
!# permission computer
!# import "fs"
function die(s) { var end = now() + s; while (now() < end) { } exit(3); }
function note(n) { fs.append("${log}", n + "\\n"); return n; }
`);
execFileSync(CLI, ["module", "allow", module, "--yes"], { env: place.env, stdio: "pipe" });
const s = await start(NEW, place, ["--computer"]);
try {
    await ask(s, "GET", "/uses");
    const call = async (name, ...args) => JSON.parse((await ask(s, "POST", "/uses/_module/files", {}, JSON.stringify({ name, args }))).body);
    check((await call("note", "first")).value === "first", "the module answers");
    const dead = call("die", 0.4);
    await sleep(80);
    const names = Array.from({ length: 12 }, (_, i) => `n${i}`), rest = await Promise.all(names.map((n) => call("note", n)));
    check((await dead).error?.includes("stopped"), "the call that ended the module says it");
    check(rest.every((r, i) => r.value === names[i]), "the ones behind it are answered");
    check(readFileSync(log, "utf8").trim().split("\n").sort().join() === ["first", ...names].sort().join(), "and each one ran once");
} finally { await stop(s); place.clean(); }
process.exitCode = failed ? 1 : 0;
