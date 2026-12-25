# Las apps instaladas, en el navegador

`node bin/kintsugi-web.js --apps`: la portada enseña las apps que instaló
`kintsugictl install` y cada una se abre en la página, `http://127.0.0.1:8090/NAME`
(`/_app/NAME` si un programa `.pz` de los dados se llama igual).

La app corre **en esta máquina**, con tu usuario, sus permisos y sus plugins
(`fs`, `dbus`, `terminal`...), pero sin abrir ventana: manda su **documento** y el navegador lo dibuja
con HTML (botones, campos, texto que se selecciona y se busca, el tema de la
app), con el mismo código que un `.pz` de la web. Lo que se pulsa o se escribe
vuelve a la app. Las apps con un Trama anterior salen en un `<canvas>`, con sus
píxeles. Es lo contrario de un `.pz` normal, que corre dentro del navegador (`vm/` + `trama/`).

- `src/server.js`: un proceso por página, con `kintsugictl --app NAME` (la versión
  instalada, sin reinstalar aunque tenga `!# dev`). Le da un socket en
  `TRAMA_REMOTE_FD` y pasa los mensajes al WebSocket `/_screen/NAME`.
- `src/page.js`: la página; carga una de las dos según lo primero que llega:
  `src/html.js` (el documento, con `trama/src/render.js` y `dom.js`) o
  `src/pixels.js` (un `<canvas>` y un campo oculto para escribir).
- El otro lado y los mensajes: en Trama, `bindings/kintsugi/include/tk_remote.h`
  (documento) y `src/backend_remote.c` (píxeles).

Necesita un Trama con esos dos. Sin instalarlo, el de una carpeta:

```sh
KINTSUGI_PLUGIN_PATH=../Trama/out/build/release/plugins node bin/kintsugi-web.js --apps
```

## Un programa sin instalar: `--server`

```sh
KINTSUGI_PLUGIN_PATH=../Trama/out/build/release/plugins:../Karakuri/out/build/release/plugins \
    node bin/kintsugi-web.js --server ../Karakuri/examples/worm.pz ../Karakuri/examples
```

`--server app.pz` (se puede repetir) corre ese programa aquí y la página enseña su
interfaz, en `http://127.0.0.1:8090/app`. Es para lo que un navegador no tiene: archivos,
varios núcleos (`parallel`), plugins, o cálculos pesados como las redes de `neural`. Los
demás `.pz` corren dentro del navegador. Cada página abre su propio proceso.

Un juego (Karakuri) manda la lista de sprites de cada frame, no píxeles, y la página
la pinta con WebGL (`karakuri/src/remote.js`) debajo de su interfaz en HTML.

## Qué tener en cuenta

- **Quien tenga la clave usa tus apps como tú**: solo 127.0.0.1, cookie, `Host` y
  `Origin` comprobados, y la sesión acaba a las 12 h (`--hours`).
- Cerrar o recargar la página cierra la app (si no termina en 5 s, se la para).
- Lo que la app abra aparte (otro programa, un diálogo de contraseña, el sonido)
  sale en el escritorio de esta máquina.
- De los archivos de la máquina, la página solo recibe los `src` del documento (hasta 64 MB).
- Si la app abre una ventana encima de otra, sale un botón «Close window»; al cerrarla
  vuelve la de debajo. Un campo admite hasta 4 MB.
- Los píxeles se pintan con la CPU. No hay más de 8 a la vez.

Pruebas: `terminal/tests/run_terminal.js` (el servidor entero, con una app de
mentira) y, en Trama, `TramaRemoteView` (documento) y `TramaRemoteTests` (píxeles).
