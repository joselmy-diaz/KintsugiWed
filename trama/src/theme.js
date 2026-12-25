// Temas y colores de Trama (Trama/src/theme.c) en JavaScript.
//
// Un color es [r, g, b, a] con canales de 0 a 255 (como Clay_Color). Un tema
// tiene los colores base de un preset, los que se derivan de ellos y los
// tamaños de texto. Se puede pedir por nombre ("nord"), con un objeto de
// claves ({preset: "nord", primary: "#ff8800"}) o con el texto de un
// archivo .conf (preset = nord, primary = #ff8800).

const BASE = ["canvas", "text", "muted", "surface", "primary", "secondary", "accent",
    "success", "warning", "danger", "border"];

const DERIVED = ["input_background", "input_text", "input_placeholder", "input_border",
    "input_border_focused", "selection", "separator", "rect", "button", "button_hover",
    "button_pressed", "button_text", "scroll_track", "scroll_thumb", "context_background",
    "context_header", "context_highlight", "context_text", "context_text_hover",
    "inspector_background", "inspector_title", "inspector_line"];

export const COLOR_FIELDS = [...BASE, ...DERIVED];

const SIZE_FIELDS = ["text_size", "button_text_size", "input_text_size", "context_header_size",
    "context_item_size", "inspector_title_size", "inspector_line_size"];

const C = (r, g, b) => [r, g, b, 255];

// Mismo orden de campos que BASE.
export const PRESETS = {
    "default": [C(18, 20, 23), C(240, 243, 247), C(170, 180, 192), C(32, 40, 51), C(46, 139, 255),
        C(52, 65, 85), C(139, 92, 246), C(34, 197, 94), C(245, 158, 11), C(239, 68, 68), C(52, 65, 85)],
    "dracula": [C(40, 42, 54), C(248, 248, 242), C(189, 147, 249), C(68, 71, 90), C(189, 147, 249),
        C(90, 95, 125), C(255, 121, 198), C(80, 250, 123), C(241, 250, 140), C(255, 85, 85), C(98, 114, 164)],
    "nord": [C(46, 52, 64), C(236, 239, 244), C(216, 222, 233), C(59, 66, 82), C(136, 192, 208),
        C(76, 86, 106), C(129, 161, 193), C(163, 190, 140), C(235, 203, 139), C(191, 97, 106), C(76, 86, 106)],
    "tokyo-night": [C(26, 27, 38), C(192, 202, 245), C(169, 177, 214), C(36, 40, 59), C(122, 162, 247),
        C(54, 60, 90), C(187, 154, 247), C(158, 206, 106), C(224, 175, 104), C(247, 118, 142), C(65, 72, 104)],
    "catppuccin-mocha": [C(30, 30, 46), C(205, 214, 244), C(166, 173, 200), C(49, 50, 68), C(137, 180, 250),
        C(69, 71, 90), C(203, 166, 247), C(166, 227, 161), C(249, 226, 175), C(243, 139, 168), C(88, 91, 112)],
    "solarized-dark": [C(0, 43, 54), C(147, 161, 161), C(131, 148, 150), C(7, 54, 66), C(38, 139, 210),
        C(24, 80, 96), C(108, 113, 196), C(133, 153, 0), C(181, 137, 0), C(220, 50, 47), C(88, 110, 117)],
    "light": [C(246, 247, 249), C(24, 28, 34), C(100, 110, 124), C(255, 255, 255), C(37, 99, 235),
        C(221, 227, 236), C(124, 58, 237), C(22, 163, 74), C(217, 119, 6), C(220, 38, 38), C(214, 219, 227)],
    "catppuccin-latte": [C(239, 241, 245), C(76, 79, 105), C(92, 95, 119), C(230, 233, 239), C(30, 102, 245),
        C(204, 208, 218), C(136, 57, 239), C(64, 160, 43), C(223, 142, 29), C(210, 15, 57), C(188, 192, 204)],
    "solarized-light": [C(253, 246, 227), C(59, 80, 88), C(101, 123, 131), C(238, 232, 213), C(38, 139, 210),
        C(215, 205, 175), C(108, 113, 196), C(133, 153, 0), C(181, 137, 0), C(220, 50, 47), C(147, 161, 161)],
};

