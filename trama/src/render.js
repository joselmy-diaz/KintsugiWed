// Documento de Trama → HTML, con cajas flex: `fill` crece, `auto` se ajusta y un número es
// fijo; los colores salen del tema y el texto se aclara u oscurece si no se
// leería sobre su fondo. Cada elemento con eventos lleva data-n (su índice
// en `nodes`) y data-ev (qué eventos escucha).

import {
    attributeAtWidth, attributeState, getAttribute, transitionKind, transitionValid, easeValid, easeCss, easeDuration, isSpring,
    KEYFRAMES, PRESENCES, SPRING_MS, STATES, readSrcset,
} from "./markup.js";
import { Recent } from "./recent.js";
import { inputFraction, inputSpec, inputValid, isControl, isNumeric } from "./input_type.js";
import { ansiPieces } from "./ansi.js";
import { over, contrast as contrastOf, adjust as adjustOf, shadowPreset } from "./theme.js";
import { escapeHtml, formatF, formatG, parseFloatText, parseUnsigned } from "./format.js";

// Atributo de transformación, su variable de CSS y su unidad.
const TRANSFORMS = [["translate-x", "--tx", "px"], ["translate-y", "--ty", "px"], ["rotate", "--rt", "deg"], ["scale", "--sc", ""]];

export const POINTER_EVENTS = ["onClick", "onhover", "onmousedown", "onmouseup", "onmousemove", "onwheel", "onend", "onkeydown", "onkeyup", "onkey", "onresize", "onChange", "onSubmit", "onClose",
    "ondragstart", "ondragend", "ondragenter", "ondragleave", "ondrop"];

const TRANSPARENT = [0, 0, 0, 0];
// La letra de cada estado en las clases y variables, y su selector. El foco es
// el del teclado (en un campo, siempre); data-drop y data-dragging los pone dom.js.
const STATE_LETTER = { hover: "h", focus: "f", active: "a", drop: "p", dragging: "g", disabled: "n" };
const STATE_SELECTOR = { hover: ":hover", focus: ":focus-visible", active: ":active", drop: "[data-drop]", dragging: "[data-dragging]", disabled: ":disabled" };
const CURSORS = { default: "default", pointer: "pointer", text: "text", move: "move", wait: "wait", "not-allowed": "not-allowed" };
const FIELD_HEIGHT = 40, CHECKBOX_SIZE = 20, COLOR_SWATCH = 18, COLOR_SWATCH_GAP = 8;

/**
 * HTML del documento. options: theme, width (ancho de la ventana para sm:,
 * md:...), value(name) (texto de una variable para bind; null si no
 * existe), url(src) (URL de una imagen o video; null si no se sirve), flow
 * (las filas de una rejilla con md:grid-cols-N, con el mismo HTML a cualquier ancho: static.js).
 * Devuelve {html, nodes, chunks}; lanza Error si el documento no se puede pintar.
 * chunks: dónde empieza y acaba en el HTML cada elemento, {start, end, children}
 * (children null: no se mira dentro), para cambiar en la página solo lo distinto.
 * memory (un RenderMemory): lo que salió en los dibujos anteriores.
 */
export function renderHtml(doc, options) {
    const r = new Render(doc, options);
    r.element(doc.root, false, false);
    return { html: r.out, nodes: r.nodes, chunks: r.chunks[0] ?? null };
}

/** La etiqueta de apertura de cada elemento ya dibujado, con ese tema y ese ancho. */
export class RenderMemory {
    constructor() { this.theme = null; this.width = 0; this.tags = null; }
    for(theme, width) {
        if (theme !== this.theme || width !== this.width) {
            Object.assign(this, { theme, width, tags: new Recent(4096), texts: new Recent(2048) });
        }
        return this;
    }
}

const g = (x) => formatG(Math.fround(x));
const rgba = (c) =>
    `rgba(${Math.trunc(c[0])},${Math.trunc(c[1])},${Math.trunc(c[2])},${formatG(Math.fround(c[3] / 255), 3)})`;
const cssColor = (property, c) => `${property}:${rgba(c)};`;
// <text ansi>: la letra tenue, y el cursor de subrayado, barra y bloque hueco (ansi.js).
const dimmed = ([r, g, b, a]) => [r, g, b, a * 0.6];
const CURSOR_SHAPES = { 2: "0 -2px", 3: "2px 0", 4: "0 0 0 1px" };

class Render {
    constructor(doc, options) {
        this.doc = doc;
        this.theme = options.theme;
        this.width = options.width || 1280;
        this.value = options.value || (() => null);
        this.url = options.url || ((src) => src);
        this.out = "";
        this.nodes = [];
        this.chunks = [];     // los del elemento que se dibuja; null: no se apuntan
        this.memory = options.memory?.for(this.theme, this.width) ?? null;
        this.backdrop = this.theme.colors.canvas;
        this.flow = Boolean(options.flow);
        this.form = false;   // dentro de un action=
        this.linkedTo = new Set();   // los id a los que lleva un href="#id"
        const find = (node) => {
            const href = node.known ? node.known.href : node.children && node.attrs ? getAttribute(node, "href") : null;
            if (href?.startsWith("#")) this.linkedTo.add(href.slice(1));
            for (const child of node.children ?? []) find(child);
        };
        find(doc.root);
        this.z = 0;   // la capa de quien contiene lo que se dibuja
        // Si el ancho y el alto de quien lo contiene no dependen de lo que tiene dentro
        // (un número, o fill dentro de otro así): solo entonces algo puede no contar en él.
        this.sized = { width: true, height: true };
        this.enter();
    }

    // De qué depende la etiqueta de un elemento además de sus atributos.
    enter() { this.scope = `${this.backdrop}|${this.z}|${this.form}|${this.sized.width}|${this.sized.height}`; }

    /** Escribe la etiqueta de apertura (make da {out, ...}) o la de otro dibujo, y devuelve lo que dio make. */
    open(node, parentHorizontal, make, url = null) {
        const { memory } = this;
        if (!memory || !node.known) {
            const made = make();
            this.out += made.out;
            return made;
        }
        const linked = this.linkedTo.size > 0 && this.linkedTo.has(getAttribute(node, "id"));
        const key = `${node.known.id}|${parentHorizontal}|${linked}|${this.scope}`, index = this.nodes.length;
        let made = memory.tags.get(key);
        if (made === undefined || (url !== null && made.url !== url)) {
            made = memory.tags.set(key, make());
            // Su número en `nodes` es de cada dibujo: se escribe al usarla.
            const at = this.nodes.length > index ? made.out.indexOf(` data-n="${index}"`) + 9 : -1;
            made.parts = at < 0 ? null : [made.out.slice(0, at), made.out.slice(at + String(index).length)];
            this.out += made.out;
            return made;
        }
        if (made.parts) {
            this.nodes.push(node);
            this.out += made.parts[0] + index + made.parts[1];
        } else this.out += made.out;
        return made;
    }

    attr(node, name) { return attributeAtWidth(node, name, this.width); }

    color(node, name, fallback) {
        const c = this.theme.parseColor(this.attr(node, name));
        return c || fallback;
    }

    number(node, name, fallback) {
        const value = this.attr(node, name);
        if (value === null) return fallback;
        const n = parseFloatText(value);
        return n !== null && Number.isFinite(n) && n >= 0 ? n : fallback;
    }

    flag(node, name, fallback) {
        const value = this.attr(node, name);
        return value !== null ? value === "true" : fallback;
    }

