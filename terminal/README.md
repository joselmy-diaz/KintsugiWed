# La terminal en el navegador

El plugin `terminal` para la VM web: los programas que lo usan (`terminal.pz` y
`terminal-tabs.pz` de Trama) funcionan sin cambios. La shell corre en esta
máquina y la página la dibuja.

```sh
node bin/kintsugi-web.js ../Trama/examples/interfaces/terminal-tabs.pz --terminal --open
```

**Quien tenga la clave que imprime ejecuta lo que quiera con tu usuario.** Por eso
hay que pedirla con `--terminal`, solo escucha en `127.0.0.1`, la clave cambia en
cada arranque, la sesión acaba a las 12 h (`--hours`) y el WebSocket exige la
cookie, el `Origin` y el `Host` de la propia página. No es parte del demonio ni de
la pasarela. No lo pongas detrás de un proxy hacia la red.

| Archivo | Qué hace |
|---|---|
| `src/server.js` | El WebSocket y un proceso por conexión; lo carga `bin/kintsugi-web.js` |
| `src/bridge.pz` | Ese proceso: el plugin `terminal` de C manejado por líneas JSON |
| `src/index.js` | El plugin de la VM web (`host.terminal: {url}`) |

Necesita un `kintsugictl` con el plugin `terminal` (`--kintsugictl`). Sin servidor,
`terminal.open` da null y lo dice. `info` y `screen` dan lo último que llegó (cada
33 ms como mucho). El navegador se queda con Ctrl+T, Ctrl+W, Ctrl+N y Ctrl+Tab.

Prueba: `node terminal/tests/run_terminal.js [kintsugictl]` (CTest: `WebServer`).
