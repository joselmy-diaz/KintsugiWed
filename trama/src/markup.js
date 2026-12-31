// El documento de Trama en JavaScript: nodos, atributos permitidos,
// utilidades (p-4, bg-primary, md:flex-col...) y validación. Es el mismo
// trabajo que Trama/src/markup.c, markup_utilities.c y ui_style.c, para
// que trama.markup y trama.check den lo mismo que en C.
//
// Un nodo: {type: "element", name, attrs: [{name, value}], children, line}
// o {type: "text", text, line}. Los valores de los atributos son textos.

import { formatG, formatF, parseFloatText, parseUnsigned } from "./format.js";
import { Theme, shadowPreset } from "./theme.js";
import { inputError } from "./input_type.js";
import { Recent } from "./recent.js";

export const MAX_ATTRIBUTES = 32;
export const MAX_NODE_ATTRIBUTES = 40;
export const MAX_NODES = 60000;
export const MAX_NAME_LENGTH = 32;
export const MAX_VALUE_LENGTH = 1024;
/** Lo que cabe en un atributo: más, si es una imagen dentro del propio src. */
export const maxValueLength = (name, value) => (name === "src" && value.startsWith("data:image/") ? 8 << 20 : MAX_VALUE_LENGTH);
export const TRANSITION_MAX_MS = 60000;

/** Error del documento (markup_set_error): mensaje y línea. */
export class MarkupError extends Error {
    constructor(message, line = 0) {
        super(message);
        this.line = line;
    }
}

// Un tema cualquiera sirve para saber si un nombre de color existe.
const NAMES = new Theme();
const validColor = (text) => NAMES.parseColor(text) !== null;

// ---------------------------------------------------------------- atributos

export function getAttribute(node, name) {
    for (const a of node.attrs) if (a.name === name) return a.value;
    return null;
}

const BREAKPOINTS = { sm: 640, md: 768, lg: 1024, xl: 1280, "2xl": 1536 };
// Los prefijos de estado, en el orden del CSS: gana el último.
export const STATES = ["hover", "focus", "active", "drop", "dragging", "disabled"];

/** markup_parse_attribute_variant: {base, width} o null si el prefijo no existe. */
export function attributeVariant(attribute) {
    const colon = attribute.indexOf(":");
    let base = attribute, width = 0;
    if (colon >= 0) {
        const prefix = attribute.slice(0, colon);
        if (Object.prototype.hasOwnProperty.call(BREAKPOINTS, prefix)) width = BREAKPOINTS[prefix];
        else if (!STATES.includes(prefix)) return null;
        base = attribute.slice(colon + 1);
    }
    if (!base || base.length >= MAX_NAME_LENGTH) return null;
    return { base, width };
}

export function attributeState(attribute) {
    const colon = attribute.indexOf(":");
    const prefix = colon >= 0 ? attribute.slice(0, colon) : "";
    return STATES.includes(prefix) ? prefix : null;
}

const STATE_PROPERTIES = ["background", "color", "border", "border-width", "opacity", "shadow", "shadow-color",
    "translate-x", "translate-y", "scale", "rotate", "ring", "ring-width"];
export const stateProperty = (name) => STATE_PROPERTIES.includes(name);

/** El valor que vale con ese ancho de ventana (sm:, md:...). */
export function attributeAtWidth(node, name, width) {
    let value = getAttribute(node, name), selected = 0;
    // Casi ninguno lleva sm: ni md:; se mira una vez, al dibujar (sus atributos ya no cambian).
    node.wide ??= node.attrs.some((a) => a.name.includes(":") && !attributeState(a.name));
    if (!node.wide) return value;
    for (const a of node.attrs) {
        if (!a.name.includes(":") || attributeState(a.name)) continue;
        const variant = attributeVariant(a.name);
        if (!variant || variant.base !== name || variant.width > width || variant.width < selected) continue;
        selected = variant.width;
        value = a.value;
    }
    return value;
}

const BASE_ATTRIBUTES = ["id", "onClick", "onhover", "onwheel", "onmousedown", "onmouseup", "onmousemove",
    "onkeydown", "onkeyup", "onkey", "onresize", "menu"];
const MOTION_ATTRIBUTES = ["opacity", "transition", "duration", "ease", "delay",
    "translate-x", "translate-y", "scale", "rotate", "animate", "layout", "enter", "exit", "cursor"];
const LIMIT_ATTRIBUTES = ["min-width", "max-width", "min-height", "max-height"];
// Fuera del flujo, arrastrar, cambiar el tamaño, y arrastrar y soltar.
const LAYER_ATTRIBUTES = ["position", "top", "right", "bottom", "left", "z", "anchor", "drag", "drag-handle", "resize",
    "draggable", "drag-data", "drag-type", "drop-accept", "drop-zone",
    "ondragstart", "ondragend", "ondragenter", "ondragleave", "ondrop"];
// Lo que tiene toda caja (MARKUP_BOX_ATTRIBUTES en markup.c).
const PADDING = ["padding", "padding-top", "padding-right", "padding-bottom", "padding-left"];
const BOX = ["background", ...PADDING, "radius", "border", "border-width", "shadow", "shadow-color"];
const CONTAINER = [...BOX, "gap", "width", "height", "direction", "align", "valign", "justify", "clip", "lazy", "modal", "onClose", "as", "href", "action"];
const FIELD = [...BOX, "color", "size", "width", "height", "bind", "placeholder", "placeholder-color",
    "font", "bold", "disabled", "onChange"];
// Lo que es para la web (en el escritorio no hacen nada): qué es (as), adónde va y qué envía.
const AS = { text: ["h1", "h2", "h3", "h4", "h5", "h6", "p", "strong", "em", "li"],
    box: ["header", "nav", "main", "section", "article", "aside", "footer", "ul", "ol", "li", "label"] };
