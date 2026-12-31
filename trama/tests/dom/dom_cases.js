// Lo que run_dom.js prueba dentro del navegador. run(segundos) da
// [[nombre, [problemas]]]; los programas (.pz) están compilados en /work/.

import { VM } from "../../../vm/src/index.js";
import trama from "../../src/index.js";
import { mountDom } from "../../src/dom.js";
import { renderHtml, RenderMemory } from "../../src/render.js";
import { buildDocument } from "../../src/document.js";
import { Theme } from "../../src/theme.js";
import { changeRich, randomSource, repairTree, richTree, toNode } from "../random_tree.js";

const frame = () => new Promise((ok) => requestAnimationFrame(ok));
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Ratón y teclado de verdad, por DevTools (run_dom.js): los eventos los da el
// navegador, con lo que hace él solo (desplazar, mover el cursor).
const asked = new Map();
globalThis.devtoolsDone = (n) => { asked.get(n)?.(); asked.delete(n); };
const input = (method, params) => new Promise((ok) => {
    const n = asked.size ? Math.max(...asked.keys()) + 1 : 1;
    asked.set(n, ok);
    globalThis.devtools(JSON.stringify({ n, method: `Input.${method}`, params }));
});
const middle = (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
/** Gira la rueda sobre un elemento y espera a que lo de dentro se pare. */
async function turnWheel(el, deltaY) {
    await input("dispatchMouseEvent", { type: "mouseWheel", ...middle(el), deltaX: 0, deltaY });
    for (let last = NaN, i = 0; i < 40 && last !== el.scrollTop; i++) { last = el.scrollTop; await pause(60); }
}
async function press(el) {
    for (const type of ["mousePressed", "mouseReleased"]) await input("dispatchMouseEvent", { type, ...middle(el), button: "left", clickCount: 1 });
    await frame();
}
async function key(name, code, modifiers = 0) {
    for (const type of ["rawKeyDown", "keyUp"]) await input("dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers });
    await pause(30);
}

/** Ejecuta /work/NOMBRE.pz.kbc en su propio elemento y espera a que se vea. */
async function open(name, ...args) {
    const mount = document.createElement("div");
    mount.style.cssText = "width:800px;height:600px;position:relative";
    document.body.append(mount);
    const logs = [];
    let view = null;
    const vm = new VM({
        plugins: { trama }, write: () => {}, log: (level, text) => logs.push(`[${level}] ${text}`),
        host: { mount, page: null, args, onView: (v) => { view = v; } },
    });
    vm.load(await (await fetch(`/work/${name}.pz.kbc`)).arrayBuffer());
    const running = vm.run();
    for (let i = 0; i < 100 && !view; i++) await frame();
    await frame();
    const root = mount.querySelector(".trama-root");
    return {
        vm, view, root, logs,
        $: (id) => root.querySelector(`[data-key="${id}"]`),
        close: async () => { view.close(); await running; mount.remove(); },
    };
}

/** Escribe en un campo como el usuario: con el foco, cambia el valor y avisa. */
function type(el, text) {
    el.focus();
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function check(name, f) {
    const problems = [];
    try {
        await f((ok, what) => { if (!ok) problems.push(what); });
    } catch (e) {
        problems.push(String(e.stack || e));
    }
    return [name, problems];
}

// ---------------------------------------------------------------- cuándo se dibuja

// Una lista desplazada tres filas: las que se siguen viendo son los mismos elementos,
// y solo se escriben las tres nuevas.
const shiftedRows = () => check("a list that scrolls keeps the rows it still shows", async (expect) => {
    const p = await open("rows");
    if (!p.view) { expect(false, `the program did not open: ${p.logs.join("; ")}`); return; }
    try {
        const row = (text) => [...p.$("rows").children].find((el) => el.textContent === text);
        const before = row("line 10");
        let added = 0;
        const watch = new MutationObserver((records) => { for (const r of records) added += r.addedNodes.length; });
        watch.observe(p.$("rows"), { childList: true, subtree: true, characterData: true });
        p.$("down").click();
        watch.takeRecords().forEach((r) => { added += r.addedNodes.length; });
        watch.disconnect();
        const texts = [...p.$("rows").children].map((el) => el.textContent);
        expect(texts[0] === "line 3" && texts.at(-1) === "line 32" && texts.length === 30, `the rows are ${texts[0]} … ${texts.at(-1)} (${texts.length})`);
        expect(row("line 10") === before, "the row of line 10 was made again");
        expect(added === 3, `${added} nodes were added to the list, not 3`);
    } finally {
        await p.close();
    }
});

// Con la página oculta no hay requestAnimationFrame: onframe sigue, una vez por segundo
// (un programa sigue preguntando a sus módulos), y al volver, a cada fotograma.
const hiddenFrames = () => check("a hidden page keeps calling onframe, slowly", async (expect) => {
    const p = await open("frames");
    const count = () => Number(p.$("frames").textContent);
    const hide = (hidden) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event("visibilitychange"));
    };
    try {
        await pause(300);
        expect(count() > 3, `visible, only ${count()} frames in 300 ms`);
        hide(true);
        await frame(); await frame();
        const hidden = count();
        await pause(2300);
        const slow = count() - hidden;
        expect(slow >= 1 && slow <= 4, `hidden for 2.3 s it was called ${slow} times, not 1 to 4`);
        hide(false);
        const shown = count();
        await pause(300);
        expect(count() - shown > 3, `shown again, only ${count() - shown} frames in 300 ms`);
    } finally {
        delete document.hidden;
        await p.close();
    }
});

const drawNow = () => check("a click and a key draw before the next frame", async (expect) => {
    const p = await open("clicks");
    p.$("add").click();
    expect(p.$("count").textContent === "1", `after the click the page shows ${p.$("count").textContent}, not 1`);
    await p.close();
    const k = await open("keys");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(k.$("presses").textContent === "1", `after the key the page shows ${k.$("presses").textContent}, not 1`);
    expect(!k.logs.length, k.logs.join("; "));
    await k.close();
});

// onmousedown, onmousemove y onmouseup: el sitio, el botón y las teclas; lo que se pulsó los sigue recibiendo fuera.
const mouseEvents = () => check("the mouse events say where and which button", async (expect) => {
    const p = await open("mouse");
    const area = p.$("area"), out = p.$("out"), box = area.getBoundingClientRect(), view = area.closest(".trama-root").getBoundingClientRect();
    const x = Math.round(box.x - view.x), y = Math.round(box.y - view.y);
    const fire = (el, type, dx, dy, more) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: view.x + x + dx, clientY: view.y + y + dy, ...more }));
    fire(area, "pointermove", 5, 6, {});
    fire(area, "pointermove", 5, 6, {});
    fire(area, "pointerdown", 5, 6, { button: 2, buttons: 2, shiftKey: true });
    fire(out, "pointermove", 1, 2, { button: -1, buttons: 2 });
    fire(out, "pointerup", 1, 2, { button: 2, ctrlKey: true });
    fire(out, "pointermove", 3, 3, {});
    area.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, altKey: true, clientX: view.x + x + 7, clientY: view.y + y + 8 }));
    // Sin onmousemove, solo el botón izquierdo.
    const plain = p.$("plain");
    fire(plain, "pointerdown", 9, 9, { button: 2, buttons: 2 });
    fire(plain, "pointerup", 9, 9, { button: 2 });
    fire(plain, "pointerdown", 9, 9, { button: 0, buttons: 1 });
    fire(plain, "pointerup", 9, 9, { button: 0 });
    await frame();
    const want = [`onmousemove ${x + 5},${y + 6}  `, `onmousedown ${x + 5},${y + 6} right shift`, `onmousemove ${x + 1},${y + 2} right `,
        `onmouseup ${x + 1},${y + 2} right ctrl`,
        `onmousedown ${x + 9},${y + 9} left `, `onmouseup ${x + 9},${y + 9} left `, `onwheel ${x + 7},${y + 8} -1 alt`].join("|");
    if (p.view.update()) p.view.onChange(p.view);
    expect(p.$("said").textContent === want, `it said ${p.$("said").textContent}, not ${want}`);
    expect(!p.logs.length, p.logs.join("; "));
    await p.close();
});

