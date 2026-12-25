// Cliente de kintsugi-gateway: ver remoto.h.
#define _GNU_SOURCE
#include "remoto.h"
#include "websocket.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <openssl/ssl.h>
#include <openssl/x509v3.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#define TOKEN_MAX 4096
#define BUF_INICIAL (16u * 1024)

struct KRemoto {
    int      fd;
    SSL_CTX* ctx;
    SSL*     ssl;
    uint8_t* buf;      // lo recibido que aún no se ha leído
    size_t   len;
    size_t   cap;
    bool     abierta;
};

typedef struct {
    bool tls;
    char host[256];      // sin corchetes
    char puerto[8];
    char ruta[256];
    char cabecera_host[300];
} Url;

static void poner_err(char* err, size_t size, const char* fmt, ...) __attribute__((format(printf, 3, 4)));
static void poner_err(char* err, size_t size, const char* fmt, ...) {
    if (!err || !size) return;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(err, size, fmt, ap);
    va_end(ap);
}

static int64_t ahora_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static bool es_ip(const char* host) {
    unsigned char b[sizeof(struct in6_addr)];
    return inet_pton(AF_INET, host, b) == 1 || inet_pton(AF_INET6, host, b) == 1;
}

// ws:// solo dentro de la máquina: el token no viaja en claro por la red.
static bool es_local(const char* host) {
    return !strcasecmp(host, "localhost") || !strcmp(host, "::1") || !strncmp(host, "127.", 4);
}

