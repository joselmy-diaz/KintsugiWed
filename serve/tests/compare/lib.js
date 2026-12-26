// Lo que comparten compare.js y measure.js: una carpeta temporal con programas y apps, los
// dos servidores en marcha y peticiones escritas a mano (para poder mandarlas mal).
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export const C = process.env.COMPARE_C || here("../../../out/build/release/host/kintsugi-web");
export const NEW = process.env.COMPARE_NEW || here("../../kintsugi-web");
export const CLI = process.env.KINTSUGICTL || "kintsugictl";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';
export const EVIL = `</title><script>alert("1")</script>&'`;

/** La carpeta: XDG_* y HOME propios, nunca los del usuario. */
export function setup() {
    const work = mkdtempSync(join(tmpdir(), "kintsugi-compare-")), home = join(work, "home"), dir = join(work, "programs"), share = join(work, "share");
    for (const d of [home, dir, join(dir, "data"), join(dir, ".secret"), join(share, "applications"), join(share, "kintsugi/icons"), join(work, "config")]) mkdirSync(d, { recursive: true });
    mkdirSync(join(work, "run"), { mode: 0o700 });
    const env = { ...process.env, HOME: home, TMPDIR: work, XDG_DATA_HOME: share, XDG_CONFIG_HOME: join(work, "config"), XDG_RUNTIME_DIR: join(work, "run"), NO_COLOR: "1" };
    for (const name of ["KINTSUGI_REMOTE", "KINTSUGI_REMOTE_TOKEN", "KINTSUGI_WEB_URL"]) delete env[name];
    const put = (name, text) => writeFileSync(join(dir, name), text);
    put("hello.pz", 'console.log("hi");\n');
    put("broken.pz", 'var x = ;\nvar t = "<script>alert(1)</script>";\n');
    put("año nuevo.pz", 'console.log("hi");\n');
    put("part.pz", "!# module\n!# export f\nfunction f() { return 1; }\n");   // un módulo no se abre
    put("icon.svg", SVG);
    put("notes.txt", "notes\n");
    put("page.html", "<script>alert(1)</script>");
    put("empty.js", "");
    put("data/a b.json", "{}");
    put(".hidden", "secret");
    put(".secret/key.txt", "secret");
    writeFileSync(join(work, "outside.txt"), "outside");
    symlinkSync(join(work, "outside.txt"), join(dir, "link.txt"));
    // Un módulo permitido, otro que no y uno que tarda.
    const module = (name, body) => { put(`${name}.pz`, `!# module\n!# export list, echo, slow, fail\n!# permission files.read "./data"\n!# import "fs"\n${body}`); };
    const body = 'function list() { return ["<a>", "año"]; }\nfunction echo(x) { return x; }\nfunction slow(s) { var end = now() + s; while (now() < end) { } return s; }\nfunction fail() { throw "it broke"; }\n';
    module("files", body);
    module("denied", body);
    put("uses.pz", '!# connect "./files.pz" in files\nconsole.log(files.list());\n');
    put("asks.pz", '!# connect "./denied.pz" in denied\nconsole.log(denied.list());\n');
    // Y uno con cuentas.
    put("people.pz", `!# module
!# export who, join, enter, leave for everyone
!# export mine for users
!# import "accounts"
function who() { return accounts.user(); }
function join(name, password) { return accounts.create(name, password); }
function enter(name, password) { return accounts.login(name, password); }
function leave() { return accounts.logout(); }
function mine() { return "of " + accounts.user(); }
`);
    put("social.pz", '!# connect "./people.pz" in people\nconsole.log(people.who());\n');
    for (const name of ["files.pz", "people.pz"]) execFileSync(CLI, ["module", "allow", join(dir, name), "--yes"], { env, stdio: "pipe" });
    const app = (name, title, code, icon) => {
        const files = join(share, "kintsugi/apps", name, "files");
        mkdirSync(files, { recursive: true });
        if (code) { writeFileSync(join(files, "main.pz"), code); writeFileSync(join(files, "../main"), "main.pz"); writeFileSync(join(files, "icon.svg"), SVG); }
        const image = join(share, "kintsugi/icons", `${name}.svg`);
        if (icon) writeFileSync(image, SVG);
        writeFileSync(join(share, "applications", `kintsugi-${name}.desktop`), `[Desktop Entry]\nName=${title}\nExec="${CLI}" run ${name}\nIcon=${icon ? image : "/etc/passwd"}\n`);
    };
    app("good", "Good app", '!# app\nconsole.log("hi");\n', true);
    app("hello", "Same name", '!# app\nconsole.log("hi");\n', false);
    app("evil", EVIL, '!# app\nconsole.log("hi");\n', false);
    app("local", "Uses files", '!# app\n!# import "fs"\nconsole.log(fs.dir());\n', false);
    app("old", "Old", null, false);
    const partinide = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "kintsugi/apps/partinide");
    const real = existsSync(partinide);
    if (real) {   // una copia de la instalada
        app("partinide", "partinIde", "", true);
        cpSync(partinide, join(share, "kintsugi/apps/partinide"), { recursive: true });
    }
    return { work, dir, env, share, partinide: real, clean: () => rmSync(work, { recursive: true, force: true }) };
}