    size(node, name, fallback) {
        const value = this.attr(node, name);
        if (value === null || value === "fill") return { kind: "grow", px: 0 };
        if (value === "auto") return { kind: "fit", px: 0 };
        const n = parseFloatText(value);
        if (n === null || !Number.isFinite(n) || n < 0 || n > 65535) return { kind: "fixed", px: fallback };
        return { kind: "fixed", px: n };
    }

    cssSize(size, widthAxis, parentHorizontal) {
        const dimension = widthAxis ? "width" : "height";
        if (widthAxis === parentHorizontal) {
            if (size.kind === "grow") return "flex:1 1 0px;";
            if (size.kind === "fit") return "flex:0 0 auto;";
            return `flex:0 0 auto;${dimension}:${g(size.px)}px;`;
        }
        if (size.kind === "grow") return "align-self:stretch;";
        if (size.kind === "fit") return "";
        return `${dimension}:${g(size.px)}px;`;
    }

    // Un `fill` que no cuenta en lo que mide quien lo contiene, como en la ventana (allí un
    // <scroll> y un campo tienen mínimo 0): si no, un <scroll> largo estira su fila y no
    // desplaza nada, y dos campos se salen de la suya. En el eje de la fila el sitio lo da
    // flex; en el otro, un mínimo del 100%, sin pasar de los topes que ponga el elemento.
    // "" si no crece, va fuera del flujo o quien lo contiene se ajusta a lo de dentro.
    fillFree(node, name, parentHorizontal) {
        if (!this.sized[name] || this.size(node, name, 0).kind !== "grow" || this.position(node) !== null) return "";
        if ((name === "width") === parentHorizontal) return `${name}:0;`;
        const low = this.number(node, `min-${name}`, 0), high = this.number(node, `max-${name}`, 0);
        const full = high > 0 ? `min(100%,${g(high)}px)` : "100%";
        return `${name}:0;min-${name}:${low > 0 ? `max(${g(low)}px,${full})` : full};`;
    }

    // min-w-0 y min-h-0 en algo que crece: puede quedar más pequeño que lo de dentro.
    shrinkable(node, parentHorizontal) {
        let css = "";
        for (const name of ["width", "height"]) {
            const minimum = this.attr(node, `min-${name}`), size = this.attr(node, name);
            // Sin decirlo, un <text> mide lo que su texto, y un botón y un campo no crecen a lo alto.
            const grows = size === null ? !["text", "button", "input", "textarea"].includes(node.name) ||
                (node.name !== "text" && name === "width") : size === "fill";
            if (minimum === null || this.number(node, `min-${name}`, 1) !== 0 || !grows) continue;
            const free = this.fillFree(node, name, parentHorizontal);
            css += (name === "width") === parentHorizontal || !free ? `${free}min-${name}:0;` : free;
        }
        return css;
    }

    // Tope de tamaño, capa, cursor, recorte y lo que mueve dom.js: lo que vale
    // para casi todas las etiquetas. `own` ya puso su tamaño (cssSize).
    layer(node) {
        let css = "";
        for (const name of ["min-width", "max-width", "min-height", "max-height"]) {
            const n = this.number(node, name, 0);
            if (n > 0) css += `${name}:${g(n)}px;`;
        }
        const cursor = this.attr(node, "cursor");
        if (cursor !== null && Object.prototype.hasOwnProperty.call(CURSORS, cursor)) css += `cursor:${CURSORS[cursor]};`;
        if (this.flag(node, "clip", false)) css += "overflow:hidden;";
        return css + this.presence(node);
    }

    // position, top/right/bottom/left, anchor y z (apply_position en ui.c).
    // null si va en el flujo, como siempre.
    position(node) {
        const position = this.attr(node, "position");
        if (position !== "absolute" && position !== "fixed") return null;
        const side = (name) => {
            const n = parseFloatText(this.attr(node, name));
            return n !== null && Number.isFinite(n) ? n : null;
        };
        const top = side("top"), right = side("right"), bottom = side("bottom"), left = side("left");
        const anchor = this.attr(node, "anchor");
        // -1: al principio, 0: al centro, 1: al final (de cada eje).
        let h = left !== null ? -1 : right !== null ? 1 : -1, v = top !== null ? -1 : bottom !== null ? 1 : -1;
        if (anchor !== null) {
            h = anchor.includes("left") ? -1 : anchor.includes("right") ? 1 : ["center", "top", "bottom"].includes(anchor) ? 0 : h;
            v = anchor.includes("top") ? -1 : anchor.includes("bottom") ? 1 : ["center", "left", "right"].includes(anchor) ? 0 : v;
        }
        const axis = (size, where, start, end, startName, endName) => {
            const text = this.attr(node, size);
            if (text === null && start !== null && end !== null) return `${startName}:${g(start)}px;${endName}:${g(end)}px;`;
            const n = parseFloatText(text);
            let css = `${size}:${n !== null ? `${g(n)}px` : text === "fill" ? "100%" : "max-content"};`;
            if (where < 0) return `${css}${startName}:${g(start ?? 0)}px;`;
            if (where > 0) return `${css}${endName}:${g(end ?? 0)}px;`;
            const offset = (start ?? 0) - (end ?? 0);
            return `${css}${startName}:${g(offset)}px;${endName}:${g(-offset)}px;margin-${startName}:auto;margin-${endName}:auto;`;
        };
        const z = this.attr(node, "z") !== null ? Math.trunc(this.number(node, "z", 0)) : this.z + 1;
        return `position:${position};z-index:${Math.max(z, this.z + 1)};` + axis("width", h, left, right, "left", "right") +
            axis("height", v, top, bottom, "top", "bottom");
    }

    // El sitio y el tamaño: fuera del flujo o en él (`flow` da su CSS).
    place(node, flow) {
        return (this.position(node) ?? flow()) + this.layer(node);
    }

    // enter= : una animación al aparecer (expand la hace dom.js, que sabe el alto).
    presence(node) {
        const enter = this.attr(node, "enter");
        if (enter === null || enter === "none" || !PRESENCES.includes(enter) || enter.startsWith("expand")) return "";
        const { duration, ease, delay } = this.presenceTiming(node, false);
        // Con animate= van las dos: transform() escribe la suya detrás.
        return `--en:trama-enter-${enter} ${g(duration)}ms ${ease} ${g(delay)}ms 1 backwards;`;
    }

    // Cómo entra o sale (trama_presence_transition): con su transition o, si no
    // la tiene, un muelle al entrar y 200 ms al salir.
    presenceTiming(node, exit) {
        const transition = this.attr(node, "transition");
        const own = transition !== null && transitionValid(transition) && transitionKind(transition) !== "none";
        const named = this.attr(node, "ease");
        const ease = own ? (named !== null && easeValid(named) ? named : "in-out") : exit ? "in" : "spring";
        const ms = own ? this.number(node, "duration", isSpring(ease) ? SPRING_MS : 150) : exit ? 200 : SPRING_MS;
        return { duration: easeDuration(ease, ms), ease: easeCss(ease), delay: own && !exit ? this.number(node, "delay", 0) : 0 };
    }

