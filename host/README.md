# kintsugi-web

El servidor de las páginas de Kintsugi, en C: hace lo mismo que
`node bin/kintsugi-web.js`, con las mismas opciones, direcciones y control, pero
sin Node. Solo necesita OpenSSL (libcrypto) y `kintsugictl`; para `--terminal`, el
plugin `terminal`, y para las apps, `trama`.

```sh
cmake --preset release
cmake --build --preset release --target kintsugi-web
sudo cmake --install out/build/release --component kintsugi-web --prefix /usr/local

kintsugi-web --apps --terminal     # imprime el enlace
kintsugictl web link               # el enlace otra vez
```

Instala `bin/kintsugi-web` y el código de las páginas en `share/kintsugi-web/`. Sin
instalar usa el de este proyecto; `KINTSUGI_WEB_DIR` elige otra carpeta.

**Falta `--site`** (páginas con `site.pz`): dibuja la primera vista con la VM en
JavaScript, así que sigue con Node.

- **Quien tenga el enlace usa el equipo como tú.** Solo escucha en 127.0.0.1, y se
  comprueban la sesión, el `Host` y el `Origin` (`src/sessions.c`, `src/stream.c`).
- Un hilo por conexión; hasta 8 terminales y 8 apps a la vez.
- La terminal la lleva `terminal/src/bridge_host.pz`, un proceso por página.
- El WebSocket es el de la pasarela (`gateway/src/websocket.c`).

Pruebas: `WebHost`, que es `terminal/tests/run_terminal.js` con este servidor.
Node solo hace falta para pasarla.