const WEB = ["as", "href", "action"];
/** href: una ruta, #algo o una dirección http, https, mailto o tel. Nunca javascript:. */
const hrefValid = (text) => text !== "" && !/[\x00-\x20\x7f\\]/.test(text) && (!/^[^/?#]*:/.test(text) || /^(https?|mailto|tel):/i.test(text));
/** "a-320.webp 320w, a-640.webp 640w": copias de una imagen y su ancho. [[dirección, ancho]...], o null. */
export const readSrcset = (text) => {
    const list = text.split(",").map((one) => /^ *([^ ]+) +([1-9][0-9]{0,4}w) *$/.exec(one));
    return list.every((m) => m && hrefValid(m[1])) ? list.map((m) => [m[1], m[2]]) : null;
};
const TAG_ATTRIBUTES = {
    ui: ["background", ...PADDING, "gap", "width", "height", "direction", "align", "valign", "justify", "as", "action"],
    column: CONTAINER,
    row: CONTAINER,
    grid: [...WEB, ...BOX, "gap", "width", "height", "columns", "clip", "lazy", "modal", "onClose"],
    text: ["as", "href", ...BOX, "width", "height", "align", "valign", "color", "size", "underline", "selectable", "bind",
        "ansi", "font", "bold"],
    button: ["href", "type", ...BOX, "color", "size", "width", "height", "gap", "align", "valign", "clip", "font", "bold", "disabled"],
    input: [...FIELD, "onSubmit", "type", "min", "max", "step"],
    textarea: [...FIELD, "colors", "wrap"],
    rect: ["color", "width", "height", "radius", "border", "border-width", "shadow", "shadow-color"],
    scroll: [...CONTAINER, "stick", "onend"],
    spacer: ["width", "height"],
    separator: ["color", "thickness", "orientation", "width", "height"],
    image: ["src", "srcset", "alt", "width", "height", "fit", "border", "border-width"],
    video: ["src", "width", "height", "fit", "autoplay", "loop", "muted", "controls", "border", "border-width"],
    canvas: ["points", "lines", "background", "width", "height", "radius", "border", "border-width"],
    outlet: [...BOX, "src", "gap", "width", "height", "direction"],
};
const NOT_RESPONSIVE = [...WEB, "bind", "colors", "wrap", "stick", "onend", "lazy", "disabled", "modal", "onClose", "onChange", "onSubmit", "type", "min", "max", "step", "ansi", "fit", "placeholder", "src", "srcset", "alt", "autoplay", "loop", "muted", "controls"];

export const TAGS = ["ui", "column", "row", "grid", "scroll", "text", "button", "input", "textarea",
    "context", "spacer", "separator", "rect", "image", "video", "canvas", "outlet"];

/** ¿Puede tener el foco? (markup_can_focus) */
export const canFocus = (tag) => !["context", "ui", "spacer", "separator"].includes(tag);

/** markup_attribute_allowed. */
export function attributeAllowed(tag, attribute) {
    const responsive = attribute.includes(":");
    const variant = attributeVariant(attribute);
    if (!variant) return false;
    const base = variant.base;
    const state = attributeState(attribute);
    if (state && !stateProperty(base)) return false;
    if (state === "focus" && !canFocus(tag)) return false;
    if (state === "disabled" && !attributeAllowed(tag, "disabled")) return false;
    if (base === "ring" || base === "ring-width") return state === "focus";
    if (responsive && NOT_RESPONSIVE.includes(base)) return false;
    if (!responsive && tag === "context") return true;
    if (!responsive && BASE_ATTRIBUTES.includes(base)) return true;
    if (tag !== "spacer" && tag !== "context" && MOTION_ATTRIBUTES.includes(base)) return true;
    if (!["rect", "image", "video", "context"].includes(tag) && LIMIT_ATTRIBUTES.includes(base)) return true;
    if (!["spacer", "context", "ui"].includes(tag) && LAYER_ATTRIBUTES.includes(base)) return true;
    const allowed = Object.prototype.hasOwnProperty.call(TAG_ATTRIBUTES, tag) ? TAG_ATTRIBUTES[tag] : [];
    return allowed.includes(base);
}

// ---------------------------------------------------------------- utilidades

const PADDING_SIDES = [["px-", "padding-left", "padding-right"], ["py-", "padding-top", "padding-bottom"],
    ["pt-", "padding-top", null], ["pr-", "padding-right", null], ["pb-", "padding-bottom", null],
    ["pl-", "padding-left", null]];

const TEXT_SIZES = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, "2xl": 24, "3xl": 30, "4xl": 36,
    "5xl": 48, "6xl": 60, "7xl": 72, "8xl": 96, "9xl": 128 };
const RADII = { "": 4, "-none": 0, "-sm": 2, "-md": 6, "-lg": 8, "-xl": 12, "-2xl": 16, "-3xl": 24, "-full": 9999 };

function spacing(text) {
    if (text === "px") return "1";
    const literal = text[0] === "[";
    let number = literal ? text.slice(1) : text;
    if (literal) {
        if (!number.length || number[number.length - 1] !== "]") return null;
        number = number.slice(0, -1);
        if (number.length > 2 && number.endsWith("px")) number = number.slice(0, -2);
    }
    const value = parseFloatText(number);
    if (value === null || value < 0 || /^\s/.test(number)) return null;
    return formatF(literal ? value : Math.fround(value * 4));
}

function color(text) {
    let value = text;
    if (value[0] === "[") {
        const close = value.indexOf("]");
        if (close < 0) return null;
        value = value.slice(1, close) + value.slice(close + 1);
    }
    return validColor(value) ? value : null;
}

function textSize(text) {
    if (Object.prototype.hasOwnProperty.call(TEXT_SIZES, text)) return String(TEXT_SIZES[text]);
    if (text[0] === "[" && /[0-9]/.test(text[1] || "")) return spacing(text);
    return null;
}

function sizing(text) {
    if (text === "full" || text === "screen") return "fill";
    if (text === "auto" || text === "fit") return "auto";
    return spacing(text);
}

const WIDTHS = { none: 0, xs: 320, sm: 384, md: 448, lg: 512, xl: 576, "2xl": 672, "3xl": 768, "4xl": 896,
    "5xl": 1024, "6xl": 1152, "7xl": 1280 };
const LIMITS = [["min-w-", "min-width"], ["max-w-", "max-width"], ["min-h-", "min-height"], ["max-h-", "max-height"]];

/** Topes del tamaño: la escala de espacios, los anchos de Tailwind o none (sin tope). */
const sizeLimit = (text) => (Object.prototype.hasOwnProperty.call(WIDTHS, text) ? String(WIDTHS[text]) : spacing(text));

function radius(text) {
    if (Object.prototype.hasOwnProperty.call(RADII, text)) return String(RADII[text]);
    return text[0] === "-" && text[1] === "[" ? spacing(text.slice(1)) : null;
}

function milliseconds(text) {
    let number = text;
    if (number[0] === "[") {
        if (number.length < 3 || number[number.length - 1] !== "]") return null;
        number = number.slice(1, -1);
        if (number.length > 2 && number.endsWith("ms")) number = number.slice(0, -2);
    }
    if (!/^[0-9]+$/.test(number)) return null;
    const ms = Number(number);
    return ms > 60000 ? null : String(ms);
}

function opacity(text) {
    if (text[0] === "[") {
        if (!text.endsWith("]")) return null;
        const value = parseFloatText(text.slice(1, -1));
        if (value === null || value < 0 || value > 1) return null;
        return formatF(value);
    }
    if (!/^[0-9]+$/.test(text)) return null;
    const percent = Number(text);
    return percent > 100 ? null : formatF(Math.fround(percent / 100));
}

// scale-N: en tanto por ciento (scale-110 = 1.1), o scale-[1.25].
function scaleFactor(text) {
    if (text[0] === "[") {
        if (!text.endsWith("]")) return null;
        const value = parseFloatText(text.slice(1, -1));
        if (value === null || !(value >= 0) || value > 64) return null;
        return formatF(value);
    }
    if (!/^[0-9]+$/.test(text)) return null;
    const percent = Number(text);
    return percent > 6400 ? null : formatF(Math.fround(percent / 100));
}

// rotate-N: grados, o rotate-[17.5] (también [17.5deg]).
function degrees(text) {
    let number = text;
    if (number[0] === "[") {
        if (number.length < 3 || !number.endsWith("]")) return null;
        number = number.slice(1, -1);
        if (number.length > 3 && number.endsWith("deg")) number = number.slice(0, -3);
    } else if (!/^[0-9]+$/.test(number)) {
        return null;
    }
    const value = parseFloatText(number);
    if (value === null || !(value >= 0) || value > 36000) return null;
    return formatF(value);
}

const negate = (value) => (value === "0" ? value : `-${value}`);

// Animaciones con fotogramas clave (TramaKeyframes en animation.h): nombre,
// duración por defecto en ms, si se repite y su curva en CSS.
export const KEYFRAMES = {
    spin: [1000, true, "linear"],
    ping: [1000, true, "cubic-bezier(0,0,0.2,1)"],
    pulse: [2000, true, "cubic-bezier(0.4,0,0.6,1)"],
    bounce: [1000, true, "linear"],
    wiggle: [1000, true, "ease-in-out"],
    float: [3000, true, "ease-in-out"],
    "fade-in": [300, false, "cubic-bezier(0,0,0.2,1)"],
    "slide-up": [300, false, "cubic-bezier(0,0,0.2,1)"],
    "slide-down": [300, false, "cubic-bezier(0,0,0.2,1)"],
    "slide-left": [300, false, "cubic-bezier(0,0,0.2,1)"],
    "slide-right": [300, false, "cubic-bezier(0,0,0.2,1)"],
    "zoom-in": [300, false, "cubic-bezier(0,0,0.2,1)"],
    shake: [500, false, "linear"],
};
/** enter= y exit= (trama_presence_parse): expand y expand-x solo al entrar. */
export const PRESENCES = ["none", "fade", "zoom", "pop", "slide-up", "slide-down", "slide-left", "slide-right", "expand", "expand-x"];
const presenceValid = (name, text) => PRESENCES.includes(text) && (name === "enter" || !text.startsWith("expand"));

export const keyframesValid = (text) => text === "none" || Object.prototype.hasOwnProperty.call(KEYFRAMES, text);

const TRANSITIONS = ["all", "true", "colors", "opacity", "transform", "none", "false"];
export const transitionValid = (text) => TRANSITIONS.includes(text);
export const transitionKind = (text) => (text === "all" || text === "true" ? "all" : text === "false" ? "none" : text);
const EASES = ["linear", "in", "out", "in-out", "emphasized", "spring", "snappy", "bouncy"];
export const easeValid = (text) => EASES.includes(text);
// Los muelles (trama_spring_step): masa 1, rigidez (2π/duración)² y amortiguación
// relativa 1 - rebote. En CSS, su recorrido como linear() y lo que tardan en quedarse quietos.
const BOUNCE = { spring: 0, snappy: 0.15, bouncy: 0.3 };
export const SPRING_MS = 450;
export const isSpring = (ease) => Object.prototype.hasOwnProperty.call(BOUNCE, ease);
const springs = {};

function spring(ease) {
    if (springs[ease]) return springs[ease];
    const seconds = SPRING_MS / 1000, omega = (2 * Math.PI) / seconds, zeta = 1 - BOUNCE[ease];
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const at = (t) => {
        if (zeta >= 0.9999) return 1 - (1 + omega * t) * Math.exp(-omega * t);
        return 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + ((zeta * omega) / damped) * Math.sin(damped * t));
    };
    let total = 10;
    for (let i = 1, still = 0; i <= 2400; i++) {
        still = Math.abs(1 - at(i / 240)) < 1e-3 ? still + 1 : 0;
        if (still === 12) { total = (i - 11) / 240; break; }
    }
    const points = Array.from({ length: 31 }, (_, i) => at((total * (i + 1)) / 32).toFixed(3));
    return (springs[ease] = { css: `linear(0,${points.join(",")},1)`, settle: total / seconds });
}

