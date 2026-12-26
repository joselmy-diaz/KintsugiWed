// El teclado: onkey, onkeydown y onkeyup con los nombres de SDL, pulsar lo que
// tiene el foco, y las ventanas modales (el tabulador se queda dentro, Escape
// llama a onClose y al cerrarse el foco vuelve a donde estaba).

import { isField } from "./fields.js";

// Los nombres de SDL_GetKeyName de las teclas que se llaman distinto.
const NAMES = {
    Enter: "Return", " ": "Space", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down",
    Control: "Ctrl", Meta: "GUI", ContextMenu: "Application",
};
const SIDED = ["Control", "Shift", "Alt", "Meta"];
const FOCUSABLE = "button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex]";

/** La tecla como la llama SDL: "Return", "A", "Left Ctrl"... */
export function keyName(e) {
    const name = NAMES[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
    return SIDED.includes(e.key) ? `${e.location === 2 ? "Right" : "Left"} ${name}` : name;
}

export function listenKeys(root, send, on) {
    const document = root.ownerDocument;
    const listening = (name) => root.querySelector(`[data-ev~="${name}"]`) !== null;
    // ¿`el` o algo dentro escucha `name`? Sin recorrer la página entera.
    const within = (el, name) => {
        const selector = `[data-ev~="${name}"]`;
        return el.matches(selector) ? [el, ...el.querySelectorAll(selector)] : [...el.querySelectorAll(selector)];
    };
    const top = () => modals.at(-1)?.el ?? null;
    let modals = [];   // [{el, back}]: abiertas, la de arriba la última

    const fields = (e, more = {}) => {
        // Una letra suelta escribe; con Ctrl o Alt es una orden.
        const text = e.type === "keydown" && e.key?.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey ? e.key : "";
        return { key: e.key ? keyName(e) : "", text, ctrl: Boolean(e.ctrlKey), shift: Boolean(e.shiftKey), alt: Boolean(e.altKey),
            field: isField(document.activeElement), ...more };
    };
    const key = (name, info) => {
        if (!listening(name)) return;
        // Con una ventana modal que escucha teclas, son solo para ella.
        const inside = top() ? within(top(), name) : [];
        send(name, inside.map((el) => el.getAttribute("data-n")), info);
    };

    // Con un onkey a la vista (y sin escribir en un campo) las teclas son del
    // programa, también el tabulador, como en C (keys_wanted): una terminal.
    const owned = () => {
        if (isField(document.activeElement)) return false;
        const area = top() ?? root;
        return area.matches('[data-ev~="onkey"]') || area.querySelector('[data-ev~="onkey"]') !== null;
    };
    // Lo que el navegador haría además: mover el foco, bajar la página, buscar,
    // recargar... Copiar, cortar y pegar siguen siendo suyos.
    const stolen = (e) => (e.ctrlKey ? e.key.length === 1 && !"cvx".includes(e.key.toLowerCase())
        : !e.metaKey && ["Tab", "Enter", " ", "/", "'"].includes(e.key));

    on(document, "keydown", (e) => {
        if (e.isComposing) return;
        const modal = top();
        if (owned()) {
            // El botón que se pulsó con el ratón no se vuelve a pulsar al escribir.
            if (root.contains(document.activeElement)) document.activeElement.blur();
            if (stolen(e)) e.preventDefault();
        }
        if (modal && e.key === "Escape") {
            if (modal.matches('[data-ev~="onClose"]')) send("onClose", [modal.getAttribute("data-n")]);
        } else if (modal && e.key === "Tab" && !e.defaultPrevented) {
            const all = [...modal.querySelectorAll(FOCUSABLE)], at = all.indexOf(document.activeElement);
            e.preventDefault();
            if (all.length) all[at < 0 ? (e.shiftKey ? all.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus({ focusVisible: true });
        }
        const el = document.activeElement;
        if ((e.key === "Enter" || e.key === " ") && !e.repeat && el?.getAttribute("role") === "button" && root.contains(el)) {
            e.preventDefault();
            send("onClick", [el.getAttribute("data-n")]);
        }
        if (!e.repeat) key("onkeydown", fields(e));
        if (!(e.ctrlKey && e.key.toLowerCase() === "v")) key("onkey", fields(e));   // lo pegado llega con «paste»
    });
    on(document, "keyup", (e) => { if (e.key) key("onkeyup", fields(e)); });
    on(document, "paste", (e) => {
        const paste = e.clipboardData?.getData("text/plain");
        if (paste) key("onkey", fields({ type: "paste" }, { key: "V", ctrl: true, paste }));
    });

    return {
        /** Con el DOM nuevo: las ventanas modales que se abrieron y se cerraron. */
        update() {
            const drawn = [...root.querySelectorAll("[data-modal]")];
            const z = (el) => Number(globalThis.getComputedStyle(el).zIndex) || 0;
            const closed = modals.filter((m) => !drawn.includes(m.el));
            modals = modals.filter((m) => drawn.includes(m.el));
            for (const el of drawn.filter((d) => !modals.some((m) => m.el === d)).sort((a, b) => z(a) - z(b))) {
                const back = root.contains(document.activeElement) ? document.activeElement : null;
                modals.push({ el, back });
                // Abierta con el teclado, el foco entra; con el ratón, se quita.
                if (el.contains(document.activeElement)) continue;
                const visible = back?.matches(":focus-visible");
                back?.blur();
                if (visible) el.querySelector(FOCUSABLE)?.focus({ focusVisible: true });
            }
            const back = closed[0]?.back;
            if (back?.isConnected && (!top() || top().contains(back))) back.focus();
        },
    };
}
