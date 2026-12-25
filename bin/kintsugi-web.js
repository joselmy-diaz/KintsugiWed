#!/usr/bin/env node
// Programas .pz en el navegador, cada uno con su dirección corta:
//
//   node bin/kintsugi-web.js app.pz carpeta/ [--terminal] [--open]
//   → http://127.0.0.1:8090/app
//   node bin/kintsugi-web.js --site site.pz    una página web escrita en Kintsugi (site/README.md)
//
// Los compila al abrir la página: recargar enseña los cambios. Para usarlo en
// esta máquina, no para publicar:
//   - escucha solo en 127.0.0.1;
//   - se entra con la clave que imprime (?key=...), que deja una cookie: la
//     dirección queda limpia y se puede recargar. Sin ella no da nada. Cada
//     navegador tiene su sesión: Kintsugi Settings las enseña y las cierra (sessions.js);
//   - de cada programa sirve su carpeta (imágenes, open_file), sin ocultos;
//   - --terminal da a las páginas una shell con tu usuario (terminal/README.md);
//   - --server app.pz corre ese programa en este equipo y la página enseña su interfaz:
//     para lo que un navegador no tiene (archivos, varios núcleos, sus plugins);
//   - --apps enseña las apps instaladas: corren en este equipo con tu usuario y
//     se usan desde la página (screen/README.md).
// Las tres están apagadas si no se piden, y con ellas la sesión acaba a las 12 h (--hours).
// Con KINTSUGI_REMOTE y KINTSUGI_REMOTE_TOKEN las páginas usan ese demonio
// (gateway/README.md), como un script normal.

import { createServer } from "node:http";
import { createReadStream, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { control, sessionStore } from "./sessions.js";

const USAGE = `usage: kintsugi-web.js APP.pz|DIR... [options]
Opens .pz programs in the browser at http://127.0.0.1:PORT/NAME

  --site FILE.pz      a web site: its settings, pages and api are in that program

  --port N            port (8090; 0: a free one)
  --open              open the browser
  --server FILE.pz    run it on this computer, as you, and show its interface in the page
                      (repeat for more); for what a browser lacks: files, cores, plugins
  --terminal          let the pages use a shell of this machine, as you
  --apps              the installed apps too: they run here, as you, and open in the page
  --hours N           how long the session lasts with --terminal, --server or --apps (12, at most 24)
  --kintsugictl PATH  the compiler (kintsugictl)
`;
const fail = (text) => { process.stderr.write(`kintsugi-web: ${text}\n`); process.exit(1); };
const options = { site: "", port: "8090", hours: "12", kintsugictl: "kintsugictl", open: false, terminal: false, apps: false }, given = [], served = [], chosen = new Set();
for (let args = process.argv.slice(2), i = 0; i < args.length; i++) {
    const name = args[i].replace(/^--/, "");
    if (args[i] === "-h" || args[i] === "--help") { process.stdout.write(USAGE); process.exit(0); }
    if (!args[i].startsWith("--")) given.push(args[i]);
    else if (name === "server") { if (args[++i] === undefined) fail("--server needs a program"); served.push(args[i]); }
    else if (!Object.hasOwn(options, name)) fail(`unknown option ${args[i]}\n${USAGE}`);
    else if (typeof options[name] === "boolean") options[name] = chosen.add(name) && true;
    else if (args[++i] === undefined) fail(`--${name} needs a value`);
    else options[name] = chosen.add(name) && args[i];
}
// Solo para las páginas con ese permiso: ni la terminal, ni site.pz, ni el
// compilador, ni el navegador que abre --open lo heredan.
const { KINTSUGI_REMOTE: remote, KINTSUGI_REMOTE_TOKEN: remoteToken } = process.env;
delete process.env.KINTSUGI_REMOTE;
delete process.env.KINTSUGI_REMOTE_TOKEN;

let site = null;   // site.pz en marcha; la línea de órdenes gana a lo que dice
if (options.site) {
    if (given.length || served.length) fail("--site goes alone: the programs are in its pages");
    let file;
    try { file = realpathSync(options.site); } catch { fail(`${options.site} does not exist`); }
    site = (await import("../site/program.js")).siteProgram(file, options.kintsugictl);
    const problem = await site.ready();
    if (problem) fail(`${options.site}: ${problem}`);
    const config = site.config();
    for (const name of ["port", "terminal", "apps", "hours"]) if (config[name] !== undefined && !chosen.has(name)) options[name] = config[name];
    if (config.public && (options.terminal || options.apps)) fail("a public site cannot give the terminal or the apps of this computer");
}
const open = site?.config().public ?? false;   // sin clave: hasta reiniciar no cambia
const hours = Number(options.hours);
if (!(hours > 0 && hours <= 24)) fail("--hours: from 0 to 24");
if (!given.length && !served.length && !options.apps && !site) fail(`which programs?\n${USAGE}`);

// ---------------------------------------------------------------- programas

const web = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0));

