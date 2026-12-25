// El site.pz en marcha: da su configuración y contesta a su `api`. Es un
// programa de Kintsugi normal, con sus plugins (fs, daemon, http...), que habla
// con el servidor por líneas JSON. Una petición detrás de otra: lo que guarda en
// sus variables vale para todas, y se pierde al reiniciarse.

import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { rmSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { readConfig } from "./config.js";

const START_MS = 15000, CALL_MS = 30000, MAX_QUEUE = 100;

// Lo que se añade a site.pz. La marca separa las respuestas de lo que escriba él.
const bridge = (file, mark) => `!# import "./${file}" in s
var line = "";
console.log("${mark}" + to_json({site: s.site}));
while (true) {
    line = console.input();
    if (line == null) { exit(0); }
    var m = from_json(line);
    var run = s.site.api[m.key];
    console.log("${mark}" + to_json({value: run(m.request)}));
}
`;

export function siteProgram(file, cli) {
    const dir = dirname(file);
    let child = null, waiting = null, changed = true, queue = Promise.resolve(), queued = 0, said = "", problem = null, config = null;
    const changes = new Set();   // a quién avisar

    /** Una respuesta, o null si murió, no contestó a tiempo o dio un error. */
    const next = (ms) => new Promise((resolve) => {
        const timer = setTimeout(() => { stop(); finish(null); }, ms);
        const finish = (value) => { clearTimeout(timer); waiting = null; resolve(value); };
        waiting = finish;
    });
    const stop = () => { const old = child; child = null; old?.kill("SIGKILL"); };

    async function start() {
        stop();
        said = "";
        const mark = `@${randomBytes(8).toString("hex")}:`;
        // Al lado de site.pz: sus rutas (fs) son relativas a la carpeta del programa.
        const main = join(dir, `.kintsugi-web-${randomBytes(6).toString("hex")}.pz`);
        writeFileSync(main, bridge(basename(file), mark), { mode: 0o600 });
        try {
            // La salida de errores, por la misma tubería: así un error va antes que su respuesta.
            const own = child = spawn("/bin/sh", ["-c", 'exec "$0" "$1" 2>&1', cli, main], { cwd: dir, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, NO_COLOR: "1" } });
            own.stdin.on("error", () => {});
            const dead = () => { if (child !== own) return; child = null; waiting?.(null); };
            own.on("error", dead);
            const lines = createInterface({ input: own.stdout });
            lines.on("line", (line) => {
                if (child !== own) return;
                if (line.startsWith(mark)) { waiting?.(JSON.parse(line.slice(mark.length))); return; }
                said = `${said}${line}\n`.slice(-4000);
                process.stderr.write(`${line.replaceAll(basename(main), "the site")}\n`);
            });
            lines.on("close", dead);
            const first = await next(START_MS);
            if (!first) return said.trim() || "it did not start";
            config = readConfig(first.site ?? null, dir);
            return null;
        } catch (e) {
            stop();
            return e.message;
        } finally {
            rmSync(main, { force: true });
        }
    }
    const inTurn = (work) => { const turn = queue.then(work); queue = turn.catch(() => {}); return turn; };
    const refresh = async () => {
        if (!changed) return;
        changed = false;
        problem = await start();
        for (const f of changes) f();
    };
    process.on("exit", stop);
    try {
        watch(dir, { recursive: true }, (_, name) => { if (/\.(pz|conf)$/.test(name ?? "") && !basename(name).startsWith(".")) changed = true; }).on("error", () => {}).unref();
    } catch { /* sin avisos: hay que reiniciar el servidor */ }

    return {
        dir,
        /** Al día con los .pz de la carpeta. Da el problema (texto), o null. */
        ready: () => (changed ? inTurn(refresh).then(() => problem) : Promise.resolve(problem)),
        config: () => config,
        onChange: (f) => changes.add(f),
        /** {value} de la función, o {error: "busy"|"failed"}. */
        call(key, request) {
            if (queued >= MAX_QUEUE) return Promise.resolve({ error: "busy" });
            queued++;
            return inTurn(async () => {
                await refresh();
                if (problem) return { error: "failed" };
                if (!child) { changed = true; await refresh(); }   // se había parado
                if (!child) return { error: "failed" };
                said = "";
                const answer = next(CALL_MS);
                child.stdin.write(`${JSON.stringify({ key, request })}\n`);
                const got = await answer;
                // Tras un error la función da null: no es un «no está».
                return !got || /\[ERROR\]/.test(said) ? { error: "failed" } : { value: got.value ?? null };
            }).finally(() => { queued--; });
        },
    };
}
