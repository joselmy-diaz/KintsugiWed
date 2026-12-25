// Los tipos de <input> (Trama/src/input_type.c): qué se puede escribir en
// cada uno, cuándo vale lo escrito y cómo se guarda. Solo trata textos; el
// campo del navegador es cosa de render.js y dom.js.

import { formatG } from "./format.js";

const NAMES = ["text", "password", "email", "url", "tel", "number", "integer", "date", "time", "color",
    "checkbox", "range"];
const NUMBER_LENGTH = 64;

const attribute = (node, name) => node.attrs.find((a) => a.name === name)?.value ?? null;

export const isNumeric = (type) => type === "number" || type === "integer" || type === "range";
/** checkbox y range: no se escribe en ellos. */
export const isControl = (type) => type === "checkbox" || type === "range";
const isMoment = (type) => type === "date" || type === "time";

/** El número que es el texto entero, o null (vacío, a medias, inf...). */
export function inputNumber(text) {
    if (typeof text !== "string" || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)) return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
}

/** El tipo de un <input> con sus min, max y step. Un type desconocido es text. */
export function inputSpec(node) {
    const type = attribute(node, "type");
    const spec = { type: NAMES.includes(type) ? type : "text", min: -Infinity, max: Infinity, step: 1, minText: null, maxText: null };
    if (node.name !== "input") { spec.type = "text"; return spec; }
    if (isMoment(spec.type)) {
        spec.minText = attribute(node, "min");
        spec.maxText = attribute(node, "max");
    } else if (isNumeric(spec.type)) {
        if (spec.type === "range") { spec.min = 0; spec.max = 100; }
        for (const name of ["min", "max", "step"]) spec[name] = inputNumber(attribute(node, name)) ?? spec[name];
    }
    return spec;
}

/** Por qué no valen type, min, max y step del nodo, o null. */
export function inputError(node) {
    const type = attribute(node, "type") ?? "text", line = node.line;
    if (!NAMES.includes(type)) {
        return "'type' must be text, password, email, url, tel, number, integer, date, time, " +
            `color, checkbox or range (line ${line})`;
    }
    for (const name of ["min", "max", "step"]) {
        const value = attribute(node, name);
        if (value === null) continue;
        const isStep = name === "step";
        if (isMoment(type) && !isStep) {
            if (value && inputValid({ type, minText: null, maxText: null }, value)) continue;
            return `'${name}' must be a ${type} like ${type === "date" ? "2026-01-31" : "18:30"} (line ${line})`;
        }
        if (!isNumeric(type)) {
            return `'${name}' is only for <input> with type number, integer${isStep ? " or" : ", date, time or"} range (line ${line})`;
        }
        const number = inputNumber(value);
        if (number === null || (isStep && number <= 0)) return `invalid numeric value for '${name}' (line ${line})`;
    }
    const spec = inputSpec(node);
    if (spec.min > spec.max || (spec.minText && spec.maxText && spec.minText > spec.maxText)) {
        return `'min' cannot be greater than 'max' (line ${line})`;
    }
    return null;
}

// ---------------------------------------------------------------- escribir

/** Quita lo que no pasa y corre el cursor con lo que queda. */
function keepOnly(text, caret, pattern) {
    const kept = (s) => (s.match(pattern) || []).join("");
    return { text: kept(text), caret: kept(text.slice(0, caret)).length };
}

/** ¿Es el principio de un número? ("-", "3." y "" también) */
const partialNumber = (spec, text) => text.length < NUMBER_LENGTH && !(text[0] === "-" && spec.min >= 0) &&
    (spec.type === "integer" ? /^-?\d*$/ : /^-?\d*(\.\d*)?$/).test(text);

/**
 * El texto que quedaría tras escribir o pegar, ajustado al tipo: {text,
 * caret}, o null si no vale y el campo se queda como estaba. Las fechas y
 * las horas las escribe el campo del navegador.
 */
