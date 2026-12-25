// El orden de los atributos de un elemento (tk_order.c): entre utilidades gana
// la última escrita, también cuando vienen de un {...objeto}, de class= o de
// las props de un componente. `order` lo escribe el compilador en cada
// trama.element: un texto con los nombres, o una lista de tramos (textos,
// objetos de {...x} y [class]).

import { KDict, compareText, isClosure } from "../../vm/src/values.js";
import { attributeAllowed, expandUtilities, getAttribute, MarkupError } from "./markup.js";

const words = (text) => text.split(/[ \t\r\n]+/).filter(Boolean);

// Sin un orden escrito: primero lo que cambia más cosas (p, luego px, luego pl).
function generality(name) {
    name = name.slice(name.lastIndexOf(":") + 1).replace(/^-/, "");
    return /^(size-|inset-|px-|py-)/.test(name) || name === "center" ? 0 : 1;
}

const isOn = (value) => value === true || value === "true";

/** ¿Iría `a` después de `b` sin un orden escrito? */
function sortsAfter(a, b) {
    const first = generality(a), second = generality(b);
    return first !== second ? first > second : compareText(a, b) > 0;
}

/** [nombre, valor] de los atributos en su orden (tk_order_foreach). */
export function orderedEntries(attrs, order) {
    // Una función no es un objeto de atributos: {...f} no copia lo que captura.
    if (!(attrs instanceof KDict) || isClosure(attrs)) return [];
    const names = typeof order === "string" ? words(order) : [];
    const out = [];
    names.forEach((key, i) => {
        // Repetida (p-4 p-1 p-4): cuenta la última vez.
        if (names.indexOf(key, i + 1) < 0 && attrs.has(key)) out.push([key, attrs.get(key)]);
    });
    if (out.length === attrs.size) return out;
    const seen = new Set(names), rest = attrs.keys().filter((k) => !seen.has(k));
    for (const g of [0, 1]) for (const key of rest) if (generality(key) === g) out.push([key, attrs.get(key)]);
    return out;
}

class Sequence {
    constructor(tag) { this.tag = tag; this.items = []; this.segment = 0; }

    add(key, value) {
        this.items = this.items.filter((item) => item.key !== key);
        this.items.push({ key, value, segment: this.segment, covers: undefined });
    }

    // class: en una etiqueta, cada palabra es una utilidad más; en un
    // componente se queda en props.class, detrás de lo que hubiera.
    addClass(value) {
        if (typeof value !== "string") return;
        if (this.tag !== null) { for (const word of words(value)) this.add(word, true); return; }
        const before = this.items.find((item) => item.key === "class" && typeof item.value === "string");
        this.add("class", before ? `${before.value} ${value}` : value);
    }

    addEntry(key, value) {
        if (key === "children" || value === null || value === undefined) return;
        if (key === "class") this.addClass(value);
        else this.add(key, value);
    }

    addAttributes(attrs, order) {
        if (!Array.isArray(order)) {
            for (const [key, value] of orderedEntries(attrs, order)) this.addEntry(key, value);
            this.segment++;
            return;
        }
        for (const part of order) {
            if (typeof part === "string") {
                // El valor es el del final: si un objeto de después lo cambia, también aquí.
                for (const key of words(part)) {
                    if (key !== "class") this.addEntry(key, attrs instanceof KDict ? attrs.get(key) : null);
                }
            } else if (Array.isArray(part)) {
                this.addClass(part[0]);   // sigue el mismo tramo
            } else if (part instanceof KDict) {
                this.segment++;
                for (const [key, value] of orderedEntries(part, null)) this.addEntry(key, value);
                this.segment++;
            }
        }
        this.segment++;
    }

    // El nodo con los atributos en los que se convierte una utilidad, o null si
    // no lo es. De un componente no se sabe la etiqueta: vale la primera que la acepte.
    covers(item) {
        if (item.covers !== undefined) return item.covers;
        item.covers = null;
        if (!isOn(item.value)) return null;
        const tags = this.tag !== null ? [this.tag] : ["button", "row", "text", "image", "grid", "input", "separator"];
        for (const tag of tags) {
            if (attributeAllowed(tag, item.key) && item.key !== "border" && item.key !== "shadow") continue;
            const node = { type: "element", name: tag, attrs: [{ name: item.key, value: "true" }], children: [], line: 0 };
            try {
                expandUtilities(node);
                return (item.covers = node);
            } catch (e) {
                if (!(e instanceof MarkupError)) throw e;   // esta etiqueta no la acepta
            }
        }
        return null;
    }

    coversAll(later, earlier) {
        const a = this.covers(later), b = this.covers(earlier);
        return a !== null && b !== null && b.attrs.length > 0 && b.attrs.every((x) => getAttribute(a, x.name) !== null);
    }

    dropLosers() {
        for (let i = 0; i < this.items.length;) {
            const earlier = this.items[i], on = isOn(earlier.value);
            const lost = this.items.slice(i + 1).some((later) => {
                if (!isOn(later.value)) return false;
                if (later.segment > earlier.segment && !on) {
                    const node = earlier.key.startsWith("on") ? null : this.covers(later);
                    return node !== null && getAttribute(node, earlier.key) !== null;
                }
                return this.tag === null && on && sortsAfter(earlier.key, later.key) && this.coversAll(later, earlier);
            });
            if (lost) this.items.splice(i, 1);
            else i++;
        }
    }
}

/**
 * Mezcla lo de `base` con `attrs` (tk_order_resolve). tag null: las props de
 * un componente. Devuelve {attrs, order}.
 */
export function resolveOrder(tag, base, baseOrder, attrs, order) {
    if (!(base instanceof KDict) && !Array.isArray(order)) {
        // Lo normal: no hay nada que mezclar, salvo dos utilidades al revés.
        let reversed = false, previous = null;
        if (tag === null && typeof order === "string") {
            for (const [key, value] of orderedEntries(attrs, order)) {
                if (!isOn(value)) continue;
                if (previous !== null && sortsAfter(previous, key)) { reversed = true; break; }
                previous = key;
            }
        }
        if (!reversed) {
            return { attrs: attrs instanceof KDict ? attrs : new KDict("tree"), order: tag !== null && typeof order === "string" ? order : null };
        }
    }
    const s = new Sequence(tag);
    if (base instanceof KDict) s.addAttributes(base, baseOrder);
    s.addAttributes(attrs, order);
    s.dropLosers();
    return {
        attrs: KDict.from(s.items.map((item) => [item.key, item.value])),
        order: tag !== null && s.items.length > 1 ? s.items.map((item) => item.key).join(" ") : null,
    };
}
