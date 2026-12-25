// WebSocket mínimo (RFC 6455): ver websocket.h.
#include "websocket.h"
#include <openssl/evp.h>
#include <openssl/sha.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>

#define WS_GUID "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

// Copia el valor de una cabecera (sin espacios a los lados).
static void valor(const char* ini, const char* fin, char* out, size_t size) {
    while (ini < fin && (*ini == ' ' || *ini == '\t')) ini++;
    while (fin > ini && (fin[-1] == ' ' || fin[-1] == '\t')) fin--;
    size_t n = (size_t)(fin - ini);
    if (n >= size) n = size - 1;
    memcpy(out, ini, n);
    out[n] = '\0';
}

// ¿La lista separada por comas tiene esta palabra (sin mayúsculas)?
static bool lista_tiene(const char* lista, const char* palabra) {
    size_t n = strlen(palabra);
    for (const char* p = lista; *p;) {
        while (*p == ' ' || *p == ',' || *p == '\t') p++;
        const char* fin = p;
        while (*fin && *fin != ',') fin++;
        const char* f = fin;
        while (f > p && (f[-1] == ' ' || f[-1] == '\t')) f--;
        if ((size_t)(f - p) == n && strncasecmp(p, palabra, n) == 0) return true;
        p = fin;
    }
    return false;
}

long ws_peticion_leer(const char* datos, size_t len, WsPeticion* out) {
    memset(out, 0, sizeof *out);
    size_t mirar = len < WS_CABECERA_MAX ? len : WS_CABECERA_MAX;
    const char* fin = NULL;
    for (size_t i = 0; i + 3 < mirar; i++)
        if (datos[i] == '\r' && datos[i + 1] == '\n' && datos[i + 2] == '\r' && datos[i + 3] == '\n') {
            fin = datos + i;
            break;
        }
    if (!fin) return len >= WS_CABECERA_MAX ? -1 : 0;
    for (const char* p = datos; p < fin; p++)
        if (*p == '\0') return -1;

    // Primera línea: GET RUTA HTTP/1.1
    const char* linea_fin = memchr(datos, '\r', (size_t)(fin - datos) + 1);
    if (!linea_fin || linea_fin - datos < 14 || strncmp(datos, "GET ", 4) != 0) return -1;
    const char* ruta = datos + 4;
    const char* espacio = memchr(ruta, ' ', (size_t)(linea_fin - ruta));
    if (!espacio || espacio == ruta || (size_t)(espacio - ruta) >= sizeof out->ruta || *ruta != '/') return -1;
    if ((size_t)(linea_fin - espacio - 1) != 8 || strncmp(espacio + 1, "HTTP/1.1", 8) != 0) return -1;
    memcpy(out->ruta, ruta, (size_t)(espacio - ruta));

    bool upgrade = false, conexion = false, version = false;
    char texto[256];
    for (const char* p = linea_fin + 2; p < fin;) {
        const char* e = memchr(p, '\r', (size_t)(fin - p) + 1);
        if (!e || e[1] != '\n') return -1;
        const char* dos = memchr(p, ':', (size_t)(e - p));
        if (!dos || dos == p) return -1;
        size_t n = (size_t)(dos - p);
        if (n == 7 && !strncasecmp(p, "Upgrade", n)) {
            valor(dos + 1, e, texto, sizeof texto);
            upgrade = lista_tiene(texto, "websocket");
        } else if (n == 10 && !strncasecmp(p, "Connection", n)) {
            valor(dos + 1, e, texto, sizeof texto);
            conexion = lista_tiene(texto, "upgrade");
        } else if (n == 21 && !strncasecmp(p, "Sec-WebSocket-Version", n)) {
            valor(dos + 1, e, texto, sizeof texto);
            version = strcmp(texto, "13") == 0;
        } else if (n == 17 && !strncasecmp(p, "Sec-WebSocket-Key", n)) {
            valor(dos + 1, e, out->clave, sizeof out->clave);
        } else if (n == 6 && !strncasecmp(p, "Origin", n)) {
            valor(dos + 1, e, out->origen, sizeof out->origen);
        } else if (n == 15 && !strncasecmp(p, "X-Forwarded-For", n)) {
            // El último de la lista es el que añadió el proxy en el que se confía.
            valor(dos + 1, e, texto, sizeof texto);
            const char* ultimo = strrchr(texto, ',');
            valor(ultimo ? ultimo + 1 : texto, texto + strlen(texto), out->ip_real, sizeof out->ip_real);
        }
        p = e + 2;
    }
    // La clave son 16 bytes en base64: 24 caracteres.
    bool clave = strlen(out->clave) == 24 && ws_base64_valido(out->clave, 24);
    out->websocket = upgrade && conexion && version && clave;
    return (long)(fin - datos) + 4;
}