export function acceptInput(spec, text, caret = text.length) {
    switch (spec.type) {
        case "email": case "url": return keepOnly(text, caret, /\S/gu);
        case "tel": return keepOnly(text, caret, /[0-9+\-() .#*]/g);
        case "number": case "integer": {
            const kept = keepOnly(text, caret, /\S/gu);
            kept.text = kept.text.replace(/,/g, ".");   // la coma del teclado numérico
            return partialNumber(spec, kept.text) ? kept : null;
        }
        case "color": {
            const kept = keepOnly(text, caret, /[0-9a-fA-F]/g);
            const digits = kept.text.slice(0, 8);
            return { text: `#${digits}`, caret: Math.min(kept.caret, digits.length) + 1 };
        }
        default: return { text, caret };
    }
}

// ---------------------------------------------------------------- validar

function validDate(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!m) return false;
    const [year, month, day] = m.slice(1).map(Number);
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

/** ¿Está completo y dentro de sus límites? Vacío siempre vale. */
export function inputValid(spec, text) {
    if (!text) return true;
    switch (spec.type) {
        // Algo@algo.algo: solo lo que seguro que está mal.
        case "email": return /^[^@]+@[^@.][^@]*\.[^@.]+$/.test(text);
        case "url": return /^[a-z][a-z0-9+\-.]*:\/\/[^/]/i.test(text);
        case "tel": return /^[0-9+\-() .#*]+$/.test(text) && text.replace(/\D/g, "").length >= 3;
        case "color": return /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(text);
        case "date": case "time":
            // Escritas así, el orden del texto es el del tiempo.
            return (spec.type === "date" ? validDate(text) : /^([01]\d|2[0-3]):[0-5]\d$/.test(text)) &&
                (!spec.minText || text >= spec.minText) && (!spec.maxText || text <= spec.maxText);
        case "number": case "integer": case "range": {
            const n = inputNumber(text);
            return n !== null && n >= spec.min && n <= spec.max && (spec.type !== "integer" || Number.isInteger(n));
        }
        default: return true;
    }
}

// ---------------------------------------------------------------- números

export const clampInput = (spec, value) => Math.min(spec.max, Math.max(spec.min, value));

/** Sin decimales de más (0.3, no 0.30000000000000004) ni exponente si cabe. */
export function formatInput(value) {
    if (value === 0) return "0";
    return Number.isInteger(value) && Math.abs(value) < 1e15 ? String(value) : formatG(value, 10);
}

/** El siguiente (`up`) o el anterior múltiplo de step, desde lo escrito. */
export function stepInput(spec, text, up) {
    const base = Number.isFinite(spec.min) ? spec.min : 0;
    const steps = ((inputNumber(text) ?? base) - base) / spec.step;
    return clampInput(spec, base + (up ? Math.floor(steps + 1e-9) + 1 : Math.ceil(steps - 1e-9) - 1) * spec.step);
}

/** Dónde cae el valor entre min y max, de 0 a 1 (la pista de un range). */
export function inputFraction(spec, text) {
    const size = spec.max - spec.min;
    return size > 0 ? (clampInput(spec, inputNumber(text) ?? spec.min) - spec.min) / size : 0;
}

/**
 * Lo que se guarda al escribir `text` en un campo numérico: un texto con un
 * número dentro de min y max, "" (vacío) o null si aún está a medias ("-").
 */
export function numberToStore(spec, text) {
    if (!text) return "";
    const number = inputNumber(text);
    if (number === null) return null;
    const inside = clampInput(spec, number);
    return inside !== number ? formatInput(inside) : text.replace(/\.$/, "");
}

/** El valor con su tipo para onChange y onSubmit: número, true/false o texto. */
export function fieldValue(spec, text) {
    if (spec.type === "checkbox") return text === "true";
    return (isNumeric(spec.type) ? inputNumber(text) : null) ?? text;
}