static bool leer_url(const char* url, Url* u, char* err, size_t es) {
    memset(u, 0, sizeof *u);
    const char* p;
    if (!url) url = "";
    if (!strncasecmp(url, "wss://", 6)) u->tls = true, p = url + 6;
    else if (!strncasecmp(url, "ws://", 5)) p = url + 5;
    else {
        poner_err(err, es, "the address must start with wss:// (or ws:// on this machine): \"%s\"", url);
        return false;
    }
    const char* fin;
    if (*p == '[') {
        fin = strchr(p, ']');
        if (!fin || fin == p + 1 || (size_t)(fin - p - 1) >= sizeof u->host) goto mal;
        memcpy(u->host, p + 1, (size_t)(fin - p - 1));
        fin++;
        struct in6_addr a;
        if (inet_pton(AF_INET6, u->host, &a) != 1) goto mal;
    } else {
        fin = p + strcspn(p, ":/");
        if (fin == p || (size_t)(fin - p) >= sizeof u->host) goto mal;
        memcpy(u->host, p, (size_t)(fin - p));
        for (const char* c = u->host; *c; c++) {
            bool vale = (*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') ||
                        *c == '.' || *c == '-' || *c == '_';
            if (!vale) goto mal;
        }
    }
    snprintf(u->puerto, sizeof u->puerto, "%s", u->tls ? "443" : "80");
    bool puerto_propio = false;
    if (*fin == ':') {
        const char* d = fin + 1;
        size_t n = strspn(d, "0123456789");
        if (n == 0 || n > 5) goto mal;
        long v = strtol(d, NULL, 10);
        if (v < 1 || v > 65535) goto mal;
        snprintf(u->puerto, sizeof u->puerto, "%ld", v);
        puerto_propio = true;
        fin = d + n;
    }
    if (*fin && *fin != '/') goto mal;
    snprintf(u->ruta, sizeof u->ruta, "%s", *fin ? fin : "/");
    if (strlen(*fin ? fin : "/") >= sizeof u->ruta) goto mal;
    for (const char* c = u->ruta; *c; c++)
        if ((unsigned char)*c <= ' ' || *c == 0x7f) goto mal;
    bool v6 = strchr(u->host, ':') != NULL;
    snprintf(u->cabecera_host, sizeof u->cabecera_host, "%s%s%s%s%s", v6 ? "[" : "", u->host, v6 ? "]" : "",
             puerto_propio ? ":" : "", puerto_propio ? u->puerto : "");
    if (!u->tls && !es_local(u->host)) {
        poner_err(err, es, "ws:// only works with this machine (127.0.0.1, ::1, localhost); use wss:// so the "
                  "token does not travel in clear (or an SSH tunnel to ws://127.0.0.1)");
        return false;
    }
    return true;
mal:
    poner_err(err, es, "invalid address: \"%s\" (wss://HOST:PORT/)", url);
    return false;
}

bool kremoto_url_valida(const char* url, char* err, size_t err_size) {
    Url u;
    return leer_url(url, &u, err, err_size);
}

// --- SIGPIPE --------------------------------------------------------------
// OpenSSL escribe en el socket con write(): si el otro lado cerró, llega
// SIGPIPE y mataría el proceso (kintsugictl no lo ignora). Se bloquea en el
// hilo mientras se usa TLS y se descarta el que haya quedado pendiente.

typedef struct {
    sigset_t viejo;
    bool     pendiente;   // ya lo estaba antes: no es nuestro
} SinPipe;

static void sin_pipe(SinPipe* s) {
    sigset_t p, b;
    sigemptyset(&b);
    sigaddset(&b, SIGPIPE);
    sigpending(&p);
    s->pendiente = sigismember(&p, SIGPIPE);
    pthread_sigmask(SIG_BLOCK, &b, &s->viejo);
}

static void con_pipe(SinPipe* s) {
    if (!s->pendiente) {
        sigset_t b;
        sigemptyset(&b);
        sigaddset(&b, SIGPIPE);
        struct timespec cero = { 0, 0 };
        while (sigtimedwait(&b, NULL, &cero) == SIGPIPE) {}
    }
    pthread_sigmask(SIG_SETMASK, &s->viejo, NULL);
}

// --- E/S con plazo ------------------------------------------------------------

// 1 listo, 0 venció el plazo, -1 error.
static int esperar(int fd, short eventos, int64_t plazo) {
    for (;;) {
        int64_t queda = plazo - ahora_ms();
        if (queda <= 0) return 0;
        struct pollfd p = { .fd = fd, .events = eventos };
        int r = poll(&p, 1, queda > 60000 ? 60000 : (int)queda);
        if (r > 0) return 1;
        if (r < 0 && errno != EINTR) return -1;
    }
}

// Lo que haya (hasta n). >0 bytes, 0 el otro lado cerró, -1 error o plazo.
static long leer_algo(KRemoto* r, void* b, size_t n, int64_t plazo, char* err, size_t es) {
    if (n > 1u << 30) n = 1u << 30;
    for (;;) {
        short ev = POLLIN;
        if (r->ssl) {
            SinPipe s;
            sin_pipe(&s);
            ERR_clear_error();
            int k = SSL_read(r->ssl, b, (int)n);
            int e = k > 0 ? SSL_ERROR_NONE : SSL_get_error(r->ssl, k);
            con_pipe(&s);
            if (k > 0) return k;
            if (e == SSL_ERROR_ZERO_RETURN) return 0;
            if (e == SSL_ERROR_WANT_WRITE) ev = POLLOUT;
            else if (e != SSL_ERROR_WANT_READ) {
                if (e == SSL_ERROR_SYSCALL && ERR_peek_error() == 0) return 0;   // cerró sin close_notify
                poner_err(err, es, "TLS error while reading");
                return -1;
            }
        } else {
            ssize_t k = recv(r->fd, b, n, 0);
            if (k > 0) return (long)k;
            if (k == 0) return 0;
            if (errno == EINTR) continue;
            if (errno != EAGAIN && errno != EWOULDBLOCK) {
                poner_err(err, es, "%s", strerror(errno));
                return -1;
            }
        }
        int w = esperar(r->fd, ev, plazo);
        if (w <= 0) {
            if (w == 0) poner_err(err, es, "the gateway did not answer in time");
            else poner_err(err, es, "%s", strerror(errno));
            return -1;
        }
    }
}

static bool escribir_todo(KRemoto* r, const uint8_t* d, size_t n, int64_t plazo, char* err, size_t es) {
    while (n > 0) {
        short ev = POLLOUT;
        long k;
        if (r->ssl) {
            SinPipe s;
            sin_pipe(&s);
            ERR_clear_error();
            int m = SSL_write(r->ssl, d, n > 1u << 30 ? 1 << 30 : (int)n);
            int e = m > 0 ? SSL_ERROR_NONE : SSL_get_error(r->ssl, m);
            con_pipe(&s);
            k = m;
            if (m <= 0) {
                if (e == SSL_ERROR_WANT_READ) ev = POLLIN;
                else if (e != SSL_ERROR_WANT_WRITE) {
                    poner_err(err, es, "the connection with the gateway was lost");
                    return false;
                }
            }
        } else {
            k = send(r->fd, d, n, MSG_NOSIGNAL);
            if (k < 0) {
                if (errno == EINTR) continue;
                if (errno != EAGAIN && errno != EWOULDBLOCK) {
                    poner_err(err, es, "the connection with the gateway was lost (%s)", strerror(errno));
                    return false;
                }
            }
        }
        if (k > 0) {
            d += k;
            n -= (size_t)k;
            continue;
        }
        if (esperar(r->fd, ev, plazo) <= 0) {
            poner_err(err, es, "the gateway did not answer in time");
            return false;
        }
    }
    return true;
}

// Que quepan `mas` bytes en buf (sin pasar del máximo de una respuesta).
static bool hueco(KRemoto* r, size_t mas) {
    if (r->cap - r->len >= mas) return true;
    size_t tope = KREMOTO_RESPUESTA_MAX + 16;
    if (r->len + mas > tope) return false;
    size_t cap = r->cap ? r->cap : BUF_INICIAL;
    while (cap - r->len < mas) cap *= 2;
    if (cap > tope) cap = tope;
    uint8_t* b = realloc(r->buf, cap);
    if (!b) return false;
    r->buf = b;
    r->cap = cap;
    return true;
}

// --- WebSocket ----------------------------------------------------------------

// Una trama del cliente: siempre enmascarada (RFC 6455, 5.3).
static bool enviar_trama(KRemoto* r, int opcode, const void* datos, size_t n, int64_t plazo, char* err, size_t es) {
    uint8_t* f = malloc(n + 14);
    if (!f) {
        poner_err(err, es, "out of memory");
        return false;
    }
    size_t pos;
    f[0] = (uint8_t)(0x80 | opcode);
    if (n < 126) {
        f[1] = (uint8_t)(0x80 | n);
        pos = 2;
    } else if (n <= 0xFFFF) {
        f[1] = 0x80 | 126;
        f[2] = (uint8_t)(n >> 8);
        f[3] = (uint8_t)n;
        pos = 4;
    } else {
        f[1] = 0x80 | 127;
        uint64_t l = n;
        for (int i = 9; i >= 2; i--, l >>= 8) f[i] = (uint8_t)l;
        pos = 10;
    }
    uint8_t* mascara = f + pos;
    if (RAND_bytes(mascara, 4) != 1) {
        free(f);
        poner_err(err, es, "no random bytes for the WebSocket mask");
        return false;
    }
    pos += 4;
    const uint8_t* d = datos;
    for (size_t i = 0; i < n; i++) f[pos + i] = d[i] ^ mascara[i & 3];
    bool ok = escribir_todo(r, f, pos + n, plazo, err, es);
    free(f);
    return ok;
}

// El siguiente mensaje de texto (malloc, terminado en '\0'). Contesta los
// ping; un cierre deja la conexión cerrada y su motivo en err.
static char* recibir(KRemoto* r, int64_t plazo, char* err, size_t es) {
    uint8_t* msg = NULL;
    size_t msg_len = 0;
    bool en_mensaje = false;
    for (;;) {
        WsTrama t;
        int k = ws_trama_leer_max(r->buf, r->len, false, KREMOTO_RESPUESTA_MAX, &t);
        if (k < 0 || (k == 1 && t.enmascarada)) {
            poner_err(err, es, k == -1009 ? "the daemon's answer is too long" : "the gateway broke the WebSocket protocol");
            goto fallo;
        }
        if (k == 0) {
            if (!hueco(r, 4096)) {
                poner_err(err, es, "the daemon's answer is too long");
                goto fallo;
            }
            long n = leer_algo(r, r->buf + r->len, r->cap - r->len, plazo, err, es);
            if (n == 0) poner_err(err, es, "the gateway closed the connection");
            if (n <= 0) goto fallo;
            r->len += (size_t)n;
            continue;
        }
        uint8_t* datos = r->buf + t.cabecera;
        size_t largo = (size_t)t.largo;
        size_t trama = t.cabecera + largo;
        switch (t.opcode) {
            case WS_TEXTO:
            case WS_CONTINUA: {
                if ((t.opcode == WS_TEXTO) == en_mensaje) {
                    poner_err(err, es, "the gateway broke the WebSocket protocol");
                    goto fallo;
                }
                en_mensaje = true;
                if (msg_len + largo > KREMOTO_RESPUESTA_MAX) {
                    poner_err(err, es, "the daemon's answer is too long");
                    goto fallo;
                }
                uint8_t* m = realloc(msg, msg_len + largo + 1);
                if (!m) {
                    poner_err(err, es, "out of memory");
                    goto fallo;
                }
                msg = m;
                memcpy(msg + msg_len, datos, largo);
                msg_len += largo;
                break;
            }
            case WS_PING:
                if (!enviar_trama(r, WS_PONG, datos, largo, plazo, err, es)) goto fallo;
                break;
            case WS_PONG:
                break;
            case WS_CIERRE: {
                char motivo[130] = "";
                if (largo > 2) {
                    size_t n = largo - 2 < sizeof motivo - 1 ? largo - 2 : sizeof motivo - 1;
                    memcpy(motivo, datos + 2, n);
                    motivo[n] = '\0';
                    for (char* c = motivo; *c; c++)
                        if ((unsigned char)*c < ' ') *c = ' ';
                }
                uint8_t codigo[2] = { 0x03, 0xE8 };   // 1000
                enviar_trama(r, WS_CIERRE, codigo, 2, ahora_ms() + 200, NULL, 0);
                if (motivo[0]) poner_err(err, es, "the gateway closed the connection: %s", motivo);
                else poner_err(err, es, "the gateway closed the connection");
                goto fallo;
            }
            default:
                poner_err(err, es, "the gateway sent a binary message");
                goto fallo;
        }
        memmove(r->buf, r->buf + trama, r->len - trama);
        r->len -= trama;
        if (en_mensaje && t.fin && (t.opcode == WS_TEXTO || t.opcode == WS_CONTINUA)) {
            msg[msg_len] = '\0';
            if (memchr(msg, '\0', msg_len) || !ws_utf8_valido(msg, msg_len)) {
                poner_err(err, es, "the gateway sent a message that is not text");
                goto fallo;
            }
            return (char*)msg;
        }
    }
fallo:
    free(msg);
    r->abierta = false;
    return NULL;
}

// --- Conectar -----------------------------------------------------------------

static int abrir_tcp(const Url* u, int64_t plazo, char* err, size_t es) {
    struct addrinfo pista = { .ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM };
    struct addrinfo* lista = NULL;
    int e = getaddrinfo(u->host, u->puerto, &pista, &lista);
    if (e != 0) {
        poner_err(err, es, "cannot find %s: %s", u->host, gai_strerror(e));
        return -1;
    }
    int fd = -1;
    char ultimo[160] = "no address";
    for (struct addrinfo* a = lista; a && fd < 0; a = a->ai_next) {
        fd = socket(a->ai_family, a->ai_socktype | SOCK_CLOEXEC | SOCK_NONBLOCK, a->ai_protocol);
        if (fd < 0) continue;
        if (connect(fd, a->ai_addr, a->ai_addrlen) == 0) break;
        if (errno == EINPROGRESS) {
            int w = esperar(fd, POLLOUT, plazo);
            int so = 0;
            socklen_t sl = sizeof so;
            if (w == 1 && getsockopt(fd, SOL_SOCKET, SO_ERROR, &so, &sl) == 0 && so == 0) break;
            snprintf(ultimo, sizeof ultimo, "%s", w == 0 ? "timed out" : strerror(so ? so : errno));
        } else {
            snprintf(ultimo, sizeof ultimo, "%s", strerror(errno));
        }
        close(fd);
        fd = -1;
    }
    freeaddrinfo(lista);
    if (fd < 0) {
        poner_err(err, es, "cannot connect to %s port %s: %s", u->host, u->puerto, ultimo);
        return -1;
    }
    int uno = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &uno, sizeof uno);
    return fd;
}

