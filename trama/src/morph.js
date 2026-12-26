// El «morfeo»: lleva el DOM al HTML nuevo cambiando solo lo distinto, así que
// no se pierden el foco, lo que se escribe, el desplazamiento de los <scroll>
// ni los <video>. Un elemento con id (data-key) es el mismo aunque cambie de
// sitio, también a otra lista: así se mueve en vez de desaparecer y aparecer.

const keyOf = (el) => (el.nodeType === 1 ? el.getAttribute("data-key") : null);

function sameElement(a, b) {
    if (a.nodeType !== b.nodeType || keyOf(a) !== keyOf(b)) return false;
    if (a.nodeType !== 1) return true;
    if (a.tagName !== b.tagName || a.getAttribute("type") !== b.getAttribute("type")) return false;
    if (a.tagName === "VIDEO" || a.tagName === "IMG") return a.getAttribute("src") === b.getAttribute("src");
    // Un lienzo guarda su <canvas> y no se mira dentro: no se convierte en una caja ni al revés.
    return a.hasAttribute("data-canvas") === b.hasAttribute("data-canvas");
}

function morphAttributes(from, to) {
    for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
    for (const { name, value } of to.attributes) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
}

/**
 * Lleva los hijos de `root` a los de `content`. remove(el) quita un elemento
 * (puede dejarlo salir con su animación); added(el) avisa de uno nuevo.
 */
export function morphTree(root, content, hooks) {
    morphing(root, [content], hooks).children(root, content);
}

/**
 * Lo mismo solo en unos trozos: [{el, to}], cada elemento con el suyo nuevo.
 * false, sin tocar nada, si hay que mirarlo entero (uno con id pasa de un trozo a otro).
 */
export function morphParts(root, parts, hooks) {
    if (parts.some(({ el, to }) => !to || !sameElement(el, to))) return false;
    if (parts.length > 1) {
        const keys = (el) => [el, ...el.querySelectorAll("[data-key]")].map(keyOf).sort().join("\0");
        if (parts.some(({ el, to }) => keys(el) !== keys(to))) return false;
    }
    const { morph } = morphing(root, parts.map((p) => p.to), hooks);
    for (const { el, to } of parts) morph(el, to);
    return true;
}

function morphing(root, contents, { remove, added }) {
    const known = new Map(), wanted = new Set();
    for (const el of root.querySelectorAll("[data-key]")) known.set(keyOf(el), el);
    for (const content of contents) for (const el of content.querySelectorAll("[data-key]")) wanted.add(keyOf(el));

    const morph = (from, to) => {
        if (from.nodeType !== 1) {
            if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
            return;
        }
        morphAttributes(from, to);
        // Lo que enseña un campo lo pone syncFields (fields.js) después.
        if (from.tagName === "TEXTAREA") { if (from.defaultValue !== to.defaultValue) from.defaultValue = to.defaultValue; }
        else if (from.tagName === "INPUT") return;
        // Un <video> sigue como estaba; un lienzo guarda su <canvas>.
        else if (from.tagName !== "VIDEO" && !from.hasAttribute("data-canvas")) children(from, to);
    };

    const children = (from, to) => {
        const old = [...from.childNodes], next = [...to.childNodes], used = new Set();
        let at = 0;
        const picks = next.map((incoming) => {
            const key = keyOf(incoming);
            let match = null;
            if (key !== null) {
                match = known.get(key) || null;
                if (match && (used.has(match) || !sameElement(match, incoming) || match.contains(from))) match = null;
            } else {
                while (at < old.length && (used.has(old[at]) || keyOf(old[at]) !== null)) at++;
                if (at < old.length && sameElement(old[at], incoming)) match = old[at++];
            }
            if (match) used.add(match);
            return match;
        });
        for (const el of old) {
            if (used.has(el) || el.parentNode !== from) continue;
            // El que va a aparecer en otra lista se quita sin despedirse.
            if (keyOf(el) !== null && wanted.has(keyOf(el))) from.removeChild(el);
            else remove(el, from);
        }
        let cursor = from.firstChild;
        next.forEach((incoming, i) => {
            const match = picks[i];
            if (!match) {
                from.insertBefore(incoming, cursor);
                // Lo que ya estaba en otro sitio vuelve a ser él mismo.
                if (incoming.nodeType === 1) adopt(incoming);
                return;
            }
            if (match === cursor) cursor = cursor.nextSibling;
            else {
                from.insertBefore(match, cursor);
                finishEnter(match);
            }
            morph(match, incoming);
        });
    };

    // Dentro de lo nuevo puede haber elementos que ya existían.
    const adopt = (el) => {
        for (const inner of el.querySelectorAll("[data-key]")) {
            const match = known.get(keyOf(inner));
            if (!match || match === inner || !el.contains(inner) || !sameElement(match, inner) || match.contains(el)) continue;
            inner.replaceWith(match);
            finishEnter(match);
            morph(match, inner);
        }
        added(el);
    };
    return { morph, children };
}

// Mover un nodo en el DOM vuelve a empezar su entrada: se da por hecha.
function finishEnter(el) {
    for (const animation of el.getAnimations?.({ subtree: true }) || []) {
        if (animation.animationName?.startsWith("trama-enter-")) animation.finish();
    }
}
