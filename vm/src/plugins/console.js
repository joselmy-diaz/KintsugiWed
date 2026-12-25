// Plugin console (kit/vm/plugins/console.c): imprime por vm.write. En la web
// no hay colores ANSI: el prefijo de cada nivel basta.

import { KDict, Waiter, charCount, displayText, hiddenField, isClosure, numberText, printValue, toPlain } from "../values.js";

/** Los valores separados por espacios; los null no se imprimen (print_values). */
export function printValues(values) {
    let out = "";
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v === null || v === undefined) continue;
        out += displayText(v);
        if (i + 1 < values.length) out += " ";
    }
    return out;
}

const line = (label) => (ctx, args) => { ctx.vm.write(label + printValues(args) + "\n"); return null; };

const errorLine = (ctx, text) => { (ctx.vm.host.stderr || ctx.vm.write)(text); return null; };

/** El texto de una celda de console.table. */
function cellText(v) {
    if (v === null || v === undefined) return "";
    return isClosure(v) ? "<function>" : displayText(v);
}

/** Un arreglo de arreglos (la primera fila es la cabecera) o de objetos (las claves del primero). */
function tableText(list) {
    if (!Array.isArray(list) || !list.length) return "";
    const first = list[0];
    let rows, columns;
    if (first instanceof KDict) {
        const keys = first.keys().filter((k) => !hiddenField(first, k));
        columns = keys.length;
        rows = [keys, ...list.map((row) => keys.map((k) => (row instanceof KDict && !hiddenField(row, k) ? cellText(row.get(k)) : "")))];
    } else if (Array.isArray(first)) {
        columns = first.length;
        rows = list.map((row) => first.map((_, c) => (Array.isArray(row) ? cellText(row[c]) : "")));
    }
    if (!columns) return "";
    const widths = rows[0].map((_, c) => Math.max(...rows.map((row) => charCount(row[c]))));
    const rule = (left, middle, right) => left + widths.map((w) => "─".repeat(w + 2)).join(middle) + right + "\n";
    let out = rule("┌", "┬", "┐");
    rows.forEach((row, r) => {
        out += "│" + row.map((cell, c) => ` ${cell}${" ".repeat(widths[c] - charCount(cell))} │`).join("") + "\n";
        if (r === 0 && rows.length > 1) out += rule("├", "┼", "┤");
    });
    return out + rule("└", "┴", "┘");
}

const integer = (v, fallback) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : fallback);

export default {
    name: "console",
    functions: {
        log: line(""),
        error: line("❌ ERROR: "),
        warn: line("⚠️  WARN: "),
        success: line("✅ SUCCESS: "),
        info: line("ℹ️  INFO: "),
        debug: line("🐛 DEBUG: "),
        color: (ctx, args) => { ctx.vm.write(printValues(args.slice(1)) + "\n"); return null; },
        separator: (ctx, args) => {
            const width = typeof args[0] === "number" ? Math.trunc(args[0]) : 60;
            const ch = typeof args[1] === "string" && args[1].length ? args[1][0] : "-";
            ctx.vm.write(ch.repeat(Math.max(0, width)) + "\n");
            return null;
        },
        title: (ctx, args) => {
            const title = typeof args[0] === "string" ? args[0] : "Title";
            const bar = "═".repeat(title.length + 4);
            ctx.vm.write(`\n╔${bar}╗\n║  ${title}  ║\n╚${bar}╝\n\n`);
            return null;
        },
        write: (ctx, args) => { ctx.vm.write(printValues(args)); return null; },
        stderr: (ctx, args) => errorLine(ctx, printValues(args) + "\n"),
        stderr_write: (ctx, args) => errorLine(ctx, printValues(args)),
        table: (ctx, args) => { const text = tableText(args[0]); if (text) ctx.vm.write(text); return null; },
        progress: (ctx, args) => {
            const current = integer(args[0], 0), width = Math.max(0, Math.min(1000, integer(args[2], 40)));
            const total = Math.max(1, integer(args[1], 1));
            const part = current / total, filled = Math.max(0, Math.min(width, Math.trunc(part * width)));
            ctx.vm.write(`\r[${"█".repeat(filled)}${"░".repeat(width - filled)}] ${String(Math.trunc(part * 100)).padStart(3)}%` +
                (current >= total ? "\n" : ""));
            return null;
        },
        // En una página no hay terminal.
        tty: () => false,
        width: () => 80,
        raw: () => false,
        key: () => null,
        // Lo que escriba la persona: host.input(pregunta) (un texto o una promesa) o prompt() del navegador.
        input: (ctx, args) => {
            const ask = ctx.vm.host.input || globalThis.window?.prompt?.bind(globalThis.window);
            if (!ask) { ctx.vm.log("ERROR", "console.input is not available in this VM"); return null; }
            const text = Promise.resolve(ask(typeof args[0] === "string" ? args[0] : "")).then((v) => (typeof v === "string" ? v : null));
            return new Waiter(text, { auto: true, label: "input" });
        },
        clear: (ctx) => { ctx.vm.host.clear?.(); return null; },
        timestamp: (ctx, args) => {
            const t = new Date();
            const p = (n) => String(n).padStart(2, "0");
            ctx.vm.write(`[${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}] ${printValues(args)}\n`);
            return null;
        },
        json: (ctx, args) => {
            const v = args[0] ?? null;
            if (v === null) ctx.vm.write("null\n");
            else if (typeof v === "number") ctx.vm.write(numberText(v) + "\n");
            else if (typeof v === "string") ctx.vm.write(`"${v}"\n`);
            else if (Array.isArray(v) || v instanceof KDict) ctx.vm.write(JSON.stringify(toPlain(v), null, 2) + "\n");
            else ctx.vm.write(printValue(v) + "\n");
            return null;
        },
    },
};