    // Lo que lleva dom.js: moverse con el layout, salir, arrastrar, cambiar el
    // tamaño, soltar y modal. Cada uno, un atributo data-.
    behaviour(node) {
        let out = "";
        const on = (name) => { const v = this.attr(node, name); return v !== null && v !== "false" && v !== "none" ? v : null; };
        const layout = on("layout"), enter = on("enter"), exit = on("exit");
        if (layout !== null || (enter !== null && enter.startsWith("expand"))) {
            const named = this.attr(node, "ease"), ease = named !== null && easeValid(named) ? named : "spring";
            const ms = easeDuration(ease, this.number(node, "duration", isSpring(ease) ? SPRING_MS : 300));
            if (layout !== null) out += ` data-layout="${layout === "true" ? "all" : escapeHtml(layout)}"`;
            if (enter !== null && enter.startsWith("expand")) out += ` data-expand="${enter === "expand" ? "height" : "width"}"`;
            out += ` data-ms="${g(ms)}" data-ease="${easeCss(ease)}"`;
        }
        if (exit !== null) {
            const { duration, ease } = this.presenceTiming(node, true);
            out += ` data-exit="${escapeHtml(exit)} ${g(duration)} ${ease}"`;
        }
        for (const name of ["drag", "resize"]) {
            const mode = on(name);
            if (mode !== null) out += ` data-${name}="${mode === "true" ? "xy" : escapeHtml(mode)}"`;
        }
        if (this.flag(node, "drag-handle", false)) out += " data-handle";
        if (this.flag(node, "draggable", false)) {
            const id = getAttribute(node, "id") ?? "";
            out += ` data-draggable="${escapeHtml(getAttribute(node, "drag-data") ?? id)}" data-type="${escapeHtml(getAttribute(node, "drag-type") ?? "")}"`;
        }
        if (this.flag(node, "drop-zone", false) || ["ondrop", "ondragenter", "ondragleave"].some((e) => getAttribute(node, e) !== null)) {
            out += ` data-zone="${escapeHtml(getAttribute(node, "drop-accept") ?? "")}"`;
        }
        if (this.flag(node, "modal", false)) out += " data-modal";
        if (this.flag(node, "selectable", false)) out += " data-selectable";
        return out;
    }

    alignment(node, horizontal) {
        const position = (value, horizontalAxis) => {
            if (value === "center") return "center";
            if (value === (horizontalAxis ? "right" : "bottom")) return "flex-end";
            return "flex-start";
        };
        const x = position(this.attr(node, "align"), true);
        const y = position(this.attr(node, "valign"), false);
        const main = this.attr(node, "justify") === "between" ? "space-between" : horizontal ? x : y;
        return `flex-direction:${horizontal ? "row" : "column"};justify-content:${main};align-items:${horizontal ? y : x};`;
    }

    // Relleno: padding y, si los hay, padding-top/right/bottom/left (css_padding).
    padding(node, padding, vertical) {
        let top = this.number(node, "padding-top", padding), right = this.number(node, "padding-right", padding);
        let bottom = this.number(node, "padding-bottom", padding), left = this.number(node, "padding-left", padding);
        if (!vertical) top = bottom = 0;
        if (top === right && top === bottom && top === left) return top > 0 ? `padding:${g(top)}px;` : "";
        return `padding:${g(top)}px ${g(right)}px ${g(bottom)}px ${g(left)}px;`;
    }

    box(node, padding, gap, radius, background) {
        let css = this.padding(node, padding, true);
        if (gap > 0) css += `gap:${g(gap)}px;`;
        if (radius > 0) css += `border-radius:${g(radius)}px;`;
        if (background[3] > 0) css += cssColor("background", background);
        return css;
    }

    // ------------------------------------------------------------ movimiento
    // hover:/focus:/active: son clases con el valor en una
    // variable; el borde y la sombra, un box-shadow de variables (clase k);
    // la transformación, translate/rotate/scale de variables (clase x) y
    // animate=, una animation con las @keyframes trama-NOMBRE.

    stateProperties(fill) {
        return [[fill, "b"], [fill === "color" ? null : "color", "c"], ["border", "d"], ["border-width", "w"],
            ["opacity", "o"], ["shadow", "s"], ["translate-x", "x"], ["translate-y", "y"], ["rotate", "r"], ["scale", "z"]];
    }

    transformed(node) {
        return TRANSFORMS.some(([name]) => this.attr(node, name) !== null || this.anyState(node, name));
    }

    // Las variables de la transformación y la animación.
    transform(node) {
        let css = "";
        for (const [name, variable, unit] of TRANSFORMS) {
            const n = parseFloatText(this.attr(node, name));
            if (n !== null && Number.isFinite(n)) css += `${variable}:${g(n)}${unit};`;
        }
        const animate = this.attr(node, "animate");
        const enters = this.presence(node) ? "var(--en)" : "";
        if (enters && (animate === null || animate === "none")) return `${css}animation:${enters};`;
        if (animate === null || animate === "none" || !Object.prototype.hasOwnProperty.call(KEYFRAMES, animate)) return css;
        const [defaultDuration, infinite, ease] = KEYFRAMES[animate];
        let duration = this.number(node, "duration", 0);
        if (!(duration > 0)) duration = defaultDuration;
        return css + `animation:${enters ? `${enters},` : ""}trama-${animate} ${g(duration)}ms ${ease} ${g(this.number(node, "delay", 0))}ms ` +
            `${infinite ? "infinite" : "1"} both;`;
    }

    stateChanges(node, state, attribute, letter) {
        if (!attribute) return false;
        if (letter === "s") {
            return getAttribute(node, `${state}:shadow`) !== null || getAttribute(node, `${state}:shadow-color`) !== null;
        }
        return getAttribute(node, `${state}:${attribute}`) !== null;
    }

    anyState(node, name) {
        return STATES.some((state) => getAttribute(node, `${state}:${name}`) !== null);
    }

    decorated(node, field) {
        return field || this.attr(node, "border") !== null || this.attr(node, "border-width") !== null ||
            this.attr(node, "shadow") !== null || ["border", "border-width", "shadow", "shadow-color"].some((n) => this.anyState(node, n));
    }

    disabled(node) { return this.flag(node, "disabled", false); }

    // Los estados que puede tener: desactivado, solo disabled:.
    states(node) {
        if (!node.attrs.some((a) => attributeState(a.name) !== null)) return [];
        return this.disabled(node) ? ["disabled"] : STATES.filter((s) => s !== "disabled");
    }

    // La etiqueta de HTML: un enlace (href), un formulario (action) o lo que diga as.
    tag(node, plain) {
        if (this.linked(node)) return "a";
        if (getAttribute(node, "action") !== null) return "form";
        return getAttribute(node, "as") ?? plain;
    }

    linked(node) { return getAttribute(node, "href") !== null && !this.disabled(node); }

    tagAttributes(node) {
        // #algo es el id de otro elemento, que aquí se llama t-algo.
        if (this.linked(node)) return ` href="${escapeHtml(getAttribute(node, "href").replace(/^#(?=.)/, "#t-"))}"`;
        const action = getAttribute(node, "action");
        return action !== null ? ` method="post" action="${escapeHtml(action)}"` : "";
    }

    // En un formulario, el campo se envía con su id.
    fieldName(node) {
        const id = this.form ? getAttribute(node, "id") : null;
        return id !== null ? ` name="${escapeHtml(id)}"` : "";
    }

    // ¿Se pulsa y puede tener el foco? (is_pressable en ui.c)
    pressable(node) {
        return node.name === "button" || (node.name !== "input" && node.name !== "textarea" && getAttribute(node, "onClick") !== null);
    }

    // El anillo del foco, por fuera: el de focus:ring o, en lo que se pulsa y no
    // tiene un focus:border, uno de 2 px.
    ringed(node) {
        const own = getAttribute(node, "focus:border") !== null || getAttribute(node, "focus:border-width") !== null;
        return getAttribute(node, "focus:ring") !== null || getAttribute(node, "focus:ring-width") !== null || ((this.pressable(node) || this.linked(node)) && !own);
    }

