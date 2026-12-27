#!/usr/bin/env node
// Un site.pz con el servidor de verdad: el ejemplo entero, lo que no se puede
// ver, los errores de la configuración y el plugin http de la VM web.
//
// uso: node run_site.js [kintsugictl] [kintsugi-web]   (con los plugins fs, http y trama)

import { execFileSync, spawn } from "node:child_process";
import { request } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VM } from "../../vm/src/index.js";
import trama from "../../trama/src/index.js";
import { PRESET_NAMES } from "../../trama/src/theme.js";

const cli = process.argv[2] || "kintsugictl";
const host = process.argv[3] || "kintsugi-web";
const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const work = mkdtempSync(join(tmpdir(), "kintsugi-site-test-")), dir = join(work, "site");
cpSync(path("../example"), dir, { recursive: true });
rmSync(join(dir, "notes.json"), { force: true });
const env = { ...process.env, HOME: work, XDG_RUNTIME_DIR: work, XDG_CONFIG_HOME: join(work, "config"), XDG_DATA_HOME: join(work, "share"), NO_COLOR: "1" };
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const children = [];
const finish = () => { for (const c of children) c.kill(); rmSync(work, { recursive: true, force: true }); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
setTimeout(() => { check(false, "timeout"); finish(); }, 50000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 300; i++) { if (await f()) return true; await sleep(20); } return false; };

/** Arranca un sitio; da {out, code, port, get}. */
async function serve(file, ...more) {
    const child = spawn(host, ["--site", file, "--port", "0", "--kintsugictl", cli, ...more], { env });
    children.push(child);
    const s = { out: "", code: null, stop: () => child.kill() };
    for (const o of [child.stdout, child.stderr]) o.on("data", (d) => { s.out += d; });
    child.on("exit", (code) => { s.code = code; });
    await until(() => s.code !== null || s.out.includes("Ctrl+C"));
    s.port = /127\.0\.0\.1:(\d+)/.exec(s.out)?.[1];
    s.get = (to, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
        const r = request({ host: "127.0.0.1", port: s.port, path: to, method, headers }, (res) => {
            let text = "";
            res.on("data", (d) => { text += d; }).on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
        });
        r.on("error", reject);
        r.end(body);
    });
    return s;
}
const site = (text) => { writeFileSync(join(dir, "site.pz"), text); };
const original = readFileSync(join(dir, "site.pz"), "utf8");
const post = (value, headers = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(value) });