static bool abrir_tls(KRemoto* r, const Url* u, int64_t plazo, char* err, size_t es) {
    r->ctx = SSL_CTX_new(TLS_client_method());
    if (!r->ctx) {
        poner_err(err, es, "cannot start TLS");
        return false;
    }
    SSL_CTX_set_min_proto_version(r->ctx, TLS1_2_VERSION);
    SSL_CTX_set_verify(r->ctx, SSL_VERIFY_PEER, NULL);
    const char* ca = getenv("KINTSUGI_REMOTE_CA");
    if (ca && *ca) {
        if (SSL_CTX_load_verify_locations(r->ctx, ca, NULL) != 1) {
            poner_err(err, es, "cannot read the certificate in KINTSUGI_REMOTE_CA (%s)", ca);
            return false;
        }
    } else if (SSL_CTX_set_default_verify_paths(r->ctx) != 1) {
        poner_err(err, es, "cannot read the system certificates");
        return false;
    }
    r->ssl = SSL_new(r->ctx);
    if (!r->ssl || SSL_set_fd(r->ssl, r->fd) != 1) {
        poner_err(err, es, "cannot start TLS");
        return false;
    }
    // Que el certificado sea de ese nombre o esa IP (si no, no conecta).
    X509_VERIFY_PARAM* param = SSL_get0_param(r->ssl);
    int fijado = es_ip(u->host) ? X509_VERIFY_PARAM_set1_ip_asc(param, u->host)
                                : X509_VERIFY_PARAM_set1_host(param, u->host, 0);
    if (fijado != 1) {
        poner_err(err, es, "cannot check the certificate of %s", u->host);
        return false;
    }
    if (!es_ip(u->host)) SSL_set_tlsext_host_name(r->ssl, u->host);
    for (;;) {
        SinPipe s;
        sin_pipe(&s);
        ERR_clear_error();
        int k = SSL_connect(r->ssl);
        int e = k == 1 ? SSL_ERROR_NONE : SSL_get_error(r->ssl, k);
        con_pipe(&s);
        if (k == 1) return true;
        short ev;
        if (e == SSL_ERROR_WANT_READ) ev = POLLIN;
        else if (e == SSL_ERROR_WANT_WRITE) ev = POLLOUT;
        else {
            long v = SSL_get_verify_result(r->ssl);
            if (v != X509_V_OK) {
                poner_err(err, es, "the certificate of %s is not trusted (%s)%s", u->host,
                          X509_verify_cert_error_string(v),
                          ca && *ca ? "" : "; with the gateway's own certificate: KINTSUGI_REMOTE_CA=cert.pem");
            } else {
                char texto[160];
                ERR_error_string_n(ERR_get_error(), texto, sizeof texto);
                poner_err(err, es, "TLS with %s failed (%s); is it a wss:// gateway?", u->host, texto);
            }
            return false;
        }
        if (esperar(r->fd, ev, plazo) <= 0) {
            poner_err(err, es, "TLS with %s did not finish in time", u->host);
            return false;
        }
    }
}

