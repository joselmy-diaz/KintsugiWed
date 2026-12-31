#!/usr/bin/env node
// Pruebas de Trama para la VM web, sin navegador:
//
// - tests/scripts/*.pz con su .esperado (lo que imprime el plugin trama en C).
// - Eventos: un clic, un manejador que espera (await), lo que se escribe en
//   un <input> y trama.watch, comprobando el HTML que se vuelve a pintar.
// - HTML: clases, data-n/data-ev, colores del tema y utilidades.
//
// uso: node run_trama.js [kintsugictl]

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VM } from "../../vm/src/index.js";
import { kintsugictl } from "../../vm/tests/paths.js";
import trama from "../src/index.js";
import { BASE_CSS, renderHtml, RenderMemory } from "../src/render.js";
import { ansiPieces } from "../src/ansi.js";
import { buildDocument } from "../src/document.js";
import { changeTree, randomSource, randomTree, toNode } from "./random_tree.js";
import { staticHtml } from "../src/static.js";
import { Theme } from "../src/theme.js";
import { acceptInput, formatInput, inputSpec, inputValid, stepInput } from "../src/input_type.js";

const cli = kintsugictl(process.argv[2]);
const src = join(dirname(fileURLToPath(import.meta.url)), "scripts");
const work = mkdtempSync(join(tmpdir(), "tramajs-"));
const clean = (text) => text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => l.trim() !== "");

function compile(name) {
    execFileSync(cli, ["-i", `${name}.pz`], { cwd: work, stdio: "pipe" });
    return readFileSync(join(work, `${name}.pz.kbc`));
}

async function run(name, host = {}) {
    let out = "", errors = "";
    const vm = new VM({
        plugins: { trama },
        write: (text) => { out += text; },
        log: (level, text) => { errors += `[${level}] ${text}\n`; },
        host,
    });
    const kbc = compile(name);
    // El .kbc.map da las líneas: los errores de Trama dicen dónde está el elemento.
    const map = join(work, `${name}.pz.kbc.map`);
    vm.load(kbc, { debugMap: existsSync(map) ? readFileSync(map, "utf8") : null });
    const ok = await vm.run();
    return { out, errors, ok, vm };
}

