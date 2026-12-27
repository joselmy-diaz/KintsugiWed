// Emparejar con un código (pair.h).
#define _GNU_SOURCE
#include "pair.h"
#include <errno.h>
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/x509.h>
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#define HEX 64                          // cifras de un SHA-256 y del NONCE
#define MENSAJE (5 + HEX + 1 + HEX)     // "pair " NONCE " " PROOF_C
#define RESPUESTA_MAX (64u * 1024)      // un token remoto ocupa como mucho 24 KiB
#define DIRECCIONES 1024

static char huella[HEX + 1];            // "" sin TLS

bool pair_huella(SSL_CTX* ctx) {
    X509* hoja = SSL_CTX_get0_certificate(ctx);
    unsigned char bytes[EVP_MAX_MD_SIZE];
    unsigned int n = 0;
    if (!hoja || X509_digest(hoja, EVP_sha256(), bytes, &n) != 1 || n * 2 != HEX) return false;
    for (unsigned int i = 0; i < n; i++) snprintf(huella + i * 2, 3, "%02x", bytes[i]);
    return true;
}

// --- el mensaje ----------------------------------------------------------------

bool pair_es(const uint8_t* msg, size_t len) {
    return len >= 4 && memcmp(msg, "pair", 4) == 0 && (len == 4 || msg[4] == ' ');
}

static bool es_hex(const uint8_t* s) {
    for (int i = 0; i < HEX; i++)
        if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return false;
    return true;
}

bool pair_formato(const uint8_t* msg, size_t len) {
    return len == MENSAJE && memcmp(msg, "pair ", 5) == 0 && es_hex(msg + 5) && msg[5 + HEX] == ' ' &&
           es_hex(msg + 6 + HEX);
}

// --- intentos por dirección ----------------------------------------------------

typedef struct {
    char   ip[64];
    int    n;
    double cuando[PAIR_INTENTOS];   // del más viejo al más nuevo
} Intentos;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static Intentos intentos[DIRECCIONES];   // n == 0: libre

static void caducar(Intentos* a, double t) {
    int viejos = 0;
    while (viejos < a->n && t - a->cuando[viejos] >= PAIR_VENTANA) viejos++;
    a->n -= viejos;
    memmove(a->cuando, a->cuando + viejos, (size_t)a->n * sizeof a->cuando[0]);
}

bool pair_intento(const char* ip, double t) {
    pthread_mutex_lock(&lock);
    Intentos *suyo = NULL, *libre = NULL;
    for (int i = 0; i < DIRECCIONES && !suyo; i++) {
        Intentos* a = &intentos[i];
        caducar(a, t);
        if (a->n == 0) {
            if (!libre) libre = a;
        } else if (strcmp(a->ip, ip) == 0) suyo = a;
    }
    // Con la tabla llena no se olvida a nadie: se rechaza a los nuevos.
    if (!suyo && libre) {
        suyo = libre;
        snprintf(suyo->ip, sizeof suyo->ip, "%s", ip);
    }
    bool ok = suyo && suyo->n < PAIR_INTENTOS;
    if (ok) suyo->cuando[suyo->n++] = t;
    pthread_mutex_unlock(&lock);
    return ok;
}

void pair_perdonar(const char* ip) {
    pthread_mutex_lock(&lock);
    for (int i = 0; i < DIRECCIONES; i++)
        if (intentos[i].n > 0 && strcmp(intentos[i].ip, ip) == 0) {
            intentos[i].n--;
            break;
        }
    pthread_mutex_unlock(&lock);
}

// --- el demonio ------------------------------------------------------------------

static double ahora(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + ts.tv_nsec / 1e9;
}

// Espera al socket hasta `hasta`; false si se acabó el plazo.
static bool esperar(int fd, short que, double hasta) {
    for (;;) {
        double queda = hasta - ahora();
        if (queda <= 0) return false;
        struct pollfd p = { fd, que, 0 };
        int r = poll(&p, 1, (int)(queda * 1000) + 1);
        if (r > 0) return true;
        if (r < 0 && errno != EINTR) return false;
    }
}

// Manda la orden y lee una línea, todo dentro del plazo. NULL si no llegó entera.
static char* preguntar(int fd, const char* orden, size_t len) {
    double hasta = ahora() + PAIR_PLAZO;
    for (size_t hecho = 0; hecho < len;) {
        if (!esperar(fd, POLLOUT, hasta)) return NULL;
        ssize_t w = send(fd, orden + hecho, len - hecho, MSG_NOSIGNAL | MSG_DONTWAIT);
        if (w < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (w <= 0) return NULL;
        hecho += (size_t)w;
    }
    char* linea = malloc(RESPUESTA_MAX);
    size_t n = 0;
    while (linea && n < RESPUESTA_MAX && esperar(fd, POLLIN, hasta)) {
        ssize_t r = recv(fd, linea + n, RESPUESTA_MAX - n, MSG_DONTWAIT);
        if (r < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (r <= 0) break;
        char* fin = memchr(linea + n, '\n', (size_t)r);
        n += (size_t)r;
        if (fin) {
            *fin = '\0';
            return linea;
        }
    }
    if (linea) OPENSSL_cleanse(linea, n);
    free(linea);
    return NULL;
}

static void fallo(PairRespuesta* r, const char* codigo, const char* error, int cierre, const char* motivo) {
    r->codigo = codigo;
    r->error = error;
    r->cierre = cierre;
    r->motivo = motivo;
}

void pair_atender(const uint8_t* msg, size_t len, const char* ip, int (*conectar)(void), PairRespuesta* r) {
    memset(r, 0, sizeof *r);
    if (!huella[0]) {
        fallo(r, "pair", "pairing needs a gateway with TLS (--cert and --key)", 1008, "pairing needs TLS");
        return;
    }
    if (!pair_formato(msg, len)) {
        fallo(r, "usage", "usage: pair NONCE PROOF", 1008, "bad pair message");
        return;
    }
    if (!pair_intento(ip, ahora())) {
        fallo(r, "limit", "too many failed attempts from this address: try again in 10 minutes", 1008, "too many attempts");
        return;
    }
    int fd = conectar();
    if (fd < 0) {
        pair_perdonar(ip);
        fallo(r, "no_daemon", "the daemon is not running", 1011, "no daemon");
        return;
    }
    // La huella es la del certificado de aquí, nunca una que diga el cliente.
    char orden[5 + HEX + 1 + MENSAJE];
    int n = snprintf(orden, sizeof orden, "pair %s %.*s\n", huella, MENSAJE - 5, (const char*)msg + 5);
    r->linea = preguntar(fd, orden, (size_t)n);
    close(fd);
    if (!r->linea) {   // pudo contarlo como fallo: el intento se queda apuntado
        fallo(r, "no_daemon", "the daemon did not answer", 1011, "no daemon");
        return;
    }
    const char* ok = strstr(r->linea, "\"ok\":");
    if (!ok || strncmp(ok + 5, "true", 4) != 0) {
        r->cierre = 1008;
        r->motivo = "pairing refused";
        return;
    }
    pair_perdonar(ip);
    r->cierre = 1000;
    r->motivo = "paired";
    const char* nombre = strstr(r->linea, "\"pair\":\"");
    if (nombre) snprintf(r->nombre, sizeof r->nombre, "%.*s", (int)strcspn(nombre + 8, "\""), nombre + 8);
}

void pair_soltar(PairRespuesta* r) {
    if (r->linea) OPENSSL_cleanse(r->linea, strlen(r->linea));
    free(r->linea);
    r->linea = NULL;
}
