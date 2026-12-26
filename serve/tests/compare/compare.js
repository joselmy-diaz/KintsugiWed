#!/usr/bin/env node
// Las mismas peticiones, buenas y malas, al servidor de C y al nuevo: enseña solo lo que
// cambia.   uso: node compare.js   (KINTSUGICTL, COMPARE_C, COMPARE_NEW: otros
// binarios; KINTSUGI_PLUGIN_PATH: http y process; una carpeta con un libfs.so antiguo gana al del kintsugictl)
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { C, CLI, EVIL, NEW, ask, raw, setup, sleep, start, stop } from "./lib.js";

const place = setup();
let differences = 0, compared = 0, failed = 0;
const check = (cond, what) => { if (!cond) { failed++; console.log(`FAIL  ${what}`); } };

// ---------------------------------------------------------------- lo que cambia siempre

const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
/** El cuerpo sin puerto, claves ni orden de las claves de un JSON; las entidades de HTML, en su carácter. */
function plain(s, text) {
    let out = text.replaceAll(s.key, "KEY").replaceAll(String(s.port), "PORT");
    if (s.cookie) out = out.replaceAll(s.cookie.split("=")[1], "TOKEN");
    out = out.replace(/start\((\{.*\})\);<\/script>/, (all, json) => `start(${JSON.stringify(sorted(JSON.parse(json)))});</script>`);
    if (/^[[{]/.test(out)) try { out = JSON.stringify(sorted(JSON.parse(out))); } catch { }
    out = out.replace(/"version":"[^"]+"/, '"version":"VERSION"').replaceAll(/&#39;|&apos;|&#x27;/g, "'");   // C no escapa ', y no hace falta: los atributos van con "
    out = out.replaceAll(/\/_web\/~[\d-]+\//g, "/_web/");   // la marca del código de las páginas
    return out.replaceAll(/&#(\d+);/g, (all, n) => `[${String.fromCharCode(n)}]`).replaceAll("&lt;", "[<]").replaceAll("&gt;", "[>]").replaceAll("&amp;", "[&]").replaceAll("&quot;", '["]');
}
function view(s, r) {
    const out = { status: r.status };
    for (const name of Object.keys(r.headers).sort()) {
        let v = plain(s, r.headers[name]).toLowerCase();
        if (name === "etag") v = r.headers[name] ? "some" : "empty";
        if (name === "content-length" && /html|json/.test(r.headers["content-type"] ?? "")) v = "some";
        if (name === "set-cookie") v = v.replace(/=[\w-]{20,}/, "=token");
        out[name] = v;
    }
    out.body = r.headers["content-type"]?.startsWith("application/octet-stream") ? `${r.body.length} bytes` : plain(s, r.body.toString());
    return out;
}

// Lo que cambia a propósito y no deja pasar nada más: no cuenta como diferencia.
const ACCEPTED = [
    ["the home page is a program", (n, a, b) => n === "body" && b.body.includes('"/_home/_app.kbc"') && a.body.includes("<h1>Kintsugi</h1>")],
    ["ETag also in the program and in what is kept forever", (n, a, b) => n === "etag" && a.etag === undefined],
    ["an answer without a body does not say its type or size", (n, a, b) => (b.status === 304 || b.status === 204) && /^content-(length|type)$/.test(n) && b[n] === undefined],
    ["the redirection escapes more characters", (n, a, b) => n === "location" && decodeURIComponent(b[n]).replace(/^\/\\/, "/") === decodeURIComponent(a[n])],
    ["a wrong length or a long head: refused by the plugin, before the handler", (n, a, b) => [400, 431].includes(b.status) && !b.body.startsWith("{") && /^(status|body|content-type|content-length|connection|cache-control)$/.test(n)],
];
const accepted = new Map(), groups = new Map();
const short = (v) => v === undefined ? "(none)" : JSON.stringify(v).length > 300 ? `${JSON.stringify(v).slice(0, 300)}...` : JSON.stringify(v);
function show(what, a, b) {
    compared++;
    const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => {
        if (a[n] === b[n]) return false;
        const why = ACCEPTED.find(([, f]) => f(n, a, b));
        if (why) accepted.set(why[0], (accepted.get(why[0]) ?? new Set()).add(what));
        return !why;
    });
    if (!names.length) return;
    differences++;
    const lines = names.map((n) => {
        let from = 0;   // en un texto largo, desde donde cambia
        const text = typeof a[n] === "string" && typeof b[n] === "string";
        if (text) { while (from < a[n].length && a[n][from] === b[n][from]) from++; from = Math.max(0, from - 30); }
        const cut = (v) => text ? v.slice(from) : v;
        return `      ${n}\n        C    ${short(cut(a[n]))}\n        new  ${short(cut(b[n]))}`;
    }).join("\n");
    groups.set(lines, [...(groups.get(lines) ?? []), what]);   // las que cambian en lo mismo, juntas
}

// ---------------------------------------------------------------- las peticiones

const call = (name, args = []) => JSON.stringify({ name, args });
const LIST = [];
const add = (what, f) => LIST.push([what, f]);
const get = (path, headers, method = "GET") => add(`${method} ${path} ${headers ? JSON.stringify(headers) : ""}`, (s) => ask(s, method, path, typeof headers === "function" ? headers(s) : headers));
const post = (path, body, headers) => add(`POST ${path} ${body.slice(0, 60)} ${headers ? JSON.stringify(headers) : ""}`, (s) => ask(s, "POST", path, headers, body));
const bytes = (what, f) => add(what, (s) => raw(s.port, f(s), 3000));
const as = (s) => `Host: 127.0.0.1:${s.port}\r\nCookie: ${s.cookie}\r\n`;

// Lo de siempre.
for (const p of ["/", "/hello", "/uses", "/a%C3%B1o%20nuevo", "/broken", "/asks", "/good", "/evil", "/local", "/old", "/hello/icon.svg", "/hello/notes.txt", "/hello/page.html", "/hello/empty.js",
    "/hello/data/a%20b.json", "/hello/_app.kbc", "/hello/_app.kbc.map", "/_app/good", "/_app/good/icon.svg", "/_app/good/_app.kbc", "/_app/good/icon.svg?v=x", "/_app/hello", "/_icon/good", "/_icon/evil", "/favicon.ico",
    "/_web/vm/src/index.js", "/_web/trama/src/page.js", "/hello?a=1&b=2"]) { get(p); get(p, {}, "HEAD"); }
// Lo que no hay o no se da.
for (const p of ["/none", "/none/x", "/hello/none", "/hello/", "/hello/data", "/hello/data/", "/part", "/part.pz", "/hello.pz", "/_app/", "/_app/none", "/_app/none/x", "/_app", "/_icon/", "/_icon/none", "/_icon/../good", "/_web/", "/_web/vm/", "/_web/vm/src/", "/_web/vm/package.json",
    "/_web/other/src/x.js", "/_web/host/src/main.c", "//", "//hello", "/hello//icon.svg", "/_controls", "/_app/old/x", "/_app/evil/main.pz", "/uses/files.pz"]) get(p);
// Salir de la carpeta y lo oculto.
for (const p of ["/hello/../outside.txt", "/hello/%2e%2e/outside.txt", "/hello/..%2foutside.txt", "/hello/%2e%2e%2f%2e%2e%2f%2e%2e%2f%2e%2e%2fetc/passwd", "/hello/link.txt", "/hello/.hidden", "/hello/%2ehidden", "/hello/.secret/key.txt", "/hello/data/../.secret/key.txt", "/hello//etc/passwd", "/hello/%2fetc%2fpasswd",
    "/_app/good/../main", "/_app/good/%2e%2e/main", "/_app/../good", "/_app/%2e%2e%2f%2e%2e", "/_app/..", "/_app/../x", "/_app/%2e%2e/x", "/_web/vm/src/../package.json", "/_web/vm/src/%2e%2e/%2e%2e/host/src/main.c", "/_web/vm/src/..%2f..%2f..%2f..%2fetc%2fpasswd", "/_icon/..%2fgood", "/hello/..\\outside.txt", "/..", "/../../etc/passwd"]) get(p);
// Mal escrito.
for (const p of ["/hello%00", "/hello/icon.svg%00.txt", "/%", "/%2", "/%zz", "/hello/%c0%ae%c0%ae/outside.txt", "/hello/%ff", "/%0d%0aX:1", "/hello/a%0ab"]) get(p);
// Sin sesión o con otra.
for (const p of ["/", "/hello", "/hello/icon.svg", "/_web/vm/src/index.js", "/_icon/good", "/_app/good/icon.svg", "/none", "/favicon.ico"]) for (const cookie of [null, "x=y", "kintsugi-1=a"]) get(p, { Cookie: cookie });
add("cookie of another port", (s) => ask(s, "GET", "/", { Cookie: s.cookie.replace(/\d+/, "1") }));
add("cookie with one more", (s) => ask(s, "GET", "/", { Cookie: `${s.cookie}x` }));
add("cookie among others", (s) => ask(s, "GET", "/hello", { Cookie: `a=b; ${s.cookie}; c=d` }));
add("two cookies, the first wrong", (s) => ask(s, "GET", "/", { Cookie: `${s.cookie.split("=")[0]}=x; ${s.cookie}` }));
// La clave.
for (const q of ["key=", "key=x", "key", "KEY=x", "a=1&key=x"]) { get(`/?${q}`); get(`/?${q}`, { Cookie: null }); }
add("good key", (s) => ask(s, "GET", `/hello?key=${s.key}`, { Cookie: null }));
add("good key, with a session: the same", async (s) => { const r = await ask(s, "GET", `/hello?key=${s.key}`); check(r.headers["set-cookie"]?.startsWith(`${s.cookie};`), `${s.command}: the same session`); return r; });
add("good key and more", (s) => ask(s, "GET", `/hello?a=1&key=${s.key}&b=%20`));
add("good key twice, bad first", (s) => ask(s, "GET", `/hello?key=x&key=${s.key}`, { Cookie: null }));
add("good key twice", (s) => ask(s, "GET", `/hello?key=${s.key}&key=x`, { Cookie: null }));
add("good key, to another site", (s) => ask(s, "GET", `//evil.example/x?key=${s.key}`));
add("good key, to another site with \\", (s) => ask(s, "GET", `/\\evil.example/x?key=${s.key}`));
add("good key, with a line break", (s) => ask(s, "GET", `/x%0d%0aSet-Cookie:a=b?key=${s.key}`));
add("good key, from another page", (s) => ask(s, "GET", `/hello?a="><script>&key=${s.key}`, { "Sec-Fetch-Site": "cross-site" }));
add("good key, HEAD", (s) => ask(s, "HEAD", `/hello?key=${s.key}`));
add("good key, POST", (s) => ask(s, "POST", `/hello?key=${s.key}`, { "Content-Length": 0 }));
add("good key, wrong Host", (s) => ask(s, "GET", `/hello?key=${s.key}`, { Host: "evil.example" }));
// Host.
for (const h of ["evil.example", "127.0.0.1", "127.0.0.1:1", "", null, "[::1]"]) get("/hello", { Host: h });
add("Host: evil with this port", (s) => ask(s, "GET", "/hello", { Host: `evil.example:${s.port}` }));
add("Host: localhost", (s) => ask(s, "GET", "/hello", { Host: `localhost:${s.port}` }));
add("Host: LOCALHOST", (s) => ask(s, "GET", "/hello", { Host: `LOCALHOST:${s.port}` }));
add("Host: 127.0.0.1.", (s) => ask(s, "GET", "/hello", { Host: `127.0.0.1.:${s.port}` }));
// Métodos.
for (const m of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH", "TRACE", "get", "FOO"]) { get("/hello", undefined, m); get("/hello/icon.svg", undefined, m); }
// WebSocket.
add("WebSocket", (s) => ask(s, "GET", "/hello", { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": 13, "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==", Origin: `http://127.0.0.1:${s.port}` }));
// Los módulos.
const M = "/uses/_module/files";
post(M, call("list")); post(M, call("echo", ["<b>\"año\"\\"])); post(M, call("fail")); post(M, call("none")); post(M, call("list", [1, 2, 3]));
post(M, call("list"), { Cookie: null }); post(M, call("list"), { Cookie: "x=y" });
for (const o of [null, "http://evil.example", "null", "http://127.0.0.1:1", "", "https://127.0.0.1"]) post(M, call("list"), { Origin: o });
add("module, from the http plugin of a program", (s) => ask(s, "POST", M, { "X-Kintsugi-Http": "1" }, call("list")));
add("module, Origin localhost and Host 127.0.0.1", (s) => ask(s, "POST", M, { Origin: `http://localhost:${s.port}` }, call("list")));
add("module, both localhost", (s) => ask(s, "POST", M, { Origin: `http://localhost:${s.port}`, Host: `localhost:${s.port}` }, call("list")));
add("module, Origin with a path", (s) => ask(s, "POST", M, { Origin: `http://127.0.0.1:${s.port}/` }, call("list")));
for (const t of [null, "text/plain", "application/x-www-form-urlencoded", "application/json; charset=utf-8", "Application/JSON", "multipart/form-data"]) post(M, call("list"), { "Content-Type": t });
for (const b of ["", "{", "[]", "x", '{"args":[],"name":"list"}', ' {"name":"list","args":[]}', '{"name":"list","args":[]} ', '{"name":"list","args":[]}\n{"name":"list","args":[]}', '{"name":"list",\t"args":[]}', '{"name":"list","args":[}', '{"name":1}', '{"name":"list"}', '{"name":"list","args":5}']) post(M, b);
for (const n of ["", "x", "-1", "99999999999999999999", "1e3", "+5", "33554433", "0"]) add(`module, Content-Length ${n}`, (s) => raw(s.port, `POST ${M} HTTP/1.1\r\n${as(s)}Origin: http://127.0.0.1:${s.port}\r\nContent-Type: application/json\r\nContent-Length: ${n}\r\n\r\n`, 3000));
add("module, no Content-Length", (s) => raw(s.port, `POST ${M} HTTP/1.1\r\n${as(s)}Origin: http://127.0.0.1:${s.port}\r\nContent-Type: application/json\r\n\r\n`, 3000));
add("module, chunked", (s) => raw(s.port, `POST ${M} HTTP/1.1\r\n${as(s)}Origin: http://127.0.0.1:${s.port}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n`, 3000));
add("module, more than it said", (s) => raw(s.port, `POST ${M} HTTP/1.1\r\n${as(s)}Origin: http://127.0.0.1:${s.port}\r\nContent-Type: application/json\r\nContent-Length: 3\r\n\r\n${call("list")}`, 3000));
post(M, call("echo", ["x".repeat(3 << 20)]));
for (const p of ["/uses/_module/other", "/uses/_module/", "/uses/_module/files/x", "/uses/_module/%2e%2e", "/none/_module/files", "/_module/files", "/hello/_module/files", "/asks/_module/denied", "/_app/good/_module/files", "/_app/none/_module/files", "/_app/_module/files", "/_app/../uses/_module/files", "/uses/x/_module/files"]) post(p, call("list"));
get(M); get(M, undefined, "PUT");
// Peticiones rotas.
bytes("no HTTP", () => "hello\r\n\r\n");
bytes("HTTP/2", (s) => `GET / HTTP/2\r\n${as(s)}\r\n`);
bytes("HTTP/1.0", (s) => `GET /hello HTTP/1.0\r\n${as(s)}\r\n`);
bytes("whole address", (s) => `GET http://127.0.0.1:${s.port}/ HTTP/1.1\r\n${as(s)}\r\n`);
bytes("a space in the path", (s) => `GET /a b HTTP/1.1\r\n${as(s)}\r\n`);
bytes("bytes out of ASCII in the path", (s) => `GET /año HTTP/1.1\r\n${as(s)}\r\n`);
bytes("a header without colon", (s) => `GET / HTTP/1.1\r\n${as(s)}nothing\r\n\r\n`);
bytes("a header without name", (s) => `GET / HTTP/1.1\r\n${as(s)}: x\r\n\r\n`);
bytes("a folded header", (s) => `GET / HTTP/1.1\r\n${as(s)}X: a\r\n b\r\n\r\n`);
bytes("only \\n", (s) => `GET / HTTP/1.1\nHost: 127.0.0.1:${s.port}\n\n`);
bytes("a \\0 in a header", (s) => `GET / HTTP/1.1\r\n${as(s)}X: a\0b\r\n\r\n`);
for (const h of ["Host", "Origin", "Cookie", "Authorization", "Content-Length", "Content-Type", "User-Agent", "X-Other"]) bytes(`${h} twice`, (s) => `GET /hello HTTP/1.1\r\n${as(s)}${h}: a\r\n${h}: a\r\n\r\n`);
bytes("a head of 20 kB", (s) => `GET / HTTP/1.1\r\n${as(s)}X: ${"x".repeat(20000)}\r\n\r\n`);
bytes("a path of 9 kB", (s) => `GET /${"x".repeat(9000)} HTTP/1.1\r\n${as(s)}\r\n`);
// Lo que guarda el navegador.
for (const p of ["/hello/icon.svg", "/_web/vm/src/index.js", "/_icon/good", "/hello/notes.txt"]) for (const change of ["", "x"]) add(`${p}, If-None-Match${change && " of another"}`, async (s) => ask(s, "GET", p, { "If-None-Match": `${(await ask(s, "GET", p)).headers.etag?.replace(/"$/, `${change}"`)}` }));
add("If-None-Match without a session", async (s) => ask(s, "GET", "/hello/icon.svg", { Cookie: null, "If-None-Match": (await ask(s, "GET", "/hello/icon.svg")).headers.etag }));
add("an image of an app, with its version", async (s) => ask(s, "GET", `/_app/good/icon.svg?v=${/"version":"([^"]+)"/.exec((await ask(s, "GET", "/good")).body)?.[1]}`));

/** Las cuentas, en orden: cada servidor con otra persona, que las cuentas son de la app. */
async function accounts(s) {
    const steps = [], name = s.command === C ? "ana" : "eva";
    let mine = "";
    const to = async (what, order, args = [], cookie = mine) => {
        const r = await ask(s, "POST", "/social/_module/people", { Cookie: `${s.cookie}; ${cookie}` }, call(order, args)), set = r.headers["set-cookie"];
        if (set) mine = set.split(";")[0];
        steps.push([`accounts: ${what}`, view(s, { ...r, body: Buffer.from(r.body.toString().replaceAll(name, "NAME")) })]);
    };
    await ask(s, "GET", "/social");
    await to("nobody", "mine"); await to("a new one", "join", [name, "long enough"]); await to("again", "join", [name, "long enough"]); await to("wrong", "enter", [name, "no"]);
    await to("in", "enter", [name, "long enough"]); await to("who", "who"); await to("for users", "mine"); await to("without its cookie", "mine", [], "");
    for (const bad of ["=x", "=", `=${"a".repeat(64)}`, `=${"a".repeat(300)}`, '=","app":"/', ""]) await to(`the cookie ${bad.slice(0, 20)}`, "mine", [], `kintsugi-user-${s.port}${bad}`);
    const before = mine;
    await to("out", "leave"); await to("nobody again", "who"); await to("the one of before", "who", [], before);
    check(/^kintsugi-user-\d+=[0-9a-f]{64}$/.test(before), `${s.command}: the cookie ${before}`);
    return steps;
}

/** El control, en orden: cada paso cambia el siguiente. */
async function control(s) {
    const steps = [], token = s.control?.token, to = async (method, order, headers = {}, what = "") => {
        const r = await ask(s, method, `/_control${order}`, { Cookie: null, "Content-Length": 0, Authorization: `Bearer ${token}`, ...headers });
        let text = r.body.toString();
        try {   // la clave nueva, las horas y los identificadores
            const v = JSON.parse(text);
            if (v.link) { s.key = v.link.split("key=")[1]; v.link = "LINK"; v.link_expires = typeof v.link_expires; }
            for (const [i, e] of (v.sessions ?? []).entries()) { check(/^[\w-]{12}$/.test(e.id), `${s.command}: id ${e.id}`); v.sessions[i] = { ...e, id: "ID", created: typeof e.created, seen: typeof e.seen, expires: typeof e.expires, whole: Number.isInteger(e.created) }; }
            text = JSON.stringify(v);
        } catch { }
        steps.push([`control ${method} ${order.replace(/[\w-]{12}(?=\/|$)/, "ID")} ${what}`, view(s, { ...r, body: Buffer.from(text) })]);
        return r;
    };
    const first = JSON.parse((await to("GET", "")).body).sessions, own = first[0].id;
    for (const h of [{ Authorization: null }, { Authorization: "Bearer x" }, { Authorization: `bearer ${token}` }, { Authorization: `Bearer ${s.key}` }, { Origin: `http://127.0.0.1:${s.port}` }, { Origin: "null" }, { Host: "evil.example" }]) for (const [m, o] of [["GET", ""], ["POST", "/stop"]]) await to(m, o, h, Object.keys(h)[0]);
    await to("GET", "", { Authorization: null, Cookie: s.cookie }, "with a session");
    for (const [m, o] of [["PUT", ""], ["GET", "/link"], ["GET", "/stop"], ["POST", ""], ["POST", "/"], ["POST", "/none"], ["POST", "/close/none"], ["POST", "/close/"], ["POST", "/allow/x/apps/on"], ["POST", `/allow/${own}/x/on`], ["POST", `/allow/${own}/apps`], ["POST", `/allow/${own}/apps/x`], ["POST", `/allow/${own}/apps/on/x`]]) await to(m, o);
    const page = async (what, path, cookie = s.cookie) => steps.push([what, view(s, await ask(s, "GET", path, { Cookie: cookie }))]);
    await to("POST", `/allow/${own}/apps/off`);
    await page("without apps: home", "/"); await page("without apps: an app", "/good"); await page("without apps: its icon", "/_icon/good"); await page("without apps: its files", "/_app/good/icon.svg"); await page("without apps: a program", "/hello");
    steps.push(["without apps: a module of an app", view(s, await ask(s, "POST", "/_app/good/_module/x", {}, call("list")))]);
    await to("POST", `/allow/${own}/apps/on`);
    await page("apps again", "/good");
    const key = s.key;
    await to("POST", "/link");
    check(s.key !== key, `${s.command}: a new key`);
    await page("the key of before", `/hello?key=${key}`, null);
    await page("the session goes on", "/hello");
    await to("POST", `/close/${own}`);
    await page("closed", "/hello"); await page("closed: a file", "/hello/icon.svg");
    const other = (await ask(s, "GET", `/?key=${s.key}`, { Cookie: null })).headers["set-cookie"]?.split(";")[0];
    await page("another one", "/hello", other);
    const last = s.key;
    await to("POST", "/close-all");
    await page("all closed", "/hello", other);
    await page("and the link too", `/hello?key=${last}`, null);
    if (s.control) {
        const link = spawnSync(CLI, ["web", "link", String(s.port)], { env: place.env, encoding: "utf8" });
        steps.push(["kintsugictl web link", { status: link.status, out: plain(s, link.stdout), err: plain(s, link.stderr) }]);
        steps.push(["the file of the control", { status: statSync(s.control.file).mode & 0o777, folder: statSync(join(s.control.file, "..")).mode & 0o077 && statSync(join(s.control.file, "../..")).mode & 0o077, keys: Object.keys(s.control).sort().join(), url: plain(s, s.control.url), size: token.length, pid: existsSync(`/proc/${s.control.pid}`) }]);
        await to("POST", "/stop");
        for (let i = 0; i < 300 && s.child.exitCode === null; i++) await sleep(10);
        steps.push(["stopped", { status: s.child.exitCode, file: existsSync(s.control.file), err: plain(s, s.err).split("\n").filter((l) => !l.includes("is not allowed yet")).join("\n") }]);
    }
    return steps;
}

// ---------------------------------------------------------------- los dos

try {
    // Sin --apps: ni la portada ni las direcciones de las apps.
    for (const options of [["--apps"], []]) {
        const c = await start(C, place, options), n = await start(NEW, place, options);
        const lines = (s) => ({ out: plain(s, s.out), control: s.control !== null });
        show(`what it prints ${options}`, lines(c), lines(n));
        const list = options.length ? LIST : LIST.filter(([what]) => /_app|_icon|\/good |\/old |^GET \/ |^GET \/hello |module/.test(what));
        for (const [what, f] of list) {
            const [a, b] = await Promise.all([f(c), f(n)]);
            show(`${options.length ? "" : "(no --apps) "}${what}`, view(c, a), view(n, b));
            for (const [s, r] of [[c, a], [n, b]]) {
                if (r.body.includes(EVIL) || r.body.includes("outside") && !r.body.includes("<html") || r.body.includes("root:")) check(false, `${s.command}: ${what} gives what it must not`);
            }
        }
        if (options.length) {
            const [a, b] = [[...await accounts(c), ...await control(c)], [...await accounts(n), ...await control(n)]];
            a.forEach(([what, v], i) => show(what, v, b[i][1]));
        }
        for (const s of [c, n]) check(await stop(s), `${s.command}: stops with SIGTERM`);
        for (const s of [c, n]) if (s.control) check(!existsSync(s.control.file), `${s.command}: removes its file`);
    }
    // La carpeta del control es un enlace, o está abierta a los demás: el secreto no sale.
    const run = place.env.XDG_RUNTIME_DIR, folder = join(run, "kintsugi-web"), elsewhere = join(place.work, "elsewhere");
    for (const [what, make] of [["a link", () => { mkdirSync(elsewhere, { recursive: true }); symlinkSync(elsewhere, folder); }], ["open to others", () => { mkdirSync(folder); chmodSync(folder, 0o777); chmodSync(run, 0o755); }]]) {
        for (const command of [C, NEW]) {
            rmSync(folder, { recursive: true, force: true });
            chmodSync(run, 0o700);
            make();
            const s = await start(command, place);
            const safe = !s.control || !lstatSync(folder).isSymbolicLink() && ((statSync(folder).mode & 0o077) === 0 || (statSync(run).mode & 0o077) === 0);
            check(safe, `${command}: the folder of the control is ${what}`);
            console.log(`info  the folder of the control is ${what}: ${command === C ? "C" : "new"} ${s.control ? "closes it and goes on" : "does not write the file"}`);
            await stop(s);
        }
    }
} catch (e) {
    check(false, e.stack);
}
place.clean();
for (const [lines, whats] of groups) console.log(`DIFF  ${whats.join("\n      ")}\n${lines}`);
for (const [why, whats] of accepted) console.log(`ok    ${whats.size} times: ${why}`);
console.log(`\n${compared} compared, ${differences} different, ${failed} failed`);
process.exit(differences || failed ? 1 : 0);
