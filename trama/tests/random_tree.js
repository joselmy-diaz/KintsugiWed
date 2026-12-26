// Vistas al azar, y la misma con algún cambio: para comprobar que lo que se
// aprovecha del dibujo anterior da lo mismo que dibujarlo de nuevo.
import { KDict, NativeFunction } from "../../vm/src/values.js";
import { newNode } from "../src/node.js";

export function randomSource(seed) {
    let s = seed >>> 0 || 1;
    const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2 ** 32; };
    return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

const fn = new NativeFunction(() => null, "f");
const COMMON = [["background", "surface"], ["background", "#334455"], ["p-4", true], ["opacity", 0.5], ["hover:opacity", 0.8], ["onClick", fn],
    ["onhover", fn], ["w-full", true], ["border", "primary"], ["shadow", "md"], ["md:p-2", true], ["menu", fn], ["position", "absolute"], ["z", 3], ["rounded-md", true]];
// Lo que no admite cada etiqueta.
const fits = (tag, name) => !(["image", "rect", "input"].includes(tag) && /p-|w-full|rounded|background|shadow|^menu/.test(name));
const TEXTS = ["hola", "a < b & c", "ñandú", "x", "\x1b[31mrojo\x1b[0m"];

/** Un árbol de {tag, attrs, children|text}; `ids` evita repetir un id. */
export function randomTree(r, depth = 0, ids = { next: 0 }) {
    const kind = depth === 0 ? "ui" : depth > 4 ? "text" : r.pick(["row", "column", "scroll", "grid", "text", "text", "button", "rect", "image", "input"]);
    const attrs = new Map();
    if (kind !== "ui") for (let i = r.int(4); i > 0; i--) { const [k, v] = r.pick(COMMON); if (fits(kind, k)) attrs.set(k, v); }
    if (depth > 0 && r.next() < 0.25) attrs.set("id", `n${ids.next++}`);
    const node = { tag: kind, attrs, children: [], text: null };
    if (kind === "text" || kind === "button") { node.text = r.pick(TEXTS); if (kind === "text" && r.next() < 0.3) attrs.set("ansi", true); }
    if (kind === "image") attrs.set("src", r.pick(["a.png", "b.png"]));
    if (kind === "input") { attrs.set("bind", "typed"); }
    if (["ui", "row", "column", "scroll", "grid"].includes(kind)) for (let i = r.int(5) + (depth === 0 ? 2 : 0); i > 0; i--) node.children.push(randomTree(r, depth + 1, ids));
    return node;
}

const all = (node, out = []) => { out.push(node); for (const c of node.children) all(c, out); return out; };

/** Cambia unas cosas: un texto, un atributo, quitar, añadir o mover un hijo (también a otra lista). */
export function changeTree(r, root, ids) {
    for (let n = 1 + r.int(3); n > 0; n--) {
        const nodes = all(root), node = r.pick(nodes), parents = nodes.filter((x) => x.children.length);
        const what = r.int(5);
        if (what === 0 && node.text !== null) node.text = r.pick(TEXTS);
        else if (what === 1 && node.tag !== "ui" && node.tag !== "rect") { const [k, v] = r.pick(COMMON); if (node.attrs.has(k)) node.attrs.delete(k); else if (fits(node.tag, k)) node.attrs.set(k, v); }
        else if (what === 2 && parents.length) { const p = r.pick(parents); p.children.splice(r.int(p.children.length), 1); }
        else if (what === 3) { const p = r.pick(nodes.filter((x) => ["ui", "row", "column", "scroll", "grid"].includes(x.tag))); p.children.splice(r.int(p.children.length + 1), 0, randomTree(r, 3, ids)); }
        else if (what === 4 && parents.length) {
            const from = r.pick(parents), [moved] = from.children.splice(r.int(from.children.length), 1), inside = new Set(all(moved));
            const to = r.pick(all(root).filter((x) => !inside.has(x) && ["ui", "row", "column", "scroll", "grid"].includes(x.tag)));
            to.children.splice(r.int(to.children.length + 1), 0, moved);
        }
    }
}

export const toNode = (t) => newNode(t.tag, KDict.from(t.attrs), t.text !== null ? [t.text] : t.children.map(toNode));

// ---------------------------------------------------------------- más variado