    ring(node) {
        if (!this.ringed(node)) return "";
        const width = parseFloatText(getAttribute(node, "focus:ring-width")) ?? 2;
        const color = this.theme.parseColor(getAttribute(node, "focus:ring")) ||
            this.theme.readable(this.theme.colors.input_border_focused, this.backdrop);
        return `--rw:${g(width)}px;` + cssColor("--rc", color);
    }

    motionClasses(node, fill, field = false) {
        let out = this.decorated(node, field) ? " k" : "";
        if (this.transformed(node)) out += " x";
        if (this.ringed(node)) out += " r";
        for (const state of this.states(node)) {
            for (const [attribute, letter] of this.stateProperties(fill)) {
                if (this.stateChanges(node, state, attribute, letter)) out += ` ${STATE_LETTER[state]}${letter}`;
            }
        }
        return out;
    }

    shadow(variable, preset, colorText) {
        const s = preset !== null ? shadowPreset(preset) : null;
        if (!s || s.alpha <= 0) return `${variable}:0 0 #0000;`;
        const color = (colorText !== null && this.theme.parseColor(colorText)) ||
            [0, 0, 0, Math.fround(255 * Math.fround(s.alpha))];
        return `${variable}:0 ${g(s.offsetY)}px ${g(s.blur)}px ${g(s.spread)}px ${rgba(color)};`;
    }

    // Borde y sombra de base (apply_border en ui.c).
    decor(node, field) {
        if (!this.decorated(node, field)) return "";
        const c = this.theme.colors;
        const border = this.attr(node, "border");
        const hasWidth = this.attr(node, "border-width") !== null;
        let color = field ? (this.wrong ? c.danger : c.input_border) : c.border;
        let width = border !== null || field ? 1 : 0;
        if (border !== null) color = this.color(node, "border", color);
        if (hasWidth) width = this.number(node, "border-width", width);
        if (border === null && !field && !hasWidth && this.anyState(node, "border")) {
            color = TRANSPARENT;
            width = 1;
        }
        let css = `--bw:${g(width)}px;` + cssColor("--bc", color);
        if (field) css += cssColor("--bcf", c.input_border_focused) + `--bwf:${g(hasWidth ? width : 2)}px;`;
        return css + this.shadow("--sh", this.attr(node, "shadow"), this.attr(node, "shadow-color"));
    }

    motion(node, fill, textBackdrop) {
        let css = "";
        // Desactivado, a media tinta (salvo que disabled:opacity diga otra).
        const faded = this.disabled(node) && getAttribute(node, "disabled:opacity") === null ? 0.5 : 1;
        if (this.attr(node, "opacity") !== null || faded < 1) css += `opacity:${g(this.number(node, "opacity", 1) * faded)};`;
        css += this.transform(node) + this.ring(node);
        const transition = this.attr(node, "transition");
        if (transition !== null && transitionValid(transition) && transitionKind(transition) !== "none") {
            const kind = transitionKind(transition);
            const ease = this.attr(node, "ease");
            css += `transition-property:${kind === "all" ? "background-color,color,box-shadow,opacity,translate,rotate,scale"
                : kind === "colors" ? "background-color,color,box-shadow" : kind === "transform" ? "translate,rotate,scale" : "opacity"};` +
                `transition-duration:${g(ease !== null && isSpring(ease) ? easeDuration(ease, this.number(node, "duration", SPRING_MS)) : this.number(node, "duration", 150))}ms;` +
                `transition-timing-function:${easeCss(ease !== null && easeValid(ease) ? ease : "in-out")};` +
                `transition-delay:${g(this.number(node, "delay", 0))}ms;`;
        }
        for (const state of this.states(node)) {
            for (const [attribute, letter] of this.stateProperties(fill)) {
                if (!this.stateChanges(node, state, attribute, letter)) continue;
                const variable = `--${STATE_LETTER[state]}${letter}`;
                if (letter === "s") {
                    const preset = getAttribute(node, `${state}:shadow`), color = getAttribute(node, `${state}:shadow-color`);
                    css += this.shadow(variable, preset ?? this.attr(node, "shadow"), color ?? this.attr(node, "shadow-color"));
                    continue;
                }
                const value = getAttribute(node, `${state}:${attribute}`);
                if ("xyrz".includes(letter)) {
                    const n = parseFloatText(value);
                    if (n !== null && Number.isFinite(n)) css += `${variable}:${g(n)}${letter === "r" ? "deg" : letter === "z" ? "" : "px"};`;
                    continue;
                }
                if (letter === "o" || letter === "w") {
                    const n = parseFloatText(value);
                    if (n !== null) css += `${variable}:${g(n)}${letter === "w" ? "px" : ""};`;
                    continue;
                }
                let c = this.theme.parseColor(value);
                if (!c) continue;
                if (letter === "c") c = this.theme.readable(c, textBackdrop);
                css += cssColor(variable, c);
            }
        }
        return css;
    }

    // ------------------------------------------------------------ nodos

    nodeAttributes(node, always) {
        const events = this.disabled(node) ? [] : POINTER_EVENTS.filter((e) => getAttribute(node, e) !== null);
        const menu = getAttribute(node, "menu") !== null;
        const name = getAttribute(node, "id"), behaviour = this.behaviour(node);
        // data-key: el mismo elemento aunque cambie de sitio (y para trama.replay).
        const key = name !== null ? ` data-key="${escapeHtml(name)}"` : "";
        if (!events.length && !menu && !always && !behaviour) return key + (this.linkedTo.has(name) ? ` id="t-${escapeHtml(name)}"` : "");
        const index = this.nodes.length;
        this.nodes.push(node);
        let out = `${key} data-n="${index}"${behaviour}`;
        if (this.pressable(node) && node.name !== "button" && !this.linked(node)) out += ' tabindex="0" role="button"';
        if (events.length) out += ` data-ev="${events.join(" ")}"`;
        if (menu) out += " data-menu";
        if (name !== null) out += ` id="t-${escapeHtml(name)}"`;
        return out;
    }

    element(node, parentHorizontal) {
        if (node.type !== "element" || node.name === "context") return;
        const chunk = { start: this.out.length, end: 0, children: null }, outer = this.chunks;
        outer?.push(chunk);
        this.chunks = null;
        if (outer && ["ui", "column", "row", "scroll"].includes(node.name)) chunk.children = this.chunks = [];
        this.draw(node, parentHorizontal);
        this.chunks = outer;
        chunk.end = this.out.length;
    }

    draw(node, parentHorizontal) {
        switch (node.name) {
            case "text": return this.text(node, parentHorizontal);
            case "button": return this.button(node, parentHorizontal);
            case "input": case "textarea": return this.input(node, parentHorizontal);
            case "image": case "video": return this.media(node, parentHorizontal);
            case "rect": case "separator": case "spacer": case "canvas": return this.leafBox(node, parentHorizontal);
            default: return this.container(node, parentHorizontal);
        }
    }

    textContent(node, ansi = null) {
        const binding = getAttribute(node, "bind");
        if (binding !== null) {
            const value = this.value(binding);
            if (value === null) throw new Error(`variable not declared in bind: '${binding}'`);
            return ansi ? ansi(value) : escapeHtml(value);
        }
        return node.children.filter((c) => c.type === "text").map((c) => (ansi ? ansi(c.text) : escapeHtml(c.text))).join("");
    }

