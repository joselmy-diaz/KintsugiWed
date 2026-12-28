# Lo que tienen las páginas

- `src/web.js`, el módulo `web` (`!# import "web"`): `web.go("/notes")`, `web.address()` (`{path, query, host}`) y
  `web.theme("light" | "dark" | "auto")`, que se recuerda en ese navegador.
- `src/reload.js`: volver a cargar la página al guardar (`host/README.md`).
- `plugin/`: lo que sabe el compilador de los módulos que solo existen en el navegador, y `place`, cuáles hay en él.
  `kintsugictl web` y `kintsugictl server` lo dan solos; `kintsugictl check` a solas dice que `web` no está
  instalado si no se le da `KINTSUGI_PLUGIN_PATH=site/plugin`.

Los sitios enteros (`site.pz`) son de KintsugiServer.
