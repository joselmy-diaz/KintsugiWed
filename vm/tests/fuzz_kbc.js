#!/usr/bin/env node
// Fuzzing de la VM web con .kbc cambiados: parte de los .kbc de
// tests/lenguaje (compilados con kintsugictl) y cambia, quita o repite bytes
// al azar. Un .kbc roto tiene que acabar en KbcError o en un error de la VM,
// nunca en una excepción sin capturar ni en un cuelgue.
//
// uso: node fuzz_kbc.js [segundos=20] [semilla] [kintsugictl]

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VM, KbcError } from "../src/index.js";
import { KINTSUGI_DIR, kintsugictl } from "./paths.js";

const [secondsArg, seedArg, cliArg] = process.argv.slice(2);
const cli = kintsugictl(cliArg);
const seconds = Number(secondsArg || 20);
let seed = Number(seedArg || Date.now()) >>> 0 || 1;
const random = () => {   // xorshift32: repetible con la misma semilla
    seed ^= seed << 13; seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5; seed >>>= 0;
    return seed / 4294967296;
};
const pick = (n) => Math.floor(random() * n);

const src = join(KINTSUGI_DIR, "tests/lenguaje");
const work = mkdtempSync(join(tmpdir(), "kvmjs-fuzz-"));
const corpus = [];
try {
    cpSync(src, work, { recursive: true });
    for (const f of readdirSync(work).filter((f) => f.endsWith(".pz"))) {
        try {
            execFileSync(cli, ["-i", f], { cwd: work, stdio: "pipe" });
            corpus.push(readFileSync(join(work, `${f}.kbc`)));
        } catch { /* un .pz que no compila no entra */ }
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
if (!corpus.length) { console.error("fuzz_kbc: no .kbc to start from"); process.exit(1); }

function mutate(bytes) {
    const out = Array.from(bytes);
    const n = 1 + pick(8);
    for (let k = 0; k < n; k++) {
        const at = pick(out.length + 1);
        switch (pick(4)) {
            case 0: if (out.length) out[at % out.length] = pick(256); break;
            case 1: out.splice(at, 1 + pick(4)); break;
            case 2: out.splice(at, 0, ...Array.from({ length: 1 + pick(4) }, () => pick(256))); break;
            case 3: if (out.length) out[at % out.length] ^= 1 << pick(8); break;
        }
    }
    return Uint8Array.from(out);
}

console.log(`fuzz_kbc: ${corpus.length} files, ${seconds} s, seed ${seed}`);
const end = Date.now() + seconds * 1000;
let runs = 0;
while (Date.now() < end) {
    const startSeed = seed;
    const input = mutate(corpus[pick(corpus.length)]);
    // Una espera de verdad (wait(10)) alargaría el fuzzing: main sin
    // funciones, y un tope de instrucciones contra los bucles infinitos.
    let internal = null;
    const vm = new VM({
        write: () => {},
        log: (level, text) => { if (text.includes("internal error")) internal = text; },
        plugins: { main: { name: "main", global: true, functions: {} } },
    });
    // maxSteps no cuenta lo que se ejecuta dentro de un map (que puede llamarse a
    // sí mismo): también tiene su tope.
    const execute = vm.execute;
    let calls = 0;
    vm.execute = function (baseDepth, budget) {
        if (budget !== Infinity) return execute.call(this, baseDepth, budget);
        if (++calls > 5000) throw new RangeError("too many calls from native code");
        return execute.call(this, baseDepth, 200_000);
    };
    try {
        vm.load(input);
    } catch (e) {
        if (e instanceof KbcError || e instanceof RangeError) { runs++; continue; }
        console.error(`fuzz_kbc: load threw ${e?.stack || e} (seed ${startSeed})`);
        process.exit(1);
    }
    try {
        const r = vm.run({ maxSteps: 200_000, yieldEvery: 200_000 });
        // Sin esperas, run termina en la primera vuelta: se mira el resultado.
        await Promise.race([r, new Promise((_, no) => setTimeout(() => no(new Error("hang")), 2000))]);
    } catch (e) {
        console.error(`fuzz_kbc: run threw ${e?.stack || e} (seed ${startSeed})`);
        process.exit(1);
    }
    if (internal) {
        console.error(`fuzz_kbc: ${internal} (seed ${startSeed})`);
        process.exit(1);
    }
    runs++;
}
console.log(`fuzz_kbc: ${runs} runs, no crashes`);
