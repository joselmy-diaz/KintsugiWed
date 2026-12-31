// Una vista de Trama en la VM web (como tk_view.c + tk_events.c +
// tk_watch.c): ejecuta la función de la vista, construye el documento, lo
// pinta como HTML y lleva los eventos a las funciones del programa. Se
// vuelve a construir cuando cambia el estado del programa
// (vm.stateVersion), tras cada evento y cada espera que termina.
//
// No sabe nada del DOM: dom.js pone el HTML en la página y le pasa los
// eventos; en Node (pruebas) se usa directamente.

import { KDict, hiddenField, isCallable } from "../../vm/src/values.js";
import { BIND_MARK, buildDocument, documentHandler, documentMenu, documentPoints } from "./document.js";
import { emptyProps, valueText } from "./node.js";
import { renderHtml, RenderMemory } from "./render.js";
import { getAttribute } from "./markup.js";
import { fieldValue, inputSpec, inputValid, isControl, isNumeric, numberToStore } from "./input_type.js";
import { parseFloatText } from "./format.js";

const POINTER = ["onClick", "onhover", "onmousedown", "onmouseup", "onmousemove", "onwheel", "onend", "onClose",
    "ondragstart", "ondragend", "ondragenter", "ondragleave", "ondrop"];
const KEYS = ["onkeydown", "onkeyup", "onkey"];

// ---------------------------------------------------------------- watch

const watchers = new WeakMap();   // vm -> [{name, fn, last}]

export function addWatch(vm, name, fn) {
    if (!watchers.has(vm)) watchers.set(vm, { list: [], version: -1 });
    watchers.get(vm).list.push({ name, fn, last: vm.globalGet(name) });
    return true;
}

const sameValue = (a, b) => (a === null || b === null ? a === null && b === null : a === b);

/** tk_watch_check: avisa a quien mira una global que cambió (hasta 8 rondas). */
export function checkWatches(vm) {
    const state = watchers.get(vm);
    if (!state || state.version === vm.stateVersion) return;
    for (let round = 0; round < 8; round++) {
        const version = vm.stateVersion;
        for (const w of state.list) {
            const current = vm.globalGet(w.name);
            if (sameValue(current, w.last)) continue;
            const previous = w.last;
            w.last = current;
            vm.call(w.fn, [current, previous]);
        }
        if (vm.stateVersion === version) break;
    }
    state.version = vm.stateVersion;
}

/** ¿Los mismos puntos en los lienzos? (copias: el programa puede cambiar su lista). */
function samePoints(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return a.every((list, i) => list.length === b[i].length && list.every((v, j) => v === b[i][j]));
}

// ---------------------------------------------------------------- vista

export class View {
    /**
     * options: theme (Theme), width (ancho para sm:, md:...), url(src),
     * menu (el de la ventana), onChange(view) (hay HTML nuevo),
     * schedule(f) (cuándo volver a pintar; por defecto setTimeout).
     */
    constructor(vm, view, options) {
        this.vm = vm;
        this.view = view;
        this.theme = options.theme;
        this.width = options.width || 1280;
        this.url = options.url || ((src) => src);
        this.windowMenu = options.menu ?? null;
        this.routes = options.routes ?? null;
        this.onroute = options.onroute ?? null;
        this.seenRoute = null;
        this.onChange = options.onChange || (() => {});
        this.schedule = options.schedule || ((f) => setTimeout(f, 0));
        this.basePath = options.basePath || "";
        this.doc = null;
        this.html = "";
        this.nodes = [];
        this.chunks = null;   // los trozos de html (render.js), para dom.js
        this.memory = new RenderMemory();
        this.closed = false;
        this.pending = false;
        this.tasks = 0;
        this.onClose = null;
        this.scrolls = options.scrolls ?? [];   // lo pedido con trama.scroll: {id, to}
        this.onScroll = null;
        this.followRoute();
        this.build();
    }

    /** Ejecuta la vista y construye su documento. Lanza Error si no vale. */
    build() {
        const node = isCallable(this.view) ? this.vm.call(this.view, [emptyProps()]) : this.view;
        this.doc = buildDocument(node, this.basePath, this.vm);
        this.points = this.doc.canvases.map((list) => list.slice());
        this.renderedVersion = this.vm.stateVersion;
        this.renderedRoute = this.routes?.version;
        this.paint();
    }

