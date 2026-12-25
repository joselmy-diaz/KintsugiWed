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
    return true;
}

function morphAttributes(from, to) {
    for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
    for (const { name, value } of to.attributes) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
}

/** Lo que se ve en un campo: mientras se escribe manda él, salvo que el programa cambie la variable. */
function morphField(from, to) {
    if (from.type === "checkbox") { from.checked = to.hasAttribute("checked"); return; }
    const value = from.tagName === "TEXTAREA" ? to.value : to.getAttribute("value") || "";
    const writing = from.ownerDocument.activeElement === from && value === from.tramaStored;
    if (!writing && from.value !== value) from.value = value;
}

/**
 * Lleva los hijos de `root` a los de `content`. remove(el) quita un elemento
 * (puede dejarlo salir con su animación); added(el) avisa de uno nuevo.
 */
export function morphTree(root, content, { remove, added }) {
    const known = new Map(), wanted = new Set();
    for (const el of root.querySelectorAll("[data-key]")) known.set(keyOf(el), el);
    for (const el of content.querySelectorAll("[data-key]")) wanted.add(keyOf(el));

    const morph = (from, to) => {
        if (from.nodeType !== 1) {
            if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
            return;
        }
        morphAttributes(from, to);
        if (from.tagName === "INPUT" || from.tagName === "TEXTAREA") morphField(from, to);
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
    children(root, content);
}

// Mover un nodo en el DOM vuelve a empezar su entrada: se da por hecha.
function finishEnter(el) {
    for (const animation of el.getAnimations?.({ subtree: true }) || []) {
        if (animation.animationName?.startsWith("trama-enter-")) animation.finish();
    }
}