    // <text ansi>: cada trozo con el color y el estilo que le tocan.
    ansiHtml(text, color, backdrop) {
        const texts = this.memory?.texts, key = `${color}|${backdrop}|${text}`;
        return texts?.get(key) ?? (texts ? texts.set(key, this.ansiPieces(text, color, backdrop)) : this.ansiPieces(text, color, backdrop));
    }

    ansiPieces(text, color, backdrop) {
        return ansiPieces(this.theme, text).map((piece) => {
            const front = piece.color ?? color;
            let css = "", ink = null;
            // El cursor de bloque, como el inverso; sobre algo ya inverso se ve al revés.
            if (piece.inverse !== (piece.cursor === 1)) {
                ink = piece.background ?? backdrop;
                css += cssColor("background", front);
            } else {
                if (piece.color) ink = this.theme.readable(front, piece.background ?? backdrop);
                if (piece.background) css += cssColor("background", piece.background);
            }
            if (piece.dim) ink = dimmed(ink ?? front);
            if (ink) css = cssColor("color", ink) + css;
            if (piece.bold) css += "font-weight:700;";
            if (piece.italic) css += "font-style:italic;";
            const lines = [piece.underline && "underline", piece.strike && "line-through"].filter(Boolean);
            if (lines.length) css += `text-decoration:${lines.join(" ")};`;
            // Los otros cursores, por dentro: que no muevan el texto.
            if (piece.cursor > 1) css += `box-shadow:inset ${CURSOR_SHAPES[piece.cursor]} ${rgba(piece.inverse ? piece.background ?? backdrop : front)};`;
            return css ? `<span style="${css}">${escapeHtml(piece.text)}</span>` : escapeHtml(piece.text);
        }).join("");
    }

    font(node) {
        return (this.attr(node, "font") === "mono" ? "font-family:var(--mono);" : "") + (this.flag(node, "bold", false) ? "font-weight:700;" : "");
    }

    text(node, parentHorizontal) {
        const { tag, color, backdrop, colored } = this.open(node, parentHorizontal, () => this.textTag(node, parentHorizontal));
        this.out += `${this.textContent(node, colored ? (text) => this.ansiHtml(text, color, backdrop) : null)}</${tag}>`;
    }

    textTag(node, parentHorizontal) {
        const t = this.theme;
        const tag = this.tag(node, "span");
        let out = `<${tag} class="t${this.motionClasses(node, "background")}"`;
        out += this.nodeAttributes(node, false) + this.tagAttributes(node);
        out += ` style="font-size:${g(this.number(node, "size", t.sizes.text_size))}px;`;
        // Como en la ventana, <text> es una caja: fondo, relleno, esquinas, borde y sombra.
        const background = this.color(node, "background", TRANSPARENT);
        const backdrop = over(background, this.backdrop);
        out += this.place(node, () => ["width", "height"].map((name) =>
            (this.attr(node, name) !== null ? this.cssSize(this.size(node, name, 0), name === "width", parentHorizontal) : "")).join(""));
        out += this.shrinkable(node, parentHorizontal) + this.font(node);
        const align = this.attr(node, "align"), valign = this.attr(node, "valign");
        if (align === "center" || align === "right") out += `text-align:${align};`;
        if (valign === "center" || valign === "bottom") {
            out += `display:flex;flex-direction:column;justify-content:${valign === "center" ? "center" : "flex-end"};`;
        }
        out += this.box(node, this.number(node, "padding", 0), 0, this.number(node, "radius", 0), background);
        out += this.decor(node, false);
        out += this.motion(node, "background", backdrop);
        const color = t.readable(this.color(node, "color", t.colors.text), backdrop);
        out += cssColor("color", color);
        if (this.flag(node, "underline", false)) out += "text-decoration:underline;";
        if (this.flag(node, "selectable", false)) out += "user-select:text;cursor:text;";
        return { out: `${out}">`, tag, color, backdrop, colored: this.flag(node, "ansi", false) };
    }

    button(node, parentHorizontal) {
        const { tag } = this.open(node, parentHorizontal, () => this.buttonTag(node, parentHorizontal));
        this.out += `${node.children.filter((ch) => ch.type === "text").map((ch) => escapeHtml(ch.text)).join("")}</${tag}>`;
    }

    buttonTag(node, parentHorizontal) {
        const t = this.theme, c = t.colors;
        const background = this.color(node, "background", c.button);
        const custom = this.attr(node, "background") !== null;
        let text = c.button_text;
        if (this.attr(node, "color") !== null) text = this.color(node, "color", c.button_text);
        else if (contrastOf(c.text, background) > contrastOf(text, background)) text = c.text;
        text = t.readable(text, over(background, this.backdrop));
        const hover = custom ? adjustOf(background, 0.12) : c.button_hover;
        const pressed = custom ? adjustOf(background, -0.16) : c.button_pressed;
        const tag = this.linked(node) ? "a" : "button", type = getAttribute(node, "type") ?? "button";
        let out = `<${tag}${tag === "a" ? "" : ` type="${type}"`} class="b${this.motionClasses(node, "background")}"`;
        out += this.nodeAttributes(node, false) + (tag === "a" ? this.tagAttributes(node) : "");
        if (this.disabled(node)) out += " disabled";
        out += ' style="';
        out += this.motion(node, "background", over(background, this.backdrop));
        out += this.place(node, () => this.cssSize(this.size(node, "width", 0), true, parentHorizontal) +
            this.cssSize(this.attr(node, "height") !== null ? this.size(node, "height", 0) : { kind: "fit", px: 0 }, false, parentHorizontal));
        out += this.shrinkable(node, parentHorizontal);
        out += this.font(node) + (this.attr(node, "align") === "center" ? "text-align:center;" : "");
        out += this.alignment(node, false);
        out += this.box(node, this.number(node, "padding", 10), this.number(node, "gap", 0), this.number(node, "radius", 8), TRANSPARENT);
        out += this.decor(node, false);
        out += cssColor("--bg", background) + cssColor("--bg-hover", hover) + cssColor("--bg-active", pressed);
        out += cssColor("color", text);
        out += `font-size:${g(this.number(node, "size", t.sizes.button_text_size))}px;">`;
        return { out, tag };
    }

