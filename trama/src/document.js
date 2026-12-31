// Del objeto de Trama del programa al documento (como tk_document.c): los
// atributos pasan a texto, las funciones se guardan aparte (handlers) y se
// comprueba igual que un .trama. También el texto .trama de trama.markup.

import { KDict, isCallable } from "../../vm/src/values.js";
import { isNode, nodeTag, nodeAttrs, nodeChildren, nodeAt, nodeOrder, valueText } from "./node.js";
import { orderedEntries } from "./order.js";
import {
    MarkupDocument, MarkupError, makeElement, makeKnownElement, makeText, validate, validateStyles,
    MAX_ATTRIBUTES, MAX_NAME_LENGTH, maxValueLength,
} from "./markup.js";
import { kindOf } from "./format.js";

// Marcas de los atributos que guardan una referencia (no pueden aparecer en
// un nombre de función escrito a mano), como en tk_document.c.
export const HANDLER_MARK = "\x1f";
export const POINTS_MARK = "\x1e";
export const MENU_MARK = "\x1d";
// bind={task.name}: el objeto (doc.binds) y el campo, "\x1c3.name".
export const BIND_MARK = "\x1c";

class BuildError extends Error {}

/**
 * Construye el documento de una vista (objeto de Trama o arreglo de ellos).
 * Devuelve {root, handlers, canvases} o lanza Error con el motivo.
 */
export function buildDocument(view, basePath = "", vm = null) {
    const doc = new MarkupDocument();
    doc.handlers = [];
    doc.canvases = [];
    doc.binds = [];
    doc.path = basePath;
    let nextLine = 0;
    let firstError = "";
    // Dónde se escribió cada elemento, por su orden (locate_error en tk_document.c).
    const at = [];
    let currentLine = 0;
    const where = (line) => {
        if (!vm || !at[line]) return "";
        const w = vm.where(at[line] - 1);
        return w.startsWith("[") ? "" : w + " ";
    };
    const fail = (message, detail, line = currentLine) => {
        if (!firstError) {
            const text = detail !== undefined && detail !== null ? `${message}: ${detail}` : message;
            firstError = where(line) + text;
        }
        throw new BuildError(firstError);
    };

    const collect = (attrs, order) => {
        const out = [];
        for (const [key, value] of orderedEntries(attrs, order)) {
            if (value === null || value === undefined) continue;
            if (out.length >= MAX_ATTRIBUTES) fail("too many attributes in an element", key);
            if (key.length >= MAX_NAME_LENGTH) fail("attribute name too long", key);
            let text;
            if (key === "menu") {
                if (!Array.isArray(value) && !isCallable(value)) {
                    fail("menu must be a list of options or a function that returns one", key);
                }
                text = MENU_MARK + doc.handlers.length;
                doc.handlers.push(value);
            } else if (key === "bind" && value instanceof KDict) {
                // bind={task.name} con task local: {object, field}.
                const object = value.get("object"), field = value.get("field");
                if (!(object instanceof KDict) || typeof field !== "string") {
                    fail("bind needs a field of an object", typeof field === "string" ? field : key);
                }
                let index = doc.binds.indexOf(object);
                if (index < 0) index = doc.binds.push(object) - 1;
                text = `${BIND_MARK}${index}.${field}`;
            } else if (key === "class" && typeof value === "boolean") {
                continue;   // class={active && "bg-primary"} con active a false
            } else if ((key === "points" || key === "lines") && Array.isArray(value)) {
                text = POINTS_MARK + doc.canvases.length;
                doc.canvases.push(value);
            } else if (isCallable(value)) {
                if (!key.startsWith("on")) fail("only events (on...) accept a function", key);
                text = HANDLER_MARK + doc.handlers.length;
                doc.handlers.push(value);
            } else {
                text = valueText(value);
                if (text === null) fail("attribute value not supported (use text, number, bool or function)", key);
                const max = maxValueLength(key, text);
                if (text.length >= max) text = text.slice(0, max - 1);
            }
            out.push([key, text]);
        }
        return out;
    };

    const markupCall = (fn, detail, line) => {
        try {
            return fn();
        } catch (e) {
            if (e instanceof MarkupError) fail(e.message, detail, line);
            throw e;
        }
    };

    const buildElement = (node) => {
        const line = ++nextLine;
        at[line] = nodeAt(node);
        currentLine = line;
        const children = buildChildren(nodeChildren(node), nodeTag(node), line);
        currentLine = line;
        const attributes = collect(nodeAttrs(node), nodeOrder(node));
        // La etiqueta, si el mensaje no la nombra ya (como tk_document.c).
        const tag = nodeTag(node);
        try {
            return makeKnownElement(doc, tag, attributes, children, line);
        } catch (e) {
            if (e instanceof MarkupError) fail(e.message, e.message.includes(`<${tag}>`) ? undefined : tag, line);
            throw e;
        }
    };

    const isTextValue = (v) => !isNode(v) && !Array.isArray(v) && v !== null && v !== undefined;

    // Los trozos de texto seguidos desde children[i], en uno solo: «Hello
    // {name}!» es una frase, no tres líneas. Devuelve [nodo, siguiente].
    const buildText = (children, i, line) => {
        let text = "";
        for (; i < children.length; i++) {
            const child = children[i];
            if (child === null || child === undefined) continue;
            if (!isTextValue(child)) break;
            const piece = valueText(child);
            if (piece === null) fail("child not supported", kindOf(child), line);
            text += piece;
        }
        return [textNode(text, line), i];
    };
    const textNode = (text, line) => {
        return markupCall(() => makeText(doc, text, line), undefined, line);
    };

    // En <text> y <button> el texto va tal cual; en un contenedor, cada tramo
    // de texto seguido va dentro de un <text> propio (como tk_document.c).
    const buildChildren = (children, parent, parentLine) => {
        const list = [];
        if (!Array.isArray(children)) return list;
        const textParent = parent === "text" || parent === "button";
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (Array.isArray(child)) list.push(...buildChildren(child, parent, parentLine));
            else if (isNode(child)) list.push(buildElement(child));
            else if (child === null || child === undefined) continue;
            else if (textParent) {
                const [text, next] = buildText(children, i, parentLine);
                if (text) list.push(text);
                i = next - 1;   // el bucle pasa al siguiente que no es texto
            }
            else {
                const line = ++nextLine;
                at[line] = at[parentLine] || 0;
                const [text, next] = buildText(children, i, line);
                i = next - 1;
                list.push(markupCall(() => makeElement(doc, "text", [], text ? [text] : [], line), "text", line));
            }
        }
        return list;
    };

    try {
        if (isNode(view) && nodeTag(view) === "ui") {
            doc.root = buildElement(view);
        } else if (isNode(view) || Array.isArray(view)) {
            const children = buildChildren(Array.isArray(view) ? view : [view], "ui", 0);
            doc.root = markupCall(() => makeElement(doc, "ui", [], children, 0));
        } else {
            fail("the view must be a Trama object", kindOf(view));
        }
        try {
            validate(doc);
        } catch (e) {
            if (e instanceof MarkupError) fail("invalid Trama document", where(e.line) + e.message, -1);
            throw e;
        }
        const style = validateStyles(doc.root);
        if (style) fail(basePath ? `${basePath}: ${style}` : style, null, -1);
        checkOutlets(doc.root, fail);
    } catch (e) {
        if (e instanceof BuildError) throw new Error(e.message);
        throw e;
    }
    return doc;
}