/** Lo que dura en CSS una curva a la que se le piden `ms` (un muelle tarda más en pararse). */
export const easeDuration = (ease, ms) => (isSpring(ease) ? Math.round(ms * spring(ease).settle) : ms);

export function easeCss(text) {
    if (isSpring(text)) return spring(text).css;
    switch (text) {
        case "emphasized": return "cubic-bezier(0.2,0,0,1)";
        case "linear": return "linear";
        case "in": return "cubic-bezier(0.4,0,1,1)";
        case "out": return "cubic-bezier(0,0,0.2,1)";
        default: return "cubic-bezier(0.4,0,0.2,1)";
    }
}

function axisValue(text, horizontal) {
    if (text === "center") return "center";
    if (text === "start") return horizontal ? "left" : "top";
    if (text === "end") return horizontal ? "right" : "bottom";
    return null;
}

const utilityOn = (value) => value === "true";

function directionAt(node, prefix) {
    const colon = prefix ? ":" : "";
    const name = `${prefix}${colon}direction`, row = `${prefix}${colon}flex-row`, column = `${prefix}${colon}flex-col`;
    let found = -1;
    for (const a of node.attrs) {
        if (a.name === name) return a.value === "row" ? 1 : 0;
        if (a.name === row && utilityOn(a.value)) found = 1;
        if (a.name === column && utilityOn(a.value)) found = 0;
    }
    return found;
}