static bool saludo_websocket(KRemoto* r, const Url* u, int64_t plazo, char* err, size_t es) {
    unsigned char azar[16];
    char clave[32];
    if (RAND_bytes(azar, sizeof azar) != 1) {
        poner_err(err, es, "no random bytes for the WebSocket key");
        return false;
    }
    EVP_EncodeBlock((unsigned char*)clave, azar, sizeof azar);
    char pet[1024];
    int n = snprintf(pet, sizeof pet,
                     "GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                     "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\nUser-Agent: kintsugi-remote\r\n\r\n",
                     u->ruta, u->cabecera_host, clave);
    if (n < 0 || (size_t)n >= sizeof pet) {
        poner_err(err, es, "the address is too long");
        return false;
    }
    if (!escribir_todo(r, (const uint8_t*)pet, (size_t)n, plazo, err, es)) return false;
    for (;;) {
        int estado = 0;
        long cab = ws_respuesta_leer((const char*)r->buf, r->len, clave, &estado);
        if (cab > 0) {
            memmove(r->buf, r->buf + cab, r->len - (size_t)cab);
            r->len -= (size_t)cab;
            return true;
        }
        if (cab < 0) {
            if (estado == 403) poner_err(err, es, "the gateway refused the connection (HTTP 403: is it started with --origin?)");
            else if (estado && estado != 101) poner_err(err, es, "the gateway answered HTTP %d (wrong path?)", estado);
            else poner_err(err, es, "%s is not a Kintsugi gateway (bad WebSocket answer)", u->host);
            return false;
        }
        if (!hueco(r, 1024) || r->len >= WS_CABECERA_MAX) {
            poner_err(err, es, "%s is not a Kintsugi gateway (bad WebSocket answer)", u->host);
            return false;
        }
        long k = leer_algo(r, r->buf + r->len, r->cap - r->len, plazo, err, es);
        if (k == 0) poner_err(err, es, "the gateway closed the connection (is it a Kintsugi gateway?)");
        if (k <= 0) return false;
        r->len += (size_t)k;
    }
}

