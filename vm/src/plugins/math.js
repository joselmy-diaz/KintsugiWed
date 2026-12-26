// Plugin math (kit/vm/plugins/math.c). Los redondeos y min/max devuelven
// enteros cuando el resultado no tiene decimales, como en C.

const num = (args, i) => (typeof args[i] === "number" ? args[i] : 0);
const one = (f) => (ctx, args) => f(num(args, 0));
/** round de C: las mitades hacia fuera (Math.round(-2.5) daría -2). */
const roundAway = (x) => (x < 0 ? -Math.round(-x) : Math.round(x));
const zero = (x) => (Object.is(x, -0) ? 0 : x);

function extreme(args, wantMax) {
    if (args.length === 1 && Array.isArray(args[0])) args = args[0];
    if (args.length === 0) return null;
    let best = num(args, 0);
    for (let i = 1; i < args.length; i++) {
        const x = num(args, i);
        if (wantMax ? x > best : x < best) best = x;
    }
    return best;
}

export default {
    name: "math",
    functions: {
        sin: one(Math.sin), cos: one(Math.cos), tan: one(Math.tan),
        asin: one(Math.asin), acos: one(Math.acos), atan: one(Math.atan),
        sqrt: one(Math.sqrt), exp: one(Math.exp), log: one(Math.log),
        abs: one(Math.abs),
        floor: one((x) => zero(Math.floor(x))),
        ceil: one((x) => zero(Math.ceil(x))),
        round: one((x) => zero(roundAway(x))),
        atan2: (ctx, args) => Math.atan2(num(args, 0), num(args, 1)),
        pow: (ctx, args) => Math.pow(num(args, 0), num(args, 1)),
        hypot: (ctx, args) => Math.hypot(num(args, 0), num(args, 1)),
        min: (ctx, args) => extreme(args, false),
        max: (ctx, args) => extreme(args, true),
        clamp: (ctx, args) => {
            const x = num(args, 0), lo = num(args, 1), hi = num(args, 2);
            return x < lo ? lo : x > hi ? hi : x;
        },
        // Enteros de 32 bits con signo.
        bit_and: (ctx, args) => num(args, 0) & num(args, 1),
        bit_or: (ctx, args) => num(args, 0) | num(args, 1),
        bit_xor: (ctx, args) => num(args, 0) ^ num(args, 1),
        bit_not: (ctx, args) => ~num(args, 0),
        shift_left: (ctx, args) => num(args, 0) << num(args, 1),
        shift_right: (ctx, args) => num(args, 0) >> num(args, 1),
        pi: () => Math.PI,
        random: () => Math.random(),
    },
};
