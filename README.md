# Kintsugi en la web

Lo que corre fuera del escritorio, en el navegador o detrás de un servidor:

| Carpeta | Qué es | Estado |
|---|---|---|
| [`vm/`](vm/README.md) | La VM en JavaScript: ejecuta el mismo `.kbc` que compila `kintsugictl`, en el navegador y en Node | Hecha |
| [`trama/`](trama/README.md) | Trama para el DOM: `trama.window`, `trama.element` y las utilidades de estilo como HTML y CSS | Hecha, sin el parser de `.trama` |
| [`karakuri/`](karakuri/README.md) | Karakuri para el navegador: los juegos 2D con WebGL 2 y su interfaz de Trama en HTML encima | Hecha |
| [`terminal/`](terminal/README.md) | El plugin `terminal` en una página: no hay terminal, y lo dice | Hecho |
| [`host/`](host/README.md) | `kintsugi-web`: el servidor de esas páginas en C, sin Node | Hecho |
| [`modules/`](modules/README.md) | La parte de un programa que corre en este equipo (`!# connect "./photos.pz"`): solo ve las carpetas que aceptas | Hecha |
| [`site/`](site/README.md) | Una página web entera en Kintsugi: páginas, configuración y funciones del servidor en un `site.pz` | Hecha |
| [`gateway/`](gateway/README.md) | `kintsugi-gateway`: WebSocket (con TLS) hacia el socket local del demonio, con tokens remotos firmados | Hecha |
| [`editores/vscode/`](editores/vscode/README.md) | Extensión de VS Code: colores, autocompletado y panel del demonio | Hecha |

## Compilar y probar

```sh
cmake --preset debug-asan && cmake --build --preset debug-asan && ctest --preset debug-asan
```

Hay presets `debug-asan`, `debug-tsan` y `release`. En C se compilan la pasarela
y `kintsugi-web`; la VM y Trama en JavaScript se usan tal cual, y sus pruebas
necesitan `node` y un `kintsugictl` compilado. Ese `kintsugictl` es
el de `~/Desktop/Kintsugi/out/build/release` (`-DKINTSUGICTL=...`; al lanzar las pruebas a
mano, `KINTSUGI_DIR`), con los plugins `trama`, `karakuri`, `http` y `process`:
`KINTSUGI_PLUGIN_PATH=carpeta:carpeta`.

## Hacer una página web

```sh
kintsugictl web --site site/example/site.pz --open   # site/README.md
```

## Ver un `.pz` en el navegador

El servidor es [`host/`](host/README.md), un programa en C; no hace falta Node:

```sh
kintsugictl web app.pz carpeta/ --open      # http://127.0.0.1:8090/app
kintsugictl web carpeta/ --apps             # y las apps instaladas (host/README.md)
```

Compila los programas al abrir la página (recargar enseña los cambios). La
primera vez se entra con la clave que imprime (`?key=...`); después basta la
dirección corta, hasta que el servidor se para o la sesión caduca. Esa primera vez se puede
elegir un nombre y una contraseña para entrar después sin la clave (`kintsugictl web user`). Cada navegador
tiene su sesión: en Kintsugi Settings, «Web sessions», se ve qué usa cada una, se
le quitan las apps, se cierra y se saca un enlace nuevo
(`host/src/sessions.c`). Escucha solo en 127.0.0.1. Las páginas
no usan WebSocket (`host/README.md`). Es para
esta máquina, no para publicar.