bool ws_aceptar(const char* clave, char* out, size_t size) {
    if (size < 29) return false;
    char texto[64 + sizeof WS_GUID];
    int n = snprintf(texto, sizeof texto, "%s%s", clave, WS_GUID);
    if (n < 0 || (size_t)n >= sizeof texto) return false;
    unsigned char sha[SHA_DIGEST_LENGTH];
    SHA1((const unsigned char*)texto, (size_t)n, sha);
    EVP_EncodeBlock((unsigned char*)out, sha, SHA_DIGEST_LENGTH);
    return true;
}

int ws_trama_leer(const uint8_t* d, size_t len, bool del_cliente, WsTrama* out) {
    return ws_trama_leer_max(d, len, del_cliente, WS_MENSAJE_MAX, out);
}

int ws_trama_leer_max(const uint8_t* d, size_t len, bool del_cliente, uint64_t max, WsTrama* out) {
    memset(out, 0, sizeof *out);
    if (len < 2) return 0;
    if (d[0] & 0x70) return -1002;   // RSV sin extensiones
    out->fin = (d[0] & 0x80) != 0;
    out->opcode = d[0] & 0x0F;
    out->enmascarada = (d[1] & 0x80) != 0;
    uint64_t largo = d[1] & 0x7F;
    size_t pos = 2;
    switch (out->opcode) {
        case WS_CONTINUA: case WS_TEXTO: case WS_BINARIO: break;
        case WS_CIERRE: case WS_PING: case WS_PONG:
            // Las de control: enteras y de 125 bytes como mucho.
            if (!out->fin || largo > 125) return -1002;
            break;
        default: return -1002;
    }
    if (del_cliente && !out->enmascarada) return -1002;
    if (largo == 126) {
        if (len < pos + 2) return 0;
        largo = ((uint64_t)d[2] << 8) | d[3];
        pos += 2;
        if (largo < 126) return -1002;   // forma más larga de lo necesario
    } else if (largo == 127) {
        if (len < pos + 8) return 0;
        largo = 0;
        for (int i = 0; i < 8; i++) largo = (largo << 8) | d[pos + i];
        pos += 8;
        if (largo >> 63) return -1002;
        if (largo < 65536) return -1002;
    }
    if (largo > max) return -1009;
    if (out->enmascarada) {
        if (len < pos + 4) return 0;
        memcpy(out->mascara, d + pos, 4);
        pos += 4;
    }
    out->cabecera = pos;
    out->largo = largo;
    if (len - pos < largo) return 0;
    return 1;
}