// El mensaje de error de una respuesta {"ok":false,...,"error":"..."}.
static void error_de(const char* json, char* err, size_t es) {
    const char* e = json ? strstr(json, "\"error\":\"") : NULL;
    if (!e) {
        poner_err(err, es, "the daemon refused the token");
        return;
    }
    e += 9;
    size_t i = 0;
    for (; *e && *e != '"' && i + 1 < es; e++) {
        if (*e == '\\' && e[1]) e++;
        err[i++] = *e;
    }
    err[i] = '\0';
}

static bool token_valido(const char* t) {
    size_t n = t ? strlen(t) : 0;
    return n > 0 && n <= TOKEN_MAX && ws_base64_valido(t, n);
}

KRemoto* kremoto_conectar(const char* url, const char* token, int timeout_ms, char** respuesta,
                          char* err, size_t err_size) {
    if (respuesta) *respuesta = NULL;
    Url u;
    if (!leer_url(url, &u, err, err_size)) return NULL;
    if (!token_valido(token)) {
        poner_err(err, err_size, "the remote token is not valid (it is the text kintsugictl remote add printed "
                  "on the other machine)");
        return NULL;
    }
    int64_t plazo = ahora_ms() + (timeout_ms > 0 ? timeout_ms : 15000);
    KRemoto* r = calloc(1, sizeof *r);
    if (!r) {
        poner_err(err, err_size, "out of memory");
        return NULL;
    }
    r->fd = abrir_tcp(&u, plazo, err, err_size);
    if (r->fd < 0 || (u.tls && !abrir_tls(r, &u, plazo, err, err_size)) || !hueco(r, BUF_INICIAL) ||
        !saludo_websocket(r, &u, plazo, err, err_size) ||
        !enviar_trama(r, WS_TEXTO, token, strlen(token), plazo, err, err_size)) {
        kremoto_cerrar(r);
        return NULL;
    }
    r->abierta = true;
    char* resp = recibir(r, plazo, err, err_size);
    if (!resp) {
        kremoto_cerrar(r);
        return NULL;
    }
    bool ok = strstr(resp, "\"ok\":true") != NULL;
    if (!ok) error_de(resp, err, err_size);
    if (respuesta) *respuesta = resp;
    else free(resp);
    if (!ok) {
        kremoto_cerrar(r);
        return NULL;
    }
    return r;
}