const wheelFrame = () => check("the wheel draws in the same frame", async (expect) => {
    const p = await open("wheel");
    const area = p.$("area0"), box = area.getBoundingClientRect();
    area.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, clientX: box.x + 20, clientY: box.y + 20 }));
    await frame();
    expect(p.$("turns").textContent === "1", `in the frame of the wheel the page shows ${p.$("turns").textContent}, not 1`);
    await p.close();
});

// El elemento bajo el ratón se cambia por otro antes del fotograma: la rueda va al nuevo.
const wheelGone = () => check("the wheel reaches an element that was replaced", async (expect) => {
    const p = await open("wheel");
    const area = p.$("area0"), box = area.getBoundingClientRect();
    area.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, clientX: box.x + 20, clientY: box.y + 20 }));
    p.view.dispatch("onClick", [p.$("bump").getAttribute("data-n")]);
    if (p.view.update()) p.view.onChange(p.view);
    expect(!area.isConnected && p.$("area1"), "the area was not replaced");
    await frame();
    await frame();
    expect(p.vm.globalGet("turns") === 1, `turns is ${p.vm.globalGet("turns")}, not 1`);
    await p.close();
});

// ---------------------------------------------------------------- campos

const fields = () => check("fields show what the program keeps", async (expect) => {
    const p = await open("fields");
    const settle = async () => { await frame(); await pause(20); await frame(); };
    p.$("chk").click();
    await settle();
    expect(p.vm.globalGet("ok") === false && p.$("chk").checked === false, `a checkbox refused by onChange is ${p.$("chk").checked ? "checked" : "unchecked"}`);
    type(p.$("name"), "zz");
    await settle();
    expect(p.$("name").value === "", `a field the program clears while focused shows "${p.$("name").value}"`);
    type(p.$("later"), "zz");
    p.$("later").blur();
    await settle();
    expect(p.$("later").value === "", `a field the program clears after a wait shows "${p.$("later").value}"`);
    type(p.$("notes"), "zz");
    await settle();
    expect(p.$("notes").value === "", `a textarea the program clears shows "${p.$("notes").value}"`);
    type(p.$("free"), "abc");
    await settle();
    expect(p.$("free").value === "abc" && p.vm.globalGet("free") === "abc", `a free field shows "${p.$("free").value}"`);
    type(p.$("num"), "3.");
    await settle();
    expect(p.$("num").value === "3." && p.vm.globalGet("num") === 3, `a number being written shows "${p.$("num").value}" (${p.vm.globalGet("num")})`);
    expect(Number(p.$("changes").textContent) === 4, `onChange ran ${p.$("changes").textContent} times, not 4`);
    expect(!p.logs.length, p.logs.join("; "));
    await p.close();
});