    /** Da la ruta a onroute si es otra (y si él lleva a otra, otra vez). */
    followRoute() {
        if (!this.onroute) return;
        for (let round = 0; this.seenRoute !== this.routes.version; round++) {
            this.seenRoute = this.routes.version;
            if (round === 8) {
                this.vm.log("ERROR", "trama: onroute changes the route every time it is called");
                return;
            }
            this.call(this.onroute, this.routes.value());
        }
    }

    /** El HTML del documento actual (con el ancho de ahora). */
    paint() {
        const { html, nodes, chunks } = renderHtml(this.doc, {
            theme: this.theme, width: this.width, url: this.url, value: (name) => this.bindValue(name), memory: this.memory,
        });
        const changed = html !== this.html;
        this.html = html;
        this.nodes = nodes;
        this.chunks = chunks;
        return changed;
    }

    /**
     * Lo que nombra un bind con puntos ("form.user.name", o un objeto del
     * documento: bind={task.name}): {object, field}, con object null si no
     * está. null si es una variable suelta.
     */
    bindOwner(name) {
        const parts = name.split(".");
        if (parts.length < 2) return null;
        if (name.startsWith(BIND_MARK)) {
            return { object: this.doc.binds[Number(parts[0].slice(1))] ?? null, field: name.slice(parts[0].length + 1) };
        }
        let object = this.vm.globalGet(parts[0]);
        for (const part of parts.slice(1, -1)) object = object instanceof KDict && !hiddenField(object, part) ? object.get(part) : null;
        return { object: object instanceof KDict ? object : null, field: parts[parts.length - 1] };
    }

    /** Texto de una variable para bind (tk_values.c); null si no existe. */
    bindValue(name) {
        const owner = this.bindOwner(name);
        const value = owner ? owner.object?.get(owner.field) ?? null : this.vm.globalGet(name);
        // Un campo que el objeto aún no tiene es un texto vacío; lo demás, un error.
        if (value === null) return owner?.object ? "" : null;
        const text = valueText(value);
        return text !== null ? text : `[${value instanceof KDict ? value.kind : Array.isArray(value) ? "array" : typeof value}]`;
    }

    /**
     * Lo que hace la ventana en cada frame: observadores, exit() y, si el
     * estado cambió, la vista otra vez. true si hay HTML nuevo.
     */
    update() {
        if (this.closed) return false;
        this.followRoute();
        checkWatches(this.vm);
        if (this.vm.exitCode !== null) { this.close(); return false; }
        if (!isCallable(this.view) ||
            (this.vm.stateVersion === this.renderedVersion && this.routes?.version === this.renderedRoute)) return false;
        const before = this.html, points = this.points;
        try {
            this.build();
        } catch (e) {
            // No es fatal: se queda el documento anterior hasta el próximo cambio.
            this.renderedVersion = this.vm.stateVersion;
            this.renderedRoute = this.routes?.version;
            this.vm.log("ERROR", `trama: could not update the view: ${e.message}`);
            return false;
        }
        // Un lienzo cuyos puntos cambian tiene el mismo HTML, pero hay que pintarlo.
        return this.html !== before || !samePoints(points, this.points);
    }

    /**
     * Pide volver a pintar pronto (tras un evento o una espera). dom.js no
     * espera al fotograma: al acabar cada evento del navegador llama a flushNow.
     */
    refresh() {
        if (this.pending || this.closed) return;
        this.pending = true;
        this.schedule(() => this.flushNow());
    }

    /** Lo que pidió refresh, ya (si no se hizo antes). */
    flushNow() {
        if (this.pending) this.redraw();
    }

    /** Rehace la vista si cambió el estado y avisa si hay HTML nuevo (también en cada frame). */
    redraw() {
        this.pending = false;
        if (this.update()) this.onChange(this);
        this.scrollNow();
    }

    /** Lo que pidió trama.scroll, con lo nuevo ya dibujado. Un id que no está se dice, también sin DOM. */
    scrollNow() {
        const { scrolls } = this;
        if (this.closed || !scrolls?.length) return;
        const has = (node, id) => (node.name === "scroll" && getAttribute(node, "id") === id) ||
            (node.children ?? []).some((child) => child.type === "element" && has(child, id));
        for (const { id, to } of scrolls.splice(0)) {
            if (has(this.doc.root, id)) this.onScroll?.(id, to);
            else this.vm.log("ERROR", `trama.scroll: there is no <scroll> with id "${id}"`);
        }
    }

    /** Otro tema, sin volver a ejecutar la vista. */
    setTheme(theme) {
        if (this.closed) return;
        this.theme = theme;
        if (this.paint()) this.onChange(this);
    }

