// Una vista como HTML y CSS sin JavaScript: lo que da el servidor antes de que
// el programa arranque en la página (pendiente en host/: site/README.md). Sale de render.js, dibujado
// una vez por cada ancho (sm:, md:...) y tema; lo que cambia entre ellos va en
// @media, y los estilos repetidos, en una sola clase.

import { attributeVariant, attributeState } from "./markup.js";
import { renderHtml, rootCss } from "./render.js";

const TAG = /<([a-z][a-z0-9]*)((?: [a-z][a-z-]*(?:="[^"]*")?)*)>/g;

/** El HTML en trozos: el texto, y de cada etiqueta sus clases, su estilo y lo demás. */
function read(html) {
    const tags = [];
    const text = html.replace(TAG, (_, name, attributes) => {
        const tag = { name, classes: [], style: "" };
        tag.rest = attributes.replace(/ (class|style)="([^"]*)"/g, (__, which, value) => {
            if (which === "class") tag.classes = value.split(" ").filter(Boolean); else tag.style = value;
            return "";
        });
        tags.push(tag);
        return "\0";
    });
    return { text, tags };
}

/** variants: [{media, html, root}]. null si no solo cambian los estilos. */
function combine(variants) {
    const all = variants.map((v) => read(v.html)), [first] = all;
    for (const other of all) {
        if (other.text !== first.text || other.tags.some((t, i) => t.name !== first.tags[i].name || t.rest !== first.tags[i].rest)) return null;
    }
    const always = [], when = new Map(variants.map((v) => [v.media, []]));
    const rule = (selector, styles) => {
        if (styles.every((s) => s === styles[0])) { if (styles[0]) always.push(`${selector}{${styles[0]}}`); return; }
        styles.forEach((s, i) => { if (s) when.get(variants[i].media).push(`${selector}{${s}}`); });
    };
    rule("#trama", variants.map((v) => v.root));
    rule("html body", variants.map((v) => v.root.split(";").filter((p) => /^(background|color-scheme):/.test(p)).join(";")));
    const names = new Map();
    let at = 0;
    const html = first.text.replace(/\0/g, () => {
        const tag = first.tags[at], styles = all.map((v) => v.tags[at].style), key = styles.join("\0");
        const classes = new Set(all.flatMap((v) => v.tags[at].classes));
        at++;
        if (styles.some(Boolean)) {
            if (!names.has(key)) {
                names.set(key, `s${names.size}`);
                rule(`#trama .${names.get(key)}`, styles);   // con el id: gana a render.js, como style=
            }
            classes.add(names.get(key));
        }
        return `<${tag.name}${classes.size ? ` class="${[...classes].join(" ")}"` : ""}${tag.rest}>`;
    });
    const css = always.join("\n") + [...when].filter(([, rules]) => rules.length).map(([media, rules]) => `\n@media ${media}{${rules.join("")}}`).join("");
    if (/[<\0]/.test(css)) return null;
    return { html, css };
}

function widthsOf(node, found = new Set([0])) {
    for (const a of node.attrs ?? []) {
        if (a.name.includes(":") && !attributeState(a.name)) found.add(attributeVariant(a.name)?.width ?? 0);
    }
    for (const child of node.children ?? []) widthsOf(child, found);
    return found;
}

/**
 * {html, css} del documento. options: themes ([{scheme: null|"light"|"dark", theme}]),
 * value y url (los de renderHtml). El HTML va dentro de <div id="trama" class="trama-root">.
 */
export function staticHtml(doc, { themes, value, url }) {
    const widths = [...widthsOf(doc.root)].sort((a, b) => a - b);
    const variants = (list) => themes.flatMap(({ scheme, theme }) => list.map((min, i) => ({
        media: [scheme && `(prefers-color-scheme:${scheme})`, min > 0 && `(min-width:${min}px)`,
            i + 1 < list.length && `(max-width:${list[i + 1] - 0.02}px)`].filter(Boolean).join(" and ") || "all",
        html: renderHtml(doc, { theme, width: list.length > 1 ? Math.max(min, 1) : 1280, value, url, flow: true }).html,
        root: `${rootCss(theme)}width:100vw;height:100vh;`,
    })));
    return combine(variants(widths)) ?? combine(variants([0])) ?? combine(variants([0]).slice(0, 1));
}
