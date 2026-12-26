#!/usr/bin/env node
// Karakuri para la VM web, sin navegador (no se pinta: se mira la lista de sprites).
// Los juegos de prueba son los de Karakuri en C (Karakuri/tests/scripts), con las
// mismas teclas y la misma salida, y todos sus ejemplos tienen que abrirse.
//
// uso: node run_karakuri.js [kintsugictl]   (KARAKURI_DIR: por defecto, ../Karakuri)

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VM } from "../../vm/src/index.js";
import { kintsugictl } from "../../vm/tests/paths.js";
import trama from "../../trama/src/index.js";
import karakuri from "../src/index.js";

const here = fileURLToPath(new URL(".", import.meta.url)), cli = kintsugictl(process.argv[2]);
const source = process.env.KARAKURI_DIR || join(here, "../../../Karakuri");
const work = mkdtempSync(join(tmpdir(), "karakurijs-"));
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };

/** keys: {frame: (game) => ...}; watch(game): cada juego, tras cada frame. */
async function run(file, { frames = 60, keys = {}, args = [], watch } = {}) {
    const out = join(work, "game.kbc");
    execFileSync(cli, ["-i", "-o", out, file], { stdio: "pipe", env: { ...process.env, KINTSUGI_PLUGIN_PATH: [process.env.KINTSUGI_PLUGIN_PATH, join(here, "../../site/plugin")].filter(Boolean).join(":") } });
    let text = "", errors = "";
    const vm = new VM({
        plugins: { trama, karakuri },
        write: (t) => { text += t; },
        log: (level, t) => { errors += `[${level}] ${t}\n`; },
        host: {
            args, env: { TRAMA_FRAMES: String(frames), KARAKURI_FRAME_TIME: "0.0166666667" },
            onGame: (game) => {
                const real = game.frame.bind(game);
                let n = 0;
                game.frame = (at) => { n++; keys[n]?.(game); real(at); watch?.(game, n); };
            },
        },
    });
    vm.load(readFileSync(out));
    const ok = await vm.run();
    return { ok, text: text.replace(/\x1b\[[0-9;]*m/g, ""), errors };
}

try {
    if (!existsSync(join(source, "tests/scripts/game.pz"))) {
        console.log(`skip: no Karakuri in ${source} (KARAKURI_DIR)`);
    } else {
        // Las de keys.txt.
        const keys = {
            10: (g) => g.input.key("Right", true), 20: (g) => g.input.key("Right", false),
            30: (g) => { g.input.key("Space", true); g.input.key("Space", false); },
            40: (g) => { g.at = [100, 100]; g.input.mouse.down = g.input.mouse.pressed = true; }, 45: (g) => { g.input.mouse.down = false; },
        };
        let batch = null;
        const game = await run(join(source, "tests/scripts/game.pz"), { keys, watch: (g) => { batch ??= { floats: [...g.batch.floats.slice(0, 72)], bytes: [...g.batch.bytes.slice(0, 288)], shorts: [...g.batch.shorts.slice(0, 144)], runs: g.batch.runs.map((r) => r.count) }; } });
        const has = (line) => check(game.text.split("\n").includes(line), `game.pz: ${line}\n${game.text}${game.errors}`);
        has("ids 1 2 2 1 ");
        has("ok true steps 120 seconds 1 right 20 taps 1 up 1 clicks 1");
        has("drawn 9 3 200 200 120");
        for (const e of ["only inside the draw function", "rate must be between", "must be functions", "outside the 2x2 image"]) check(game.errors.includes(e), `game.pz says "${e}": ${game.errors}`);
        // Lo mismo que pinta el de C: [x, y, medio ancho, medio alto, ángulo], el trozo y el color.
        const item = (i) => [batch.floats.slice(i * 8, i * 8 + 5), batch.shorts.slice(i * 16 + 10, i * 16 + 14), batch.bytes.slice(i * 32 + 28, i * 32 + 32)];
        const same = (i, want, what) => check(JSON.stringify(item(i)) === JSON.stringify(want), `${what}: ${JSON.stringify(item(i))}`);
        same(0, [[50, 50, 20, 20, 0], [0, 0, 2, 2], [255, 255, 255, 255]], "a sprite");
        same(2, [[120, 100, 5, 5, 0], [1, 0, 2, 1], [255, 255, 255, 255]], "a piece in a list");
        same(4, [[110, 110, 10, 10, 0], [0, 0, 1, 1], [0, 128, 0, 128]], "the camera and the opacity");
        same(8, [[100, 160, 15, 15, 0], [0, 0, 64, 64], [0, 255, 255, 255]], "a circle");
        check(batch.runs.join() === "4,4,1", `calls: ${batch.runs}`);

        const mouse = { 1: (g) => { g.at = [100, 100]; } };
        const fit = await run(join(source, "tests/scripts/fit.pz"), { frames: 5, keys: mouse });
        for (const line of ["contain 100x50 mouse 50,25", "expand 100x100 mouse 50,50", "none 200x200 mouse 100,100", "bad false false"]) {
            check(fit.text.split("\n").includes(line), `fit.pz: ${line}\n${fit.text}${fit.errors}`);
        }

        // Los ejemplos, con lo que tienen al lado.
        cpSync(join(source, "examples"), join(work, "examples"), { recursive: true });
        for (const name of readdirSync(join(work, "examples")).filter((f) => f.endsWith(".pz") && f !== "worm.pz" && !/^!# module$/m.test(readFileSync(join(work, "examples", f), "utf8")))) {
            let drawn = 0;
            const { ok, errors } = await run(join(work, "examples", name), { frames: 5, args: name === "swarm.pz" ? ["500"] : [], watch: (g) => { drawn = g.batch.count; } });
            check(ok && !errors && drawn > 0, `example ${name}: ${drawn} sprites\n${errors}`);
        }

        // particles.pz: las nubes, y lo que pasa al jugar.
        let most = 0, closest = Infinity;
        const particles = await run(join(work, "examples/particles.pz"), { frames: 200, keys: {
            20: (g) => { g.input.key("Space", true); g.input.key("Space", false); }, 60: (g) => { g.input.key("P", true); g.input.key("P", false); },
            100: (g) => { g.input.key("P", true); g.input.key("P", false); g.input.key("Backspace", true); g.input.key("Backspace", false); },
        }, watch: (g, n) => { if (n === 50) most = g.batch.count; closest = Math.min(closest, g.batch.count); } });
        check(most > 2000 && closest > 700 && particles.text.startsWith("2 clouds, ") && !particles.errors, `particles.pz: ${most} ${closest} ${particles.text}${particles.errors}`);
    }

    // Un juego que falla dice por qué, y exit() lo cierra.
    writeFileSync(join(work, "bad.pz"), `!# import "karakuri"
console.log("a", karakuri.window(null, {fit: "x"}), karakuri.window(null, {world: 3}), karakuri.window(null, {background: "red"}));
karakuri.circle(1, 1, 1);
console.log("b", karakuri.sprite(99, 1, 1), karakuri.pixels([], {}), karakuri.cut(0, 0, 0, 1, 1), karakuri.view().width);
var n = 0;
karakuri.window(null, {update: dt => { n += 1; if (n == 3) { exit(0); } }, draw: () => { karakuri.image("late.png"); }});
console.log("never");
`);
    const bad = await run(join(work, "bad.pz"));
    check(/^a false false false\nb +0\n$/.test(bad.text) && bad.errors.includes("before opening the window"), `bad.pz: ${bad.text}${bad.errors}`);
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