    input(node, parentHorizontal) {
        const t = this.theme, c = t.colors;
        const binding = getAttribute(node, "bind");
        const value = binding !== null ? this.value(binding) : null;
        const multiline = node.name === "textarea";
        if (value === null) throw new Error(`<${node.name}> needs a bind to a declared variable (line ${node.line})`);
        const spec = inputSpec(node);
        if (!multiline && isControl(spec.type)) return this.control(node, spec, value, parentHorizontal);
        this.wrong = !multiline && !inputValid(spec, value);   // el borde, de color danger
        let out = multiline ? '<textarea class="i' : '<input class="i';
        out += this.motionClasses(node, "background", true) + (spec.type === "color" && !multiline ? " sw" : "");
        out += multiline ? '" spellcheck="false"' : `" ${inputHtmlType(spec)}`;
        out += this.nodeAttributes(node, true) + this.fieldName(node);
        if (this.disabled(node)) out += " disabled";
        if (!multiline) out += ` value="${escapeHtml(value)}"`;
        const placeholder = getAttribute(node, "placeholder");
        if (placeholder !== null) out += ` placeholder="${escapeHtml(placeholder)}"`;
        out += ' style="';
        const width = () => this.cssSize(this.size(node, "width", 0), true, parentHorizontal);
        if (!multiline) {
            out += this.place(node, () => width() +
                this.cssSize({ kind: "fixed", px: this.number(node, "height", FIELD_HEIGHT) }, false, parentHorizontal));
            out += this.padding(node, this.number(node, "padding", 8), false);
            if (spec.type === "color") {   // la muestra, a la izquierda del texto
                const pad = this.number(node, "padding-left", this.number(node, "padding", 8));
                const sample = value && !this.wrong ? value : "transparent";
                out += `padding-left:${g(pad + COLOR_SWATCH + COLOR_SWATCH_GAP)}px;--swatch:${sample};--at:${g(pad)}px;`;
            }
        } else {
            const height = this.attr(node, "height");
            out += this.place(node, () => width() + (height !== null && height !== "auto"
                ? this.cssSize(this.size(node, "height", 0), false, parentHorizontal) : "min-height:5em;field-sizing:content;"));
            out += this.padding(node, this.number(node, "padding", 8), true) + "resize:vertical;tab-size:4;" +
                (textareaWraps(node) ? "white-space:pre-wrap;overflow-wrap:break-word;" : "white-space:pre;");
        }
        out += this.fillFree(node, "width", parentHorizontal);
        out += this.font(node);
        out += `border-radius:${g(this.number(node, "radius", 8))}px;font-size:${g(this.number(node, "size", t.sizes.input_text_size))}px;`;
        const background = this.color(node, "background", c.input_background);
        const field = over(background, this.backdrop);
        out += cssColor(spec.type === "color" ? "background-color" : "background", background);
        out += cssColor("color", t.readable(this.color(node, "color", c.input_text), field));
        out += this.decor(node, true);
        this.wrong = false;
        out += cssColor("--placeholder", t.readable(this.color(node, "placeholder-color", c.input_placeholder), field));
        out += this.motion(node, "background", field);
        out += '">';
        if (multiline) out += `${escapeHtml(value)}</textarea>`;
        this.out += out;
    }

    // checkbox y range: los del navegador, con los colores del tema.
    control(node, spec, value, parentHorizontal) {
        const c = this.theme.colors, check = spec.type === "checkbox";
        const color = this.color(node, "color", c.primary), checked = check && value === "true";
        let out = `<input class="${check ? "kb" : "kr"}${this.motionClasses(node, "background", check)}" type="${spec.type}"`;
        const name = this.fieldName(node);
        out += this.nodeAttributes(node, true) + name;
        if (this.disabled(node)) out += " disabled";
        if (check) out += (name ? ' value="true"' : "") + (checked ? " checked" : "");
        else out += ` min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${escapeHtml(value)}"`;
        out += ' style="';
        const background = checked ? color : this.color(node, "background", check ? c.input_background : TRANSPARENT);
        out += this.place(node, () => {
            const width = check || !["fill", "auto", null].includes(this.attr(node, "width"))
                ? { kind: "fixed", px: this.number(node, "width", CHECKBOX_SIZE) } : this.size(node, "width", 0);
            return this.cssSize(width, true, parentHorizontal) +
                this.cssSize({ kind: "fixed", px: this.number(node, "height", CHECKBOX_SIZE) }, false, parentHorizontal);
        });
        if (!check) out += this.fillFree(node, "width", parentHorizontal);
        out += `border-radius:${g(this.number(node, "radius", check ? 5 : 8))}px;`;
        if (background[3] > 0) out += cssColor("background-color", background);
        out += cssColor("--on", color) + cssColor("--off", c.input_border);
        if (!check) out += `--p:${g(100 * inputFraction(spec, value))}%;`;
        if (check) out += cssColor("--mark", this.theme.readable(c.button_text, color));
        out += this.decor(node, check);
        if (checked && this.attr(node, "border") === null) out += cssColor("--bc", color);
        out += this.motion(node, "background", over(background, this.backdrop));
        this.out += out + '">';
    }

    media(node, parentHorizontal) {
        const video = node.name === "video";
        const source = getAttribute(node, "src");
        const url = source !== null ? this.url(source) : null;
        if (url === null) { this.out += '<div class="missing"></div>'; return; }
        this.open(node, parentHorizontal, () => this.mediaTag(node, url, parentHorizontal), url);
        if (video) this.out += "</video>";
    }

