// Objetos de Trama en la VM: lo que devuelve trama.element y en lo que se
// compila el marcado de un .pz (como tk_node.c). Un objeto de Trama es un
// KDict {trama: "etiqueta", attrs: {...}, children: [...]}.

import { KDict, isCallable, isClosure } from "../../vm/src/values.js";
import { formatG, kindOf } from "./format.js";
import { resolveOrder } from "./order.js";

export const isNode = (v) => v instanceof KDict && typeof v.get("trama") === "string";
export const nodeTag = (n) => (isNode(n) ? n.get("trama") : "");
export const nodeAttrs = (n) => {
    const attrs = n instanceof KDict ? n.get("attrs") : null;
    return isClosure(attrs) ? null : attrs;
};
/** El orden en que se escribieron los atributos (ver order.js). */
export const nodeOrder = (n) => (n instanceof KDict ? n.get("order") : null);
export const nodeChildren = (n) => (n instanceof KDict ? n.get("children") : null);

export function newNode(tag, attrs, children, order = null) {
    const node = new KDict("tree");
    node.put("trama", tag || "");
    node.put("attrs", attrs instanceof KDict ? attrs : new KDict("tree"));
    node.put("children", Array.isArray(children) ? children : []);
    if (typeof order === "string") node.put("order", order);
    return node;
}

/**
 * tk_value_text: el texto de un valor en un atributo o como hijo. null si no
 * tiene (arreglos, objetos, funciones).
 */
export function valueText(v) {
    if (typeof v === "string") return v;
    if (typeof v === "number") {
        if (Number.isInteger(v)) return Object.is(v, -0) ? "0" : String(v);
        if (Number.isFinite(v) && v === Math.floor(v) && Math.abs(v) < 1e15) return v.toFixed(0);
        return formatG(v, 10);
    }
    if (typeof v === "boolean") return v ? "true" : "false";
    return null;
}

function copyDict(dict) {
    const copy = new KDict("tree");
    if (dict instanceof KDict) for (const [k, v] of dict.entries()) copy.put(k, v);
    return copy;
}

/**
 * Hijos aplanados, sin null ni booleanos (como en React: {ok && <Panel/>}).
 * Lanza Error con el motivo si uno no vale.
 */
function pushChild(out, value, depth) {
    if (value === null || value === undefined || typeof value === "boolean") return;
    if (Array.isArray(value)) {
        if (depth > 32) throw new Error("children nested too deep (more than 32 arrays)");
        for (const item of value) pushChild(out, item, depth + 1);
        return;
    }
    if (isNode(value) || valueText(value) !== null) { out.push(value); return; }
    if (value instanceof KDict) {
        throw new Error("an object cannot be shown as a child: show one of its fields " +
            "({task.title}) or turn it into a tag ({tasks.map(t => <text>{t.title}</text>)})");
    }
    if (isCallable(value)) {
        throw new Error("a function cannot be shown as a child: call it ({f()}) or use it as a tag (<F/>)");
    }
    throw new Error(`a child of an element cannot be of type ${kindOf(value)}`);
}

// Dónde se escribió el elemento (tk_node_mark): el pc de la llamada + 1, para
// que los errores del documento digan su línea (vm.where(at - 1)).
function mark(vm, node) {
    if (vm && typeof vm.opPc === "number") node.put("at", vm.opPc + 1);
    return node;
}

export const nodeAt = (n) => (n instanceof KDict && typeof n.get("at") === "number" ? n.get("at") : 0);

/**
 * trama.element(etiqueta, atributos, hijos). La etiqueta puede ser un nombre,
 * una función componente (recibe props con los atributos y children) o un
 * objeto de Trama (se copia con los atributos e hijos de más).
 */
export function element(vm, tag, attrs, children, order = null) {
    if (attrs !== null && attrs !== undefined && (!(attrs instanceof KDict) || isClosure(attrs))) {
        throw new Error("the attributes must be an object");
    }
    const flat = [];
    pushChild(flat, children, 0);
    if (typeof tag === "string") {
        // <row {...props}>: los hijos que vengan en el objeto no son un
        // atributo; se usan si la etiqueta no lleva otros.
        let own = attrs;
        const passed = attrs instanceof KDict ? attrs.get("children") : null;
        if (passed !== null) {
            if (!flat.length) pushChild(flat, passed, 0);
            own = copyDict(attrs);
            own.delete("children");
        }
        const resolved = resolveOrder(tag, null, null, own, order);
        return mark(vm, newNode(tag, resolved.attrs, flat, resolved.order));
    }
    if (isCallable(tag) && !isNode(tag)) {
        const props = copyDict(resolveOrder(null, null, null, attrs, order).attrs);
        props.put("children", flat);
        return vm.call(tag, [props]);
    }
    if (isNode(tag)) {
        const extend = (attrs instanceof KDict && attrs.size > 0) || flat.length > 0;
        if (!extend) return tag;
        const merged = resolveOrder(nodeTag(tag), nodeAttrs(tag) ?? new KDict("tree"), nodeOrder(tag), attrs, order);
        const all = [];
        pushChild(all, nodeChildren(tag), 0);
        pushChild(all, flat, 0);
        return mark(vm, newNode(nodeTag(tag), merged.attrs, all, merged.order));
    }
    throw new Error(`a tag must be a name, a component function or a Trama object (got: ${kindOf(tag)})`);
}

/** props vacías para la vista raíz: {children: []}. */
export function emptyProps() {
    const props = new KDict("tree");
    props.put("children", []);
    return props;
}