function isRow(node, prefix) {
    let found = prefix ? directionAt(node, prefix) : -1;
    if (found < 0) found = directionAt(node, "");
    return found >= 0 ? found === 1 : node.name === "row" || node.name === "button";
}

function isUtility(node, name, value) {
    if (value !== "true" && value !== "false") return false;
    if (name === "border" || name === "shadow") return true;
    return !attributeAllowed(node.name, name);
}

/** class="p-4 gap-2": cada palabra, como si se hubiera escrito en la etiqueta. */
function expandClass(node) {
    const at = node.attrs.findIndex((a) => a.name === "class");
    if (at < 0) return;
    const text = node.attrs[at].value;
    const names = text === "true" || text === "false" ? [] : text.split(/[ \t\r\n]+/).filter(Boolean);
    if (node.attrs.length - 1 + names.length > MAX_NODE_ATTRIBUTES) {
        throw new MarkupError("too many attributes in an element", node.line);
    }
    const long = names.find((name) => name.length >= MAX_NAME_LENGTH);
    if (long) throw new MarkupError(`unknown utility in class: '${text.slice(text.indexOf(long)).slice(0, 40)}'`, node.line);
    node.attrs = [...node.attrs.slice(0, at), ...names.map((name) => ({ name, value: "true" })), ...node.attrs.slice(at + 1)];
}

