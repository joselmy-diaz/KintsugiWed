// Vuelve a cargar la página al guardar uno de sus .pz (host/src/reload.c). Va también en
// la que dice que el programa no compila: así se recupera al arreglarlo.

/** address: dónde se espera; since: cuándo se hizo esta página (lo dice el servidor). */
export function reload(address, since) {
    let events = null;
    const open = () => {
        if (events && events.readyState !== EventSource.CLOSED) return;
        events = new EventSource(`${address}?since=${since}`);
        // La misma dirección, con lo de detrás de ? y de #.
        events.addEventListener("reload", () => { close(); location.reload(); });
    };
    const close = () => { events?.close(); events = null; };
    // Una pestaña que no se ve no ocupa una conexión; al volver, `since` dice si cambió algo.
    const seen = () => (document.hidden ? close() : open());
    document.addEventListener("visibilitychange", seen);
    addEventListener("pagehide", close);
    addEventListener("pageshow", seen);
    seen();
}
