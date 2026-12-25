// La ventana de una app que corre en la máquina, en toda la página. La app manda
// su documento y aquí se dibuja con HTML (html.js); si solo puede mandar píxeles
// (un Trama anterior), se pintan en un <canvas> (pixels.js).

const encoder = new TextEncoder(), decoder = new TextDecoder();
const MAX_MESSAGE = 4 << 20;               // más, y se cortaría la conexión (server.js)
const TEXT_BYTES = 31;                     // lo que cabe en TramaInput.text
const STYLE = `html,body{margin:0;height:100%;overflow:hidden;background:#15191f}
.end{position:fixed;inset:0;z-index:2000;display:grid;place-content:center;justify-items:center;gap:1em;background:#15191fdd;color:#e6e6e6;font:16px system-ui;text-align:center;padding:1em}
.end pre{color:#ff8a80;white-space:pre-wrap;max-width:50em;margin:0;text-align:left;font-size:13px}
.end button{font:inherit;padding:.6em 1.2em;border-radius:10px;border:1px solid #e2b23a;background:none;color:#e2b23a;cursor:pointer}.end a{color:#98a2b3}`;

/** Un mensaje: tipo, números (int32) y texto. */
export function message(type, numbers = [], text = "") {
    const tail = encoder.encode(text), data = new Uint8Array(1 + numbers.length * 4 + tail.length), view = new DataView(data.buffer);
    data[0] = type.charCodeAt(0);
    numbers.forEach((n, i) => view.setInt32(1 + i * 4, Math.round(n), true));
    data.set(tail, 1 + numbers.length * 4);
    return data;
}

/** El texto en trozos que caben en un mensaje, sin partir un carácter. */
export function chunks(text) {
    const out = [];
    let now = "", size = 0;
    for (const c of text) {
        const n = encoder.encode(c).length;
        if (size + n > TEXT_BYTES) { out.push(now); now = ""; size = 0; }
        now += c;
        size += n;
    }
    return now ? [...out, now] : out;
}

export function show({ name, title, icon, url }) {
    const make = (tag, more = {}, parent = document.body) => parent.appendChild(Object.assign(document.createElement(tag), more));
    make("style", { textContent: STYLE }, document.head);
    if (icon) make("link", { rel: "icon", href: icon }, document.head);
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    /** false si no cabe en un mensaje. */
    const send = (...m) => {
        const data = message(...m);
        if (data.length > MAX_MESSAGE) return false;
        if (socket.readyState === 1) socket.send(data);
        return true;
    };
    let problem = "", shown = null, kind = "";

    const resize = () => {
        const scale = Math.min(4, Math.max(0.5, devicePixelRatio || 1));
        send("S", [innerWidth, innerHeight, scale * 1000]);
    };
    socket.onopen = resize;
    addEventListener("resize", resize);

    /** Una app puede abrir una ventana de cada clase, una detrás de otra. */
    const use = async (wanted) => {
        if (kind === wanted) return;
        shown?.close(true);
        kind = wanted;
        shown = wanted === "html" ? (await import("./html.js")).html({ send }) : (await import("./pixels.js")).pixels({ title, make, send });
    };
    const receive = async (data) => {
        const view = new DataView(data), type = String.fromCharCode(view.getUint8(0));
        const text = () => decoder.decode(new Uint8Array(data, 1));
        if (type === "T") {
            document.title = text() || title;
            await shown?.message(type, view, data, text);
        }
        else if (type === "P") navigator.clipboard?.writeText(text()).catch(() => {});
        else if (type === "E") problem = text();
        else {
            if (type === "J") await use("html"); else if (type === "F") await use("pixels");
            await shown?.message(type, view, data, text);
        }
    };
    let turn = Promise.resolve();   // en orden, aunque haya que cargar un módulo
    const inTurn = (work) => { turn = turn.then(work).catch((e) => console.error(e)); };
    socket.onmessage = ({ data }) => inTurn(() => receive(data));
    socket.onclose = ({ reason }) => inTurn(() => {
        shown?.close();
        const end = make("div", { className: "end" });
        make("div", { textContent: problem ? `${title} could not open` : reason === "the app closed" ? `${title} was closed` : reason || "The connection was lost" }, end);
        if (problem) make("pre", { textContent: problem }, end);
        make("button", { textContent: "Open again", onclick: () => location.reload() }, end).focus();
        make("a", { href: "/", textContent: "All the programs" }, end);
    });
    return { name, socket };
}
