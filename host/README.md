# kintsugi-web

Un servidor pequeño, en C, para probar programas `.pz` en el navegador y para exportarlos. Solo necesita
`kintsugictl`: ni Node ni ninguna biblioteca.

```sh
kintsugictl web app.pz --open         # http://127.0.0.1:8090/app
kintsugictl web carpeta/              # todos los .pz de la carpeta
kintsugictl web app.pz --port 0       # un puerto libre
```

Es solo para este equipo y para probar: escucha en 127.0.0.1, no hay clave ni sesiones, y no da más que esos
programas y los archivos de su carpeta (nada oculto, ni enlaces que salgan de ella). Mientras está abierto, otro
usuario del equipo también puede leerlos. **Módulos (`!# connect`), sitios, cuentas y apps instaladas son de
`kintsugictl server`**, de KintsugiServer; un programa con módulos lo dice en su página.

- `Host` tiene que ser `127.0.0.1` o `localhost`, y otro sitio no puede cargar nada de aquí (`Sec-Fetch-Site`).
- Los archivos de un programa llegan sin permisos (`Content-Security-Policy: sandbox`) y con `ETag`.
- No hay WebSocket: el servidor los rechaza y la página lleva una regla (`connect-src`) para que el navegador
  tampoco abra otros. Por eso en una página no hay terminal ni `daemon.connect`, y los dos lo dicen (`WebNoSockets`).
- Un hilo por conexión.

## La página se carga sola al guardar

Con la página abierta, guardar un `.pz` la vuelve a cargar, en la misma dirección. No hay que activarlo.

- Cuentan el programa, lo que incluye o importa y su `project.pz`; no las imágenes ni los `.trama`.
- Si no compila, la página enseña el error y vuelve cuando lo arreglas.
- Es una carga normal: lo que el programa tenía en variables se pierde.

La página deja una petición abierta (Server-Sent Events) en `/PROGRAMA/_reload`, y su hilo espera a que el sistema
avise (inotify): nadie pregunta cada poco. Una pestaña oculta o cerrada suelta su hilo; esperan 48 como mucho. Qué
archivos son lo dice `kintsugictl module sources`. El código, en `src/reload.c` y `site/src/reload.js`, que usa
también KintsugiServer. Prueba: `WebReload`.

## Una app en un servidor de archivos

```sh
kintsugictl web app.pz --export folder                 # una carpeta para GitHub Pages, nginx...
kintsugictl web app.pz --export folder --with images   # con más archivos de la app
```

- Es para programas sin módulos: uno con `!# connect` no se exporta, y dice cuáles conecta.
- Lleva `index.html`, el programa compilado (`app.kbc`), el código de las páginas que usa (`kintsugi-web/`) y los
  archivos que el programa nombra enteros (`"assets/logo.svg"`). Los de `"images/{n}.png"` no se
  saben: avisa, y se añaden con `--with`. Al acabar enseña la lista, porque la carpeta es pública.
- No lleva el `.pz`, lo oculto, lo que apunta fuera de la carpeta de la app ni el `.map`, que tiene las rutas de tu
  equipo (los errores salen sin su línea). Sí se puede leer lo que hay en el `.kbc`: nada de claves.
- El icono de la pestaña es el `!# icon` de su `project.pz` (`kintsugi-web/icon.svg` o `.png`).
- Vale dentro de una subcarpeta. Abrir `index.html` desde el disco no funciona: los navegadores no cargan módulos con `file://`.
- Solo escribe en una carpeta nueva, vacía o de otra exportación, y no borra lo que sobre de la anterior.

El código, en `src/export.c`. Pruebas: `WebExport` y, en un navegador, `WebTramaDom`.

## Instalar

```sh
cmake --preset release && cmake --build --preset release
sudo cmake --install out/build/release --prefix /usr/local
```

Instala la orden `kintsugictl web` (`kintsugi-web.plugin` y el programa, en `lib/kintsugi/plugins/`) y el código de las
páginas en `share/kintsugi-web/`, el mismo que da KintsugiServer. Sin instalar, la orden se usa con
`KINTSUGI_PLUGIN_PATH=out/build/PRESET/plugins`, y el código es el de este proyecto. `KINTSUGI_WEB_DIR` elige otra
carpeta.

Pruebas, en `tests/`: `WebHost`, `WebExport`, `WebReload` y `WebNoSockets`. Node solo hace falta para pasarlas.
