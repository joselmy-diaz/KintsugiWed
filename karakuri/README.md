# Karakuri en el navegador

El plugin `karakuri` para la VM web: un juego `.pz` corre dentro de la página, sin
cambiarlo. El juego se pinta con WebGL 2 en un `<canvas>` y la interfaz de Trama
(marcador, botones) va encima en HTML.

```sh
node bin/kintsugi-web.js ../Karakuri/examples --open     # http://127.0.0.1:8090/particles
```

- `src/index.js`: las funciones, las mismas que las de C (`Karakuri/README.md`, que es
  quien manda), y la ventana.
- `src/stage.js`: el `<canvas>`, el teclado y el ratón (o el dedo).
- `src/remote.js`: un juego que corre en el servidor (`--server`, `screen/README.md`): pinta
  la lista de sprites que manda el plugin de C.
- `src/batch.js`: las imágenes, la lista de sprites y WebGL.
- `src/timing.js`: los pasos fijos y las teclas.

Se engancha a `trama.window` como en C: `openView` (`trama/src/index.js`) admite una
capa debajo de la interfaz. La página solo carga este código si el programa usa
`karakuri`, y no hace falta el plugin de C para compilarlo (`site/plugin/karakuri.plugin`).

## Qué cambia

- La ventana es la página: el mundo del juego se amplía para llenarla (`fit`).
- `karakuri.image` espera a que la imagen llegue: antes de `karakuri.window`, no dentro
  de `update` o `draw`.
- `vsync` no cuenta: el ritmo es el de la pantalla. Con la pestaña oculta, el juego se para.
- La VM en JavaScript es bastante más lenta que la de C: un juego que mueve miles de cosas
  una a una tiene que mover menos (`particles.pz` se ajusta solo).
- Un juego que use otras cosas de la máquina (`fs`, `parallel`) no va así: `worm.pz` se abre con `--server`.
- Sin WebGL 2 (aceleración por hardware apagada), la página lo dice y no abre el juego.

Prueba: `tests/run_karakuri.js`, con los juegos de prueba y los ejemplos de Karakuri.