/** Cambia las utilidades del nodo por los atributos que son. Lanza MarkupError. */
export function expandUtilities(node) {
    expandClass(node);
    if (!node.attrs.some((a) => isUtility(node, a.name, a.value))) return;
    const out = [];   // {name, value, fromClass}
    for (const a of node.attrs) {
        if (!isUtility(node, a.name, a.value)) out.push({ name: a.name, value: a.value, fromClass: false });
    }
    let className = "";
    const fail = (reason) => { throw new MarkupError(`${reason}: '${className}'`, node.line); };
    const put = (prefix, name, value) => {
        const full = prefix ? `${prefix}:${name}` : name;
        const state = attributeState(full);
        if (state && !stateProperty(name)) {
            fail("hover:, active:, focus:, disabled:, dragging: and drop: only change background, color, border, opacity, shadow and transform");
        }
        if (state === "focus" && !canFocus(node.name)) fail("focus: does not apply to this tag");
        if (state === "disabled" && !attributeAllowed(node.name, "disabled")) {
            fail("disabled: only applies to <input>, <textarea> and <button>");
        }
        if (state !== "focus" && name.startsWith("ring")) {
            fail("the ring is the one of the focus: focus:ring-2, focus:ring-accent");
        }
        if (!attributeAllowed(node.name, full)) fail(`this utility does not apply to <${node.name}>`);
        const existing = out.find((a) => a.name === full);
        if (existing) {
            if (existing.fromClass) existing.value = value;   // si no, el atributo escrito gana
            return;
        }
        if (out.length >= MAX_NODE_ATTRIBUTES) fail("too many attributes in an element");
        out.push({ name: full, value, fromClass: true });
    };
    const tag = node.name;
    const shape = tag === "rect" || tag === "separator";
    const expandOne = (prefix, name) => {
        let rest, value;
        const starts = (p) => { if (!name.startsWith(p)) return false; rest = name.slice(p.length); return true; };
        if (starts("p-")) return (value = spacing(rest)) !== null ? put(prefix, "padding", value) : fail("invalid spacing");
        for (const [utility, first, second] of PADDING_SIDES) {
            if (!starts(utility)) continue;
            if ((value = spacing(rest)) === null) fail("invalid spacing");
            put(prefix, first, value);
            return second ? put(prefix, second, value) : undefined;
        }
        if (starts("gap-")) return (value = spacing(rest)) !== null ? put(prefix, "gap", value) : fail("invalid spacing");
        if (starts("w-")) return (value = sizing(rest)) !== null ? put(prefix, "width", value) : fail("invalid width");
        if (starts("h-")) return (value = sizing(rest)) !== null ? put(prefix, "height", value) : fail("invalid height");
        for (const [utility, attribute] of LIMITS) {
            if (!starts(utility)) continue;
            return (value = sizeLimit(rest)) !== null ? put(prefix, attribute, value)
                : fail("invalid size limit (a number, sm to 7xl or none)");
        }
        if (starts("size-")) {
            if ((value = sizing(rest)) === null) fail("invalid size");
            put(prefix, "width", value);
            return put(prefix, "height", value);
        }
        if (starts("bg-")) {
            if ((value = color(rest)) === null) fail("unknown color");
            return put(prefix, shape ? "color" : "background", value);
        }
        if (starts("text-")) {
            if ((value = textSize(rest)) !== null) return put(prefix, "size", value);
            if ((value = color(rest)) !== null) return put(prefix, "color", value);
            if (["center", "left", "right"].includes(rest)) {
                return tag === "text" || tag === "button" ? put(prefix, "align", rest)
                    : fail("goes on the <text>, with w-full; to place it from its container, items-center");
            }
            return fail("unknown text size or color");
        }
        if (name === "border") return put(prefix, "border", "border");
        if (starts("border-")) {
            const digits = /^[0-9]+$/.test(rest);
            const literal = rest[0] === "[" && /[0-9]/.test(rest[1] || "");
            if (rest === "none" || digits || literal) {
                value = rest === "none" ? "0" : digits ? rest : spacing(rest);
                if (value === null) fail("invalid border width");
                return put(prefix, tag === "separator" ? "thickness" : "border-width", value);
            }
            if ((value = color(rest)) === null) fail("unknown border color or width");
            return put(prefix, tag === "separator" ? "color" : "border", value);
        }
        if (name === "ring") return put(prefix, "ring-width", "2");
        if (starts("ring-")) {
            if (/^[0-9]+$/.test(rest)) return put(prefix, "ring-width", rest);
            if (rest[0] === "[" && /[0-9]/.test(rest[1] || "")) {
                return (value = spacing(rest)) !== null ? put(prefix, "ring-width", value) : fail("invalid ring width");
            }
            return (value = color(rest)) !== null ? put(prefix, "ring", value) : fail("unknown ring color or width");
        }
        if (name === "shadow") return put(prefix, "shadow", "base");
        if (starts("shadow-")) {
            if (shadowPreset(rest)) return put(prefix, "shadow", rest);
            if ((value = color(rest)) === null) fail("unknown shadow (sm, md, lg, xl, 2xl, none or a color)");
            return put(prefix, "shadow-color", value);
        }
        if (starts("placeholder-")) {
            if ((value = color(rest)) === null) fail("unknown placeholder color");
            return put(prefix, "placeholder-color", value);
        }
        if (starts("rounded")) return (value = radius(rest)) !== null ? put(prefix, "radius", value) : fail("unknown radius");
        if (name === "flex-row") return put(prefix, "direction", "row");
        if (name === "flex-col") return put(prefix, "direction", "column");
        if (name === "justify-between") return put(prefix, "justify", "between");
        const items = starts("items-");
        if (items || starts("justify-")) {
            const row = isRow(node, prefix);
            const horizontal = items ? !row : row;
            const axis = axisValue(rest, horizontal);
            if (!axis) fail(items ? "only start, center and end are supported" : "only start, center, end and between are supported");
            return put(prefix, horizontal ? "align" : "valign", axis);
        }
        if (name === "center") { put(prefix, "align", "center"); return put(prefix, "valign", "center"); }
        if (starts("grid-cols-")) return put(prefix, "columns", rest);
        if (starts("object-")) return put(prefix, "fit", rest);
        if (starts("opacity-")) return (value = opacity(rest)) !== null ? put(prefix, "opacity", value) : fail("invalid opacity (0 to 100)");
        if (name === "transition") return put(prefix, "transition", "all");
        if (starts("transition-")) return transitionValid(rest) ? put(prefix, "transition", rest) : fail("unknown transition (all, colors, opacity, transform, none)");
        if (starts("duration-")) return (value = milliseconds(rest)) !== null ? put(prefix, "duration", value) : fail("invalid duration (0 to 60000 ms)");
        if (starts("delay-")) return (value = milliseconds(rest)) !== null ? put(prefix, "delay", value) : fail("invalid delay (0 to 60000 ms)");
        if (starts("ease-")) return easeValid(rest) ? put(prefix, "ease", rest) : fail("unknown ease (linear, in, out, in-out, emphasized, spring, snappy, bouncy)");
        // Movimiento del layout, entrada y salida.
        if (name === "layout") return put(prefix, "layout", "all");
        if (name === "layout-position" || name === "layout-size") return put(prefix, "layout", name.slice(7));
        for (const presence of ["enter", "exit"]) {
            if (!starts(`${presence}-`)) continue;
            return presenceValid(presence, rest) ? put(prefix, presence, rest)
                : fail(presence === "exit" ? "unknown exit (fade, zoom, pop, slide-up/down/left/right, none)"
                    : "unknown enter (fade, zoom, pop, slide-up/down/left/right, expand, expand-x, none)");
        }
        // Encima de lo demás: absolute, fixed, top-4, -left-2, inset-0, z-10, anchor-center.
        if (["absolute", "fixed", "static"].includes(name)) return put(prefix, "position", name);
        if (starts("anchor-")) return put(prefix, "anchor", rest);
        if (starts("z-")) {
            if (!/^[ \t]*[+-]?\d+$/.test(rest) || Number(rest) < 0 || Number(rest) > 1000) fail("invalid z (0 to 1000)");
            return put(prefix, "z", rest);
        }
        const side = /^(-?)(inset|top|right|bottom|left)-(.*)$/s.exec(name);
        if (side) {
            if ((value = spacing(side[3])) === null) fail(side[2] === "inset" ? "invalid inset" : "invalid offset");
            if (side[1]) value = negate(value);
            for (const s of side[2] === "inset" ? ["top", "right", "bottom", "left"] : [side[2]]) put(prefix, s, value);
            return undefined;
        }
        // Arrastrar, cambiar el tamaño, y arrastrar y soltar.
        if (["drag", "drag-handle", "resize", "draggable", "drop-zone"].includes(name)) return put(prefix, name, "true");
        if (/^(drag|resize)-[xy]$/.test(name)) return put(prefix, name.slice(0, -2), name.slice(-1));
        if (name === "resize-none") return put(prefix, "resize", "false");
        if (name === "clip" || name === "overflow-hidden") return put(prefix, "clip", "true");
        // Transformaciones: translate-x-4 (16 px), -translate-y-2, scale-110, rotate-45, -rotate-6.
        const negative = name[0] === "-";
        const positive = negative ? name.slice(1) : name;
        if (positive.startsWith("translate-x-") || positive.startsWith("translate-y-")) {
            if ((value = spacing(positive.slice(12))) === null) fail("invalid translate");
            return put(prefix, `translate-${positive[10]}`, negative ? negate(value) : value);
        }
        if (positive.startsWith("rotate-")) {
            if ((value = degrees(positive.slice(7))) === null) fail("invalid rotate (degrees)");
            return put(prefix, "rotate", negative ? negate(value) : value);
        }
        if (negative) fail("only translate-x/y and rotate can be negative");
        if (starts("scale-")) return (value = scaleFactor(rest)) !== null ? put(prefix, "scale", value) : fail("invalid scale (percent: scale-110)");
        if (starts("animate-")) {
            return keyframesValid(rest) ? put(prefix, "animate", rest)
                : fail("unknown animation (spin, ping, pulse, bounce, wiggle, float, fade-in, slide-up/down/left/right, zoom-in, shake, none)");
        }
        if (name === "underline") return put(prefix, "underline", "true");
        if (name === "select-text") return put(prefix, "selectable", "true");
        if (name === "ansi") return put(prefix, "ansi", "true");
        if (name === "font-mono" || name === "font-sans") return put(prefix, "font", name.slice(5));
        if (name === "font-bold" || name === "font-semibold") return put(prefix, "bold", "true");
        if (name === "font-normal") return put(prefix, "bold", "false");
        if (starts("font-")) return fail("unknown font (bold, semibold, normal, mono or sans)");
        if (starts("cursor-")) return put(prefix, "cursor", rest);
        if (name === "vertical") return put(prefix, "orientation", "vertical");
        return fail("unknown attribute or utility");
    };
    for (const a of node.attrs) {
        if (!isUtility(node, a.name, a.value) || !utilityOn(a.value)) continue;
        className = a.name;
        let prefix = "", name = a.name;
        const colon = a.name.indexOf(":");
        if (colon >= 0) {
            if (colon >= 12 || !attributeVariant(a.name)) {
                fail("unknown prefix (sm, md, lg, xl, 2xl, hover, active, focus, disabled, dragging, drop)");
            }
            prefix = a.name.slice(0, colon);
            name = a.name.slice(colon + 1);
        }
        expandOne(prefix, name);
    }
    node.attrs = out.map((a) => ({ name: a.name, value: a.value }));
}

