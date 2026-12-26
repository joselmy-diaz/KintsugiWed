// Lo ya calculado que se vuelve a usar en el dibujo siguiente. Guarda como mucho
// dos tandas de `max`: al llenarse una, se va lo que no se usó desde la anterior.
export class Recent {
    constructor(max) { this.max = max; this.now = new Map(); this.before = new Map(); }

    get(key) {
        const value = this.now.get(key);
        if (value !== undefined) return value;
        const old = this.before.get(key);
        if (old !== undefined) this.set(key, old);
        return old;
    }

    set(key, value) {
        if (this.now.size >= this.max) { this.before = this.now; this.now = new Map(); }
        this.now.set(key, value);
        return value;
    }
}