function compare(got, want) {
    const problems = [];
    for (let i = 0; i < Math.max(got.length, want.length); i++) {
        if (got[i] !== want[i]) {
            problems.push(`  line ${i + 1}:\n    want: ${want[i] ?? "(nothing)"}\n    got:  ${got[i] ?? "(nothing)"}`);
            if (problems.length >= 5) break;
        }
    }
    return problems;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- pruebas

const SCRIPTS = readdirSync(src).filter((f) => f.endsWith(".pz")).map((f) => f.slice(0, -3)).sort();

async function scriptTest(name) {
    const { out, errors, ok } = await run(name, { scriptPath: `${name}.pz` });
    const problems = compare(clean(out), clean(readFileSync(join(src, `${name}.esperado`), "utf8")));
    // utilities.pz y props.pz comprueban errores a propósito (trama.check da false).
    if (!ok) problems.push("  the program stopped with an error:\n" + errors.trimEnd());
    return problems;
}

// Un sitio: el HTML que manda el servidor (static.js) y sus etiquetas.
const SITE_PZ = `!# import "trama"
var t = "";
var u = "";
function App() {
    return <ui p-4>
        <text as="h1" id="top">A</text>
        <text href="#top">up</text>
        <button href="/n">N</button>
        <row action="/api/n"><input id="t" bind={t}/><input bind={u}/><button type="submit">S</button></row>
        <grid as="ul" grid-cols-1 md:grid-cols-2><text as="li">1</text><text as="li">2</text></grid>
    </ui>;
}
trama.window(App);
`;

/** theme: "mi.conf": la página lo pide y llega después. */
async function themeFileTest() {
    writeFileSync(join(work, "themefile.pz"), '!# import "trama"\nfunction App() { return <ui><text>x</text></ui>; }\ntrama.window(App, {theme: "mine.conf"});\n');
    let view = null, asked = "";
    const running = run("themefile", { onView: (v) => { view = v; }, readFile: async (path) => { asked = path; return "canvas = #010203\n"; } });
    await sleep(20);
    const canvas = view?.theme.colors.canvas.slice(0, 3).join();
    view?.close();
    const { errors } = await running;
    return asked === "mine.conf" && canvas === "1,2,3" && !errors ? [] : [`  asked ${asked}, canvas ${canvas}: ${errors}`];
}

async function staticTest() {
    writeFileSync(join(work, "site.pz"), SITE_PZ);
    let view = null;
    const running = run("site", { onView: (v) => { view = v; } });
    await sleep(10);
    if (!view) return ["  trama.window did not give the view to host.onView"];
    const { html, css } = staticHtml(view.doc, { themes: [{ scheme: "light", theme: Theme.from("light") }, { scheme: "dark", theme: Theme.from("default") }], value: () => "", url: (to) => to });
    view.close();
    await running;
    const problems = [];
    const has = (cond, what) => { if (!cond) problems.push(`  ${what}\n${html}\n${css.slice(0, 600)}`); };
    has(/<h1[^>]* id="t-top"/.test(html) && html.includes('href="#t-top"'), "a link to an element of the page");
    has(/<a [^>]*href="\/n"/.test(html) && /<form [^>]*method="post" action="\/api\/n"/.test(html), "links and forms");
    has(html.includes('name="t"') && !html.includes('name="u"') && html.includes('type="submit"'), "a field is sent with its id");
    has(/<ul[ >]/.test(html) && /<li[ >]/.test(html), "lists");
    has(css.includes("prefers-color-scheme") && /@media[^{]*width/.test(css), "themes and widths in the CSS");
    return problems;
}

const EVENTS_PZ = `!# import "trama"
var clics = 0;
var nombre = "Ana";
var edad = 30;
function sumar() { clics = clics + 1; }
function esperar() { await wait(0.02); clics = clics + 10; }
function cambio(nuevo, anterior) { console.log("cambio", anterior, "->", nuevo); }
function App() {
    return <column p-4 gap-2>
        <text id="clics" size="20">Clics: {clics}</text>
        <button id="sumar" onClick={sumar}>Sumar</button>
        <button onClick={esperar} bg-success>Esperar</button>
        <input bind={nombre}/>
        <input bind={edad}/>
        <text bind={nombre}/>
    </column>;
}
trama.watch("clics", cambio);
console.log("ventana:", trama.window(App, {title: "Eventos", titulo: "x"}));
console.log("final", clics, nombre, edad + 1);
`;

async function eventsTest() {
    writeFileSync(join(work, "events.pz"), EVENTS_PZ);
    const problems = [];
    const check = (cond, what) => { if (!cond) problems.push(`  ${what}`); };
    let view = null;
    const running = run("events", { onView: (v) => { view = v; } });
    await sleep(10);
    if (!view) return ["  trama.window did not give the view to host.onView"];
    const html0 = view.html;
    check(html0.includes(">Clics: 0</span>"), "first render shows Clics: 0");
    check(html0.includes('class="c"') && html0.includes("padding:16px;gap:8px;"), "p-4 gap-2 as padding:16px;gap:8px");
    check(/id="t-sumar"/.test(html0) && !/id="t-clics"/.test(html0), "id only on elements with events");
    const buttons = view.nodes.map((n, i) => [n, i]).filter(([n]) => n.name === "button").map(([, i]) => i);
    const inputs = view.nodes.map((n, i) => [n, i]).filter(([n]) => n.name === "input").map(([, i]) => i);
    check(buttons.length === 2 && inputs.length === 2, "two buttons and two inputs with data-n");
    check(html0.includes('data-ev="onClick"'), "buttons listen to onClick");
    check(html0.includes("--bg:rgba(34,197,94,1);"), "bg-success uses the theme color");

    view.dispatch("onClick", [buttons[0]]);
    await sleep(10);
    check(view.html.includes(">Clics: 1</span>"), "click repaints Clics: 1");

    view.dispatch("onClick", [buttons[1]]);
    await sleep(5);
    check(view.html.includes(">Clics: 1</span>"), "a handler that waits does not block (still Clics: 1)");
    await sleep(60);
    check(view.html.includes(">Clics: 11</span>"), "after the wait the view shows Clics: 11");

    view.dispatch("input", [inputs[0]], "Luis");
    view.dispatch("input", [inputs[1]], "41");
    await sleep(10);
    check(view.html.includes('value="Luis"') && view.html.includes(">Luis</span>"), "input changes the bound variable");
    let failed = false;
    try { view.dispatch("onClick", [inputs[0]]); } catch { failed = true; }
    check(failed, "a click on an element without onClick is rejected");

    view.close();
    const { out, ok, errors } = await running;
    check(ok, "the program ends well: " + errors);
    check(errors.includes('unknown option "titulo"') && !errors.includes('"title"'), "an unknown option is reported: " + errors);
    problems.push(...compare(clean(out), ["cambio 0 -> 1", "cambio 1 -> 11", "ventana: true", "final 11 Luis 42"]));
    return problems;
}

const THEME_PZ = `!# import "trama"
function App() {
    return <ui>
        <row md:flex-col hover:bg-primary>
            <text color="muted">x</text>
            <rect bg-warning/50 rounded-lg/>
        </row>
        <grid columns="2" gap="4"><text>a</text><text>b</text><text>c</text></grid>
    </ui>;
}
trama.window(App, {theme: "nord", frames: 1});
console.log(trama.check(<ui><outlet id="a" src="b.trama"/></ui>));
console.log(trama.parse("<ui/>").error);
`;

async function htmlTest() {
    writeFileSync(join(work, "theme.pz"), THEME_PZ);
    const problems = [];
    const check = (cond, what) => { if (!cond) problems.push(`  ${what}`); };
    let view = null;
    const { out, ok } = await run("theme", { onView: (v) => { view = v; } });
    check(ok && view, "the window opens with theme nord");
    if (!view) return problems;
    view.width = 1280; view.paint();
    const wide = view.html;
    check(wide.includes("flex-direction:column"), "md:flex-col at 1280 px is a column");
    check(wide.includes("rgba(235,203,139,0.5)"), "bg-warning/50 on <rect> with the nord color");
    check(wide.includes("border-radius:8px"), "rounded-lg is 8 px");
    check(wide.includes('class="c hb"') && wide.includes("--hb:rgba(136,192,208,1);"), "hover:bg-primary as a class and a variable");
    check((wide.match(/align-self:stretch;flex:0 0 auto;flex-direction:row/g) || []).length === 2, "a grid of 3 with 2 columns has 2 rows");
    view.width = 500; view.paint();
    check(/<div class="c hb" style="[^"]*flex-direction:row/.test(view.html), "below 768 px the row is a row");
    problems.push(...compare(clean(out), ["false", "the .trama parser is not available in the web version yet"]));
    return problems;
}

// Borde, foco y sombra, con Trama/tests/style_test.trama.
const STYLES_PZ = `!# import "trama"
let a = "";
function App() {
    return <ui p-4 gap-4>
        <input id="plain" bind={a} w-40/>
        <input id="bare" bind={a} w-40 border-0 bg-transparent/>
        <input id="custom" bind={a} w-40 border-0 focus:border-4 focus:border-[#ff0000] px-6/>
        <row id="hover" w-40 h-10 hover:border-2/>
        <row id="shadow" w-40 h-10 shadow-lg/>
        <text id="tag" bg-surface p-2 border>tag</text>
    </ui>;
}
trama.window(App, {frames: 1});
console.log(trama.check(() => <ui><row focus:bg-primary/></ui>));
console.log(trama.check(() => <ui><input bind={a} focus:border-0 shadow-md px-2/></ui>));
`;

async function stylesTest() {
    writeFileSync(join(work, "styles.pz"), STYLES_PZ);
    const problems = [];
    const check = (cond, what) => { if (!cond) problems.push(`  ${what}`); };
    let view = null;
    const { out, ok } = await run("styles", { onView: (v) => { view = v; } });
    check(ok && view, "the window opens");
    if (!view) return problems;
    const html = view.html;
    check(html.includes("--bw:0px;--bc:") && html.includes("--bwf:0px;"), "border-0: no border, also with focus");
    check(html.includes("--bw:1px;") && html.includes("--bwf:2px;"), "a plain field: 1 px, 2 px with focus");
    check(html.includes('class="i k fd fw"') && html.includes("--fd:rgba(255,0,0,1);") && html.includes("--fw:4px;"),
          "focus:border-4 focus:border-[#ff0000]");
    check(html.includes("padding:0px 24px 0px 24px;"), "px-6 on a field");
    check(html.includes(' hw"') && html.includes("--hw:2px;"), "hover:border-2");
    check(html.includes("--sh:0 10px 15px -3px rgba(0,0,0,0.3);"), "shadow-lg");
    check(html.includes("padding:8px;background:"), "<text> as a box");
    problems.push(...compare(clean(out), ["false", "true"]));
    return problems;
}

// Transformaciones y animate.
const MOTION_PZ = `!# import "trama"
function App() {
    return <ui p-4 gap-4>
        <row w-40 h-10 -translate-y-2 rotate-45 hover:scale-110 transition-transform duration-300/>
        <rect size-10 animate-spin/>
        <rect size-10 animate-slide-up delay-200 duration-[500]/>
    </ui>;
}
trama.window(App, {frames: 1});
console.log(trama.check(() => <ui><row hover:animate-spin/></ui>));
console.log(trama.check(() => <ui><row -scale-50/></ui>));
console.log(trama.check(() => <ui><row animate-ping -rotate-[12.5]/></ui>));
`;

async function motionTest() {
    writeFileSync(join(work, "motion.pz"), MOTION_PZ);
    const problems = [];
    const check = (cond, what) => { if (!cond) problems.push(`  ${what}`); };
    let view = null;
    const { out, ok, errors } = await run("motion", { onView: (v) => { view = v; } });
    check(ok && view, "the window opens " + errors);
    if (!view) return problems;
    const html = view.html;
    check(html.includes('class="c x hz"'), "transform and hover:scale classes");
    check(html.includes("--ty:-8px;--rt:45deg;--hz:1.1;") || (html.includes("--ty:-8px;--rt:45deg;") && html.includes("--hz:1.1;")),
          "-translate-y-2 rotate-45 hover:scale-110 as variables");
    check(html.includes("transition-property:translate,rotate,scale;transition-duration:300ms;"), "transition-transform");
    check(html.includes("animation:trama-spin 1000ms linear 0ms infinite both;"), "animate-spin");
    check(html.includes("animation:trama-slide-up 500ms cubic-bezier(0,0,0.2,1) 200ms 1 both;"), "animate-slide-up with duration and delay");
    check(BASE_CSS.includes("@keyframes trama-wiggle") && BASE_CSS.includes(".trama-root .x{"), "keyframes in the base CSS");
    problems.push(...compare(clean(out), ["false", "false", "true"]));
    return problems;
}

// Las rutas en un navegador de mentira: la dirección, el historial, un enlace
// escrito a mano y que la vista se rehaga. (Las reglas, en scripts/routes.pz.)
const ROUTES_PZ = `!# import "trama"
let seen = [];
function routed(r) {
    seen.push(r.text);
    if (r.path == "/old") { trama.go("/new", {replace: true}); }
}
function App() {
    return <ui><button id="go" onClick={() => { trama.go(["notes", "a b"]); }}>{trama.route().path}</button>
        <button id="old" onClick={() => { trama.go("/old"); }}>old</button>
        <button id="back" onClick={() => { trama.back(); }}>back</button></ui>;
}
trama.window(App, {route: "/start", onroute: routed});
console.log(seen.join(" "));
`;

/** location, history y popstate, como los de una página. */
class FakePage {
    constructor(hash) { this.stack = [{ state: null, hash }]; this.at = 0; this.listeners = []; }
    get location() { return { hash: this.stack[this.at].hash }; }
    get history() {
        const page = this;
        return {
            get state() { return page.stack[page.at].state; },
            pushState(state, _, hash) { page.stack = [...page.stack.slice(0, page.at + 1), { state, hash }]; page.at++; },
            replaceState(state, _, hash) { page.stack[page.at] = { state, hash: hash ?? page.stack[page.at].hash }; },
            go(n) { page.at += n; setTimeout(() => page.fire()); },
        };
    }
    addEventListener(_, f) { this.listeners.push(f); }
    removeEventListener(_, f) { this.listeners = this.listeners.filter((x) => x !== f); }
    fire() { for (const f of this.listeners) f(); }
    follow(hash) { this.stack = [...this.stack.slice(0, this.at + 1), { state: null, hash }]; this.at++; this.fire(); }
}

async function routesTest() {
    writeFileSync(join(work, "browser_routes.pz"), ROUTES_PZ);
    const problems = [];
    const check = (cond, what) => { if (!cond) problems.push(`  ${what}`); };
    let view = null;
    const page = new FakePage("");
    const running = run("browser_routes", { page, onView: (v) => { view = v; } });
    await sleep(10);
    if (!view) return ["  the window does not open: " + (await running).errors];
    const press = async (id) => {
        view.dispatch("onClick", [view.nodes.findIndex((n) => n.attrs.some((a) => a.name === "id" && a.value === id))]);
        await sleep(20);
    };
    check(page.location.hash === "#/start" && page.stack.length === 1, "the window's route goes to the address without a new entry");
    await press("go");
    check(page.location.hash === "#/notes/a%20b" && page.stack.length === 2, "trama.go adds an entry: " + page.location.hash);
    check(view.html.includes(">/notes/a b<"), "the view shows the new route");
    await press("back");
    check(page.at === 0 && view.html.includes(">/start<"), "trama.back is the back button");
    page.history.go(1); await sleep(20);
    check(view.html.includes(">/notes/a b<"), "the forward button");
    page.follow("#/link?x=1"); await sleep(20);
    check(view.html.includes(">/link<"), "a link");
    await press("old");
    check(page.location.hash === "#/new" && page.stack.length === 4, "a redirection replaces the entry");
    await press("back"); await press("back");
    check(page.location.hash === "#/notes/a%20b", "back over a link");
    view.close();
    const { out, errors } = await running;
    check(page.listeners.length === 0, "the closed window stops listening");
    check(errors === "", errors);
    problems.push(...compare(clean(out), ["/start /notes/a%20b /start /notes/a%20b /link?x=1 /old /new /link?x=1 /notes/a%20b"]));

    // La dirección con la que se abre la página gana a la de la ventana.
    const opened = run("browser_routes", { page: new FakePage("#/shared?y=2"), onView: (v) => { view = v; } });
    await sleep(10);
    check(view.html.includes(">/shared<"), "opens where the address says");
    view.close();
    await opened;
    return problems;
}

// Los tipos de <input>, los bind a un campo de un objeto, onChange, onSubmit y
// las teclas (lo que hacen form.pz, types.pz y events.pz de Trama).
const FIELDS_PZ = `!# import "trama"
let count = 5;
let accept = false;
let user = {name: "Ana", age: null};
let mail = "";
function log(e) { console.log(e.event, e.id, e.value, e.valid); }
function App() {
    let local = user;
    return <ui onkey={(e) => console.log("key", e.key, e.text, e.ctrl, e.field)}>
        <input id="count" type="number" min="0" max="10" step="0.5" bind={count} onChange={log} onSubmit={log}/>
        <input id="accept" type="checkbox" bind={accept} onChange={log}/>
        <input id="mail" type="email" bind={mail} onChange={log}/>
        <input id="name" bind={user.name} onChange={log}/>
        <input id="age" type="integer" bind={local.age} onChange={log}/>
        <button id="off" disabled onClick={log}>x</button>
        <row id="menu" modal onClose={log} absolute top-4 right-2 z-10 enter-pop/>
        <text ansi>{"\\e[31mred\\e[0m plain"}</text>
    </ui>;
}
trama.window(App);
console.log(count, accept, user.name, user.age + 1, mail);
`;

async function fieldsTest() {
    writeFileSync(join(work, "fields.pz"), FIELDS_PZ);
    const problems = [];
    const check = (cond, what) => { if (!cond) problems.push(`  ${what}`); };
    let view = null;
    const running = run("fields", { onView: (v) => { view = v; } });
    await sleep(10);
    if (!view) return ["  the window does not open: " + (await running).errors];
    const at = (id) => view.nodes.findIndex((n) => n.attrs.some((a) => a.name === "id" && a.value === id));
    check(/type="checkbox"/.test(view.html) && /inputmode="decimal"/.test(view.html), "checkbox and number fields");
    check(/data-key="off"[^>]* disabled/.test(view.html) && view.html.includes("opacity:0.5;"), "a disabled button");
    check(/data-modal[^>]*style="position:absolute;z-index:10;width:max-content;right:8px;/.test(view.html), "absolute top-4 right-2 z-10");
    check(view.html.includes("animation:var(--en);"), "enter-pop");
    check(/<span style="color:rgba\([^"]*">red<\/span> plain/.test(view.html), "<text ansi>");
    const input = (id, text) => view.dispatch("input", [at(id)], text);
    check(input("count", "50") === "10", "a number stays inside max");
    check(input("count", "-") === "10", "a half-written number is not stored");
    view.dispatch("submit", [at("count")]);
    input("accept", "true");
    input("mail", "ana@");
    input("mail", "ana@example.com");
    input("name", "Luis");
    input("age", "41");
    view.dispatch("onClose", [at("menu")]);
    view.dispatch("onkey", [], { key: "A", text: "a", ctrl: false, field: false });
    await sleep(20);
    check(view.html.includes('value="Luis"') && view.html.includes(" checked"), "the view shows the new values");
    view.close();
    const { out, ok, errors } = await running;
    check(ok && !errors, "no errors: " + errors);
    problems.push(...compare(clean(out), ["onChange count 10 true", "onSubmit count 10 true", "onChange accept true true",
        "onChange mail ana@ false", "onChange mail ana@example.com true", "onChange name Luis true", "onChange age 41 true",
        "onClose menu ", "key A a false false", "10 true Luis 42 ana@example.com"]));
    return problems;
}

// <text ansi>: los estilos, lo que los quita y el cursor del plugin terminal.
function ansiTest() {
    const problems = [], theme = new Theme();
    const read = (text) => ansiPieces(theme, text.replaceAll("^", "\x1b[")).map((p) => p.text + ["bold", "dim", "italic", "underline", "inverse", "strike"]
        .filter((name) => p[name]).map((name) => `+${name}`).join("") + (p.color ? `/${p.color.slice(0, 3)}` : "") + (p.cursor ? `#${p.cursor}` : "")).join(" ");
    const cases = [
        ["^1;2ma^22;3mb^23;4mc^24;7;9md^27;29me", "a+bold+dim b+italic c+underline d+inverse+strike e"],
        ["^4:3ma^4:0mb^21mc^0md", "a+underline b c+underline d"],
        ["^38:5:196ma^38:2:1:2:3mb^38:2::4:5:6;1mc^39;58;5;4md", "a/255,0,0 b/1,2,3 c+bold/4,5,6 d+bold"],
        ["^38;2;1;2;3;3ma^38;5mb^0;48;2;1;2;3mc", "a+italic/1,2,3 b+italic/1,2,3 c"],
        ["a^?8801;3hb^3mc^?8801ld^?8801;9he^?25hf", "a b#3 c+italic#3 d+italic e+italic f+italic"],
    ];
    for (const [text, want] of cases) if (read(text) !== want) problems.push(`  ${text}: ${read(text)}, not ${want}`);
    const spans = (text) => [...renderHtml(buildDocument(toNode({ tag: "ui", attrs: new Map(), text: null, children: [{ tag: "text", attrs: new Map([["ansi", true]]),
        children: [], text: text.replaceAll("^", "\x1b[") }] })), { theme, width: 900, value: () => "" }).html.matchAll(/<span style="([^"]*)">([^<]*)<\/span>/g)].map((m) => `${m[2]} ${m[1]}`);
    const css = (text, pattern) => { if (!pattern.test(spans(text).join("|"))) problems.push(`  the CSS of ${text}: ${spans(text).join("|")}`); };
    css("^1;3;4;9ma", /^a font-weight:700;font-style:italic;text-decoration:underline line-through;$/);
    css("^2ma", /^a color:rgba\([\d,]+,0\.6\);$/);
    css("^?8801;1ha^?8801l", /^a color:rgba\([^)]*\);background:rgba\([^)]*\);$/);
    css("^?8801;3ha^?8801lb", /^a box-shadow:inset 2px 0 rgba\([^)]*\);$/);
    if (spans("^7;31ma")[0] !== spans("^31m^?8801;1ha")[0]) problems.push("  a block cursor is not like the inverse");
    return problems;
}