const apps = new Map();   // nombre -> {file, dir, kbc, map, here (corre en este equipo)}
for (const path of served) {
    let file;
    try { file = realpathSync(path); } catch { fail(`${path} does not exist`); }
    const name = basename(file, ".pz");
    if (extname(file) !== ".pz") fail(`${path} is not a .pz program`);
    if (apps.has(name)) fail(`two programs are called ${name}`);
    apps.set(name, { name, file, dir: dirname(file), here: true });
}
for (const path of given) {
    let file;
    try { file = realpathSync(path); } catch { fail(`${path} does not exist`); }
    const files = statSync(file).isDirectory() ? readdirSync(file).filter((f) => f.endsWith(".pz")).map((f) => join(file, f)) : [file];
    for (const f of files) {
        if (extname(f) !== ".pz") fail(`${path} is not a .pz program`);
        const name = basename(f, ".pz");
        if (apps.get(name)?.file === f) continue;   // en su carpeta, el que se dio con --server
        if (apps.has(name)) fail(`two programs are called ${name}`);
        apps.set(name, { name, file: f, dir: dirname(f), kbc: null, map: null });
    }
}
if (!apps.size && !options.apps && !site) fail("there are no .pz programs there");

// Los módulos del navegador (`web`, `karakuri`) los conoce el compilador por su descriptor.
const compiling = { ...process.env, KINTSUGI_PLUGIN_PATH: [process.env.KINTSUGI_PLUGIN_PATH, join(web, "site/plugin")].filter(Boolean).join(":") };

/** Lo compila; da el texto del error, o null. */
const compile = (app) => new Promise((resolve) => {
    const out = join(work, `${randomBytes(6).toString("hex")}.kbc`);
    execFile(options.kintsugictl, ["-i", "-o", out, app.file], { env: compiling }, (error, stdout, stderr) => {
        const read = (f) => { try { return readFileSync(f); } catch { return null; } finally { rmSync(f, { force: true }); } };
        const kbc = read(out), map = read(`${out}.map`);
        if (error || !kbc) { resolve(`${stdout}${stderr}`.trim() || error?.message || "it does not compile"); return; }
        Object.assign(app, { kbc, map });
        resolve(null);
    });
});

// ---------------------------------------------------------------- quién entra

const daemon = remote && remoteToken ? { url: remote, token: remoteToken } : undefined;
const gives = { terminal: options.terminal, apps: options.apps || served.length > 0, daemon: daemon !== undefined };
const store = sessionStore(gives.terminal || gives.apps ? hours * 3600e3 : Infinity, gives);
const cookieName = () => `kintsugi-${server.address().port}`;   // las cookies no distinguen puertos

// Host: que un nombre de fuera apuntado a 127.0.0.1 no valga.
const rightHost = (req) => ["127.0.0.1", "localhost"].some((h) => req.headers.host === `${h}:${server.address().port}`) ||
    (site?.config()?.domains.includes(req.headers.host) ?? false);
/** La sesión de la cookie, o null. */
function sessionOf(req) {
    const found = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(`${cookieName()}=`));
    return found === undefined ? null : store.find(found.slice(cookieName().length + 1));
}

// ---------------------------------------------------------------- páginas

const TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json", ".pz": "text/plain; charset=utf-8", ".trama": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8", ".conf": "text/plain; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm",
};
const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const json = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");
const document = (title, body, { lang = "en", description = "", head = "", icon = false } = {}) => `<!doctype html>
<html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>html,body{margin:0;height:100%;background:#15191f;color:#e6e6e6;font:16px system-ui}main{max-width:40em;margin:0 auto;padding:3em 1em}
a{color:#e2b23a}h2{font-size:1em;color:#98a2b3;margin:2em 0 .8em}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(11em,1fr));gap:.7em}
.card{display:flex;align-items:center;gap:.7em;padding:.8em;border:1px solid #2b323d;border-radius:12px;background:#1c222b;color:inherit;font:inherit;text-align:left;text-decoration:none;cursor:pointer;min-width:0}
.card:hover,.card:focus-visible{border-color:#e2b23a;outline:0}.card img,.card i{width:2em;height:2em;flex:none;border-radius:8px}
.card i{display:grid;place-items:center;background:#2b323d;color:#e2b23a;font-style:normal}.card span{min-width:0;overflow-wrap:anywhere}.card small{display:block;color:#98a2b3}
pre{white-space:pre-wrap;color:#ff8a80}</style>
${description ? `<meta name="description" content="${escape(description)}">\n` : ""}${icon ? `<link rel="icon" href="/favicon.ico">\n` : ""}${head}
${body}
`;

function send(res, status, type, body, headers = {}) {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer", "Content-Security-Policy": "frame-ancestors 'none'", ...site?.config()?.headers, ...headers }).end(body);
}
const page = (res, status, title, body) => send(res, status, TYPES[".html"], document(title, body));
const missing = (res) => page(res, 404, "Not found", `<main><h1>Not found</h1><p><a href="/">${site ? "Home" : "All the programs"}</a></main>`);

const { PAGE_CSS } = site ? await import("../trama/src/dom.js") : {};

/** El archivo de `dir` que se puede dar (sin salir de ella ni los ocultos), o null. */
function fileIn(dir, path) {
    try {
        const file = realpathSync(join(dir, path)), inside = relative(dir, file);
        return inside.startsWith("..") || inside.split(sep).some((p) => p.startsWith(".")) || !statSync(file).isFile() ? null : file;
    } catch {
        return null;
    }
}

// Un archivo abierto como página podría llevar código, y con la dirección de este
// servidor usaría la sesión: en una caja, sin permisos.
const BOXED = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";