// ---------------------------------------------------------------- nodos

/** Etiquetas cuyos atributos no son utilidades (markup_keeps_attributes). */
const keepsAttributes = (name) => name === "context" || name === "component" || name === "slot" ||
    /^[A-Z]/.test(name) || name.includes(".");

/** Contador de nodos de un documento (MARKUP_MAX_NODES). */
export class MarkupDocument {
    constructor() { this.nodeCount = 0; this.root = null; }
    count(line) {
        if (this.nodeCount >= MAX_NODES) throw new MarkupError("too many elements (at most 60000)", line);
        this.nodeCount++;
    }
}

const encoder = new TextEncoder();
/** ¿Ocupa `max` bytes o más? Se pregunta por cada atributo de cada dibujo: solo se cuentan si hace falta. */
const tooLong = (s, max) => s.length >= max || (s.length * 3 >= max && encoder.encode(s).length >= max);

/** markup_make_text: null si solo son espacios. */
export function makeText(doc, text, line) {
    if (!/[^ \t\n\v\f\r]/.test(text)) return null;
    doc.count(line);
    return { type: "text", text, line };
}

// Los atributos de casi todos los elementos son los del dibujo anterior: lo que
// salió de ellos (node.known: {id, attrs, valid}) se guarda y no se repite ni la
// expansión ni la validación. Lo que cambia en cada dibujo sin que importe aquí (el
// número de una función, el campo de un bind) no cuenta para que sean los mismos.
const KNOWN = new Recent(4096);
let nextKnown = 1;
const isReference = (name) => name === "bind" || name === "menu" || name === "points" || name === "lines" || (name.startsWith("on") && !name.includes(":"));

// Cada nombre y valor con su longitud delante: ningún texto puede imitar a otros atributos.
function knownKey(name, attributes) {
    let key = `${name.length}:${name}`;
    for (const [n, v] of attributes) {
        if (v.length > 256) return null;
        key += isReference(n) ? `|${n.length}:${n}` : `|${n.length}:${n}=${v.length}:${v}`;
    }
    return key;
}

/** makeElement con lo que ya se sabe de esos atributos. */
export function makeKnownElement(doc, name, attributes, children, line) {
    const key = knownKey(name, attributes), known = key !== null ? KNOWN.get(key) : undefined;
    if (known === undefined) {
        const node = makeElement(doc, name, attributes, children, line);
        if (key !== null) {
            node.known = KNOWN.set(key, { id: nextKnown++, attrs: node.attrs, valid: false, styled: false,
                references: node.attrs.some((a) => isReference(a.name)), href: getAttribute(node, "href") });
        }
        return node;
    }
    doc.count(line);
    let { attrs } = known;
    if (known.references) {
        const values = new Map(attributes);
        attrs = attrs.map((a) => (isReference(a.name) ? { name: a.name, value: values.get(a.name) } : a));
    }
    return { type: "element", name, attrs, children, line, known };
}

