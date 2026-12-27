// kintsugi-gateway: la pasarela entre páginas web (la VM en JavaScript con
// `daemon.connect`) y el demonio kintsugid. Cada conexión WebSocket abre la
// suya al socket del demonio y la empieza con `remote TOKEN`: el demonio
// comprueba el token y le da sus permisos y nada más. La pasarela no tiene
// permisos propios ni decide qué orden vale; solo pasa líneas enteras.
// Quien aún no tiene token puede empezar con `pair` y un código (pair.c).
// Cómo funciona: README.md
#define _GNU_SOURCE
#include "pair.h"
#include "websocket.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <openssl/err.h>
#include <openssl/ssl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define SOCKET_DEMONIO "/run/kintsugi/kintsugi.sock"
#define TOKEN_MAX (24u * 1024)            // en base64
#define RESPUESTA_MAX (2u * 1024 * 1024)  // una línea del demonio (KLINEA_MAX y algo)
#define ORIGENES_MAX 16
#define MENSAJES_POR_SEGUNDO 100

// --- configuración (solo se escribe antes de aceptar conexiones) -----------

static struct {
    char        host[256];
    char        puerto[16];
    const char* cert;
    const char* clave;
    const char* origenes[ORIGENES_MAX];
    int         n_origenes;
    const char* socket;
    int         max_conexiones;
    int         max_por_ip;
    int         inactivo_s;
    bool        confiar_proxy;
} cfg = { .host = "127.0.0.1", .puerto = "7443", .max_conexiones = 200, .max_por_ip = 16, .inactivo_s = 600 };

static SSL_CTX* ctx_tls;
static atomic_bool parar;
static int tubo_parar[2] = { -1, -1 };

// --- conexiones abiertas: cuántas en total y por IP --------------------------

typedef struct {
    char ip[64];
    int  n;
} PorIp;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t  sin_conexiones = PTHREAD_COND_INITIALIZER;
static int    activas;   // hilos vivos (también los que aún no pasaron la cabecera)
static PorIp* por_ip;
static size_t n_por_ip;