// Para comparar el DOM (dom/dom_cases.js): también campos, lienzos, vídeos,
// ventanas modales, animaciones, arrastrar y estados.
const RICH = [...COMMON, ["background", "#33445580"], ["background", "danger"], ["hover:background", "primary"], ["position", "fixed"],
    ["z", 9], ["modal", true], ["disabled", true], ["focus:border", "primary"], ["enter", "fade"], ["exit", "fade"], ["exit", "zoom"],
    ["enter", "expand"], ["layout", true], ["drag", true], ["drop-zone", true], ["href", "#n1"], ["as", "nav"], ["as", "p"],
    ["animate", "spin"], ["selectable", true], ["color", "muted"], ["class", "p-3 bg-primary"], ["font", "mono"], ["ring", "primary"],
    ["lg:background", "accent"], ["onwheel", fn], ["onmousedown", fn], ["onkey", fn], ["direction", "row"]];
const BOXES = ["row", "column", "scroll", "grid"];
const LEAVES = ["text", "text", "button", "image", "input", "input", "textarea", "separator", "spacer", "canvas", "rect", "video"];
const RICH_TEXTS = [...TEXTS, "x\ny", " z ", "\x1b[31mro\x1b[44mjo\x1b[0m"];
const KEEP = ["src", "bind", "points", "type"];   // sin ellos el elemento no vale
const isBox = (t) => t.tag === "ui" || BOXES.includes(t.tag);

function richAttribute(r, node) {
    const [k, v] = r.pick(RICH);
    if (!KEEP.includes(k)) node.attrs.set(k, v);
}

/** Como randomTree, con más etiquetas y atributos (puede no valer: repairTree). */
export function richTree(r, depth = 0, ids = { next: 0 }) {
    const tag = depth === 0 ? "ui" : depth > 4 ? "text" : r.next() < 0.5 ? r.pick(BOXES) : r.pick(LEAVES);
    const node = { tag, attrs: new Map(), children: [], text: null };
    if (depth) for (let i = r.int(3); i > 0; i--) richAttribute(r, node);
    if (depth && r.next() < 0.3) node.attrs.set("id", `n${ids.next++}`);
    if (tag === "text" || tag === "button") node.text = r.pick(RICH_TEXTS);
    if (tag === "image" || tag === "video") node.attrs.set("src", r.pick(["data:a", "data:b"]));
    if (tag === "canvas") node.attrs.set("points", [10, 10, 4, 0xff0000, 1]);
    if (tag === "input" || tag === "textarea") node.attrs.set("bind", r.pick(["a", "b", "c"]));
    if (tag === "input" && r.next() < 0.5) node.attrs.set("type", r.pick(["checkbox", "number", "range"]));
    if (isBox(node)) for (let i = r.int(4) + (depth ? 0 : 2); i > 0; i--) node.children.push(richTree(r, depth + 1, ids));
    return node;
}

/** Cambia unas cosas del árbol de richTree y, a veces, el valor de una variable (values). */
export function changeRich(r, root, ids, values) {
    for (let n = 1 + r.int(3); n > 0; n--) {
        const nodes = all(root), node = r.pick(nodes), parents = nodes.filter((x) => x.children.length), what = r.int(8);
        if (what === 0 && node.text !== null) node.text = r.pick(RICH_TEXTS);
        else if (what <= 2 && node !== root) {
            const names = [...node.attrs.keys()].filter((k) => !KEEP.includes(k));
            if (r.next() < 0.5 || !names.length) richAttribute(r, node); else node.attrs.delete(r.pick(names));
        } else if (what === 3 && parents.length) { const p = r.pick(parents); p.children.splice(r.int(p.children.length), 1); }
        else if (what === 4) { const p = r.pick(nodes.filter(isBox)); p.children.splice(r.int(p.children.length + 1), 0, richTree(r, 3, ids)); }
        else if (what === 5 && parents.length) {
            const from = r.pick(parents), [moved] = from.children.splice(r.int(from.children.length), 1), inside = new Set(all(moved));
            const to = r.pick(all(root).filter((x) => !inside.has(x) && isBox(x)));
            to.children.splice(r.int(to.children.length + 1), 0, moved);
        } else if (what === 6) values[r.pick(["a", "b", "c"])] = r.pick(["true", "false", "7", "9", ""]);
        else if (what === 7) { const c = nodes.find((x) => x.tag === "canvas"); if (c) c.attrs.set("points", [r.int(50), r.int(50), 3, r.int(0xffffff), 1]); }
    }
}

/** Quita atributos de elementos al azar hasta que valid(árbol) dé true; false si no lo consigue. */
export function repairTree(r, root, valid) {
    for (let i = 0; i < 40; i++) {
        if (valid(root)) return true;
        const node = r.pick(all(root).slice(1));
        if (!node) return false;
        for (const k of [...node.attrs.keys()]) if (!KEEP.includes(k)) node.attrs.delete(k);
    }
    return false;
}