char* kremoto_pedir(KRemoto* r, const char* linea, int timeout_ms, char* err, size_t err_size) {
    if (!r || !r->abierta) {
        poner_err(err, err_size, "not connected to the remote daemon");
        return NULL;
    }
    size_t n = strlen(linea);
    if (!ws_linea_valida((const uint8_t*)linea, n, WS_MENSAJE_MAX)) {
        poner_err(err, err_size, n > WS_MENSAJE_MAX ? "the command is too long for a remote daemon (at most 64 KiB)"
                                                    : "invalid command");
        return NULL;
    }
    int64_t plazo = ahora_ms() + (timeout_ms > 0 ? timeout_ms : 15000);
    if (!enviar_trama(r, WS_TEXTO, linea, n, plazo, err, err_size)) {
        r->abierta = false;
        return NULL;
    }
    // Sin respuesta a tiempo, la que llegue tarde se tomaría por la de la
    // siguiente orden: recibir() deja la conexión cerrada.
    return recibir(r, plazo, err, err_size);
}

bool kremoto_abierta(const KRemoto* r) { return r && r->abierta; }

void kremoto_cerrar(KRemoto* r) {
    if (!r) return;
    if (r->abierta) {
        uint8_t codigo[2] = { 0x03, 0xE8 };   // 1000: cierre normal
        enviar_trama(r, WS_CIERRE, codigo, 2, ahora_ms() + 200, NULL, 0);
    }
    if (r->ssl) {
        SinPipe s;
        sin_pipe(&s);
        SSL_shutdown(r->ssl);
        con_pipe(&s);
        SSL_free(r->ssl);
    }
    SSL_CTX_free(r->ctx);
    if (r->fd >= 0) close(r->fd);
    free(r->buf);
    free(r);
}