// <outlet> carga otra página .trama: hace falta el parser de .trama, que la
// web todavía no tiene.
function checkOutlets(node, fail) {
    if (node.type !== "element") return;
    if (node.name === "outlet") fail("<outlet> is not available in the web version yet");
    for (const child of node.children) checkOutlets(child, fail);
}

/** La función o el menú que guarda un atributo con su marca. */
export function storedValue(doc, value, mark) {
    if (!doc || typeof value !== "string" || value[0] !== mark) return null;
    const index = Number(value.slice(1));
    return Number.isInteger(index) && index >= 0 && index < doc.handlers.length ? doc.handlers[index] : null;
}

export const documentHandler = (doc, value) => storedValue(doc, value, HANDLER_MARK);
export const documentMenu = (doc, value) => storedValue(doc, value, MENU_MARK);

export function documentPoints(doc, value) {
    if (!doc || typeof value !== "string" || value[0] !== POINTS_MARK) return null;
    const index = Number(value.slice(1));
    return Number.isInteger(index) && index >= 0 && index < doc.canvases.length ? doc.canvases[index] : null;
}

/** El documento como texto .trama (tk_document_markup). */
export function documentMarkup(doc) {
    let out = "";
    const write = (node, depth) => {
        const indent = "  ".repeat(depth);
        if (node.type === "text") {
            out += indent + node.text.replace(/&/g, "&amp;").replace(/</g, "&lt;") + "\n";
            return;
        }
        out += indent + "<" + node.name;
        for (const a of node.attrs) {
            out += " " + a.name + (a.value[0] === HANDLER_MARK ? "={funcion}" : `="${a.value}"`);
        }
        if (!node.children.length) { out += "/>\n"; return; }
        out += ">\n";
        for (const child of node.children) write(child, depth + 1);
        out += indent + "</" + node.name + ">\n";
    };
    if (doc && doc.root) write(doc.root, 0);
    return out;
}