/** markup_make_element con sus atributos [nombre, valor]: copia, duplicados y utilidades. */
export function makeElement(doc, name, attributes, children, line) {
    if (!name) throw new MarkupError("element without a tag name", line);
    if (attributes.length > MAX_ATTRIBUTES) throw new MarkupError("too many attributes in an element", line);
    doc.count(line);
    if (tooLong(name, MAX_NAME_LENGTH)) throw new MarkupError("tag name too long", line);
    const node = { type: "element", name, attrs: [], children, line };
    for (const [n, v] of attributes) {
        if (tooLong(n, MAX_NAME_LENGTH)) throw new MarkupError("attribute name too long", line);
        if (tooLong(v, maxValueLength(n, v))) throw new MarkupError("attribute value too long", line);
        if (node.attrs.some((a) => a.name === n)) throw new MarkupError("atributo duplicado", line);
        node.attrs.push({ name: n, value: v });
    }
    if (!keepsAttributes(name)) expandUtilities(node);
    return node;
}

// ---------------------------------------------------------------- validación

function validateNode(doc, node, textParent, rootChild, inside = "") {
    if (node.type === "text") {
        if (!textParent) {
            // Con un trozo del texto, para encontrarlo (como markup.c).
            const t = node.text.replace(/^[ \n\t]+/, "");
            let n = 0;
            while (n < 30 && n < t.length && t[n] !== "\n") n++;
            const more = n < t.length && t[n] !== "\n" ? "..." : "";
            throw new MarkupError(`text must be inside a <text> tag: <text>${t.slice(0, n)}${more}</text>`, node.line);
        }
        return;
    }
    if (!TAGS.includes(node.name)) throw new MarkupError(`unknown tag: <${node.name.slice(0, 64)}>`, node.line);
    if (node.name === "ui" && node !== doc.root) throw new MarkupError("<ui> can only be the root of the document", node.line);
    if (node.name === "context" && !rootChild) throw new MarkupError("<context> must be a direct child of <ui>", node.line);
    for (const a of node.known?.valid ? [] : node.attrs) {
        if (!attributeAllowed(node.name, a.name)) {
            throw new MarkupError(`unknown attribute for <${node.name}>: '${a.name}'`, node.line);
        }
        if (attributeState(a.name) === "focus" && !attributeAllowed(node.name, "disabled") && getAttribute(node, "onClick") === null && getAttribute(node, "href") === null) {
            throw new MarkupError(`focus: needs an onClick on <${node.name}> (without it, it never has the focus): '${a.name}'`, node.line);
        }
    }
    if (node.known) node.known.valid = true;
    // El navegador no admite un enlace dentro de otro, ni un formulario.
    for (const [name, mark] of [["href", "h"], ["action", "a"]]) {
        if (getAttribute(node, name) === null || node.name === "context") continue;
        if (inside.includes(mark)) throw new MarkupError(`'${name}' cannot be inside another '${name}'`, node.line);
        inside += mark;
    }
    const n = node.name;
    if (n === "text" || n === "button") {
        for (const child of node.children) {
            if (child.type !== "text") {
                throw new MarkupError(`<${n}> only accepts text, not <${child.name}>: write the text directly ` +
                    `inside (<${n}>Save</${n}>) and put the styles on the <${n}>`, child.line);
            }
        }
    } else if (["rect", "input", "textarea", "context", "spacer", "separator", "image", "video", "outlet", "canvas"].includes(n)) {
        if (node.children.length) {
            throw new MarkupError(n === "outlet" ? "<outlet> gets its content from the file given in src"
                : "this tag cannot have content", node.line);
        }
    } else {
        for (const child of node.children) validateNode(doc, child, false, n === "ui", inside);
    }
    if (n === "outlet" && (!getAttribute(node, "id") || !getAttribute(node, "src"))) {
        throw new MarkupError("<outlet> requiere id y src", node.line);
    }
}

/** markup_validate. Lanza MarkupError. */
export function validate(doc) {
    const root = doc.root;
    if (!root) throw new MarkupError("the document is empty", 1);
    if (root.type !== "element" || root.name !== "ui") throw new MarkupError("the root of the document must be <ui>", root.line);
    if (root.children.filter((c) => c.type === "element" && c.name === "context").length > 1) {
        throw new MarkupError("only one <context> is allowed", root.line);
    }
    validateNode(doc, root, false, false);
}

const LAYER_VALUES = {
    layout: ["all", "position", "size", "true", "false", "none"],
    position: ["absolute", "fixed", "static"],
    anchor: ["center", "top", "bottom", "left", "right", "top-left", "top-right", "bottom-left", "bottom-right"],
    drag: ["true", "false", "x", "y"],
    resize: ["true", "false", "x", "y"],
    "drag-handle": ["true", "false"], clip: ["true", "false"], lazy: ["true", "false"], draggable: ["true", "false"], "drop-zone": ["true", "false"],
};