// Una vista que lee del demonio se rehace sola cuando llega el dato, sin eventos.
async function daemonTest() {
    const problems = [];
    const check = (cond, what) => { if (!cond) problems.push(`  ${what}`); };
    let view = null, reads = 0;
    writeFileSync(join(work, "daemon_view.pz"), `!# import "daemon"
!# import "trama"

function App() {
    return <ui><text>light: {daemon.read("home.light") || "unknown"}</text></ui>;
}

trama.window(App, {title: "Daemon", width: 300, height: 200});
`);
    class FakeSocket {
        constructor() { setTimeout(() => this.onopen(), 0); }
        send(line) {
            if (line.startsWith("read ")) reads++;
            const reply = line.startsWith("read ") ? { ok: true, value: "on" } : { ok: true, remote: "test" };
            setTimeout(() => this.onmessage({ data: JSON.stringify(reply) }), 5);
        }
        close() {}
    }
    const running = run("daemon_view", { onView: (v) => { view = v; }, daemon: { url: "ws://x/", token: "AAAA", WebSocket: FakeSocket } });
    for (let i = 0; i < 100 && !view?.html.includes("light: on"); i++) await sleep(10);
    if (!view) return ["  trama.window did not give the view to host.onView"];
    check(view.html.includes("light: on"), "the view shows the value without any event");
    await sleep(60);
    check(reads <= 3, `the view settles: ${reads} reads`);
    view.close();
    const { ok, errors } = await running;
    check(ok && !errors, "no errors: " + errors);
    return problems;
}