function sendFile(res, dir, path) {
    const file = fileIn(dir, path);
    if (!file) return missing(res);
    // El código de la VM y Trama no; en un sitio, un .html de sus `files` es una página suya.
    const boxed = !dir.startsWith(web + sep) && (!site || extname(file) === ".svg");
    res.writeHead(200, { "Referrer-Policy": site ? "same-origin" : "no-referrer", ...(boxed ? { "Content-Security-Policy": BOXED } : {}), "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...site?.config()?.headers });
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

/** ¿Hay un archivo que se pueda dar? */
const exists = (dir, path) => fileIn(dir, path) !== null;

/** La página de un programa. `more`: {args, title, description, lang, head, icon}. */
function programPage(res, status, more, { kbc, args, themes, first }, allow) {
    const config = { kbc, args, themes, answers: first?.answers, daemon: allow.daemon ? daemon : undefined,
        terminal: allow.terminal ? { url: `ws://${res.req.headers.host}/_terminal` } : undefined };
    send(res, status, TYPES[".html"], document(more.title, `<body>${first ? `<div class="trama-root" id="trama" data-server>${first.html}</div>` : ""}<script type="module">import { start } from "/_web/trama/src/page.js"; start(${json(config)});</script>`,
        first ? { ...more, head: `<style id="trama-css">${PAGE_CSS}</style><style id="trama-first">${first.css}</style>${more.head ?? ""}` } : more),
        // Origin y Referer hacen falta para los formularios; fuera del sitio, nada.
        site ? { "Referrer-Policy": "same-origin", ...site.config().headers } : {});
}

/** La página de un programa que corre en este equipo (screen/). */
const screenPage = (res, config) => page(res, 200, config.title, `<body><script type="module">import { show } from "/_web/screen/src/page.js"; show(${json(config)});</script>`);

/** La dirección de una app instalada: un programa con su nombre va antes. */
const addressOf = (name) => (apps.has(name) ? `/_app/${name}` : `/${name}`);

/** La portada: los programas dados y, con --apps, las apps instaladas. */
function home(allow) {
    const letter = (text) => `<i>${escape([...text][0].toUpperCase())}</i>`;
    const programs = [...apps.values()].filter((a) => !a.here || allow.apps).sort((a, b) => a.name.localeCompare(b.name)).map(({ name: n, here }) =>
        `<a class="card" href="/${encodeURIComponent(n)}">${letter(n)}<span>${escape(n)}${here ? "<small>runs on this computer</small>" : ""}</span></a>`).join("");
    const desktop = allow.apps && installed ? installed.installedApps() : [];
    const cards = desktop.map((a) => `<a class="card" href="${addressOf(a.name)}">${a.icon ? `<img src="/_icon/${a.name}" alt="">` : letter(a.title)}` +
        `<span>${escape(a.title)}<small>${a.name}</small></span></a>`).join("");
    return `<main><h1>Kintsugi</h1>${programs ? `<h2>Programs</h2><div class="grid">${programs}</div>` : ""}` +
        (allow.apps && installed ? `<h2>Installed apps</h2>${cards ? `<div class="grid">${cards}</div>` : "<p>No apps are installed (kintsugictl install)"}` : "") + "</main>";
}

async function answer(req, res) {
    if (!rightHost(req)) return send(res, 403, "text/plain", "forbidden\n");
    const url = new URL(req.url, "http://127.0.0.1");
    if (!open && /^\/_control(\/|$)/.test(url.pathname)) {
        const { status, body } = manager.answer(req, url.pathname);
        return send(res, status, "application/json", JSON.stringify(body));
    }
    if (!open && url.searchParams.has("key") && store.opens(url.searchParams.get("key"))) {
        url.searchParams.delete("key");
        // El camino, sin barras de más: //otro.sitio llevaría fuera.
        const to = `/${url.pathname.replace(/^\/+/, "")}${url.search}`;
        const session = sessionOf(req) ?? store.create(req.headers["user-agent"]);   // el mismo navegador, la misma
        const cookie = { "Set-Cookie": `${cookieName()}=${session.token}; Path=/; HttpOnly; SameSite=Strict` };
        // Desde otra página (el archivo de --open), tras una redirección el navegador
        // no mandaría la cookie: sigue desde una de aquí.
        if (req.headers["sec-fetch-site"] === "cross-site") return send(res, 200, TYPES[".html"], `<!doctype html><meta http-equiv="refresh" content="0;url=${escape(to)}">`, cookie);
        res.writeHead(303, { Location: to, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...cookie }).end();
        return;
    }
    const allow = open ? {} : sessionOf(req)?.allow;
    if (!allow) {
        return page(res, 403, "Kintsugi", "<main><h1>Kintsugi</h1><p>This browser has no session, or it was closed. Open the link with <code>?key=</code> that kintsugi-web printed when it started, or the one in Kintsugi Settings, Web sessions.</main>");
    }
    const path = decodeURIComponent(url.pathname);
    // Lo que carga la página: solo el código de la VM, Trama, Karakuri, la terminal y las apps.
    const code = /^\/_web\/((?:vm|trama|terminal|screen|site|karakuri)\/src)\/(.+)$/.exec(path);
    if (code) return sendFile(res, join(web, code[1]), code[2]);
    if (pages && !(allow.apps && /^\/_(app|icon)\//.test(path))) return pages(req, res, url, path, allow);
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "text/plain", "method not allowed\n");
    if (path === "/") {
        return page(res, 200, "Kintsugi", home(allow));
    }
    if (allow.apps && installed && path.startsWith("/_icon/")) {
        const icon = installed.installedApps().find((a) => `/_icon/${a.name}` === path)?.icon;
        return icon ? send(res, 200, TYPES[extname(icon)], readFileSync(icon), { "Content-Security-Policy": BOXED }) : missing(res);
    }
    if (path === "/favicon.ico") return res.writeHead(204).end();

    const [, name, rest] = /^\/([^/]+)(?:\/(.*))?$/.exec(path) || [];
    const app = apps.get(name);
    const desktop = allow.apps && installed && installed.installedApps().find((a) => path === addressOf(a.name) || path === `/_app/${a.name}`);
    if (desktop && (!app || path.startsWith("/_app/"))) {
        const config = { name: desktop.name, title: desktop.title, icon: desktop.icon ? `/_icon/${desktop.name}` : null, url: `ws://${req.headers.host}/_screen/${desktop.name}` };
        return screenPage(res, config);
    }
    if (!app) return missing(res);
    if (app.here) {   // de su carpeta no se da nada: lo que enseña lo manda él
        if (!allow.apps || rest !== undefined) return missing(res);
        return screenPage(res, { name, title: name, icon: null, url: `ws://${req.headers.host}/_screen/_run/${encodeURIComponent(name)}` });
    }
    if (rest === undefined) {
        const error = await compile(app);
        if (error) return page(res, 500, name, `<main><h1>${escape(name)}</h1><pre>${escape(error)}</pre></main>`);
        return programPage(res, 200, { title: name }, { kbc: `/${encodeURIComponent(name)}/_app.kbc` }, allow);
    }
    if (rest === "_app.kbc" || rest === "_app.kbc.map") {
        const data = rest.endsWith(".map") ? app.map : app.kbc;
        return data ? send(res, 200, "application/octet-stream", data) : missing(res);
    }
    return sendFile(res, app.dir, rest);
}

const pages = site ? (await import("../site/serve.js")).siteServer(site, { send, sendFile, missing, compile, exists, program: programPage,
    message: (res, status, title, body) => page(res, status, title, `<main>${body}</main>`),
    problem: (res, title, text) => page(res, 500, title, `<main><h1>${escape(title)}</h1><pre>${escape(text)}</pre></main>`) }) : null;
const server = createServer((req, res) => {
    answer(req, res).catch(() => { if (!res.headersSent) send(res, 400, "text/plain", "bad request\n"); else res.destroy(); });
});
const shell = options.terminal
    ? (await import("../terminal/src/server.js")).terminalServer({ cli: options.kintsugictl }) : null;
const installed = options.apps ? await import("./installed.js") : null;
const linkOf = (key) => open ? `http://127.0.0.1:${server.address().port}/` : `http://127.0.0.1:${server.address().port}${apps.size === 1 ? `/${encodeURIComponent([...apps.keys()][0])}` : "/"}?key=${key}`;
const manager = control(store, gives, linkOf, () => process.exit(0));
process.on("exit", () => manager.remove());
const screens = gives.apps ? (await import("../screen/src/server.js")).screenServer() : null;
server.on("upgrade", (req, socket) => {
    socket.on("error", () => {});
    // Origin: que otra página (o el mismo equipo en otro puerto) no use la cookie.
    const session = sessionOf(req), wanted = req.url === "/_terminal" ? session?.allow.terminal : session?.allow.apps && req.url.startsWith("/_screen/");
    if (!wanted || !rightHost(req) || req.headers.origin !== `http://${req.headers.host}` || !session) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
    }
    if (req.url === "/_terminal") { store.track(session, socket, "terminal", "Terminal"); shell(req, socket, session.expires); return; }
    const here = [...apps.values()].find((a) => a.here && req.url === `/_screen/_run/${encodeURIComponent(a.name)}`);
    if (here) {
        store.track(session, socket, "apps", here.name);
        screens(req, socket, { program: options.kintsugictl, args: [here.file], env: process.env, cwd: here.dir }, session.expires);
        return;
    }
    const app = installed?.installedApps().find((a) => req.url === `/_screen/${a.name}`);
    if (app) { store.track(session, socket, "apps", app.title); screens(req, socket, installed.launchOf(app), session.expires); }
    else socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
});
server.on("error", (e) => fail(e.message));
server.listen(Number(options.port), "127.0.0.1", () => {
    const at = `http://127.0.0.1:${server.address().port}`, link = linkOf(store.key());
    const managed = !open && manager.publish(server.address().port);
    process.stdout.write(`Open: ${link}\n` +
        (site ? site.config().pages.map((p) => `  ${at}${p.pattern}  ${relative(site.dir, p.file)}\n`).join("") + (open ? "Public: anyone who can reach that port enters, without a key\n" : "") :
        `Then: ${[...apps.keys()].slice(0, 20).map((n) => `${at}/${encodeURIComponent(n)}`).join("\n      ")}\n`) +
        (shell || gives.apps ? `Whoever has that key ${shell ? "runs programs" : "uses your apps"} as you, for ${hours} h\n` : "") + (managed ? "Sessions: Kintsugi Settings, Web sessions\n" : "") + "(Ctrl+C stops it)\n");
    // Los argumentos de un proceso los ve cualquier usuario del equipo, y el enlace
    // lleva la clave: se abre un archivo que solo puedes leer tú, y él va al enlace.
    if (options.open) {
        const door = join(work, "open.html");
        writeFileSync(door, `<!doctype html><meta name="referrer" content="no-referrer"><title>Kintsugi</title><meta http-equiv="refresh" content="0;url=${escape(link)}"><a href="${escape(link)}">Open Kintsugi</a>`, { mode: 0o600 });
        spawn("xdg-open", [door], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    }
});