// Si el guion acaba mal, que no quede ninguno en marcha.
const started = [];
process.on("exit", () => { for (const child of started) if (child.exitCode === null && child.signalCode === null) child.kill(); });

export async function start(command, place, options = []) {
    const child = spawn(command, [place.dir, "--port", "0", "--kintsugictl", CLI, ...options], { env: place.env, stdio: ["ignore", "pipe", "pipe"], cwd: place.work });
    started.push(child);
    const s = { child, out: "", err: "", command };
    child.on("error", (e) => { s.err += e.message; });
    child.stdout.on("data", (d) => { s.out += d; });
    child.stderr.on("data", (d) => { s.err += d; });
    for (let i = 0; i < 1000 && !s.out.includes("Ctrl+C") && child.exitCode === null; i++) await sleep(10);
    const link = /Open: http:\/\/127\.0\.0\.1:(\d+)(\S*)\?key=([\w-]+)/.exec(s.out);
    if (!link) { child.kill(); throw new Error(`${command} did not start:\n${s.out}${s.err}`); }
    s.port = Number(link[1]);
    s.key = link[3];
    const file = join(place.env.XDG_RUNTIME_DIR, `kintsugi-web/${s.port}.json`);
    s.control = existsSync(file) ? { file, ...JSON.parse(readFileSync(file, "utf8")) } : null;
    s.cookie = (await ask(s, "GET", `/?key=${s.key}`)).headers["set-cookie"]?.split(";")[0];
    return s;
}

export async function stop(s) {
    if (s.child.exitCode === null) s.child.kill("SIGTERM");
    for (let i = 0; i < 300 && s.child.exitCode === null && s.child.signalCode === null; i++) await sleep(10);
    if (s.child.exitCode === null && s.child.signalCode === null) { s.child.kill("SIGKILL"); return false; }
    return true;
}

/** Bytes tal cual a un socket; da {status, headers, body, ms}. status 0: cerró sin contestar. */
export function raw(port, bytes, wait = 20000) {
    return new Promise((done) => {
        const parts = [], from = performance.now(), socket = connect({ port, host: "127.0.0.1", noDelay: true }, () => socket.write(bytes));
        let ended = false;
        const end = () => {
            if (ended) return;
            ended = true;
            socket.destroy();
            const all = Buffer.concat(parts), cut = all.indexOf("\r\n\r\n"), lines = all.subarray(0, Math.max(cut, 0)).toString("latin1").split("\r\n");
            const headers = {};
            for (const line of lines.slice(1)) { const i = line.indexOf(":"), name = line.slice(0, i).toLowerCase(); headers[name] = (name in headers ? headers[name] + " || " : "") + line.slice(i + 1).trim(); }
            done({ status: Number(/^HTTP\/1\.\d (\d+)/.exec(lines[0])?.[1] ?? 0), headers, body: cut < 0 ? Buffer.alloc(0) : all.subarray(cut + 4), ms: performance.now() - from });
        };
        // Se para con la respuesta entera, sin esperar a que cierre: así lo hace un navegador.
        let need = -1;
        socket.on("data", (d) => {
            parts.push(d);
            if (need < 0) {
                const all = Buffer.concat(parts), cut = all.indexOf("\r\n\r\n");
                if (cut < 0) return;
                const length = /\r\ncontent-length: *(\d+)/i.exec(all.subarray(0, cut).toString("latin1"));
                const status = Number(all.subarray(9, 12).toString());
                need = /^HEAD /.test(bytes) || status === 304 || status === 204 ? cut + 4 : length ? cut + 4 + Number(length[1]) : Infinity;
                parts.splice(0, parts.length, all);
            }
            if (parts.reduce((n, p) => n + p.length, 0) >= need) end();
        });
        socket.on("end", end);
        socket.on("error", end);
        socket.setTimeout(wait, end);
    });
}

/** Una petición normal; `headers` cambia las de siempre (null: quitarla). */
export function ask(s, method, path, headers = {}, body = null) {
    const all = { Host: `127.0.0.1:${s.port}`, "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0", ...(s.cookie ? { Cookie: s.cookie } : {}), ...(body !== null ? { "Content-Type": "application/json", Origin: `http://127.0.0.1:${s.port}`, "Content-Length": Buffer.byteLength(body) } : {}), ...headers };
    return raw(s.port, `${method} ${path} HTTP/1.1\r\n${Object.entries(all).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n${body ?? ""}`);
}

/** Los procesos de un servidor, sin los de sus módulos ni el compilador. */
export function processes(s) {
    const parent = new Map();
    for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
        try { const stat = readFileSync(`/proc/${pid}/stat`, "utf8"); parent.set(Number(pid), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])); } catch { }
    }
    const command = (pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0"); } catch { return []; } };
    const found = [], next = [s.child.pid];
    while (next.length) {
        const pid = next.pop();
        found.push(pid);
        for (const [child, of] of parent) if (of === pid && command(child)[1] !== "module") next.push(child);
    }
    return found;
}
export const cpu = (pids) => pids.reduce((n, pid) => { const stat = readFileSync(`/proc/${pid}/stat`, "utf8"), f = stat.slice(stat.lastIndexOf(")") + 2).split(" "); return n + Number(f[11]) + Number(f[12]); }, 0) * 10;   // ms
export const memory = (pids) => pids.reduce((n, pid) => n + Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]), 0) / 1024;   // MB