// Lo que deja escribir cada tipo y cuándo vale (TramaInputTypeTests en C).
// Con lo que se aprovecha del dibujo anterior sale lo mismo que sin ello, y los
// trozos (chunks) son los de cada elemento.
function memoryTest() {
    const problems = [], theme = new Theme();
    for (let seed = 1; seed <= 150 && problems.length < 5; seed++) {
        const r = randomSource(seed * 7919), ids = { next: 0 }, tree = randomTree(r, 0, ids), memory = new RenderMemory();
        for (let step = 0; step < 8; step++) {
            const width = step === 5 ? 500 : 900;
            const draw = (m) => renderHtml(buildDocument(toNode(tree)), { theme, width, value: () => "v", url: (s) => `/${s}`, memory: m });
            const kept = draw(memory), fresh = draw(null);
            if (kept.html !== fresh.html || JSON.stringify(kept.chunks) !== JSON.stringify(fresh.chunks) || kept.nodes.length !== fresh.nodes.length) problems.push(`  seed ${seed}, step ${step}: not the same`);
            const wrong = (c) => !/^<.*>$/s.test(kept.html.slice(c.start, c.end)) || (c.children ?? []).some((x) => x.start < c.start || x.end > c.end || wrong(x));
            if (wrong(kept.chunks)) problems.push(`  seed ${seed}, step ${step}: a piece is not an element`);
            changeTree(r, tree, ids);
        }
    }
    return problems;
}