long ws_respuesta_leer(const char* datos, size_t len, const char* clave, int* estado) {
    *estado = 0;
    size_t mirar = len < WS_CABECERA_MAX ? len : WS_CABECERA_MAX;
    const char* fin = NULL;
    for (size_t i = 0; i + 3 < mirar; i++)
        if (datos[i] == '\r' && datos[i + 1] == '\n' && datos[i + 2] == '\r' && datos[i + 3] == '\n') {
            fin = datos + i;
            break;
        }
    if (!fin) return len >= WS_CABECERA_MAX ? -1 : 0;
    for (const char* p = datos; p < fin; p++)
        if (*p == '\0') return -1;

    // Primera línea: HTTP/1.1 101 Switching Protocols
    const char* linea_fin = memchr(datos, '\r', (size_t)(fin - datos) + 1);
    if (!linea_fin || linea_fin - datos < 12 || strncmp(datos, "HTTP/1.1 ", 9) != 0) return -1;
    for (int i = 9; i < 12; i++) {
        if (datos[i] < '0' || datos[i] > '9') return -1;
        *estado = *estado * 10 + (datos[i] - '0');
    }
    if (*estado != 101) return -1;

    bool upgrade = false, conexion = false, aceptada = false;
    char esperada[32];
    if (!ws_aceptar(clave, esperada, sizeof esperada)) return -1;
    char texto[256];
    for (const char* p = linea_fin + 2; p < fin;) {
        const char* e = memchr(p, '\r', (size_t)(fin - p) + 1);
        if (!e || e[1] != '\n') return -1;
        const char* dos = memchr(p, ':', (size_t)(e - p));
        if (!dos || dos == p) return -1;
        size_t n = (size_t)(dos - p);
        if (n == 7 && !strncasecmp(p, "Upgrade", n)) {
            valor(dos + 1, e, texto, sizeof texto);
            upgrade = lista_tiene(texto, "websocket");
        } else if (n == 10 && !strncasecmp(p, "Connection", n)) {
            valor(dos + 1, e, texto, sizeof texto);
            conexion = lista_tiene(texto, "upgrade");
        } else if (n == 20 && !strncasecmp(p, "Sec-WebSocket-Accept", n)) {
            valor(dos + 1, e, texto, sizeof texto);
            aceptada = strcmp(texto, esperada) == 0;
        } else if ((n == 24 && !strncasecmp(p, "Sec-WebSocket-Extensions", n)) ||
                   (n == 22 && !strncasecmp(p, "Sec-WebSocket-Protocol", n))) {
            return -1;   // no se pidieron: el servidor no puede elegirlas
        }
        p = e + 2;
    }
    if (!upgrade || !conexion || !aceptada) return -1;
    return (long)(fin - datos) + 4;
}

void ws_desenmascarar(uint8_t* datos, size_t len, const uint8_t mascara[4]) {
    for (size_t i = 0; i < len; i++) datos[i] ^= mascara[i & 3];
}

size_t ws_trama_cabecera(uint8_t out[10], int opcode, size_t largo) {
    out[0] = (uint8_t)(0x80 | (opcode & 0x0F));
    if (largo < 126) {
        out[1] = (uint8_t)largo;
        return 2;
    }
    if (largo <= 0xFFFF) {
        out[1] = 126;
        out[2] = (uint8_t)(largo >> 8);
        out[3] = (uint8_t)largo;
        return 4;
    }
    out[1] = 127;
    uint64_t l = largo;
    for (int i = 9; i >= 2; i--) {
        out[i] = (uint8_t)l;
        l >>= 8;
    }
    return 10;
}

bool ws_utf8_valido(const uint8_t* s, size_t len) {
    size_t i = 0;
    while (i < len) {
        uint8_t c = s[i];
        if (c < 0x80) {
            i++;
            continue;
        }
        size_t n;
        uint32_t cp;
        if ((c & 0xE0) == 0xC0) n = 1, cp = c & 0x1F;
        else if ((c & 0xF0) == 0xE0) n = 2, cp = c & 0x0F;
        else if ((c & 0xF8) == 0xF0) n = 3, cp = c & 0x07;
        else return false;
        if (len - i <= n) return false;   // faltan bytes de continuación
        for (size_t k = 1; k <= n; k++) {
            if ((s[i + k] & 0xC0) != 0x80) return false;
            cp = (cp << 6) | (s[i + k] & 0x3F);
        }
        // Sin formas largas, sin sustitutos y hasta U+10FFFF.
        if ((n == 1 && cp < 0x80) || (n == 2 && cp < 0x800) || (n == 3 && cp < 0x10000)) return false;
        if ((cp >= 0xD800 && cp <= 0xDFFF) || cp > 0x10FFFF) return false;
        i += n + 1;
    }
    return true;
}

bool ws_base64_valido(const char* s, size_t len) {
    if (len == 0 || len % 4 != 0) return false;
    for (size_t i = 0; i < len; i++) {
        char c = s[i];
        bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' ||
                  c == '/' || (c == '=' && i >= len - 2 && (i == len - 1 || s[len - 1] == '='));
        if (!ok) return false;
    }
    return true;
}

bool ws_linea_valida(const uint8_t* s, size_t len, size_t max) {
    if (len == 0 || len > max) return false;
    for (size_t i = 0; i < len; i++)
        if (s[i] == '\r' || s[i] == '\n' || s[i] == '\0') return false;
    return true;
}