/** trama_ui_validate_styles: los valores de los atributos. Devuelve el error o null. */
export function validateStyles(node) {
    if (node.name === "context") return null;
    const line = node.line;
    for (const a of node.known?.styled ? [] : node.attrs) {
        const variant = attributeVariant(a.name);
        if (!variant) return `unknown responsive prefix on line ${line}`;
        const name = variant.base, value = a.value;
        if (["id", "drag-data", "drag-type", "drop-accept"].includes(name) || name.startsWith("on")) continue;
        if (name === "src") {
            if (!value) return `'src' cannot be empty (line ${line})`;
            continue;
        }
        if (name === "fit") {
            if ((node.name !== "image" && node.name !== "video") || !["contain", "cover", "fill"].includes(value)) {
                return `'fit' must be contain, cover or fill (line ${line})`;
            }
            continue;
        }
        if (name === "as") {
            const names = node.name === "text" ? AS.text : AS.box;
            if (!names.includes(value)) return `'as' must be ${names.join(", ")} (line ${line})`;
            continue;
        }
        if (name === "href") {
            if (!hrefValid(value)) return `'href' must be a path or an http, https, mailto or tel address (line ${line})`;
            continue;
        }
        if (name === "srcset") {
            if (!readSrcset(value)) return `'srcset' must be pictures and their widths, like a-320.webp 320w, a-640.webp 640w (line ${line})`;
            continue;
        }
        if (name === "alt") continue;
        if (name === "action") {
            if (!/^\/(?!\/)/.test(value) || !hrefValid(value)) return `'action' must be a path of the site, like /api/notes (line ${line})`;
            continue;
        }
        if (name === "type" && node.name === "button") {
            if (value !== "button" && value !== "submit") return `'type' of a <button> must be button or submit (line ${line})`;
            continue;
        }
        // type, min, max y step: inputError, al acabar el bucle.
        if (["type", "min", "max", "step", "bind", "placeholder", "points", "lines", "menu", "colors"].includes(name)) continue;
        if (["underline", "selectable", "ansi", "autoplay", "loop", "muted", "controls", "bold", "disabled", "modal", "wrap"].includes(name)) {
            if (value !== "true" && value !== "false") return `'${name}' must be true or false (line ${line})`;
            continue;
        }
        if (name === "orientation") {
            if (value !== "horizontal" && value !== "vertical") return `'orientation' must be horizontal or vertical (line ${line})`;
            continue;
        }
        if (name === "stick") {
            if (value !== "bottom" && value !== "none") return `'stick' must be bottom or none (line ${line})`;
            continue;
        }
        if (name === "justify") {
            if (value !== "between") return `'justify' must be between (to center, use align and valign) (line ${line})`;
            continue;
        }
        if (name === "cursor") {
            if (!["default", "pointer", "text", "move", "wait", "not-allowed"].includes(value)) {
                return `'cursor' must be default, pointer, text, move, wait or not-allowed (line ${line})`;
            }
            continue;
        }
        if (name === "font") {
            if (value !== "mono" && value !== "sans") return `'font' must be mono or sans (line ${line})`;
            continue;
        }
        if (LAYER_VALUES[name] || name === "enter" || name === "exit") {
            if (!(LAYER_VALUES[name] ? LAYER_VALUES[name].includes(value) : presenceValid(name, value))) {
                return `invalid value for '${name}': '${value}' (line ${line})`;
            }
            continue;
        }
        if (["top", "right", "bottom", "left"].includes(name)) {
            const number = parseFloatText(value);
            if (number === null || !Number.isFinite(number) || Math.abs(number) > 65535) {
                return `invalid numeric value for '${name}' (line ${line})`;
            }
            continue;
        }
        if (name === "direction") {
            if (value !== "row" && value !== "column") return `'direction' must be row or column (line ${line})`;
            continue;
        }
        if (name === "columns") {
            const columns = parseUnsigned(value);
            if (columns === null || columns === 0 || columns > 64) return `'columns' must be between 1 and 64 (line ${line})`;
            continue;
        }
        if (name === "align" || name === "valign") {
            const horizontal = name === "align";
            const ok = value === "center" || (horizontal ? value === "left" || value === "right" : value === "top" || value === "bottom");
            if (!ok) {
                return horizontal ? `'align' must be left, center or right (line ${line})`
                    : `'valign' must be top, center or bottom (line ${line})`;
            }
            continue;
        }
        if (name === "shadow") {
            if (!shadowPreset(value)) return `'shadow' must be none, sm, base, md, lg, xl or 2xl (line ${line})`;
            continue;
        }
        if (["background", "color", "ring", "border", "shadow-color", "placeholder-color"].includes(name)) {
            if (!validColor(value)) return `invalid color on line ${line}`;
            continue;
        }
        if (name === "transition") {
            if (!transitionValid(value)) return `'transition' must be all, colors, opacity, transform or none (line ${line})`;
            continue;
        }
        if (name === "animate") {
            if (!keyframesValid(value)) return `unknown animation '${value}' (line ${line})`;
            continue;
        }
        if (["translate-x", "translate-y", "rotate", "scale"].includes(name)) {
            const limit = name === "scale" ? 64 : name === "rotate" ? 36000 : 65535;
            const number = parseFloatText(value);
            if (number === null || !Number.isFinite(number) || number < (name === "scale" ? 0 : -limit) || number > limit) {
                return `invalid numeric value for '${name}' (line ${line})`;
            }
            continue;
        }
        if (name === "ease") {
            if (!easeValid(value)) return `'ease' must be linear, in, out, in-out, emphasized, spring, snappy or bouncy (line ${line})`;
            continue;
        }
        if ((name === "width" || name === "height") && (value === "fill" || value === "auto")) {
            if (["rect", "image", "video"].includes(node.name) || (node.name === "input" && name === "height")) {
                return `this tag needs a numeric size (line ${line})`;
            }
            continue;
        }
        const media = node.name === "image" || node.name === "video";
        const minimum = name === "size" || name === "thickness" || (media && (name === "width" || name === "height")) ? 1 : 0;
        const maximum = name === "size" ? 256 : name === "opacity" ? 1 : name === "ring-width" ? 64
            : name === "duration" || name === "delay" ? TRANSITION_MAX_MS : 65535;
        const number = parseFloatText(value);
        if (number === null || !Number.isFinite(number) || number < minimum || number > maximum) {
            return `invalid numeric value for '${name}' (line ${line})`;
        }
    }
    const wrong = node.name === "input" ? inputError(node) : null;
    if (wrong) return wrong;
    if (node.known) node.known.styled = true;
    for (const child of node.children) {
        if (child.type === "element") {
            const error = validateStyles(child);
            if (error) return error;
        }
    }
    return null;
}

export { formatG };