// Un texto con separadores no se confunde con otros atributos en lo que se recuerda (markup.js).
function knownTest() {
    const html = (attrs) => renderHtml(buildDocument(toNode({ tag: "ui", attrs: new Map(), text: null,
        children: [{ tag: "row", attrs: new Map(attrs), children: [], text: null }] })), { theme: new Theme(), width: 900, value: () => "" }).html;
    html([["id", "a"], ["opacity", "0.5"]]);
    const forged = html([["id", "a\0opacity\0=0.5"]]);
    return /opacity:/.test(forged) ? ["  an id with \\0 took the style of other attributes"] : [];
}

const CANVAS_PZ = `!# import "trama"
var pts = [10, 10, 4, 16711680, 1];
function move(e) { pts = [20, 20, 4, 16711680, 1]; }
function nudge(e) { pts[0] = pts[0] + 1; }
function App() {
    return <column>
        <canvas width="100" height="100" points={pts} lines={[0, 0, pts[0], 9, 2, 255, 1]}/>
        <button onClick={move}>Move</button>
        <button onClick={nudge}>Nudge</button>
    </column>;
}
trama.window(App, {title: "Canvas"});
`;

// Si solo cambian los puntos de un lienzo el HTML es el mismo, pero hay que pintarlo.
async function canvasTest() {
    writeFileSync(join(work, "canvas.pz"), CANVAS_PZ);
    let view = null;
    const running = run("canvas", { onView: (v) => { view = v; } });
    await sleep(10);
    if (!view) return ["  no view"];
    const problems = [], buttons = view.nodes.map((n, i) => [n, i]).filter(([n]) => n.name === "button").map(([, i]) => i);
    for (const [i, what] of [[0, "new points"], [1, "a point changed in place"]]) {
        const html = view.html;
        view.dispatch("onClick", [buttons[i]]);
        if (!view.update() || view.html !== html) problems.push(`  ${what}: update() does not say that the page must be painted`);
    }
    if (view.update()) problems.push("  nothing changed but update() says so");
    const lines = view.canvasPoints(view.nodes.findIndex((n) => n.name === "canvas"), "lines");
    if (lines.join() !== "0,0,21,9,2,255,1") problems.push(`  its lines are ${lines.join()}`);
    view.close();
    await running;
    return problems;
}

