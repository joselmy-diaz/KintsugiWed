// Los campos en el navegador: lo que se puede escribir en cada tipo, onChange,
// onSubmit, las flechas de un número y el tabulador en un <textarea>.

import { acceptInput, formatInput, inputSpec, isNumeric, stepInput } from "./input_type.js";
import { getAttribute } from "./markup.js";

const isText = (el) => Boolean(el?.classList?.contains("i"));
export const isField = (el) => isText(el) || Boolean(el?.classList?.contains("kb") || el?.classList?.contains("kr"));

/** Pone los oyentes de los campos de `root`. report(e): un error para el registro. */
export function listenFields(root, view, on, report) {
    const index = (el) => el.getAttribute("data-n");
    const store = (el, value) => {
        try { el.tramaStored = view.dispatch("input", [index(el)], value) ?? ""; } catch (e) { report(e); }
    };

    on(root, "input", (e) => {
        const el = e.target;
        if (!isField(el)) return;
        if (el.type === "checkbox") { store(el, String(el.checked)); return; }
        const node = view.nodes[Number(index(el))];
        if (el.tagName === "INPUT" && node && isText(el) && el.type === "text" && el.value !== "") {
            const wanted = acceptInput(inputSpec(node), el.value, el.selectionStart ?? el.value.length);
            // Una letra en un número: el campo se queda como estaba.
            const text = wanted ? wanted.text : el.tramaText ?? el.getAttribute("value") ?? "";
            if (text !== el.value) {
                const caret = wanted ? wanted.caret : text.length;
                el.value = text;
                el.setSelectionRange(caret, caret);
            }
            if (!wanted) return;
        }
        el.tramaText = el.value;
        store(el, el.value);
    });
    // Al salir de un campo numérico se ve lo que se guardó («3.» queda en 3).
    on(root, "focusout", (e) => {
        const el = e.target;
        if (isText(el)) {
            if (el.inputMode === "decimal" || el.inputMode === "numeric") el.value = el.tramaStored ?? el.value;
            el.tramaText = undefined;
        }
    });
    on(root, "keydown", (e) => {
        const el = e.target;
        if (!isText(el) || e.isComposing) return;
        if (el.tagName === "TEXTAREA") {
            // Tab en un <textarea> escribe cuatro espacios (como en la ventana).
            if (e.key !== "Tab" || e.shiftKey) return;
            e.preventDefault();
            el.setRangeText("    ", el.selectionStart, el.selectionEnd, "end");
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return;
        }
        if (e.key === "Enter") {
            // Con onSubmit no se envía además el formulario (pulsaría su botón).
            if (el.matches('[data-ev~="onSubmit"]')) e.preventDefault();
            try { view.dispatch("submit", [index(el)]); } catch (error) { report(error); }
            return;
        }
        const node = view.nodes[Number(index(el))], spec = node && inputSpec(node);
        if (!spec || !isNumeric(spec.type) || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        el.value = formatInput(stepInput(spec, el.value, e.key === "ArrowUp"));
        el.tramaText = el.value;
        store(el, el.value);
    });
}

/**
 * Tras cada cambio del DOM, cada campo enseña lo que guarda su variable, también
 * si su HTML no cambió (un onChange que rechaza lo escrito). Mientras se escribe
 * manda el campo («3.» en un número que guarda 3), salvo que el programa cambie
 * la variable a otra cosa.
 */
export function syncFields(root, view) {
    const focused = root.ownerDocument.activeElement;
    for (const el of root.querySelectorAll("input[data-n],textarea[data-n]")) {
        const node = view.nodes[Number(el.getAttribute("data-n"))];
        const binding = node ? getAttribute(node, "bind") : null;
        if (binding === null) continue;
        const value = view.bindValue(binding) ?? "";
        if (el.type === "checkbox") el.checked = value === "true";
        else if (!(el === focused && value === el.tramaStored) && el.value !== value) el.value = value;
    }
}