static void registro(const char* fmt, ...) __attribute__((format(printf, 1, 2)));
static void registro(const char* fmt, ...) {
    char texto[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(texto, sizeof texto, fmt, ap);
    va_end(ap);
    // Una sola llamada: las líneas de varios hilos no se mezclan.
    fprintf(stderr, "kintsugi-gateway: %s\n", texto);
}

// Cuenta una conexión más desde esa IP; false si ya tiene el máximo.
static bool ip_entrar(const char* ip) {
    pthread_mutex_lock(&lock);
    size_t i = 0;
    while (i < n_por_ip && strcmp(por_ip[i].ip, ip) != 0) i++;
    bool ok = true;
    if (i < n_por_ip) {
        if (por_ip[i].n >= cfg.max_por_ip) ok = false;
        else por_ip[i].n++;
    } else {
        PorIp* mas = realloc(por_ip, (n_por_ip + 1) * sizeof *por_ip);
        if (!mas) ok = false;
        else {
            por_ip = mas;
            snprintf(por_ip[n_por_ip].ip, sizeof por_ip[n_por_ip].ip, "%s", ip);
            por_ip[n_por_ip++].n = 1;
        }
    }
    pthread_mutex_unlock(&lock);
    return ok;
}

static void ip_salir(const char* ip) {
    pthread_mutex_lock(&lock);
    for (size_t i = 0; i < n_por_ip; i++)
        if (strcmp(por_ip[i].ip, ip) == 0) {
            if (--por_ip[i].n == 0) por_ip[i] = por_ip[--n_por_ip];
            break;
        }
    pthread_mutex_unlock(&lock);
}

// --- un canal con el navegador: TCP o TLS ------------------------------------

typedef struct {
    int  fd;
    SSL* ssl;
} Canal;

static ssize_t canal_leer(Canal* c, void* buf, size_t n) {
    if (!c->ssl) {
        ssize_t r;
        do r = recv(c->fd, buf, n, 0);
        while (r < 0 && errno == EINTR);
        return r;
    }
    int r = SSL_read(c->ssl, buf, n > INT32_MAX ? INT32_MAX : (int)n);
    if (r > 0) return r;
    int e = SSL_get_error(c->ssl, r);
    if (e == SSL_ERROR_ZERO_RETURN) return 0;
    if (e == SSL_ERROR_WANT_READ || e == SSL_ERROR_WANT_WRITE) {
        errno = EAGAIN;
        return -1;
    }
    return -1;
}

static bool canal_escribir(Canal* c, const void* buf, size_t n) {
    const char* p = buf;
    while (n > 0) {
        ssize_t w;
        if (c->ssl) {
            int r = SSL_write(c->ssl, p, n > INT32_MAX ? INT32_MAX : (int)n);
            if (r <= 0) return false;
            w = r;
        } else {
            w = send(c->fd, p, n, MSG_NOSIGNAL);
            if (w < 0 && errno == EINTR) continue;
            if (w <= 0) return false;
        }
        p += w;
        n -= (size_t)w;
    }
    return true;
}

static bool canal_pendiente(Canal* c) {
    return c->ssl && SSL_pending(c->ssl) > 0;
}

static bool enviar_trama(Canal* c, int opcode, const void* datos, size_t len) {
    uint8_t cab[10];
    size_t n = ws_trama_cabecera(cab, opcode, len);
    return canal_escribir(c, cab, n) && (len == 0 || canal_escribir(c, datos, len));
}

static void enviar_cierre(Canal* c, int codigo, const char* motivo) {
    uint8_t datos[125];
    size_t n = strlen(motivo);
    if (n > sizeof datos - 2) n = sizeof datos - 2;
    datos[0] = (uint8_t)(codigo >> 8);
    datos[1] = (uint8_t)codigo;
    memcpy(datos + 2, motivo, n);
    enviar_trama(c, WS_CIERRE, datos, n + 2);
}

static void enviar_error(Canal* c, const char* codigo, const char* error) {
    char linea[256];
    int n = snprintf(linea, sizeof linea, "{\"version\":1,\"ok\":false,\"code\":\"%s\",\"error\":\"%s\"}", codigo, error);
    enviar_trama(c, WS_TEXTO, linea, (size_t)n);
}

static void responder_http(Canal* c, const char* estado, const char* texto) {
    char r[512];
    int n = snprintf(r, sizeof r,
                     "HTTP/1.1 %s\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %zu\r\n"
                     "Connection: close\r\n\r\n%s",
                     estado, strlen(texto), texto);
    canal_escribir(c, r, (size_t)n);
}

static void tiempo_limite(int fd, int segundos) {
    struct timeval tv = { segundos, 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
}

static double ahora(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + ts.tv_nsec / 1e9;
}

// ¿La dirección es de esta máquina?
static bool es_local(const char* ip) {
    return strncmp(ip, "127.", 4) == 0 || strcmp(ip, "::1") == 0 || strncmp(ip, "::ffff:127.", 11) == 0;
}

static int conectar_demonio(void) {
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    struct sockaddr_un dir = { .sun_family = AF_UNIX };
    if (strlen(cfg.socket) >= sizeof dir.sun_path) {
        close(fd);
        return -1;
    }
    memcpy(dir.sun_path, cfg.socket, strlen(cfg.socket) + 1);
    if (connect(fd, (struct sockaddr*)&dir, sizeof dir) != 0) {
        close(fd);
        return -1;
    }
    return fd;
}

// --- una conexión ------------------------------------------------------------

typedef struct {
    int  fd;
    char ip[64];
} Nueva;

typedef struct {
    Canal    canal;
    char     ip[64];
    bool     ip_contada;
    int      demonio;
    uint8_t* entrada;     // bytes del navegador sin procesar
    size_t   entrada_len;
    uint8_t* mensaje;     // mensaje en curso (fragmentos)
    size_t   mensaje_len;
    bool     en_mensaje;
    char*    salida;      // bytes del demonio hasta el siguiente \n
    size_t   salida_len;
    double   ultimo;      // último mensaje del navegador
    double   segundo;
    int      mensajes;
    bool     remota;      // el demonio aceptó el token
    char     nombre[64];  // del token (para el registro)
} Conexion;

// Lee del navegador lo que haya (al menos un byte); false si se cerró.
static bool leer_navegador(Conexion* c) {
    size_t cap = WS_MENSAJE_MAX + 64;
    if (c->entrada_len >= cap) return false;
    ssize_t r = canal_leer(&c->canal, c->entrada + c->entrada_len, cap - c->entrada_len);
    if (r < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return true;
    if (r <= 0) return false;
    c->entrada_len += (size_t)r;
    return true;
}

// Manda una línea al demonio (le añade el \n).
static bool al_demonio(Conexion* c, const uint8_t* linea, size_t len) {
    const uint8_t* partes[2] = { linea, (const uint8_t*)"\n" };
    size_t largos[2] = { len, 1 };
    for (int k = 0; k < 2; k++)
        for (size_t hecho = 0; hecho < largos[k];) {
            ssize_t w = send(c->demonio, partes[k] + hecho, largos[k] - hecho, MSG_NOSIGNAL);
            if (w < 0 && errno == EINTR) continue;
            if (w <= 0) return false;
            hecho += (size_t)w;
        }
    return true;
}

// Lee una línea del demonio (bloqueando, con el plazo del socket).
static char* linea_demonio(Conexion* c) {
    for (;;) {
        char* nl = c->salida_len ? memchr(c->salida, '\n', c->salida_len) : NULL;
        if (nl) {
            size_t n = (size_t)(nl - c->salida);
            char* linea = strndup(c->salida, n);
            memmove(c->salida, nl + 1, c->salida_len - n - 1);
            c->salida_len -= n + 1;
            return linea;
        }
        if (c->salida_len >= RESPUESTA_MAX) return NULL;
        ssize_t r = recv(c->demonio, c->salida + c->salida_len, RESPUESTA_MAX - c->salida_len, 0);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) return NULL;
        c->salida_len += (size_t)r;
    }
}

// El primer mensaje es el token: se lo pasa al demonio con `remote`.
static bool abrir_remota(Conexion* c, const uint8_t* token, size_t len) {
    while (len > 0 && (token[len - 1] == ' ' || token[len - 1] == '\t')) len--;
    if (len > 7 && memcmp(token, "remote ", 7) == 0) {   // también "remote TOKEN"
        token += 7;
        len -= 7;
    }
    if (len > TOKEN_MAX || !ws_base64_valido((const char*)token, len)) {
        enviar_error(&c->canal, "invalid_token", "the first message must be the remote token");
        enviar_cierre(&c->canal, 1008, "invalid token");
        return false;
    }
    c->demonio = conectar_demonio();
    if (c->demonio < 0) {
        enviar_error(&c->canal, "no_daemon", "the daemon is not running");
        enviar_cierre(&c->canal, 1011, "no daemon");
        return false;
    }
    tiempo_limite(c->demonio, 30);
    size_t n = len + 8;
    uint8_t* orden = malloc(n);
    if (!orden) return false;
    memcpy(orden, "remote ", 7);
    memcpy(orden + 7, token, len);
    bool ok = al_demonio(c, orden, len + 7);
    free(orden);
    char* respuesta = ok ? linea_demonio(c) : NULL;
    if (!respuesta) {
        enviar_error(&c->canal, "no_daemon", "the daemon did not answer");
        enviar_cierre(&c->canal, 1011, "no daemon");
        return false;
    }
    enviar_trama(&c->canal, WS_TEXTO, respuesta, strlen(respuesta));
    const char* ok_txt = strstr(respuesta, "\"ok\":");
    c->remota = ok_txt && strncmp(ok_txt + 5, "true", 4) == 0;
    if (c->remota) {
        const char* nombre = strstr(respuesta, "\"remote\":\"");
        if (nombre) {
            nombre += 10;
            size_t k = strcspn(nombre, "\"");
            snprintf(c->nombre, sizeof c->nombre, "%.*s", (int)(k < 63 ? k : 63), nombre);
        }
        registro("%s: remote \"%s\" connected", c->ip, c->nombre);
    } else {
        registro("%s: token refused", c->ip);
        enviar_cierre(&c->canal, 1008, "token refused");
    }
    free(respuesta);
    return c->remota;
}

// El primer mensaje es `pair`: contesta y cierra, sin dejar nada abierto con el demonio.
static void emparejar(Conexion* c, const uint8_t* datos, size_t len) {
    PairRespuesta r;
    pair_atender(datos, len, c->ip, conectar_demonio, &r);
    if (r.linea) enviar_trama(&c->canal, WS_TEXTO, r.linea, strlen(r.linea));
    else enviar_error(&c->canal, r.codigo, r.error);
    // Ni la prueba ni el token: solo el motivo y, si se emparejó, el nombre.
    if (r.nombre[0]) registro("%s: %s \"%s\"", c->ip, r.motivo, r.nombre);
    else registro("%s: pair: %s", c->ip, r.motivo);
    enviar_cierre(&c->canal, r.cierre, r.motivo);
    pair_soltar(&r);
}

// Un mensaje entero del navegador. false: cerrar.
static bool mensaje(Conexion* c, const uint8_t* datos, size_t len) {
    if (!ws_utf8_valido(datos, len)) {
        enviar_cierre(&c->canal, 1007, "invalid UTF-8");
        return false;
    }
    if (!c->remota && pair_es(datos, len)) {
        emparejar(c, datos, len);
        return false;
    }
    if (!c->remota) return abrir_remota(c, datos, len);
    double t = ahora();
    if (t - c->segundo >= 1.0) {
        c->segundo = t;
        c->mensajes = 0;
    }
    if (++c->mensajes > MENSAJES_POR_SEGUNDO) {
        enviar_error(&c->canal, "limit", "too many messages (at most 100 per second)");
        return true;
    }
    if (!ws_linea_valida(datos, len, WS_MENSAJE_MAX)) {
        enviar_error(&c->canal, "usage", "one command per message, without line breaks");
        return true;
    }
    return al_demonio(c, datos, len);
}

// Procesa las tramas enteras que haya en la entrada. false: cerrar.
static bool tramas(Conexion* c) {
    size_t pos = 0;
    bool seguir = true;
    while (seguir) {
        WsTrama t;
        int r = ws_trama_leer(c->entrada + pos, c->entrada_len - pos, &t);
        if (r == 0) break;
        if (r < 0) {
            enviar_cierre(&c->canal, -r, r == -1009 ? "message too big" : "protocol error");
            return false;
        }
        uint8_t* datos = c->entrada + pos + t.cabecera;
        size_t len = (size_t)t.largo;
        ws_desenmascarar(datos, len, t.mascara);
        pos += t.cabecera + len;
        c->ultimo = ahora();
        switch (t.opcode) {
            case WS_PING:
                seguir = enviar_trama(&c->canal, WS_PONG, datos, len);
                break;
            case WS_PONG:
                break;
            case WS_CIERRE:
                enviar_trama(&c->canal, WS_CIERRE, datos, len >= 2 ? 2 : 0);
                return false;
            case WS_BINARIO:
                enviar_cierre(&c->canal, 1003, "text messages only");
                return false;
            case WS_TEXTO:
            case WS_CONTINUA:
                if ((t.opcode == WS_TEXTO) == c->en_mensaje) {
                    enviar_cierre(&c->canal, 1002, "bad fragment");
                    return false;
                }
                if (c->mensaje_len + len > WS_MENSAJE_MAX) {
                    enviar_cierre(&c->canal, 1009, "message too big");
                    return false;
                }
                memcpy(c->mensaje + c->mensaje_len, datos, len);
                c->mensaje_len += len;
                c->en_mensaje = !t.fin;
                if (t.fin) {
                    seguir = mensaje(c, c->mensaje, c->mensaje_len);
                    c->mensaje_len = 0;
                }
                break;
        }
    }
    memmove(c->entrada, c->entrada + pos, c->entrada_len - pos);
    c->entrada_len -= pos;
    return seguir;
}

// Pasa al navegador las líneas enteras que mandó el demonio. false: cerrar.
static bool del_demonio(Conexion* c) {
    if (c->salida_len >= RESPUESTA_MAX) return false;
    ssize_t r = recv(c->demonio, c->salida + c->salida_len, RESPUESTA_MAX - c->salida_len, MSG_DONTWAIT);
    if (r < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) return true;
    if (r <= 0) {
        enviar_cierre(&c->canal, 1008, "closed by the daemon");
        return false;
    }
    c->salida_len += (size_t)r;
    size_t pos = 0;
    for (char* nl; (nl = memchr(c->salida + pos, '\n', c->salida_len - pos));) {
        size_t n = (size_t)(nl - (c->salida + pos));
        if (!enviar_trama(&c->canal, WS_TEXTO, c->salida + pos, n)) return false;
        pos += n + 1;
    }
    memmove(c->salida, c->salida + pos, c->salida_len - pos);
    c->salida_len -= pos;
    return true;
}

// El saludo de TLS entero en su plazo, aunque llegue byte a byte.
static bool aceptar_tls(Canal* c, double hasta) {
    c->ssl = SSL_new(ctx_tls);
    if (!c->ssl || !SSL_set_fd(c->ssl, c->fd)) return false;
    int modo = fcntl(c->fd, F_GETFL);
    if (modo < 0 || fcntl(c->fd, F_SETFL, modo | O_NONBLOCK) < 0) return false;
    int r;
    while ((r = SSL_accept(c->ssl)) <= 0) {
        int motivo = SSL_get_error(c->ssl, r);
        double queda = hasta - ahora();
        if ((motivo != SSL_ERROR_WANT_READ && motivo != SSL_ERROR_WANT_WRITE) || queda <= 0) return false;
        struct pollfd p = { c->fd, motivo == SSL_ERROR_WANT_READ ? POLLIN : POLLOUT, 0 };
        if (poll(&p, 1, (int)(queda * 1000) + 1) < 0 && errno != EINTR) return false;
    }
    return fcntl(c->fd, F_SETFL, modo) == 0;
}

// Cuenta la conexión en su IP. false: ya tiene el máximo.
static bool contar_ip(Conexion* c) {
    c->ip_contada = ip_entrar(c->ip);
    if (!c->ip_contada) registro("%s: too many connections from this address", c->ip);
    return c->ip_contada;
}

static void atender(Conexion* c) {
    tiempo_limite(c->canal.fd, 15);
    // Desde el principio: las que no llegan a decir nada también ocupan sitio.
    // Detrás de un proxy (--trust-proxy) la IP se sabe al leer la cabecera.
    bool tras_proxy = cfg.confiar_proxy && es_local(c->ip);
    if (!tras_proxy && !contar_ip(c)) {
        if (ctx_tls) return;
        responder_http(&c->canal, "429 Too Many Requests", "too many connections\n");
        // Lo que ya mandó, para que cerrar no le borre la respuesta.
        shutdown(c->canal.fd, SHUT_WR);
        tiempo_limite(c->canal.fd, 1);
        (void)!recv(c->canal.fd, c->entrada, WS_MENSAJE_MAX, 0);
        return;
    }
    if (ctx_tls && !aceptar_tls(&c->canal, ahora() + 10)) return;
    // La cabecera HTTP, con su plazo.
    WsPeticion pet;
    long cabecera = 0;
    double hasta = ahora() + 10;
    while (cabecera == 0) {
        if (ahora() > hasta || !leer_navegador(c)) return;
        cabecera = ws_peticion_leer((const char*)c->entrada, c->entrada_len, &pet);
    }
    if (cabecera < 0) {
        responder_http(&c->canal, "400 Bad Request", "bad request\n");
        return;
    }
    if (!pet.websocket) {
        if (strcmp(pet.ruta, "/health") == 0) responder_http(&c->canal, "200 OK", "ok\n");
        else responder_http(&c->canal, "426 Upgrade Required", "kintsugi-gateway: connect with a WebSocket\n");
        return;
    }
    if (cfg.n_origenes > 0) {
        bool vale = false;
        for (int i = 0; i < cfg.n_origenes && !vale; i++) vale = strcmp(pet.origen, cfg.origenes[i]) == 0;
        if (!vale) {
            registro("%s: origin not allowed: %s", c->ip, pet.origen[0] ? pet.origen : "(none)");
            responder_http(&c->canal, "403 Forbidden", "origin not allowed\n");
            return;
        }
    }
    if (tras_proxy) {   // la IP es la que él dice
        if (pet.ip_real[0]) snprintf(c->ip, sizeof c->ip, "%s", pet.ip_real);
        if (!contar_ip(c)) {
            responder_http(&c->canal, "429 Too Many Requests", "too many connections\n");
            return;
        }
    }
    char aceptar[32];
    ws_aceptar(pet.clave, aceptar, sizeof aceptar);
    char r[256];
    int n = snprintf(r, sizeof r,
                     "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                     "Sec-WebSocket-Accept: %s\r\n\r\n", aceptar);
    if (!canal_escribir(&c->canal, r, (size_t)n)) return;
    memmove(c->entrada, c->entrada + cabecera, c->entrada_len - (size_t)cabecera);
    c->entrada_len -= (size_t)cabecera;

    // Desde aquí: tramas. Sin token en 30 s, se cierra.
    c->ultimo = ahora();
    double token_hasta = c->ultimo + 30;
    if (!tramas(c)) return;
    while (!atomic_load(&parar)) {
        struct pollfd pf[2] = { { c->canal.fd, POLLIN, 0 }, { c->demonio, POLLIN, 0 } };
        int espera = canal_pendiente(&c->canal) ? 0 : 1000;
        int listos = poll(pf, c->demonio >= 0 ? 2 : 1, espera);
        if (listos < 0 && errno != EINTR) break;
        if (canal_pendiente(&c->canal) || (pf[0].revents & (POLLIN | POLLHUP | POLLERR))) {
            if (!leer_navegador(c) || !tramas(c)) break;
        }
        if (c->demonio >= 0 && (pf[1].revents & (POLLIN | POLLHUP | POLLERR)) && !del_demonio(c)) break;
        double t = ahora();
        if (!c->remota && t > token_hasta) {
            enviar_cierre(&c->canal, 1008, "no token");
            break;
        }
        if (t - c->ultimo > cfg.inactivo_s) {
            enviar_cierre(&c->canal, 1001, "idle");
            break;
        }
    }
    if (atomic_load(&parar)) enviar_cierre(&c->canal, 1001, "gateway stopping");
}

static void* hilo(void* arg) {
    Nueva* nueva = arg;
    Conexion c = { .canal = { nueva->fd, NULL }, .demonio = -1 };
    snprintf(c.ip, sizeof c.ip, "%s", nueva->ip);
    free(nueva);
    c.entrada = malloc(WS_MENSAJE_MAX + 64);
    c.mensaje = malloc(WS_MENSAJE_MAX);
    c.salida = malloc(RESPUESTA_MAX);
    if (c.entrada && c.mensaje && c.salida) atender(&c);
    if (c.remota) registro("%s: remote \"%s\" disconnected", c.ip, c.nombre);
    if (c.ip_contada) ip_salir(c.ip);
    if (c.canal.ssl) {
        SSL_shutdown(c.canal.ssl);
        SSL_free(c.canal.ssl);
    }
    close(c.canal.fd);
    if (c.demonio >= 0) close(c.demonio);
    free(c.entrada);
    free(c.mensaje);
    free(c.salida);
    pthread_mutex_lock(&lock);
    if (--activas == 0) pthread_cond_broadcast(&sin_conexiones);
    pthread_mutex_unlock(&lock);
    return NULL;
}

// --- arranque ------------------------------------------------------------------

static void al_parar(int sig) {
    (void)sig;
    atomic_store(&parar, true);
    if (tubo_parar[1] >= 0) {
        ssize_t r = write(tubo_parar[1], "x", 1);
        (void)r;
    }
}

static void ayuda(FILE* f) {
    fprintf(f,
            "Usage: kintsugi-gateway [options]\n"
            "\n"
            "Lets pages with the web VM use the daemon (daemon.connect) through a WebSocket.\n"
            "Each connection starts with a remote token (kintsugictl remote add) and gets\n"
            "its permissions and nothing more. Another computer can get its token with a code\n"
            "(kintsugictl remote pair here, kintsugictl remote connect there).\n"
            "To set it up as a service: kintsugictl gateway setup\n"
            "\n"
            "Options:\n"
            "  --listen HOST:PORT     where to listen (127.0.0.1:7443; port 0: any free port)\n"
            "  --cert FILE --key FILE TLS certificate and key (wss://); without them it only\n"
            "                         listens on this machine (127.0.0.1 or ::1)\n"
            "  --origin ORIGIN        only pages from this origin (repeat for more; default: any)\n"
            "  --socket PATH          the daemon socket (KINTSUGI_SOCKET or " SOCKET_DEMONIO ")\n"
            "  --max-connections N    open connections in total (200)\n"
            "  --max-per-ip N         open connections from one address (16)\n"
            "  --idle SECONDS         close a connection without messages after this (600)\n"
            "  --trust-proxy          behind a local proxy: take the address from X-Forwarded-For\n"
            "  -h, --help             show this help\n");
}

static int entero(const char* texto, int min, int max) {
    char* fin = NULL;
    long v = strtol(texto, &fin, 10);
    return fin && fin != texto && !*fin && v >= min && v <= max ? (int)v : -1;
}

// TLS 1.3 y nada anterior, con AES-256 o ChaCha20 y un acuerdo de claves híbrido (curva elíptica
// más ML-KEM): lo que se grabe hoy no lo abre mañana un ordenador cuántico. Igual que en el cliente
// (kit/vm/src/remoto/remoto.c de Kintsugi).
#define TLS_GRUPOS "SecP384r1MLKEM1024:X25519MLKEM768"
#define TLS_CIFRADOS "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256"

static bool tls_fuerte(SSL_CTX* ctx) {
    return SSL_CTX_set_min_proto_version(ctx, TLS1_3_VERSION) == 1 && SSL_CTX_set1_groups_list(ctx, TLS_GRUPOS) == 1 &&
           SSL_CTX_set_ciphersuites(ctx, TLS_CIFRADOS) == 1;
}

int main(int argc, char** argv) {
    cfg.socket = getenv("KINTSUGI_SOCKET");
    if (!cfg.socket || !cfg.socket[0]) cfg.socket = SOCKET_DEMONIO;
    for (int i = 1; i < argc; i++) {
        const char* a = argv[i];
        const char* v = i + 1 < argc ? argv[i + 1] : NULL;
        if (!strcmp(a, "-h") || !strcmp(a, "--help")) {
            ayuda(stdout);
            return 0;
        } else if (!strcmp(a, "--trust-proxy")) {
            cfg.confiar_proxy = true;
            continue;
        } else if (!v) {
            fprintf(stderr, "kintsugi-gateway: invalid option: %s\n\n", a);
            ayuda(stderr);
            return 2;
        }
        i++;
        if (!strcmp(a, "--listen")) {
            const char* dos = strrchr(v, ':');
            size_t n = dos ? (size_t)(dos - v) : 0;
            if (n >= 2 && v[0] == '[' && v[n - 1] == ']') {   // [::1]:7443
                v++;
                n -= 2;
            }
            if (!dos || n == 0 || n >= sizeof cfg.host || entero(dos + 1, 0, 65535) < 0) {
                fprintf(stderr, "kintsugi-gateway: --listen wants HOST:PORT\n");
                return 2;
            }
            memcpy(cfg.host, v, n);
            cfg.host[n] = '\0';
            snprintf(cfg.puerto, sizeof cfg.puerto, "%s", dos + 1);
        } else if (!strcmp(a, "--cert")) {
            cfg.cert = v;
        } else if (!strcmp(a, "--key")) {
            cfg.clave = v;
        } else if (!strcmp(a, "--origin")) {
            if (cfg.n_origenes >= ORIGENES_MAX) {
                fprintf(stderr, "kintsugi-gateway: at most %d --origin\n", ORIGENES_MAX);
                return 2;
            }
            cfg.origenes[cfg.n_origenes++] = v;
        } else if (!strcmp(a, "--socket")) {
            cfg.socket = v;
        } else if (!strcmp(a, "--max-connections") && (cfg.max_conexiones = entero(v, 1, 100000)) > 0) {
        } else if (!strcmp(a, "--max-per-ip") && (cfg.max_por_ip = entero(v, 1, 100000)) > 0) {
        } else if (!strcmp(a, "--idle") && (cfg.inactivo_s = entero(v, 1, 86400 * 7)) > 0) {
        } else {
            fprintf(stderr, "kintsugi-gateway: invalid option: %s %s\n\n", a, v);
            ayuda(stderr);
            return 2;
        }
    }
    if (!cfg.cert != !cfg.clave) {
        fprintf(stderr, "kintsugi-gateway: --cert and --key go together\n");
        return 2;
    }
    bool local = !strcmp(cfg.host, "localhost") || es_local(cfg.host);
    if (!cfg.cert && !local) {
        // Sin TLS el token viajaría en claro.
        fprintf(stderr, "kintsugi-gateway: without --cert and --key it only listens on 127.0.0.1 or ::1\n"
                        "(give a certificate, or put a TLS proxy in front)\n");
        return 2;
    }
    if (cfg.cert) {
        ctx_tls = SSL_CTX_new(TLS_server_method());
        if (!ctx_tls || !tls_fuerte(ctx_tls)) {
            fprintf(stderr, "kintsugi-gateway: cannot start TLS 1.3 with ML-KEM (OpenSSL 3.5 or later is needed)\n");
            return 1;
        }
        if (SSL_CTX_use_certificate_chain_file(ctx_tls, cfg.cert) != 1 ||
            SSL_CTX_use_PrivateKey_file(ctx_tls, cfg.clave, SSL_FILETYPE_PEM) != 1 ||
            SSL_CTX_check_private_key(ctx_tls) != 1) {
            unsigned long e = ERR_get_error();
            fprintf(stderr, "kintsugi-gateway: could not load the certificate: %s\n",
                    e ? ERR_reason_error_string(e) : "unknown error");
            return 1;
        }
        if (!pair_huella(ctx_tls)) {
            fprintf(stderr, "kintsugi-gateway: could not read the certificate\n");
            return 1;
        }
    }

    struct addrinfo pista = { .ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM, .ai_flags = AI_PASSIVE };
    struct addrinfo* dirs = NULL;
    int e = getaddrinfo(cfg.host, cfg.puerto, &pista, &dirs);
    if (e != 0) {
        fprintf(stderr, "kintsugi-gateway: %s: %s\n", cfg.host, gai_strerror(e));
        return 1;
    }
    int escucha = -1;
    for (struct addrinfo* d = dirs; d && escucha < 0; d = d->ai_next) {
        escucha = socket(d->ai_family, d->ai_socktype | SOCK_CLOEXEC, d->ai_protocol);
        if (escucha < 0) continue;
        int uno = 1;
        setsockopt(escucha, SOL_SOCKET, SO_REUSEADDR, &uno, sizeof uno);
        if (bind(escucha, d->ai_addr, d->ai_addrlen) != 0 || listen(escucha, 64) != 0) {
            close(escucha);
            escucha = -1;
        }
    }
    freeaddrinfo(dirs);
    if (escucha < 0) {
        fprintf(stderr, "kintsugi-gateway: could not listen on %s:%s: %s\n", cfg.host, cfg.puerto, strerror(errno));
        return 1;
    }
    struct sockaddr_storage dir;
    socklen_t dir_len = sizeof dir;
    getsockname(escucha, (struct sockaddr*)&dir, &dir_len);
    int puerto = dir.ss_family == AF_INET6 ? ntohs(((struct sockaddr_in6*)&dir)->sin6_port)
                                           : ntohs(((struct sockaddr_in*)&dir)->sin_port);

    if (pipe2(tubo_parar, O_CLOEXEC) != 0) return 1;
    struct sigaction sa = { .sa_handler = al_parar };
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);
    // Lo primero que imprime: las pruebas leen el puerto de aquí.
    printf("kintsugi-gateway: listening on %s:%d (%s), daemon at %s\n", cfg.host, puerto, ctx_tls ? "wss" : "ws",
           cfg.socket);
    fflush(stdout);

    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    while (!atomic_load(&parar)) {
        struct pollfd pf[2] = { { escucha, POLLIN, 0 }, { tubo_parar[0], POLLIN, 0 } };
        if (poll(pf, 2, -1) < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pf[1].revents) break;
        if (!(pf[0].revents & POLLIN)) continue;
        struct sockaddr_storage de;
        socklen_t de_len = sizeof de;
        int fd = accept4(escucha, (struct sockaddr*)&de, &de_len, SOCK_CLOEXEC);
        if (fd < 0) continue;
        Nueva* nueva = calloc(1, sizeof *nueva);
        if (!nueva) {
            close(fd);
            continue;
        }
        nueva->fd = fd;
        if (de.ss_family == AF_INET6) inet_ntop(AF_INET6, &((struct sockaddr_in6*)&de)->sin6_addr, nueva->ip, sizeof nueva->ip);
        else inet_ntop(AF_INET, &((struct sockaddr_in*)&de)->sin_addr, nueva->ip, sizeof nueva->ip);
        int uno = 1;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &uno, sizeof uno);
        pthread_mutex_lock(&lock);
        bool cabe = activas < cfg.max_conexiones;
        if (cabe) activas++;
        pthread_mutex_unlock(&lock);
        pthread_t h;
        if (!cabe || pthread_create(&h, &attr, hilo, nueva) != 0) {
            if (cabe) {
                pthread_mutex_lock(&lock);
                activas--;
                pthread_mutex_unlock(&lock);
            }
            const char* lleno = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            ssize_t w = send(fd, lleno, strlen(lleno), MSG_NOSIGNAL | MSG_DONTWAIT);
            (void)w;
            close(fd);
            free(nueva);
        }
    }
    pthread_attr_destroy(&attr);
    atomic_store(&parar, true);
    close(escucha);
    // Cada hilo mira `parar` al menos una vez por segundo.
    struct timespec hasta;
    clock_gettime(CLOCK_REALTIME, &hasta);
    hasta.tv_sec += 5;
    pthread_mutex_lock(&lock);
    while (activas > 0 && pthread_cond_timedwait(&sin_conexiones, &lock, &hasta) == 0) {}
    int quedan = activas;
    pthread_mutex_unlock(&lock);
    if (quedan == 0) {
        free(por_ip);
        SSL_CTX_free(ctx_tls);
    }
    return 0;
}