function typesTest() {
    const problems = [];
    const spec = (type, more = {}) => inputSpec({ name: "input", line: 1, attrs: Object.entries({ type, ...more }).map(([name, value]) => ({ name, value })) });
    const same = (got, want, what) => { if (got !== want) problems.push(`  ${what}: want ${want}, got ${got}`); };
    same(acceptInput(spec("number"), "1,5").text, "1.5", "a comma is a point");
    same(acceptInput(spec("number"), "1x"), null, "no letters in a number");
    same(acceptInput(spec("number", { min: "0" }), "-"), null, "no minus with min 0");
    same(acceptInput(spec("integer"), "1."), null, "no point in an integer");
    same(acceptInput(spec("color"), "ff00zz").text, "#ff00", "a color is # and digits");
    same(acceptInput(spec("email"), "a b@c.d").text, "ab@c.d", "no spaces in an email");
    for (const [type, text, want] of [["email", "a@b.c", true], ["email", "a@b", false], ["url", "https://x", true], ["url", "x", false],
        ["tel", "+34 600", true], ["tel", "12", false], ["date", "2024-02-29", true], ["date", "2026-02-29", false],
        ["time", "23:59", true], ["time", "24:00", false], ["integer", "1.5", false], ["color", "#ff0000", true], ["color", "#ff", false]]) {
        same(inputValid(spec(type), text), want, `${type} ${text}`);
    }
    same(formatInput(stepInput(spec("number", { step: "0.1" }), "0.2", true)), "0.3", "0.2 + 0.1");
    same(formatInput(stepInput(spec("number", { min: "1", step: "5" }), "3", true)), "6", "steps start at min");
    return problems;
}

// ---------------------------------------------------------------- main

let failed = 0, passed = 0;
try {
    cpSync(src, work, { recursive: true });
    const tests = [...SCRIPTS.map((n) => [n, () => scriptTest(n)]), ["events", eventsTest], ["html", htmlTest], ["static", staticTest], ["theme file", themeFileTest],
        ["styles", stylesTest], ["motion", motionTest],
        ["browser routes", routesTest], ["fields", fieldsTest], ["ansi", ansiTest], ["daemon", daemonTest], ["types", typesTest], ["memory", memoryTest], ["known attributes", knownTest], ["canvas points", canvasTest]];
    for (const [name, fn] of tests) {
        let problems;
        try {
            problems = await fn();
        } catch (e) {
            problems = [`  ${e.stack || e}`];
        }
        if (problems.length) {
            console.log(`FAIL: ${name}\n${problems.join("\n")}`);
            failed++;
        } else {
            console.log(`ok: ${name}`);
            passed++;
        }
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