    resize(width) {
        if (this.closed || !width || width === this.width) return;
        this.width = width;
        try {
            if (this.paint()) this.onChange(this);
        } catch (e) {
            this.vm.log("ERROR", `trama: ${e.message}`);
        }
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.onClose?.();
    }

    // ------------------------------------------------------------ eventos

    /** Llama a un manejador como tarea (puede hacer await) y vuelve a pintar. */
    call(fn, event) {
        this.tasks++;
        const done = () => { this.tasks--; this.refresh(); };
        this.vm.callTask(fn, [event]).then(done, (e) => { this.vm.log("ERROR", `trama: ${e?.message || e}`); done(); });
        this.refresh();
    }

    /** La función de un atributo on...: guardada en el documento o por nombre. */
    handler(node, eventName) {
        const value = getAttribute(node, eventName);
        if (value === null) return null;
        let fn = documentHandler(this.doc, value);
        if (fn === null) {
            fn = this.vm.globalGet(value);
            if (!isCallable(fn)) fn = this.vm.root.get(value);
        }
        const replay = !isCallable(fn) && /^replay +([^ ;]+)/.exec(value);
        if (replay) return replay[1];
        if (!isCallable(fn)) throw new Error(`<${node.name}> ${eventName}: there is no function called '${value}'`);
        return fn;
    }

    /** trama.replay y onClick="replay id": lo hace dom.js, que tiene las animaciones. */
    replay(id) { this.onReplay?.(id); }

    eventValue(name, node, extra = null) {
        const event = new KDict("tree");
        event.put("event", name);
        for (const [key, value] of Object.entries(extra || {})) event.put(key, value);
        const id = node ? getAttribute(node, "id") : null;
        if (id !== null) event.put("id", id);
        return event;
    }

    /** Llama al manejador de un nodo (o reinicia las animaciones de "replay id"). */
    fire(fn, name, node, extra) {
        if (typeof fn === "string") this.replay(fn);
        else this.call(fn, this.eventValue(name, node, extra));
    }

    /** onChange y onSubmit: lo que tiene el campo, con su tipo, y si vale. */
    fireField(name, node) {
        if (getAttribute(node, name) === null) return;
        const spec = inputSpec(node), text = this.bindValue(getAttribute(node, "bind")) ?? "";
        this.fire(this.handler(node, name), name, node, { value: fieldValue(spec, text), valid: inputValid(spec, text) });
    }

    /**
     * Un evento sobre los nodos del último HTML (índices de data-n, de fuera
     * hacia dentro): "onClick", "onhover",
     * "onmousedown", "onmouseup", "onmousemove", "onwheel", "input" (con el texto),
     * "submit", "onkeydown", "onkeyup", "onkey", "onresize" (con el tamaño) y
     * "resize" (la ventana). En los demás, `value` son los campos del evento.
     * Devuelve, en "input", el texto que quedó guardado (antes de onChange). Lanza Error si no vale.
     */
    dispatch(name, indices = [], value = null) {
        if (this.closed) return;
        const list = (Array.isArray(indices) ? indices : [indices]).map((i) => this.nodes[Number(i)]);
        if (name === "input") {
            const node = list[0];
            const binding = node ? getAttribute(node, "bind") : null;
            if (!binding || typeof value !== "string" || (node.name !== "input" && node.name !== "textarea")) {
                throw new Error("invalid input event");
            }
            const spec = inputSpec(node), before = this.bindValue(binding);
            const text = isNumeric(spec.type) ? numberToStore(spec, value) : value;
            if (text !== null) this.setBound(binding, text, spec.type);
            // Lo que se guardó antes de onChange: si el programa lo cambia luego, el campo lo enseña.
            const stored = this.bindValue(binding);
            // Un control que no cambia no avisa; un campo de texto, tampoco.
            if (stored !== before) this.fireField("onChange", node);
            this.refresh();
            return stored;
        }
        if (name === "submit") {
            const node = list[0];
            if (!node || node.name !== "input" || isControl(inputSpec(node).type)) throw new Error("invalid submit event");
            this.fireField("onSubmit", node);
            return;
        }
        if (name === "onresize") {
            if (list[0] && getAttribute(list[0], name) !== null) this.fire(this.handler(list[0], name), name, list[0], value);
            return;
        }
        if (POINTER.includes(name)) {
            if (!list.length || list.some((n) => !n || getAttribute(n, name) === null)) throw new Error(`the element has no ${name}`);
            const fns = list.map((n) => this.handler(n, name));
            list.forEach((n, i) => this.fire(fns[i], name, n, value));
            return;
        }
        if (KEYS.includes(name) || name === "resize") {
            const eventName = name === "resize" ? "onresize" : name;
            // Las teclas pueden ir solo a unos nodos (los de una ventana modal).
            for (const node of list.length ? list.filter(Boolean) : this.nodes) {
                if (name === "resize" && node.name !== "ui") continue;
                if (getAttribute(node, eventName) === null) continue;
                this.fire(this.handler(node, eventName), eventName, node, value);
            }
            return;
        }
        throw new Error(`unknown event: ${name}`);
    }

