#!/usr/bin/env node
// Un site.pz con el servidor de verdad: el ejemplo entero, lo que no se puede
// ver, los errores de la configuración y el plugin http de la VM web.
//
// uso: node run_site.js [kintsugictl]   (con los plugins fs, http y trama)

import { spawn } from "node:child_process";
import { request } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VM } from "../../vm/src/index.js";
import { matcher, readConfig } from "../config.js";

const cli = process.argv[2] || "kintsugictl";
const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const work = mkdtempSync(join(tmpdir(), "kintsugi-site-test-")), dir = join(work, "site");
cpSync(path("../example"), dir, { recursive: true });
rmSync(join(dir, "notes.json"), { force: true });
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const children = [];
const finish = () => { for (const c of children) c.kill(); rmSync(work, { recursive: true, force: true }); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
setTimeout(() => { check(false, "timeout"); finish(); }, 50000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 300; i++) { if (await f()) return true; await sleep(20); } return false; };

/** Arranca un sitio; da {out, code, port, get}. */
async function serve(file, ...more) {
    const child = spawn(process.execPath, [path("../../bin/kintsugi-web.js"), "--site", file, "--port", "0", "--kintsugictl", cli, ...more], { env: { ...process.env, XDG_RUNTIME_DIR: work } });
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
    for (const to of ["/site.pz", "/secret.txt", "/_page/0/site.pz", "/_page/0/secret.txt", "/_page/0/../site.pz", "/public/../site.pz", "/public/%2e%2e/site.pz", "/public/.hidden", "/public/link.txt", "/_page/0/public/link.txt", "/_web/site/config.js", "/_web/site/../bin/kintsugi-web.js", "/_control", "/_page/9/x"]) {
        const r = await s.get(to);
        check(r.status >= 400 && !r.body.includes("secret\n") && r.body !== "secret" && !r.body.includes("!#"), `${to} is not served: ${r.status}`);
    }
    check((await s.get("/", { headers: { host: "example.com" } })).status === 200 && (await s.get("/", { headers: { host: "evil.example" } })).status === 403, "only its domains");

    // El HTML que ya viene hecho, sin JavaScript.
    check(home.body.includes("data-server") && /<h1[ >]/.test(home.body) && /<a [^>]*href="\/notes"/.test(home.body), "the page comes written, with its headings and links");
    check(home.body.includes("prefers-color-scheme:dark") || home.body.includes("prefers-color-scheme: dark"), "with the light and the dark theme");
    const list = (await s.get("/notes")).body;
    check(/<form [^>]*action="\/api\/notes"/.test(list) && /<input [^>]*name="text"/.test(list) && /<button [^>]*type="submit"/.test(list) && list.includes("@media"), "a form and its columns by width");
    const cookied = await s.get("/", { headers: { cookie: "kintsugi-theme=dark" } });
    check(cookied.status === 200 && cookied.body !== home.body, "the theme that was chosen");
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
    check(written.includes("&lt;b>of a form") || written.includes("&lt;b&gt;of a form") || written.includes("&#60;b&#62;of a form"), "and the page has it, escaped");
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
    site('!# export site\nvar site = {title: "Two", pages: {"/": "home.pz"}, api: {"/x": r => 1}};\n');
    check(await until(async () => (await s.get("/")).status === 500) && (await s.get("/api/x")).status === 500 && s.out.includes("restart the server"), "without `public` it closes until it is restarted");
    site("!# export site\nvar site = {titel: 1};\n");
    check(await until(async () => (await s.get("/")).status === 500) && !(await s.get("/")).body.includes("titel") && s.out.includes('"titel" is not a setting'), "a wrong change is told here, not to visitors");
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

    // La configuración.
    const wrong = (raw, text) => { try { readConfig(raw, dir); check(false, `${text}: accepted`); } catch (e) { check(e.message.includes(text), `${text}: ${e.message}`); } };
    mkdirSync(join(dir, "empty"), { recursive: true });
    wrong(null, "must be an object");
    wrong({ pages: {} }, "no pages");
    wrong({ pages: { "/": "no.pz" } }, "does not exist");
    wrong({ pages: { "/": "../../x.pz" } }, "/: ../../x.pz");
    wrong({ pages: { "/_web": "home.pz" } }, "for the server");
    wrong({ pages: { "x": "home.pz" } }, "must start with /");
    wrong({ files: { "/": ".." } }, "outside the folder");
    wrong({ files: { "/": "." } }, "has the programs");
    wrong({ api: { "FETCH /x": null } }, "POST /path");
    wrong({ public: true, terminal: true, pages: { "/": "home.pz" } }, "cannot give the terminal");
    wrong({ headers: { a: "x\r\ny" } }, "headers");
    wrong({ redirects: { "/a": "//evil.example" } }, "redirects");
    wrong({ redirects: { "/a": "javascript:x" } }, "redirects");
    wrong({ theme: "no-such-theme", pages: { "/": "home.pz" } }, "theme");
    wrong({ first_html: 1, pages: { "/": "home.pz" } }, "first_html");
    wrong({ port: "80" }, "port must be a number");
    check(matcher("/a/:x/b")("/a/1/b")?.x === "1" && matcher("/a/:x")("/a") === null, "routes");
    const bad = await serve(join(dir, "home.pz"));
    check(bad.code === 1 && !bad.port, "a program that is not a site: " + bad.out);
} catch (e) {
    check(false, e.stack);
}
finish();