try {
    // Público: sin clave.
    site(original.replace('title: "My site",', 'title: "My <b>site", public: true, domains: ["example.com"],'));
    const s = await serve(join(dir, "site.pz"));
    check(s.port && s.out.includes("Public:"), `it starts: ${s.out}`);
    const home = await s.get("/");
    check(home.status === 200 && home.body.includes("My &#60;b&#62;site") && home.body.includes('content="A web page written in Kintsugi"') && home.headers["x-made-with"] === "Kintsugi", "its title, description and headers");
    check(home.body.includes('"/_page/0/_app.kbc"') && (await s.get("/_page/0/_app.kbc")).status === 200 && (await s.get("/_page/0/_app.kbc.map")).status === 404, "the program of a page, without its line table");
    check((await s.get("/notes/7")).body.includes('"args":["7"]'), "what goes in :id reaches the program");
    check((await s.get("/start")).headers.location === "/" && (await s.get("/favicon.ico")).headers["content-type"] === "image/svg+xml", "redirects and icon");
    check((await s.get("/public/icon.svg")).status === 200 && (await s.get("/_page/0/public/icon.svg")).status === 200, "its files, also from a program");
    const lost = await s.get("/nothing");
    check(lost.status === 404 && lost.body.includes('"/_page/404/_app.kbc"'), "not_found is a page, with a 404");

    // Lo que no se ve.
    writeFileSync(join(dir, "secret.txt"), "secret");
    writeFileSync(join(dir, "public/.hidden"), "secret");
    symlinkSync(join(dir, "secret.txt"), join(dir, "public/link.txt"));
    for (const to of ["/site.pz", "/secret.txt", "/_page/0/site.pz", "/_page/0/secret.txt", "/_page/0/../site.pz", "/public/../site.pz", "/public/%2e%2e/site.pz", "/public/.hidden", "/public/link.txt", "/_page/0/public/link.txt", "/_web/site/config.js", "/_web/site/../bin/kintsugi-web.js", "/_web/site/server/bridge.pz", "/_web/site/src/../server/bridge.pz", "/_page/404/../../site.pz", "/_control", "/_page/9/x"]) {
        const r = await s.get(to);
        check(r.status >= 400 && !r.body.includes("secret\n") && r.body !== "secret" && !r.body.includes("!#"), `${to} is not served: ${r.status}`);
    }
    check((await s.get("/", { headers: { host: "example.com" } })).status === 200 && (await s.get("/", { headers: { host: "evil.example" } })).status === 403, "only its domains");

    // El HTML que ya viene hecho, sin JavaScript.
    const form = (text, headers = {}) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html,*/*;q=0.8", referer: `http://127.0.0.1:${s.port}/notes`, ...headers }, body: new URLSearchParams({ text }).toString() });
    const wrongForm = await s.get("/api/notes", form(""));
    check(wrongForm.status === 400 && wrongForm.headers["content-type"].startsWith("text/html") && wrongForm.body.includes("Write from 1 to 200") && wrongForm.body.includes("Back"), "a form with an error says it: " + wrongForm.body);
    check((await s.get("/api/notes", form("x", { origin: "http://evil.example" }))).status === 403, "nor a form of another site");

    // La api.
    check((await s.get("/api/notes")).body === "[]", "a list");
    const added = await s.get("/api/notes", post({ text: "hola ñ \"x\"\n2" }));
    check(added.status === 201 && JSON.parse(added.body)[0].text === "hola ñ \"x\"\n2" && JSON.parse(readFileSync(join(dir, "notes.json"), "utf8")).length === 1, "a POST saves next to the site: " + added.body);
    check((await s.get("/api/notes", post({ text: "" }))).status === 400 && (await s.get("/api/notes/1")).body.includes("hola") && (await s.get("/api/notes/9")).status === 404, "status, :id and null");
    // U+2028 y U+2029 van tal cual en un JSON: no son un final de línea.
    const odd = await s.get("/api/notes", post({ text: "a\u2028b\u2029c\u0085d\re" }));
    check(odd.status === 201 && JSON.parse(odd.body)[1].text === "a\u2028b\u2029c\u0085d\re" && (await s.get("/notes")).status === 200 && s.code === null, "odd line breaks do not stop the server");
    check((await s.get("/api/notes", { ...post({}), body: "{" })).status === 400 && (await s.get("/api/notes", { method: "DELETE" })).status === 405, "bad JSON and method");
    check((await s.get("/api/notes", post({ text: "x" }, { origin: "http://evil.example" }))).status === 403, "another site cannot post");
    check((await s.get("/api/notes", post({ text: "x".repeat(2 << 20) }))).status === 413, "a body too long");
    const many = await Promise.all(Array.from({ length: 30 }, (_, i) => s.get("/api/notes", post({ text: `n${i}` }))));
    const sent = await s.get("/api/notes", form("<b>of a form</b>"));
    check(sent.status === 303 && sent.headers.location === "/notes", "a form goes back to its page");
    const written = (await s.get("/notes")).body;
    check(many.every((r) => r.status === 201) && JSON.parse((await s.get("/api/notes")).body).length === 33, "many at once, none lost");

    // Cambiarlo en marcha, los errores y los tipos de respuesta.
    site(`!# export site
var n = 0;
var site = {public: true, title: "Two", pages: {"/": "home.pz"}, api: {
    "/bad": r => nothing(r), "/text": r => "hi", "/html": r => ({status: 200, type: "text/html", body: "<b>x</b>"}), "/slow": r => { await wait(0.1); n += 1; return {n: n}; },
    "/header": r => ({status: 200, headers: {"bad name": "x"}, body: "x"}), "/seen": r => ({headers: r.headers, q: r.query, body: r.body}),
    "/noise": r => { console.log("@fake"); return 5; }, "/dies": r => { exit(3); }}};
`);
    check(await until(async () => (await s.get("/")).body.includes("<title>Two")), "a change is seen without restarting");
    check((await s.get("/bad")).status === 500 && !(await s.get("/bad")).body.includes("nothing"), "an error is a 500 and says nothing outside");
    check((await s.get("/text")).body === "hi" && (await s.get("/html")).headers["content-type"] === "text/html" && (await s.get("/noise")).body === "5", "texts, html and what it prints");
    check((await s.get("/header")).status === 500, "a bad header");
    const seen = JSON.parse((await s.get("/seen?a=1&b=x%20y", { headers: { cookie: "c=1", "x-a": "2" } })).body);
    check(seen.q.b === "x y" && seen.headers["x-a"] === "2" && !seen.headers.cookie, "what a function receives, without the cookie");
    check((await s.get("/slow")).body === '{"n":1}' && (await s.get("/slow")).body === '{"n":2}', "it can wait, and keeps its variables");
    check((await s.get("/dies")).status === 500 && (await s.get("/slow")).body === '{"n":1}', "if it ends, it starts again");
    // Un cambio con un error (antes del de `public`, que cierra el sitio hasta reiniciarlo).
    site("!# export site\nvar site = {titel: 1};\n");
    // Lo lee al pedir una página: la del visitante dice que hay un problema, sin decir cuál.
    check(await until(async () => (await s.get("/")).status === 500 && s.out.includes('"titel" is not a setting')) && !(await s.get("/")).body.includes("titel"), "a wrong change is told here, not to visitors");
    site('!# export site\nvar site = {title: "Two", pages: {"/": "home.pz"}, api: {"/x": r => 1}};\n');
    check(await until(async () => (await s.get("/")).status === 500 && s.out.includes("restart the server")) && (await s.get("/api/x")).status === 500, "without `public` it closes until it is restarted");
    check(readdirSync(dir).every((f) => !f.startsWith(".kintsugi-web")), "it leaves no files");
    s.stop();

    // Privado: con la clave, como los programas.
    site(original);
    const p = await serve(join(dir, "site.pz"));
    const key = /key=([\w-]+)/.exec(p.out)?.[1];
    check((await p.get("/")).status === 403 && (await p.get("/api/notes")).status === 403 && (await p.get("/api/notes", post({ text: "x" }))).status === 403, "without public it needs the session");
    const cookie = (await p.get(`/?key=${key}`)).headers["set-cookie"]?.[0].split(";")[0];
    check((await p.get("/", { headers: { cookie } })).status === 200 && (await p.get("/api/notes", { headers: { cookie } })).status === 200, "and with it, it works");

    // El plugin http de la VM web, contra el sitio.
    writeFileSync(join(work, "client.pz"), `!# import "http"
var r = await http.get("/api/notes/1");
console.log(r.ok, r.status, from_json(r.body).id, r.headers["x-made-with"]);
r = await http.post("/api/notes", "{", {headers: {"Content-Type": "application/json"}});
console.log(r.ok, r.status, r.error);
r = await http.get("http://127.0.0.1:1/");
console.log(r.ok, r.status, r.error != null);
console.log(http.query({q: "a b", page: 2, no: null}));
console.log(http.get("file:///etc/passwd") == null);
`);
    await new Promise((r) => spawn(cli, ["-i", "-o", join(work, "client.kbc"), join(work, "client.pz")]).on("exit", r));
    globalThis.location = new URL(`http://127.0.0.1:${p.port}/x`);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (to, o) => realFetch(to, { ...o, headers: { ...o.headers, cookie } });
    let out = "";
    const vm = new VM({ write: (t) => { out += t; }, log: () => {} });
    vm.load(readFileSync(join(work, "client.kbc")));
    await vm.run();
    check(out.replace(/ +\n/g, "\n").trim() === "true 200 1 Kintsugi\nfalse 400\nfalse 0 true\npage=2&q=a%20b\ntrue", "http in the page: " + out);

    globalThis.fetch = realFetch;
    p.stop();

    // El ejemplo de las notas: un sitio público con cuentas, y dos personas a la vez.
    const app = join(work, "notes"), module = join(app, "notes.pz");
    cpSync(path("../notes"), app, { recursive: true });
    rmSync(join(app, "data"), { recursive: true, force: true });
    const allow = () => execFileSync(cli, ["module", "allow", module, "--yes"], { env, stdio: "pipe" });
    const refused = async (text, what) => { const w = await serve(join(app, "site.pz")); w.stop(); check(w.code === 1 && !w.port && w.out.includes(text), `${what}: ${w.out.slice(0, 500)}`); };
    await refused("the module notes is not allowed yet", "a public site with a module not allowed");
    const code = readFileSync(module, "utf8");
    writeFileSync(module, code.replace("add for users", "add"));
    allow();
    await refused("does not say who can call all", "an export that does not say for whom");
    writeFileSync(module, code.replace('!# permission files.write "./data"', "!# permission computer"));
    allow();
    await refused("a public site cannot use it", "a module of the computer");
    writeFileSync(module, code + "function broken() { return accounts.user().nothing(); }\n");
    writeFileSync(module, readFileSync(module, "utf8").replace("export user,", "export broken, user,"));
    allow();
    let n = await serve(join(app, "site.pz"));
    check(n.port, `the notes, public: ${n.out}`);

    // Un navegador: su propia cookie, que la página no ve.
    const person = async (origin = `http://127.0.0.1:${n.port}`, host = `127.0.0.1:${n.port}`) => {
        const me = { cookie: "", sent: "", view: null, errors: "" };
        me.call = async (body, headers = {}) => {
            const got = await n.get("/_page/0/_module/notes", { method: "POST", headers: { host, origin, "content-type": "application/json", cookie: me.cookie, ...headers }, body });
            for (const c of got.headers["set-cookie"] ?? []) { me.sent = c; me.cookie = c.split(";")[0]; }
            return got;
        };
        me.ask = async (name, ...args) => JSON.parse((await me.call(JSON.stringify({ name, args }))).body);
        me.open = async () => {
            me.vm = new VM({ plugins: { trama }, write: (x) => { me.errors += x; }, log: (l, x) => { me.errors += `${x}\n`; }, host: {
                onView: (v) => { me.view = v; }, location: new URL(`http://127.0.0.1:${n.port}/`), daemon: { modules: { notes: "/_page/0/_module/notes" } },
                fetch: async (to, o) => { if (me.offline) throw new TypeError("no network"); const got = await me.call(o.body); return { ok: got.status === 200, status: got.status, text: async () => got.body }; } } });
            me.view = null;
            me.vm.load(Buffer.from((await realFetch(`http://127.0.0.1:${n.port}/_page/0/_app.kbc`).then((x) => x.arrayBuffer()))));
            me.running = me.vm.run();
            await until(() => me.view);
        };
        me.state = (key) => me.vm.globalGet("state").get(key);
        me.find = (id) => me.view.nodes.findIndex((x) => x.attrs.some((a) => a.name === "id" && a.value === id));
        me.click = (id) => me.view.dispatch("onClick", [me.find(id)]);
        me.join = async (name, password, how) => { me.vm.globalGet("state").put("name", name); me.vm.globalGet("state").put("password", password); me.click(how); };
        return me;
    };
    const ana = await person(), bob = await person("https://127.0.0.1:" + n.port);
    await Promise.all([ana.open(), bob.open()]);
    check(ana.state("user") === null && !ana.errors, `it opens without anybody: ${ana.errors}`);
    ana.join("Ana", "short", "sign-up");
    check(await until(() => ana.state("error") === "A password has from 8 to 200 characters"), `a throw of accounts reaches the catch: ${ana.state("error")}`);
    ana.join("Ana", "long enough", "sign-up");
    check(await until(() => ana.state("user") === "ana" && ana.find("add") >= 0), `an account: ${ana.state("error")} ${ana.errors}`);
    check(/^kintsugi-user-\d+=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800$/.test(ana.sent), `its cookie: ${ana.sent}`);
    ana.click("add");
    check(await until(() => ana.state("error") === "Write from 1 to 200 characters"), `a throw of the module: ${ana.state("error")}`);
    ana.vm.globalGet("state").put("text", "a secret of ana");
    ana.click("add");
    check(await until(() => ana.state("list")?.length === 1) && !ana.state("error"), `a note: ${ana.state("error")}`);
    bob.join("ana", "long enougH", "log-in");
    check(await until(() => bob.state("error") === "Wrong name or password") && bob.cookie === "", `another password: ${bob.state("error")}`);
    bob.join("bob", "long enough", "sign-up");
    check(await until(() => bob.state("user") === "bob") && bob.state("list").length === 0, `another person sees nothing of the first: ${JSON.stringify(bob.state("list"))}`);
    check(bob.sent.endsWith("; Secure"), `with https the cookie is Secure: ${bob.sent}`);

    // Pidiéndolo a mano, sin la página.
    const nobody = await person();
    check((await nobody.ask("all")).thrown === "Log in first" && (await nobody.ask("add", "x")).thrown === "Log in first", "without logging in");
    nobody.cookie = `kintsugi-user-${n.port}=${"0".repeat(64)}`;
    check((await nobody.ask("all")).thrown === "Log in first", "an invented session");
    nobody.cookie = `kintsugi-user-${n.port}=","app":"/x`;
    check((await nobody.ask("all")).thrown === "Log in first", "a session that is not one");
    check(!JSON.stringify(await bob.ask("all", "ana")).includes("secret") && !JSON.stringify(await bob.ask("add", "../ana")).includes("secret"), "nor asking for those of the other");
    check((await nobody.ask("file")).thrown?.includes("does not export"), "what is not exported");
    const inside = await nobody.ask("broken");
    check(inside.error === "The server failed" && Object.keys(inside).length === 1 && await until(() => n.out.includes("notes.pz:")), `an error is told here, not outside: ${JSON.stringify(inside)}`);
    check((await ana.call('{"name":"all","args":[]}', { origin: "http://evil.example" })).status === 403 && (await ana.call('{"name":"all","args":[]}', { origin: `http://127.0.0.1:${n.port}.evil.example` })).status === 403, "from another site");
    check((await ana.call('{"name":"all",\t"args":[]}')).status === 400, "a call with a tab");
    for (const to of ["/data/ana.json", "/notes.pz", "/_page/0/notes.pz", "/_page/0/data/ana.json", "/_page/0/app.pz"]) check((await n.get(to)).status === 404, `${to} is not served`);

    // Al recargar, y al reiniciar el servidor, sigue dentro; al salir, la sesión deja de valer.
    const before = ana.cookie;
    ana.view.close(); await ana.running; await ana.open();
    check(ana.state("user") === "ana" && ana.state("list").length === 1, "reloading does not log out");
    ana.offline = true;
    ana.vm.globalGet("state").put("text", "x");
    ana.click("add");
    check(await until(() => ana.state("error") === "No connection with the server"), `without network: ${ana.state("error")}`);
    ana.offline = false;
    ana.click("log-out");
    check(await until(() => ana.state("user") === null) && ana.sent.includes("Max-Age=0"), `log out: ${ana.sent}`);
    ana.cookie = before;
    check((await ana.ask("all")).thrown === "Log in first", "the session closed is worth nothing");
    check(!ana.errors && !bob.errors, `without errors: ${ana.errors} ${bob.errors}`);
    n.stop();
    const bobs = bob.cookie.split("=")[1];
    n = await serve(join(app, "site.pz"));
    bob.cookie = `kintsugi-user-${n.port}=${bobs}`;
    const again = await n.get("/_page/0/_module/notes", { method: "POST", headers: { origin: `http://127.0.0.1:${n.port}`, "content-type": "application/json", cookie: bob.cookie }, body: '{"name":"user","args":[]}' });
    await n.get("/_page/0/_app.kbc");
    check(again.body === '{"value":"bob"}', `the session after a restart: ${again.body}`);
    n.stop();
    bob.view.close();

    // La configuración.
    // Se arranca de verdad con cada una, en su carpeta y a la vez.
    const wrongs = [], own = join(work, "wrong");
    cpSync(path("../example"), own, { recursive: true });
    const start = async (raw, text) => {
        const file = join(own, `w${wrongs.length}.pz`);
        writeFileSync(file, `!# export site\nvar site = ${JSON.stringify(raw)};\n`);
        const w = await serve(file);
        w.stop();
        check(text === null ? w.port : w.code === 1 && !w.port && w.out.includes(text), `${text}: ${w.out.slice(0, 400)}`);
    };
    for (const name of PRESET_NAMES) wrongs.push(start({ theme: name, pages: { "/": "home.pz" } }, null));
    const wrong = (raw, text) => { wrongs.push(start(raw, text)); };
    mkdirSync(join(dir, "empty"), { recursive: true });
    wrong(null, "must be an object");
    wrong({ pages: {} }, "no pages");
    wrong({ pages: { "/": "no.pz" } }, "does not exist");
    wrong({ pages: { "/": "../../x.pz" } }, "/: ../../x.pz");
    wrong({ pages: { "/_web": "home.pz" } }, "for the server");
    wrong({ pages: { "x": "home.pz" } }, "must start with /");
    wrong({ files: { "/": ".." } }, "outside the folder");
    wrong({ files: { "/": "." } }, "has the programs");
    wrong({ api: { "FETCH /x": 1 } }, "POST /path");
    wrong({ public: true, apps: true, pages: { "/": "home.pz" } }, "cannot give the apps");
    wrong({ headers: { a: "x\r\ny" } }, "headers");
    wrong({ redirects: { "/a": "//evil.example" } }, "redirects");
    wrong({ redirects: { "/a": "javascript:x" } }, "redirects");
    wrong({ theme: "no-such-theme", pages: { "/": "home.pz" } }, "theme");
    wrong({ first_html: 1, pages: { "/": "home.pz" } }, "first_html");
    wrong({ port: "80" }, "port must be a number");
    await Promise.all(wrongs);
    const bad = await serve(join(dir, "home.pz"));
    check(bad.code === 1 && !bad.port, "a program that is not a site: " + bad.out);
} catch (e) {
    check(false, e.stack);
}
finish();