    mediaTag(node, url, parentHorizontal) {
        const video = node.name === "video";
        let out = video ? '<video class="m' : '<img class="m';
        out += this.motionClasses(node, "background");
        out += video ? '" playsinline' : `" alt="${escapeHtml(getAttribute(node, "alt") ?? "")}"`;
        // Una foto se pide al acercarse a ella; un dibujo (los iconos) pesa poco y se quiere ya.
        if (!video && !/\.svg(?:[?#]|$)/i.test(url)) out += ' loading="lazy" decoding="async"';
        out += this.nodeAttributes(node, false);
        // Antes que src, para que el navegador no pida también la grande. sizes="auto": lo que mide en la página.
        const copies = video ? null : readSrcset(getAttribute(node, "srcset") ?? "")?.map(([at, width]) => [this.url(at), width]);
        if (copies?.every(([at]) => at !== null)) out += ` sizes="auto, 100vw" srcset="${escapeHtml(copies.map((c) => c.join(" ")).join(", "))}"`;
        out += ` src="${escapeHtml(url)}"`;
        if (video) {
            if (this.flag(node, "autoplay", true)) out += " autoplay data-autoplay"; else out += ' preload="metadata"';
            if (this.flag(node, "loop", false)) out += " loop";
            if (this.flag(node, "muted", false)) out += " muted";
            if (this.flag(node, "controls", true)) out += " controls";
        }
        const fit = this.attr(node, "fit");
        out += ` style="object-fit:${fit === "cover" || fit === "fill" ? fit : "contain"};`;
        out += this.decor(node, false);
        out += this.motion(node, "background", this.backdrop);
        const width = this.number(node, "width", 0), height = this.number(node, "height", 0);
        out += this.place(node, () => (width > 0 ? this.cssSize({ kind: "fixed", px: width }, true, parentHorizontal) : "") +
            (height > 0 ? this.cssSize({ kind: "fixed", px: height }, false, parentHorizontal) : "") +
            (width <= 0 && height <= 0 ? "flex:0 0 auto;" : ""));
        if ((width > 0) !== (height > 0)) out += `${width > 0 ? "height" : "width"}:auto;`;
        return { out: `${out}">`, url };
    }

    leafBox(node, parentHorizontal) {
        const t = this.theme, c = t.colors;
        const fill = node.name === "rect" || node.name === "separator" ? "color" : "background";
        const classes = this.motionClasses(node, fill);
        let out = classes ? `<div class="${classes.slice(1)}"` : "<div";
        out += this.nodeAttributes(node, false);
        out += ' style="';
        out += this.decor(node, false);
        out += this.motion(node, fill, this.backdrop);
        if (node.name === "rect") {
            out += this.place(node, () => this.cssSize({ kind: "fixed", px: this.number(node, "width", 120) }, true, parentHorizontal) +
                this.cssSize({ kind: "fixed", px: this.number(node, "height", 48) }, false, parentHorizontal));
            const radius = this.number(node, "radius", 0);
            if (radius > 0) out += `border-radius:${g(radius)}px;`;
            out += cssColor("background", this.color(node, "color", c.rect));
        } else if (node.name === "separator") {
            const vertical = this.attr(node, "orientation") === "vertical";
            const thickness = this.number(node, "thickness", 1);
            const width = this.attr(node, "width") !== null ? this.size(node, "width", 0)
                : vertical ? { kind: "fixed", px: thickness } : { kind: "grow", px: 0 };
            const height = this.attr(node, "height") !== null ? this.size(node, "height", 0)
                : vertical ? { kind: "grow", px: 0 } : { kind: "fixed", px: thickness };
            out += this.place(node, () => this.cssSize(width, true, parentHorizontal) + this.cssSize(height, false, parentHorizontal));
            out += cssColor("background", this.color(node, "color", c.separator));
        } else if (node.name === "canvas") {
            out += this.place(node, () => this.cssSize(this.size(node, "width", 0), true, parentHorizontal) +
                this.cssSize(this.size(node, "height", 0), false, parentHorizontal));
            if (this.attr(node, "background") !== null) out += cssColor("background", this.color(node, "background", c.canvas));
            const radius = this.number(node, "radius", 0);
            if (radius > 0) out += `border-radius:${g(radius)}px;`;
            // Los puntos se dibujan en un <canvas> del navegador (dom.js).
            out += `" data-canvas="${this.nodes.length}`;
            this.nodes.push(node);
        } else {
            const width = this.attr(node, "width") !== null ? this.size(node, "width", 0) : { kind: "fixed", px: 0 };
            const height = this.attr(node, "height") !== null ? this.size(node, "height", 0) : { kind: "fixed", px: 0 };
            out += this.cssSize(width, true, parentHorizontal) + this.cssSize(height, false, parentHorizontal);
        }
        this.out += out + '"></div>';
    }

    container(node, parentHorizontal) {
        const outer = this.backdrop, outerZ = this.z, outerForm = this.form, outerScope = this.scope, outerSized = this.sized;
        const { tag, horizontal, grid, flow, gap, backdrop, z, sized } = this.open(node, parentHorizontal, () => this.containerTag(node, parentHorizontal));
        this.backdrop = backdrop;
        this.z = z;
        this.sized = sized;
        if (tag === "form") this.form = true;
        this.enter();
        if (grid) this.cells(node, gap, flow);
        else for (const child of node.children) this.element(child, horizontal);
        this.backdrop = outer;
        this.z = outerZ;
        this.form = outerForm;
        this.sized = outerSized;
        this.scope = outerScope;
        this.out += `</${tag}>`;
    }

    containerTag(node, parentHorizontal) {
        const c = this.theme.colors;
        const grid = node.name === "grid", scroll = node.name === "scroll";
        const direction = this.attr(node, "direction");
        const horizontal = !grid && (direction !== null ? direction === "row" : node.name === "row");
        // Con flow, las filas son saltos (.br) que cada ancho enseña o no.
        const flow = grid && this.flow && node.attrs.some((a) => /:columns$/.test(a.name));
        const tag = this.tag(node, "div");
        let out = `<${tag} class="${scroll ? "c s" : "c"}`;
        out += this.motionClasses(node, "background") + '"';
        out += this.nodeAttributes(node, scroll) + this.tagAttributes(node);
        if (scroll && getAttribute(node, "stick") === "bottom") out += ' data-stick="bottom"';
        // El navegador no coloca ni pinta lo de dentro mientras no esté cerca de la pantalla.
        if (this.flag(node, "lazy", false)) out += " data-lazy";
        out += ' style="';
        out += this.place(node, () => this.cssSize(this.size(node, "width", 0), true, parentHorizontal) +
            this.cssSize(this.size(node, "height", 0), false, parentHorizontal));
        out += this.shrinkable(node, parentHorizontal);
        // Solo a lo alto: a lo ancho sí cuenta lo de dentro, como en la ventana.
        if (scroll && parentHorizontal) out += this.fillFree(node, "height", parentHorizontal);
        out += flow ? "flex-direction:row;flex-wrap:wrap;align-content:flex-start;justify-content:flex-start;align-items:flex-start;"
            : grid ? "flex-direction:column;justify-content:flex-start;align-items:flex-start;" : this.alignment(node, horizontal);
        const gap = this.number(node, "gap", 0);
        const background = this.color(node, "background", node.name === "outlet" ? c.surface : TRANSPARENT);
        out += this.box(node, this.number(node, "padding", 0), gap, this.number(node, "radius", 0), background) + (flow ? "row-gap:0px;" : "");
        out += this.decor(node, false);
        out += this.motion(node, "background", over(background, this.backdrop));
        let { z } = this;
        const position = this.attr(node, "position");
        if (position === "absolute" || position === "fixed") {
            z = Math.max(z + 1, this.attr(node, "z") !== null ? Math.trunc(this.number(node, "z", 0)) : 0);
        }
        const sized = { width: this.sizedAxis(node, "width"), height: !grid && this.sizedAxis(node, "height") };
        return { out: `${out}">`, tag, horizontal, grid, flow, gap, z, sized, backdrop: over(background, this.backdrop) };
    }

    // ¿Su ancho (o su alto) no depende de lo que tiene dentro?
    sizedAxis(node, name) {
        if (this.position(node) === null) {
            const { kind } = this.size(node, name, 0);
            return kind === "fixed" || (kind === "grow" && this.sized[name]);
        }
        const size = this.attr(node, name), sides = name === "width" ? ["left", "right"] : ["top", "bottom"];
        return size !== null ? size !== "auto" : sides.every((side) => this.attr(node, side) !== null);
    }

    // Los hijos de una rejilla, por filas.
    cells(node, gap, flow) {
        let columns = parseUnsigned(this.attr(node, "columns") ?? "1") ?? 1;
        if (columns < 1 || columns > 64) columns = 1;
        let index = 0, open = false;
        for (const child of node.children) {
            if (child.type !== "element") continue;
            if (flow) {
                if (index > 0) this.out += `<div class="br" style="display:${index % columns === 0 ? "block" : "none"};height:${g(gap)}px;"></div>`;
                this.element(child, true);
                index++;
                continue;
            }
            if (!open) {
                this.out += '<div class="c" style="align-self:stretch;flex:0 0 auto;flex-direction:row;align-items:flex-start;' +
                    (gap > 0 ? `gap:${g(gap)}px;` : "") + '">';
                open = true;
            }
            this.element(child, true);
            if (++index % columns === 0) { this.out += "</div>"; open = false; }
        }
        if (open) this.out += "</div>";
    }
}

/** ¿Parte las líneas largas? Lo dice wrap; sin él, sí, salvo con colors (un editor de código). */
function textareaWraps(node) {
    const wrap = getAttribute(node, "wrap");
    return wrap !== null ? wrap === "true" : getAttribute(node, "colors") === null;
}

/** Los atributos del <input> del navegador para cada tipo. */
function inputHtmlType(spec) {
    if (spec.type === "password" || spec.type === "date" || spec.type === "time") {
        const limits = (spec.minText ? ` min="${escapeHtml(spec.minText)}"` : "") + (spec.maxText ? ` max="${escapeHtml(spec.maxText)}"` : "");
        return `type="${spec.type}"${limits}`;
    }
    // Los demás, de texto: lo que se puede escribir lo decide input_type.js.
    const mode = isNumeric(spec.type) ? (spec.type === "integer" ? "numeric" : "decimal")
        : ["email", "url", "tel"].includes(spec.type) ? spec.type : null;
    return `type="text"${mode ? ` inputmode="${mode}"` : ""}`;
}

// Qué cambia cada letra de las clases de estado (hb: hover:background).
const STATE_CSS = { b: "background", c: "color", d: "--bc", w: "--bw", s: "--sh", o: "opacity", x: "--tx", y: "--ty", r: "--rt", z: "--sc" };
const STATE_RULES = STATES.map((state) => Object.entries(STATE_CSS).map(([letter, property]) => {
    const name = STATE_LETTER[state] + letter;
    return `.trama-root .${name}${STATE_SELECTOR[state]}{${property}:var(--${name})!important}`;
}).join(""));

/** Los colores de la raíz de una vista (y los de lo que dibuja el navegador: barras, calendario). */
export function rootCss(theme) {
    const [red, green, blue] = theme.colors.canvas;
    return `background:${rgba(theme.colors.canvas)};color:${rgba(theme.colors.text)};` +
        `color-scheme:${red * 0.299 + green * 0.587 + blue * 0.114 < 128 ? "dark" : "light"};` +
        `scrollbar-color:${rgba(theme.colors.scroll_thumb)} transparent;`;
}

/** Dónde empieza (enter-*) o acaba (exit-*) cada una, además de transparente (trama_presence_sample). */
export const PRESENCE_TRANSFORMS = {
    zoom: "scale(.92)", pop: "scale(.5)", "slide-up": "translateY(24px)", "slide-down": "translateY(-24px)",
    "slide-left": "translateX(24px)", "slide-right": "translateX(-24px)",
};

/** El CSS base de la página. */
export const BASE_CSS = [
    "*,*::before,*::after{box-sizing:border-box}",
    ".trama-root{display:flex;flex-direction:column;overflow:hidden;font-family:\"Adwaita Sans\",Inter,\"DejaVu Sans\",system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif;--mono:\"Adwaita Mono\",\"DejaVu Sans Mono\",ui-monospace,monospace;position:relative;contain:layout;-webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none}",
    // Las etiquetas con significado (as, href, action) se ven como las demás.
    ".trama-root :where(h1,h2,h3,h4,h5,h6,p,strong,em,ul,ol,li,form,label,a){margin:0;padding:0;font-size:inherit;font-weight:inherit;font-style:inherit;list-style:none;color:inherit;text-decoration:none}",
    ".trama-root a{cursor:pointer;outline:0}.trama-root .br{flex:0 0 100%}",
    ".trama-root .c{display:flex;position:relative}",
    ".trama-root .s{overflow-y:auto;overflow-x:hidden;scrollbar-width:thin}",
    ".trama-root .t{display:block;flex:0 1 auto;white-space:pre-wrap;overflow-wrap:break-word;line-height:normal}",
    ".trama-root .b{display:flex;border:0;margin:0;font-family:inherit;line-height:normal;text-align:left;white-space:pre-wrap;cursor:pointer;background:var(--bg);transition:background-color .08s}",
    ".trama-root .b:hover{background:var(--bg-hover)}",
    ".trama-root .b:active{background:var(--bg-active)}",
    ".trama-root .b:disabled{background:var(--bg);cursor:not-allowed}.trama-root .i:disabled,.trama-root .kb:disabled,.trama-root .kr:disabled{cursor:not-allowed}",
    ".trama-root [tabindex]{outline:0;cursor:pointer}.trama-root .b{outline:0}",
    ".trama-root .r:focus-visible{outline:var(--rw,2px) solid var(--rc);outline-offset:2px}",
    ".trama-root .k{box-shadow:inset 0 0 0 var(--bw,0px) var(--bc,transparent),var(--sh,0 0 #0000)}",
    ".trama-root .i{border:0;outline:0;margin:0;min-width:0;font-family:inherit}",
    ".trama-root .i:focus{--bc:var(--bcf)!important;--bw:var(--bwf)!important}",
    // La muestra de <input type="color">.
    ".trama-root .i.sw{background-image:linear-gradient(var(--swatch),var(--swatch));background-repeat:no-repeat;background-size:18px 18px;background-position:var(--at) center}",
    ".trama-root .kb,.trama-root .kr{appearance:none;-webkit-appearance:none;margin:0;outline:0;cursor:pointer}",
    ".trama-root .kb:checked::before{content:\"\";display:block;width:100%;height:100%;background:var(--mark);clip-path:polygon(22% 52%,31% 43%,43% 55%,69% 28%,78% 37%,43% 73%)}",
    ".trama-root .kb:focus-visible,.trama-root .kr:focus-visible{outline:2px solid var(--bcf,var(--on));outline-offset:2px}",
    ".trama-root .kr{background-color:transparent;background-image:linear-gradient(to right,var(--on) var(--p,0%),var(--off) var(--p,0%));background-size:100% 6px;background-position:center;background-repeat:no-repeat}",
    ".trama-root .kr::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;background:var(--on)}",
    ".trama-root .kr::-moz-range-thumb{width:16px;height:16px;border:0;border-radius:50%;background:var(--on)}",
    ".trama-root .i::placeholder{color:var(--placeholder);opacity:1}",
    ".trama-root .m{display:block;max-width:none}",
    ".trama-root .x{translate:var(--tx,0px) var(--ty,0px);rotate:var(--rt,0deg);scale:var(--sc,1)}",
    ...STATE_RULES,
    ...["fade", ...Object.keys(PRESENCE_TRANSFORMS)].map((name) =>
        `@keyframes trama-enter-${name}{from{opacity:0${PRESENCE_TRANSFORMS[name] ? `;transform:${PRESENCE_TRANSFORMS[name]}` : ""}}}`),
    ".trama-root [data-drag],.trama-root [data-draggable],.trama-root [data-resize]{touch-action:none}",
    ".trama-root[data-cursor=nwse],.trama-root[data-cursor=nwse] *{cursor:nwse-resize!important}",
    ".trama-root[data-cursor=ew],.trama-root[data-cursor=ew] *{cursor:ew-resize!important}",
    ".trama-root[data-cursor=ns],.trama-root[data-cursor=ns] *{cursor:ns-resize!important}",
    // Las de TRAMA_KEYFRAMES_CSS (animation.h).
    "@keyframes trama-spin{to{transform:rotate(360deg)}}",
    "@keyframes trama-ping{75%,100%{transform:scale(2);opacity:0}}",
    "@keyframes trama-pulse{50%{opacity:.5}}",
    "@keyframes trama-bounce{0%,100%{transform:translateY(-25%);animation-timing-function:cubic-bezier(.8,0,1,1)}" +
        "50%{transform:none;animation-timing-function:cubic-bezier(0,0,.2,1)}}",
    "@keyframes trama-wiggle{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3deg)}}",
    "@keyframes trama-float{0%,100%{transform:none}50%{transform:translateY(-6px)}}",
    "@keyframes trama-fade-in{from{opacity:0}}",
    "@keyframes trama-slide-up{from{opacity:0;transform:translateY(16px)}}",
    "@keyframes trama-slide-down{from{opacity:0;transform:translateY(-16px)}}",
    "@keyframes trama-slide-left{from{opacity:0;transform:translateX(16px)}}",
    "@keyframes trama-slide-right{from{opacity:0;transform:translateX(-16px)}}",
    "@keyframes trama-zoom-in{from{opacity:0;transform:scale(.9)}}",
    "@keyframes trama-shake{0%,100%{transform:none}10%{transform:translateX(-6px)}20%{transform:translateX(6px)}" +
        "30%{transform:translateX(-6px)}40%{transform:translateX(6px)}50%{transform:translateX(-4px)}" +
        "60%{transform:translateX(4px)}70%{transform:translateX(-2px)}80%{transform:translateX(2px)}" +
        "90%{transform:translateX(-1px)}}",
    ".trama-root .missing{flex:0 0 auto}",
    ".trama-root [data-lazy]>*{content-visibility:auto;contain-intrinsic-block-size:auto 320px}",
    ".trama-root canvas.trama-canvas{position:absolute;inset:0;width:100%;height:100%}",
].join("\n");

export { cssColor, rgba, formatF };