export const MIN_CONTRAST = 3.0;
export const READABLE_CONTRAST = 4.5;

// ---------------------------------------------------------------- colores

const f = Math.fround;
const channel = (c) => { const n = c / 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; };
const luminance = (c) => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);

export function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Hacia el blanco (amount > 0) o el negro (< 0). */
export function adjust(color, amount) {
    const target = amount > 0 ? 255 : 0, s = Math.abs(amount);
    return [f(color[0] + (target - color[0]) * s), f(color[1] + (target - color[1]) * s),
        f(color[2] + (target - color[2]) * s), color[3]];
}

/** `top` encima de `bottom` (el resultado es opaco). */
export function over(top, bottom) {
    const a = top[3] / 255;
    return [f(top[0] * a + bottom[0] * (1 - a)), f(top[1] * a + bottom[1] * (1 - a)),
        f(top[2] * a + bottom[2] * (1 - a)), 255];
}

export function parseHexColor(text) {
    if (typeof text !== "string" || text[0] !== "#" || (text.length !== 7 && text.length !== 9)) return null;
    if (!/^#[0-9a-fA-F]+$/.test(text)) return null;
    let value = parseInt(text.slice(1), 16);
    if (text.length === 7) value = value * 256 + 0xff;
    return [Math.floor(value / 2 ** 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

// ---------------------------------------------------------------- temas

export class Theme {
    constructor() {
        this.colors = {};
        this.sizes = {
            text_size: 24, button_text_size: 16, input_text_size: 16, context_header_size: 13,
            context_item_size: 13, inspector_title_size: 15, inspector_line_size: 12,
        };
        this.font = "";
        this.applyPreset("default");
    }

    /** Un tema por nombre, objeto de claves o texto de un .conf. Lanza Error si no vale. */
    static from(spec) {
        const theme = new Theme();
        if (spec === null || spec === undefined || spec === "") return theme;
        if (typeof spec === "string" && !spec.includes("=") && !spec.includes("\n")) {
            if (!theme.applyPreset(spec)) throw new Error(`unknown theme '${spec}'`);
            return theme;
        }
        const entries = typeof spec === "string" ? parseConf(spec) : Object.entries(spec);
        theme.applySettings(entries);
        return theme;
    }

    applyPreset(name) {
        const preset = Object.prototype.hasOwnProperty.call(PRESETS, name) ? PRESETS[name] : null;
        if (!preset) return false;
        BASE.forEach((key, i) => { this.colors[key] = preset[i].slice(); });
        this.derive();
        return true;
    }

    /** Como apply_file: preset, luego base y tamaños, luego derivados. */
    applySettings(entries) {
        for (const [key, value] of entries) {
            if (key === "preset" && !this.applyPreset(String(value))) throw new Error(`unknown preset '${value}'`);
        }
        for (const pass of [0, 1]) {
            if (pass === 1) this.derive();
            for (const [key, raw] of entries) {
                if (key === "preset") continue;
                const value = String(raw);
                const index = COLOR_FIELDS.indexOf(key);
                const derived = index >= BASE.length;
                if (index >= 0) {
                    const color = parseHexColor(value);
                    if (!color) throw new Error(`invalid color '${key}' in the theme`);
                    if (derived === (pass === 1)) this.colors[key] = color;
                } else if (SIZE_FIELDS.includes(key)) {
                    const size = Number(value);
                    if (!(size >= 1 && size <= 256)) throw new Error(`invalid size '${key}' in the theme`);
                    if (pass === 0) this.sizes[key] = size;
                } else if (["font", "font_mono", "font_bold", "font_icons"].includes(key)) {
                    if (pass === 0 && key === "font") this.font = value;   // las demás, las del navegador
                } else {
                    throw new Error(`invalid key '${key}' in the theme`);
                }
            }
        }
    }

    derive() {
        const c = this.colors, p = c.primary;
        c.input_background = c.surface;
        c.input_text = c.text;
        c.input_placeholder = c.muted;
        c.input_border = c.border;
        c.input_border_focused = p;
        c.selection = [p[0], p[1], p[2], 160];
        c.separator = c.border;
        c.rect = p;
        c.button = p;
        c.button_hover = [f(p[0] + (255 - p[0]) * f(0.12)), f(p[1] + (255 - p[1]) * f(0.12)),
            f(p[2] + (255 - p[2]) * f(0.12)), p[3]];
        c.button_pressed = [f(p[0] * f(0.84)), f(p[1] * f(0.84)), f(p[2] * f(0.84)), p[3]];
        c.button_text = contrast(c.text, p) >= contrast(c.canvas, p) ? c.text : c.canvas;
        c.scroll_track = [c.surface[0], c.surface[1], c.surface[2], 180];
        c.scroll_thumb = c.muted;
        c.context_background = c.surface;
        c.context_header = c.text;
        c.context_highlight = c.secondary;
        c.context_text = c.text;
        c.context_text_hover = c.accent;
        c.inspector_background = [c.surface[0], c.surface[1], c.surface[2], 240];
        c.inspector_title = c.text;
        c.inspector_line = c.muted;
    }

    resolve(name) {
        if (name === "input") name = "input_background";
        if (name === "white") return [255, 255, 255, 255];
        if (name === "black") return [0, 0, 0, 255];
        if (name === "transparent") return [0, 0, 0, 0];
        return COLOR_FIELDS.includes(name) ? this.colors[name].slice() : null;
    }

    /** "primary", "#rrggbb[aa]" o cualquiera con opacidad: "primary/50". */
    parseColor(text) {
        if (typeof text !== "string") return null;
        const slash = text.indexOf("/");
        let base = text;
        if (slash >= 0) {
            if (slash >= 64) return null;
            base = text.slice(0, slash);
        }
        const color = base[0] === "#" ? parseHexColor(base) : this.resolve(base);
        if (!color || slash < 0) return color;
        const percentText = text.slice(slash + 1);
        if (!/^[ \t]*[+-]?\d+$/.test(percentText)) return null;
        const percent = Number(percentText);
        if (percent < 0 || percent > 100) return null;
        color[3] = f(color[3] * percent / 100);
        return color;
    }

    /** El color del texto, cambiado si no se leería sobre `background`. */
    readable(text, background) {
        if (background[3] < 255) background = over(background, this.colors.canvas);
        const seen = over(text, background);
        if (contrast(seen, background) >= MIN_CONTRAST) return text;
        const lighter = contrast([255, 255, 255, 255], background) >= contrast([0, 0, 0, 255], background);
        seen[3] = 255;
        let result = seen;
        for (let step = 1; step <= 20; step++) {
            result = adjust(seen, f((lighter ? 0.05 : -0.05) * step));
            if (contrast(result, background) >= READABLE_CONTRAST) break;
        }
        return result;
    }
}

function parseConf(text) {
    const entries = [];
    text.split("\n").forEach((line, i) => {
        const content = line.trim();
        if (!content || content[0] === "#" || content[0] === ";") return;
        const equals = content.indexOf("=");
        if (equals < 0) throw new Error(`invalid theme line ${i + 1}`);
        entries.push([content.slice(0, equals).trim(), content.slice(equals + 1).trim()]);
    });
    return entries;
}

export const PRESET_NAMES = Object.keys(PRESETS);

// Sombras (trama_shadow_preset en theme.c): [offset_y, blur, spread, alfa].
const SHADOWS = {
    none: [0, 0, 0, 0], sm: [1, 2, 0, 0.15], base: [1, 3, 0, 0.2], md: [4, 6, -1, 0.25],
    lg: [10, 15, -3, 0.3], xl: [20, 25, -5, 0.35], "2xl": [25, 50, -12, 0.5],
};
/** {offsetY, blur, spread, alpha} de shadow="md", o null si no existe. */
export function shadowPreset(name) {
    if (!Object.prototype.hasOwnProperty.call(SHADOWS, name)) return null;
    const [offsetY, blur, spread, alpha] = SHADOWS[name];
    return { offsetY, blur, spread, alpha };
}
