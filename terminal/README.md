# El plugin `terminal` en una página

En el navegador no hay terminal. `src/index.js` tiene las mismas funciones que el plugin
de C (KintsugiPlugins/`terminal`), para que un programa que también la usa, como un editor,
corra en una página: `terminal.open` da null y lo dice, y las demás dan false o null.

Prueba: `WebNoSockets` (`host/tests/no_sockets.js`).
