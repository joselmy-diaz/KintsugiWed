# kintsugi-web

El servidor de las páginas de Kintsugi, en C y sin Node: programas `.pz`, sus módulos
(`modules/README.md`), sitios enteros (`--site`, `site/README.md`) y las apps
instaladas. Solo necesita OpenSSL (libcrypto) y `kintsugictl`.

```sh
cmake --preset release
cmake --build --preset release --target kintsugi-web
sudo cmake --install out/build/release --component kintsugi-web --prefix /usr/local

kintsugi-web --apps                # imprime el enlace
kintsugictl web link               # el enlace otra vez
```

`--apps` abre las apps instaladas (`kintsugictl install`). Si su código compila para el
navegador, corren allí: `kintsugictl` lo copia en `~/.local/share/kintsugi/apps/NOMBRE/`, su
dirección es `/_app/NOMBRE/...`, y sus módulos corren en este equipo sin preguntar otra vez
(se aceptaron al instalarla). Las que usan `fs`, `ffi`... fuera de un módulo no se abren, y
la página dice por qué.

`--computer` deja que las páginas usen los módulos que piden el equipo entero
(`!# permission computer`, en `modules/README.md`).

## Sin WebSocket

Todo va por peticiones HTTP: el programa corre en el navegador y solo pide a sus módulos.
El servidor rechaza cualquier WebSocket y la página lleva una regla (`connect-src`) con la
que el navegador tampoco abre otros. Por eso en una página no hay terminal ni
`daemon.connect`, y los dos lo dicen. Prueba: `WebNoSockets`. La pasarela (`gateway/`) es
aparte: la usan los programas nativos.

## El código de las páginas, bajado

La VM web, Trama y lo demás van por partes (`vm`, `trama`, `terminal`, `site`, `karakuri`...).
El servidor puede bajarlas él mismo, cada una cuando una página la pide:

```sh
KINTSUGI_WEB_URL=https://example.com/kintsugi-web/ kintsugi-web app.pz --open
cmake --preset release -DKINTSUGI_WEB_URL=https://... -DKINTSUGI_WEB_BUNDLE=OFF   # solo el binario
```

- Esa dirección es una copia de esta carpeta. Todavía no hay ninguna publicada.
- El binario lleva la huella (SHA-256) de cada archivo: uno cambiado no se usa. Por eso la
  copia tiene que ser la de la misma versión.
- Lo baja `host/get.pz`, un programa de Kintsugi con el plugin `http`, y queda en
  `~/.local/share/kintsugi-web/<versión>/`. `src/parts.c` lo comprueba. Prueba: `WebDownload`.

Instala `bin/kintsugi-web` y el código de las páginas en `share/kintsugi-web/`. Sin
instalar usa el de este proyecto; `KINTSUGI_WEB_DIR` elige otra carpeta.

**Falta el primer HTML de `--site`**: la página llega vacía y se dibuja al arrancar el
programa en el navegador. Sin JavaScript no se ve, y a los buscadores les cuesta más.

- `site.pz` corre en su proceso y habla por líneas (`src/worker.c`): la configuración y la
  `api` las lleva `site/server/bridge.pz`, y las rutas, páginas y archivos, `src/site.c`.
- Los módulos usan lo mismo: un proceso `kintsugictl module serve` cada uno (`src/modules.c`). La sesión de quien
  entra en una app (`accounts`) va en la cookie `kintsugi-user-PUERTO`; quién es lo sabe ese proceso, no el servidor.
- **Quien tenga el enlace usa el equipo como tú.** Solo escucha en 127.0.0.1, y se
  comprueban la sesión, el `Host` y el `Origin` (`src/sessions.c`, `src/modules.c`).
- Un hilo por conexión.
- El navegador guarda los archivos (`respond_file`, `src/http.c`): las imágenes se enseñan
  sin volver a esperarlas y el código se pregunta siempre (304 si es el mismo). Las páginas,
  el `.kbc` y los módulos, nunca. Las imágenes de una app instalada llevan su versión en la
  dirección (`?v=`, `version_of` en `src/pages.c`): no se vuelve a preguntar por ellas hasta reinstalarla. Prueba: `WebCache`.

- `/_login` y `/_account` (`src/account.c`): entrar con nombre y contraseña, crear la primera cuenta y salir. Las
  contraseñas las comprueba `kintsugictl web user check --stdin`, de una en una; aquí se cuentan los fallos.

Pruebas: `WebHost` (páginas, apps y sesiones), `WebLogin` (entrar con contraseña; vale también para `serve/`: `node host/tests/login.js kintsugictl serve/kintsugi-web`), `WebCache`, `WebNoSockets` y `WebDownload`, en
`tests/`; y `WebModules` y `WebHostSite`, las de `modules/` y `site/` con este servidor. Node solo hace falta para pasarlas.
