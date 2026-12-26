// Lo que llega de la red a kintsugi-gateway: el primer byte elige la petición HTTP o
// una ristra de tramas, juntando fragmentos hasta WS_MENSAJE_MAX. Se compila con
// -DKINTSUGI_GATEWAY_FUZZ=ON (gateway/CMakeLists.txt).
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "websocket.h"

static void peticion(const uint8_t* d, size_t n) {
    WsPeticion p;
    long r = ws_peticion_leer((const char*)d, n, &p);
    if (r > 0 && p.websocket) {
        char aceptar[32];
        ws_aceptar(p.clave, aceptar, sizeof aceptar);
    }
}

static void tramas(const uint8_t* d, size_t n) {
    uint8_t* copia = malloc(n ? n : 1);
    uint8_t* mensaje = malloc(WS_MENSAJE_MAX);
    if (!copia || !mensaje) goto fin;
    memcpy(copia, d, n);
    size_t pos = 0, len = 0;
    for (;;) {
        WsTrama t;
        if (ws_trama_leer(copia + pos, n - pos, true, &t) != 1) break;
        uint8_t* datos = copia + pos + t.cabecera;
        ws_desenmascarar(datos, (size_t)t.largo, t.mascara);
        pos += t.cabecera + (size_t)t.largo;
        if (t.opcode == WS_TEXTO || t.opcode == WS_CONTINUA) {
            if (len + t.largo > WS_MENSAJE_MAX) break;
            memcpy(mensaje + len, datos, (size_t)t.largo);
            len += (size_t)t.largo;
            if (t.fin) {
                if (ws_utf8_valido(mensaje, len)) {
                    ws_linea_valida(mensaje, len, WS_MENSAJE_MAX);
                    ws_base64_valido((const char*)mensaje, len);
                }
                len = 0;
            }
        }
        uint8_t cab[10];
        ws_trama_cabecera(cab, t.opcode, (size_t)t.largo);
    }
fin:
    free(copia);
    free(mensaje);
}

int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    if (size == 0) return 0;
    if (data[0] & 1) peticion(data + 1, size - 1);
    else tramas(data + 1, size - 1);
    return 0;
}
