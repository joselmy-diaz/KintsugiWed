// Plugin terminal para la VM web: las funciones del de C (KintsugiPlugins/terminal)
// sobre una shell de la máquina de bin/kintsugi-web.js --terminal.
//
//   new VM({ plugins: { terminal }, host: { terminal: { url } } })
//
// La VM no puede esperar en onframe: info y screen dan lo último que mandó el
// servidor, y changed avisa de que hay algo nuevo, como en C.

import { KDict, toPlain, toValue } from "../../vm/src/values.js";

const number = (v, fallback) => (typeof v === "number" ? Math.trunc(v) : fallback);
const field = (v, name) => (v instanceof KDict ? v.get(name) ?? null : null);

export default {
    name: "terminal",
    functions: (vm) => {
        const host = vm.host?.terminal || {};
        const sessions = new Map();
        let socket = null, nextId = 1;
        let queue = [];   // lo que se manda antes de conectar

        /** Se cortó o no se pudo: cada terminal acaba y dice por qué. */
        const lost = (reason) => {
            socket = null;
            queue = [];
            vm.log("ERROR", `terminal: ${reason}`);
            for (const s of sessions.values()) if (s.info.alive) finish(s, reason);
        };
        const finish = (s, reason) => {
            Object.assign(s.info, { alive: false, exit_code: 1 });
            s.screen += `${s.screen ? "\n" : ""}\x1b[31m[${reason}]\x1b[0m`;
            s.changed = true;
        };
        const receive = (m) => {
            const s = sessions.get(m.id);
            if (!s) return;
            if (m.failed) { finish(s, "could not start the program"); return; }
            const { changed, ...info } = m.info;
            s.info = info;
            if (m.screen !== null) { s.screen = m.screen; s.changed = true; }
        };
        const connect = () => {
            const ws = new (host.WebSocket || globalThis.WebSocket)(host.url);
            socket = ws;
            let opened = false;
            ws.onopen = () => {
                opened = true;
                for (const line of queue.splice(0)) ws.send(line);
            };
            ws.onmessage = (e) => receive(JSON.parse(e.data));
            ws.onclose = (e) => {
                if (socket !== ws) return;
                lost(opened ? `the connection closed${e.reason ? `: ${e.reason}` : ""}` : `could not connect to ${host.url}`);
            };
        };
        const send = (message) => {
            const line = JSON.stringify(message);
            if (socket?.readyState === 1) socket.send(line);
            else if (socket) queue.push(line);
        };
        /** Una orden a una terminal viva. */
        const order = (id, message) => {
            const s = sessions.get(id);
            if (!s || !s.info.alive) return false;
            send({ id, ...message });
            return true;
        };

        return {
            open: (ctx, args) => {
                if (!host.url) {
                    vm.log("ERROR", "terminal.open: a browser cannot start programs; serve the page with kintsugi-web.js --terminal");
                    return null;
                }
                const options = args[0] instanceof KDict ? toPlain(args[0]) : {};
                if (!socket) connect();
                const id = nextId++;
                sessions.set(id, {
                    screen: "", changed: false, scroll: 0,
                    info: { alive: true, exit_code: null, title: "", cols: number(options.cols, 80), rows: number(options.rows, 24),
                            cursor_row: 0, cursor_col: 0, history: 0, fullscreen: false },
                });
                send({ op: "open", id, options });
                return id;
            },
            key: (ctx, args) => {
                const e = args[1];
                if (typeof e !== "string" && !(e instanceof KDict)) return false;
                const key = typeof e === "string" ? e
                    : Object.fromEntries(["key", "text", "ctrl", "shift", "alt"].map((k) => [k, field(e, k)]));
                return order(args[0], { op: "key", key });
            },
            write: (ctx, args) => typeof args[1] === "string" && order(args[0], { op: "write", text: args[1] }),
            paste: (ctx, args) => typeof args[1] === "string" && order(args[0], { op: "paste", text: args[1] }),
            screen: (ctx, args) => {
                const s = sessions.get(args[0]);
                if (!s) return null;
                const scroll = Math.max(0, number(field(args[1], "scroll"), 0));
                if (scroll !== s.scroll) {
                    s.scroll = scroll;
                    order(args[0], { op: "scroll", lines: scroll });
                }
                s.changed = false;
                return s.screen;
            },
            info: (ctx, args) => {
                const s = sessions.get(args[0]);
                return s ? toValue({ ...s.info, changed: s.changed }) : null;
            },
            resize: (ctx, args) => {
                const cols = number(args[1], 0), rows = number(args[2], 0);
                if (cols < 2 || rows < 2 || !order(args[0], { op: "resize", cols, rows })) return false;
                Object.assign(sessions.get(args[0]).info, { cols, rows });
                return true;
            },
            close: (ctx, args) => {
                if (!sessions.has(args[0])) return false;
                send({ op: "close", id: args[0] });
                sessions.delete(args[0]);
                if (!sessions.size && socket?.readyState === 1) { const ws = socket; socket = null; ws.close(1000); }
                return true;
            },
        };
    },
};
