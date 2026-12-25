// Plugin vm (kit/vm/plugins/vm.c): versión, datos de la VM y qué funciones
// hay. Lo que depende de procesos y del scheduler (vm.run, vm.state) no está.

import { KDict, NativeFunction } from "../values.js";

const pathValue = (vm, path) => {
    let current = vm.root;
    for (const part of path.split(".")) {
        if (!(current instanceof KDict)) return null;
        if (current === vm.root && !current.has(part)) vm.loadPlugin(part);
        current = current.get(part);
    }
    return current;
};

export default {
    name: "vm",
    functions: (vm) => ({
        version: () => vm.constructor.VERSION || "0.1.0",
        info: () => KDict.from([
            ["version", vm.constructor.VERSION || "0.1.0"],
            ["platform", vm.host.platform || (globalThis.process?.versions?.node ? "node" : "web")],
            ["values", "javascript"],
            ["daemon", false],
        ]),
        has: (ctx, args) => typeof args[0] === "string" && pathValue(vm, args[0]) instanceof NativeFunction,
        // vm.functions("math"): [{name}...] o null si no hay ese módulo.
        functions: (ctx, args) => {
            const module = typeof args[0] === "string" ? pathValue(vm, args[0]) : null;
            if (args[0] === "main") {
                return [...vm.root.entries()].filter(([, f]) => f instanceof NativeFunction).map(([name]) => KDict.from([["name", name]]));
            }
            if (!(module instanceof KDict)) return null;
            return [...module.entries()].filter(([, f]) => f instanceof NativeFunction).map(([name]) => KDict.from([["name", name]]));
        },
        modules: () => {
            const out = [];
            for (const [name, v] of vm.root.entries()) {
                if (!(v instanceof KDict) || name === vm.name) continue;
                let count = 0;
                for (const [, f] of v.entries()) if (f instanceof NativeFunction) count++;
                if (count) out.push(KDict.from([["name", name], ["functions", count]]));
            }
            return out;
        },
        memory: (ctx, args) => {
            if (args[0] === undefined || args[0] === null) {
                return [...vm.root.entries()].map(([name, v]) =>
                    KDict.from([["name", name], ["type", v instanceof KDict ? v.kind : typeof v]]));
            }
            return typeof args[0] === "string" ? vm.root.get(args[0]) : null;
        },
        memory_set: (ctx, args) => {
            if (typeof args[0] !== "string") return false;
            vm.root.put(args[0], args[1] ?? null);
            return true;
        },
    }),
};