// ---------------------------------------------------------------- la página

// Algo más dentro de la raíz (una capa): no se borra y se sigue cambiando solo lo distinto.
const foreign = () => check("something else inside the root stays", async (expect) => {
    const p = await open("clicks");
    const extra = document.createElement("i"), count = p.$("count");
    p.root.prepend(extra);
    p.$("add").click();
    await frame();
    await frame();
    expect(extra.isConnected, "the extra element was removed");
    expect(p.$("count") === count && count.textContent === "1", "the text was not patched in place");
    await p.close();
});

// Con un onkey a la vista, cada tecla no recorre toda la página.
const keysCost = () => check("a key does not walk the whole page", async (expect) => {
    const p = await open("keys");
    const seen = [], original = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function (selector) { seen.push(selector); return original.call(this, selector); };
    try {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true }));
    } finally {
        Element.prototype.querySelectorAll = original;
    }
    expect(!seen.includes("*"), `querySelectorAll("*") on a key: ${seen.join(", ")}`);
    await frame();
    expect(p.vm.globalGet("presses") === 1, `presses is ${p.vm.globalGet("presses")}`);
    await p.close();
});

// ---------------------------------------------------------------- al azar

/** El DOM sin lo que no sale del HTML (los <canvas> de los lienzos) y con el estilo normalizado. */
function comparable(el) {
    const copy = el.cloneNode(true);
    for (const canvas of copy.querySelectorAll("canvas.trama-canvas")) canvas.remove();
    for (const styled of [copy, ...copy.querySelectorAll("[style]")]) if (styled.style) styled.style.cssText = styled.style.cssText;
    return copy;
}