    /**
     * values_set_as de tk_values.c: un número sigue siendo número si el texto
     * lo es. Un campo numérico lo escribe también donde no había nada, y vacío
     * no quita el que hay; un checkbox escribe true o false.
     */
    setBound(name, text, type = "text") {
        const owner = this.bindOwner(name);
        if (owner ? !owner.object : !this.vm.globalHas(name)) throw new Error(`variable not declared in bind: '${name.replace(BIND_MARK, "")}'`);
        if (owner && hiddenField(owner.object, owner.field)) throw new Error(`cannot change '${owner.field}' of a function`);
        const current = owner ? owner.object.get(owner.field) : this.vm.globalGet(name);
        const numeric = isNumeric(type);
        if (numeric && text === "" && typeof current !== "string") return;
        let value = text;
        if (type === "checkbox") value = text === "true";
        else if ((typeof current === "number" || (numeric && current === null)) && text !== "" && parseFloatText(text) !== null) value = Number(text);
        if (owner) {
            owner.object.put(owner.field, value);
            this.vm.stateVersion++;
        } else {
            this.vm.globalSet(name, value);
        }
    }

    // ------------------------------------------------------------ menú

    /**
     * Las opciones del menú del clic derecho (tk_view.c): el del nodo más
     * interior con menu={...} o, si no, el de la ventana. [] si no hay.
     * Cada opción: {label, disabled} o {separator: true}.
     */
    openMenu(index) {
        this.menu = null;
        const node = index !== null && index !== undefined ? this.nodes[Number(index)] : null;
        const source = node ? documentMenu(this.doc, getAttribute(node, "menu")) : this.windowMenu;
        let list = source;
        if (isCallable(source)) {
            const event = new KDict("tree");
            event.put("event", "menu");
            const id = node ? getAttribute(node, "id") : null;
            if (id !== null) event.put("id", id);
            list = this.vm.call(source, [event]);
        }
        if (list === null || list === undefined) return [];
        if (!Array.isArray(list)) {
            this.vm.log("ERROR", "trama: menu: the function must return a list of options");
            return [];
        }
        const items = [];
        for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (entry === "-" || (entry instanceof KDict && entry.get("separator") === true)) {
                items.push({ separator: true });
                continue;
            }
            const label = entry instanceof KDict ? entry.get("label") : null;
            const onselect = entry instanceof KDict ? entry.get("onselect") : null;
            if (typeof label !== "string" || (onselect !== null && !isCallable(onselect))) {
                this.vm.log("ERROR", `trama: menu: option ${i + 1}: ${typeof label !== "string" ? "label must be text" : "onselect must be a function"}`);
                return [];
            }
            const enabled = entry.get("enabled");
            items.push({ label, disabled: enabled !== null && enabled !== true });
        }
        this.menu = { list, id: node ? getAttribute(node, "id") : null };
        return items;
    }

    chooseMenu(index) {
        const menu = this.menu;
        this.menu = null;
        if (!menu || index < 0 || index >= menu.list.length) return;
        const entry = menu.list[index];
        const onselect = entry instanceof KDict ? entry.get("onselect") : null;
        if (!isCallable(onselect)) return;
        const event = new KDict("tree");
        event.put("event", "onselect");
        if (menu.id !== null) event.put("id", menu.id);
        event.put("label", entry.get("label"));
        this.call(onselect, event);
    }

    /** Los puntos de un <canvas>: [x, y, radio, color 0xRRGGBB, alfa] seguidos; con `name` "lines", sus líneas:
        [x1, y1, x2, y2, grosor, color, alfa]. */
    canvasPoints(index, name = "points") {
        const node = this.nodes[Number(index)];
        return node ? documentPoints(this.doc, getAttribute(node, name)) || [] : [];
    }
}
