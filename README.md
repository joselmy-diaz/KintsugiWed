# Kintsugi en la web

![KintsugiWed](docs/preview.png)

Los programas de Kintsugi en el navegador: la VM, lo que dibuja y un servidor pequeño para probarlos.

| Carpeta | Qué es | Estado |
|---|---|---|
| [`vm/`](vm/README.md) | La VM en JavaScript: ejecuta el mismo `.kbc` que compila `kintsugictl`, en el navegador y en Node | Hecha |
| [`trama/`](trama/README.md) | Trama para el DOM: `trama.window`, `trama.element` y las utilidades de estilo como HTML y CSS | Hecha, sin el parser de `.trama` |
| [`karakuri/`](karakuri/README.md) | Karakuri para el navegador: los juegos 2D con WebGL 2 y su interfaz de Trama en HTML encima | Hecha |
| [`terminal/`](terminal/README.md) | El plugin `terminal` en una página: no hay terminal, y lo dice | Hecho |
| [`host/`](host/README.md) | `kintsugictl web`: abre un `.pz` en el navegador para probarlo, o lo exporta | Hecho |
| [`site/`](site/README.md) | El módulo `web` de los programas y lo que recarga la página | Hecho |

El servidor completo (sitios, módulos, cuentas y apps instaladas) es KintsugiServer, que usa el código de aquí; este
proyecto no sabe nada de él. La pasarela con el demonio es KintsugiGateway, y la extensión de VS Code, KintsugiCode.

## Compilar y probar

```sh
cmake --preset debug-asan && cmake --build --preset debug-asan && ctest --preset debug-asan
```

Hay presets `debug-asan`, `debug-tsan` y `release`. En C se compila
`kintsugi-web`; la VM y Trama en JavaScript se usan tal cual, y sus pruebas
necesitan `node` y un `kintsugictl` compilado. Ese `kintsugictl` es
el de `~/Desktop/Kintsugi/out/build/release` (`-DKINTSUGICTL=...`; al lanzar las pruebas a
mano, `KINTSUGI_DIR`), con los plugins `trama`, `karakuri` y `process`:
`KINTSUGI_PLUGIN_PATH=carpeta:carpeta`.

## Ver un `.pz` en el navegador

```sh
kintsugictl web app.pz --open               # http://127.0.0.1:8090/app
kintsugictl web app.pz --export folder      # archivos para cualquier servidor web
```

Compila al abrir la página, y al guardar el programa la página se carga sola. Es para esta máquina, no para publicar:
[`host/README.md`](host/README.md).

## Licencia

Gratis para uso personal, estudio y organizaciones sin ánimo de lucro ([PolyForm Noncommercial 1.0.0](LICENSE)). Una
empresa, o cualquier uso comercial, necesita una [licencia de pago](COMMERCIAL-LICENSE.md).
