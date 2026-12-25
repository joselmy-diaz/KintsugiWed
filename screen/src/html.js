// Una app de la máquina como HTML: ella manda su documento (lo que escribió su
// programa) y esta página lo dibuja con el mismo código que un .pz de la web
// (trama/src/render.js y dom.js): botones y campos del navegador. Lo que se hace
// en ellos vuelve a la app. Los mensajes, en Trama/bindings/kintsugi/include/tk_remote.h.

import { mountDom } from "../../trama/src/dom.js";
import { renderHtml } from "../../trama/src/render.js";
import { Theme } from "../../trama/src/theme.js";
import { getAttribute } from "../../trama/src/markup.js";
import { inputSpec, isNumeric, numberToStore } from "../../trama/src/input_type.js";

const EMPTY = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const SVG = /^\s*(?:<\?xml|<!--|<!DOCTYPE svg|<svg)/i;

/** La vista de una app: lo que dom.js espera de una (trama/src/view.js), sin programa. */
export class RemoteView {
    constructor(send, onChange) {
        Object.assign(this, { send, onChange, width: globalThis.innerWidth || 1280, html: "", nodes: [], root: null, theme: null, values: {}, points: {}, files: {} });
        this.vm = { log: (level, text) => console[level === "ERROR" ? "error" : "warn"](text) };
        this.rev = this.seq = 0;
        this.pending = new Map();   // bind -> {text, seq}: lo escrito que la app aún no vio
        this.images = new Map();    // src -> {stamp, url}
        this.menus = [];
    }

    /** Un J. true si hay que volver a pintar los colores de alrededor. */
    receive(state) {
        if (state.theme) this.theme = Object.assign(new Theme(), { colors: { ...new Theme().colors, ...state.theme.colors }, sizes: { ...new Theme().sizes, ...state.theme.sizes } });
        if (state.doc) {
            let index = 0;
            const node = (n) => {
                if (typeof n === "string") return { type: "text", text: n, line: 0 };
                const out = { type: "element", name: n.t, attrs: [], children: [], line: 0, index: index++ };
                for (let i = 0; i < (n.a?.length ?? 0); i += 2) {
                    // Los de un sitio: en una app, como en su ventana, no llevan a ninguna parte.
                    if (n.a[i] !== "href" && n.a[i] !== "action") out.attrs.push({ name: n.a[i], value: n.a[i + 1] });
                }
                out.children = (n.c ?? []).map(node);
                return out;
            };
            this.root = node(state.doc);
            this.points = state.points;
            this.files = state.files;
        }
        this.rev = state.rev;
        this.values = state.values;
        this.menu = state.menu;
        if (state.seen) for (const [name, { seq }] of this.pending) if (seq <= state.seen) this.pending.delete(name);
        this.paint();
        return Boolean(state.theme);
    }

    paint() {
        const { html, nodes } = renderHtml({ root: this.root }, { theme: this.theme, width: this.width, url: (src) => this.url(src), value: (name) => this.bindValue(name) });
        const changed = html !== this.html;
        this.html = html;
        this.nodes = nodes;
        if (changed || this.nodes.some((n) => n.name === "canvas")) this.onChange();
    }

    bindValue(name) { return this.pending.get(name)?.text ?? this.values[name] ?? null; }

    /** Un archivo de la máquina: se le pide a la app, que solo da los de su documento. */
    url(src) {
        const stamp = this.files[src], had = this.images.get(src);
        if (stamp === undefined) return EMPTY;
        if (had?.stamp !== stamp) {
            this.images.set(src, { stamp, url: had?.url ?? EMPTY });
            this.send("I", [], src);
        }
        return this.images.get(src).url;
    }

    image(src, bytes) {
        const image = this.images.get(src);
        if (!image || !bytes.length) return;
        if (image.url !== EMPTY) URL.revokeObjectURL(image.url);
        const svg = SVG.test(new TextDecoder().decode(bytes.subarray(0, 200)));
        image.url = URL.createObjectURL(new Blob([bytes], svg ? { type: "image/svg+xml" } : {}));
        this.paint();
    }

    event(name, nodes = [], value = null) {
        this.send("E", [], JSON.stringify({ name, rev: this.rev, seq: ++this.seq, nodes: nodes.map((n) => n.index), value }));
    }

    dispatch(name, indices = [], value = null) {
        const nodes = (Array.isArray(indices) ? indices : [indices]).map((i) => this.nodes[Number(i)]).filter(Boolean);
        if (name === "input") {
            const [node] = nodes, bind = node && getAttribute(node, "bind");
            if (!bind) throw new Error("invalid input event");
            const spec = inputSpec(node), text = isNumeric(spec.type) ? numberToStore(spec, value) : value;
            if (text !== null) {
                this.event(name, nodes, text);
                this.pending.set(bind, { text, seq: this.seq });
                this.paint();
            }
            return this.bindValue(bind);
        }
        if (name === "submit" && getAttribute(nodes[0], "onSubmit") === null) return;
        if (name === "resize" && getAttribute(this.root, "onresize") === null) return;
        this.event(name, nodes, value);
    }

    resize(width) {
        if (!width || width === this.width) return;
        this.width = width;
        this.paint();
    }

    openMenu(index) {
        const node = index !== null ? this.nodes[Number(index)] : null;
        if (!node && !this.menu) return [];
        this.event("menu", node ? [node] : []);
        return new Promise((resolve) => this.menus.push(resolve));
    }
    chooseMenu(index) { this.event("choose", [], index); }
    canvasPoints(index) { return this.points[getAttribute(this.nodes[Number(index)], "points")] ?? []; }

    close() { for (const { url } of this.images.values()) if (url !== EMPTY) URL.revokeObjectURL(url); }
}

export function html({ send }) {
    let dom = null;
    const view = new RemoteView(send, () => dom?.update());
    // Atrás y adelante son de la app, como en su ventana.
    const move = (e) => {
        if (!e.altKey || e.ctrlKey || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        view.event("navigate", [], e.key === "ArrowLeft" ? -1 : 1);
    };
    addEventListener("keydown", move, true);
    return {
        message(type, data, raw, text) {
            if (type === "J") {
                const recolor = view.receive(JSON.parse(text()));
                if (!dom) dom = mountDom(document.body, view, {});
                else if (recolor) dom.recolor();
                send("A");
            } else if (type === "I") {
                const length = data.getInt32(1, true), all = new Uint8Array(raw, 5);
                view.image(new TextDecoder().decode(all.subarray(0, length)), all.slice(length));
            } else if (type === "O") view.menus.shift()?.(JSON.parse(text()));
            else if (type === "R") dom?.replay(text());
            else if (type === "m") {
                const [id, size, mono] = [1, 5, 9].map((at) => data.getInt32(at, true));
                const { width, height } = dom.measure(new TextDecoder().decode(new Uint8Array(raw, 13)), size, mono !== 0);
                send("m", [id, width * 1000, height * 1000]);
            }
        },
        close(gone) {
            removeEventListener("keydown", move, true);
            dom?.destroy(gone);
            view.close();
        },
    };
}