/** Lo que muestra cada campo: el valor o si está marcado. */
const fieldStates = (el) => [...el.querySelectorAll("input,textarea")].map((f) => (f.type === "checkbox" ? String(f.checked) : f.value));

// ---------------------------------------------------------------- tamaños, desplazar y partir líneas

const using = (name, args, f) => async (expect) => {
    const p = await open(name, ...args);
    if (!p.view) { expect(false, `the program did not open: ${p.logs.join("; ")}`); return; }
    try { await f(p, expect); } finally { await p.close(); }
};
const near = (a, b) => Math.abs(a - b) <= 1;

const scrollInRow = () => check("a <scroll> inside a row scrolls with the wheel and does not stretch it", async (expect) => {
    for (const [kind, height] of [["row", 600], ["nested", null], ["inside", 600], ["limits", 160]]) {
        await using("layout", [kind], async (p) => {
            const s = p.$("s"), row = p.$("r");
            expect(height !== null ? near(s.offsetHeight, height) : s.offsetHeight > 500 && s.offsetHeight < 600, `${kind}: the <scroll> is ${s.offsetHeight} px high`);
            if (row) expect(row.offsetHeight < 600, `${kind}: the row is ${row.offsetHeight} px high`);
            await turnWheel(s, 300);
            expect(near(s.scrollTop, 300), `${kind}: the wheel left it at ${s.scrollTop}`);
        })(expect);
    }
});

const endOfList = () => check("onend asks for more near the end, once for each length", async (expect) => {
    const p = await open("lazy");
    if (!p.view) { expect(false, `the program did not open: ${p.logs.join("; ")}`); return; }
    const count = () => p.$("list").children.length, told = () => Number(p.$("told").textContent);
    try {
        await pause(200);
        const view = p.$("list").clientHeight;
        expect(count() === 20 && told() === 0, `at the top: ${count()} rows, told ${told()}`);
        expect(getComputedStyle(p.$("list").firstElementChild).contentVisibility === "auto", "lazy: a child is not content-visibility: auto");
        await turnWheel(p.$("list"), p.$("list").scrollHeight - view * 1.5);
        await pause(200);
        expect(count() === 40 && told() === 1, `near the end: ${count()} rows, told ${told()}`);
        for (let i = 0; i < 6; i++) { await turnWheel(p.$("list"), 5000); await pause(150); }
        expect(count() === 60 && told() === 3, `at the end: ${count()} rows, told ${told()}, not 60 and 3`);
        expect(p.$("photo").loading === "lazy" && p.$("photo").decoding === "async" && p.$("icon").loading !== "lazy", "a photo waits until it is near; an icon does not");
        const photo = p.$("photo");
        expect(photo.alt === "A <dog>" && p.$("icon").getAttribute("alt") === "", `alt: ${photo.alt}`);
        expect(/photo-3\.webp 3w, .*photo-9\.webp 9w$/.test(photo.getAttribute("srcset")) && photo.getAttribute("sizes") === "auto, 100vw" && photo.outerHTML.indexOf("srcset") < photo.outerHTML.indexOf(" src="), `srcset: ${photo.outerHTML}`);
    } finally { await p.close(); }
});

const sameSizes = () => check("what is not a <scroll> or a field keeps the size of its content", async (expect) => {
    const at = async (kind, f) => using("layout", [kind], (p) => f(p.$))(expect);
    await at("auto", ($) => expect(near($("s").offsetHeight, 200) && near($("r").offsetHeight, 200), `auto: ${$("s").offsetHeight} in ${$("r").offsetHeight}`));
    await at("cells", ($) => expect(near($("s").offsetHeight, 200), `cells: ${$("s").offsetHeight}`));
    await at("content", ($) => expect($("b").getBoundingClientRect().top >= $("a").getBoundingClientRect().bottom - 1 && $("a").offsetHeight > 1000, "content: the text is over the column"));
    await at("wide", ($) => expect($("b").offsetWidth === 700 && $("a").offsetWidth === 100, `wide: ${$("a").offsetWidth} and ${$("b").offsetWidth}`));
});

