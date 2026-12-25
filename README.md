# Kintsugi en la web

Lo que corre fuera del escritorio, en el navegador o detrás de un servidor:

| Carpeta | Qué es | Estado |
|---|---|---|
| [`vm/`](vm/README.md) | La VM en JavaScript: ejecuta el mismo `.kbc` que compila `kintsugictl`, en el navegador y en Node | Hecha |
| [`trama/`](trama/README.md) | Trama para el DOM: `trama.window`, `trama.element` y las utilidades de estilo como HTML y CSS (el mismo que TramaWeb) | Hecha, sin el parser de `.trama` |
| [`karakuri/`](karakuri/README.md) | Karakuri para el navegador: los juegos 2D con WebGL 2 y su interfaz de Trama en HTML encima | Hecha |
| [`terminal/`](terminal/README.md) | La terminal en el navegador: el plugin `terminal` y su servidor (una shell de esta máquina, solo en 127.0.0.1) | Hecha |
| [`screen/`](screen/README.md) | Las apps instaladas en la página: corren en esta máquina, sin ventana (`--apps`) | Hecha |
| [`host/`](host/README.md) | `kintsugi-web`: el servidor de esas páginas en C, sin Node (menos `--site`) | Hecho |
| [`site/`](site/README.md) | Una página web entera en Kintsugi: páginas, configuración y funciones del servidor en un `site.pz` | Hecha |
| [`gateway/`](gateway/README.md) | `kintsugi-gateway`: WebSocket (con TLS) hacia el socket local del demonio, con tokens remotos firmados | Hecha |
| [`server/`](server/README.md) | TramaWeb: sirve un documento `.trama` (el servidor ejecuta Trama en C y el navegador solo dibuja) | Hecho |
| [`editores/vscode/`](editores/vscode/README.md) | Extensión de VS Code: colores, autocompletado y panel del demonio | Hecha |

## Compilar y probar

```sh
cmake --preset debug-asan && cmake --build --preset debug-asan && ctest --preset debug-asan
```

Hay presets `debug-asan`, `debug-tsan` y `release`. En C se compilan la pasarela
y TramaWeb; la VM y Trama en JavaScript se usan tal cual, y sus pruebas
necesitan `node` y un `kintsugictl` compilado. Los otros proyectos se buscan en
`../Trama` y `~/Desktop/Kintsugi` (`-DTRAMA_DIR=...`, `-DKINTSUGICTL=...`; al
lanzar las pruebas a mano, `KINTSUGI_DIR`).

## Hacer una página web

```sh
node bin/kintsugi-web.js --site site/example/site.pz --open   # site/README.md
```

## Ver un `.pz` en el navegador

Con el servidor nativo ([`host/`](host/README.md)) no hace falta Node:

```sh
kintsugi-web app.pz carpeta/ --open
kintsugi-web --apps --terminal
```

Con el de Node, que además tiene `--site`, las mismas opciones:

```sh
node bin/kintsugi-web.js app.pz carpeta/ --open      # http://127.0.0.1:8090/app
node bin/kintsugi-web.js terminal.pz --terminal      # con una shell (terminal/README.md)
node bin/kintsugi-web.js --server app.pz carpeta/    # app.pz corre en este equipo; el navegador enseña su interfaz
node bin/kintsugi-web.js carpeta/ --apps             # y las apps instaladas (screen/README.md)
```

Compila los programas al abrir la página (recargar enseña los cambios). La
primera vez se entra con la clave que imprime (`?key=...`); después basta la
dirección corta, hasta que el servidor se para o la sesión caduca. Cada navegador
tiene su sesión: en Kintsugi Settings, «Web sessions», se ve qué usa cada una, se
le quita la terminal, las apps o el demonio, se cierra y se saca un enlace nuevo
(`bin/sessions.js`). Escucha solo en 127.0.0.1. Con
`KINTSUGI_REMOTE` y `KINTSUGI_REMOTE_TOKEN`, las páginas usan ese demonio
(la pasarela necesita `--origin http://127.0.0.1:8090` o ninguno). Es para
esta máquina, no para publicar.

La diferencia entre `server/` y `vm/` + `trama/`: con TramaWeb el programa
corre en el servidor y la página es una vista; con la VM web el `.kbc`
corre dentro del navegador, sin servidor (salvo para hablar con un demonio,
a través de la pasarela).