const minZero = () => check("min-w-0 and min-h-0 let a box be smaller than its content", async (expect) => {
    const at = async (kind, f) => using("layout", [kind], (p) => f(p.$))(expect);
    await at("zero", ($) => expect($("a").offsetWidth === 400 && $("b").offsetWidth === 400, `min-w-0: ${$("a").offsetWidth} and ${$("b").offsetWidth}`));
    await at("low", ($) => expect($("a").offsetHeight === 570 && $("b").offsetHeight === 30, `min-h-0: ${$("a").offsetHeight} and ${$("b").offsetHeight}`));
});

const fieldWidths = () => check("fields share the width of their row", async (expect) => {
    const at = async (kind, f) => using("layout", [kind], (p) => f(p.$))(expect);
    await at("fields", ($) => {
        expect($("a").offsetWidth === 216 && $("b").offsetWidth === 216 && $("r").scrollWidth === 448, `${$("a").offsetWidth}, ${$("b").offsetWidth}, ${$("r").scrollWidth}`);
        expect($("x").offsetWidth === 216 && $("y").offsetWidth === 216, `the fields are ${$("x").offsetWidth} and ${$("y").offsetWidth}`);
    });
    await at("narrow", ($) => {
        expect($("x").offsetWidth === 100 && $("y").offsetWidth === 800, `max-w: ${$("x").offsetWidth}, ${$("y").offsetWidth}`);
        expect($("z").offsetWidth > 100, `in a w-auto column a field is ${$("z").offsetWidth} px wide`);
    });
});

const programScroll = () => check("trama.scroll moves a <scroll>, also to what the same event added", using("scrolls", [], async (p, expect) => {
    const s = p.$("plain"), end = () => s.scrollHeight - s.clientHeight;
    expect(s.scrollTop === 50, `asked before the window: ${s.scrollTop}`);
    await press(p.$("px"));
    expect(s.scrollTop === 120, `120 px: ${s.scrollTop}`);
    const before = end();
    await press(p.$("add_down"));
    expect(end() > before && near(s.scrollTop, end()), `bottom: ${s.scrollTop} of ${end()}`);
    await press(p.$("top"));
    expect(s.scrollTop === 0, `top: ${s.scrollTop}`);
    expect(p.logs.length === 0, p.logs.join("; "));
    await press(p.$("none"));
    await press(p.$("wrong"));
    expect(p.logs.join("; ") === '[ERROR] trama.scroll: there is no <scroll> with id "nobody"; [ERROR] trama.scroll: usage: trama.scroll("id", "top" | "bottom" | pixels)', p.logs.join("; "));
}));

const stickBottom = () => check('stick="bottom" follows what is added unless the person scrolled up', using("scrolls", [], async (p, expect) => {
    const s = p.$("chat"), end = () => s.scrollHeight - s.clientHeight;
    expect(end() > 100 && near(s.scrollTop, end()), `it opens at ${s.scrollTop} of ${end()}`);
    await press(p.$("add"));
    expect(near(s.scrollTop, end()), `after adding: ${s.scrollTop} of ${end()}`);
    await turnWheel(s, -200);
    const read = s.scrollTop;
    expect(read < end() - 100, `the wheel left it at ${read} of ${end()}`);
    await press(p.$("add"));
    await pause(50);
    expect(s.scrollTop === read, `it jumped from ${read} to ${s.scrollTop} while reading`);
    await turnWheel(s, 2000);
    await press(p.$("add"));
    expect(near(s.scrollTop, end()), `back at the end: ${s.scrollTop} of ${end()}`);
    p.root.parentElement.style.height = "400px";   // la ventana encoge
    p.root.style.height = "400px";
    await pause(100);
    expect(near(s.scrollTop, end()), `smaller window: ${s.scrollTop} of ${end()}`);
}));

const wrapLines = () => check("<textarea> wraps long lines; with colors or wrap=false it does not", using("wrap", [], async (p, expect) => {
    for (const [id, wraps] of [["note", true], ["off", false], ["code", false], ["both", true]]) {
        const el = p.$(id);
        expect((el.scrollWidth <= el.clientWidth) === wraps, `${id}: ${el.scrollWidth} px of text in ${el.clientWidth}`);
    }
    const note = p.$("note");
    await turnWheel(note, 60);
    expect(note.scrollTop > 0, "the wheel does not move it");
    note.scrollTop = 0;
    await press(note);
    await key("Home", 36, 2);
    await key("ArrowDown", 40);
    const down = note.selectionStart;
    expect(down > 0 && down < 80, `the arrow went to ${down}: not the next line on screen`);
    await key("End", 35);
    expect(note.selectionStart > down && note.selectionStart < 160, `End went to ${note.selectionStart}`);
}));

// Tras cada cambio al azar, el DOM parcheado es el que saldría de dibujar de cero.
const randomDom = (seconds) => check("random changes: the patched DOM is the one drawn from scratch", async (expect) => {
    const started = performance.now();
    let draws = 0, bad = 0;
    for (let seed = 1; performance.now() - started < seconds * 1000 && bad < 3; seed++) {
        const r = randomSource(seed * 104729), ids = { next: 0 }, tree = richTree(r, 0, ids), values = { a: "true", b: "5", c: "3" };
        let theme = new Theme(), width = 900;
        const memory = new RenderMemory();
        const draw = (m) => {
            const doc = buildDocument(toNode(tree));
            return { doc, ...renderHtml(doc, { theme, width, value: (n) => values[n] ?? null, url: (s) => s, memory: m }) };
        };
        const valid = () => { try { draw(null); return true; } catch { return false; } };
        if (!repairTree(r, tree, valid)) continue;
        const host = document.createElement("div");
        document.body.append(host);
        const errors = [];
        const view = {
            theme, vm: { log: (level, text) => errors.push(text) }, nodes: [], resize() {}, dispatch() {}, openMenu: () => [],
            canvasPoints: () => [], bindValue: (n) => values[n] ?? null,
        };
        Object.assign(view, draw(memory));
        const dom = mountDom(host, view, { width: 900, height: 600 });
        const root = host.querySelector(".trama-root");
        for (let step = 0; step < 14 && bad < 3; step++) {
            changeRich(r, tree, ids, values);
            if (r.next() < 0.05) theme = Theme.from(r.pick(["light", "nord", "dracula"]));
            if (r.next() < 0.05) width = r.pick([500, 900, 1300]);
            if (!valid() && !repairTree(r, tree, valid)) break;
            const fresh = draw(null);
            view.theme = theme;
            Object.assign(view, draw(memory));
            dom.update();
            draws++;
            const template = document.createElement("template");
            template.innerHTML = fresh.html;
            const got = comparable(root), want = comparable(template.content);
            const same = got.childNodes.length === 1 && got.firstChild.isEqualNode(want.firstChild);
            const fieldsSame = JSON.stringify(fieldStates(root)) === JSON.stringify(fieldStates(template.content));
            if (!same || !fieldsSame || errors.length) {
                bad++;
                let a = got.innerHTML, b = want.firstElementChild?.outerHTML ?? "", i = 0;
                while (i < a.length && a[i] === b[i]) i++;
                expect(false, `seed ${seed}, step ${step}: ${!same ? `DOM\n    got  ${a.slice(Math.max(0, i - 60), i + 80)}\n    want ${b.slice(Math.max(0, i - 60), i + 80)}`
                    : !fieldsSame ? `fields ${JSON.stringify(fieldStates(root))} != ${JSON.stringify(fieldStates(template.content))}` : errors.join("; ")}`);
            }
        }
        dom.destroy(true);
        host.remove();
    }
    expect(draws > 100, `only ${draws} draws were compared`);
});

export async function run(seconds = 8) {
    const results = [];
    for (const test of [drawNow, hiddenFrames, shiftedRows, mouseEvents, wheelFrame, wheelGone, endOfList, fields, foreign, keysCost, scrollInRow, sameSizes, minZero, fieldWidths, programScroll, stickBottom, wrapLines]) results.push(await test());
    results.push(await randomDom(seconds));
    return results;
}
