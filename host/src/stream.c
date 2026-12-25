// Los WebSocket: la terminal (terminal/src/bridge_host.pz) y las apps que corren en
// este equipo (Trama con TRAMA_REMOTE_FD). QUIEN ENTRE AQUÍ USA EL EQUIPO COMO TÚ:
// antes de abrir se comprueban la sesión, el Host (main.c) y el Origin.
//
// Cada conexión es un hilo con un poll: ni la página ni el programa bloquean al otro.
#define _GNU_SOURCE
#include "host.h"
#include "websocket.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

#define MAX_EACH 8                              // terminales a la vez, y apps
#define MAX_TERMINAL_MESSAGE (1 << 20)          // lo que se pega puede ser largo
#define MAX_APP_MESSAGE (4 << 20)               // un campo entero (lo mismo en page.js y en tk_remote.c)
#define MAX_FRAME (8192u * 8192u * 4u + 64u)    // de la app
#define FULL (8u << 20)                         // con esto sin mandar se deja de leer del otro lado
#define POLL_MS 33
#define START_MS 10000                          // hasta el primer mensaje de la app
#define STOP_MS 5000                            // para que termine sola al cerrar la página
#define TICK_MS 200                             // cada cuánto se mira si el programa terminó

typedef struct { int fd; Buf in, out; int code; char reason[124]; } Web;   // code: se cierra con ese

static pthread_mutex_t count_lock = PTHREAD_MUTEX_INITIALIZER;
static int counts[2];   // terminales, apps

static bool enter(int kind) {
    pthread_mutex_lock(&count_lock);
    bool ok = counts[kind] < MAX_EACH;
    counts[kind] += ok;
    pthread_mutex_unlock(&count_lock);
    return ok;
}
static void leave(int kind) {
    pthread_mutex_lock(&count_lock);
    counts[kind]--;
    pthread_mutex_unlock(&count_lock);
}

static void no_wait(int fd) { fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK); }

static void web_send(Web* w, int op, const void* data, size_t len) {
    uint8_t head[10];
    buf_add(&w->out, head, ws_trama_cabecera(head, op, len));
    buf_add(&w->out, data, len);
}

static void web_close(Web* w, int code, const char* reason) {
    if (w->code) return;
    w->code = code;
    snprintf(w->reason, sizeof w->reason, "%s", reason);
}

/** Manda lo que quepa ahora. false si ya no se puede escribir. */
static bool flush(int fd, Buf* b) {
    while (buf_size(b) > 0) {
        ssize_t n = write(fd, buf_at(b), buf_size(b));
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) return errno == EAGAIN;
        buf_drop(b, (size_t)n);
    }
    return true;
}

/** Lee lo que haya, hasta 1 MB. false: se acabó. */
static bool fill(int fd, Buf* b) {
    char part[65536];
    for (int i = 0; i < 16; i++) {
        ssize_t n = read(fd, part, sizeof part);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) return errno == EAGAIN;
        if (n == 0) return false;
        buf_add(b, part, (size_t)n);
    }
    return true;
}

// Los mensajes enteros que hay en w->in. Una página los manda sin partir y con máscara.
static void web_messages(Web* w, int accept, size_t max, void (*on)(void*, uint8_t*, size_t), void* data) {
    while (!w->code) {
        WsTrama t;
        uint8_t* from = (uint8_t*)(w->in.data ? buf_at(&w->in) : NULL);
        int r = ws_trama_leer_max(from, buf_size(&w->in), true, max, &t);
        if (r == 0) return;
        if (r < 0) { web_close(w, -r, r == -1009 ? "message too long" : "bad frame"); return; }
        if (!t.fin || t.opcode == WS_CONTINUA) { web_close(w, 1002, "bad frame"); return; }
        uint8_t* body = from + t.cabecera;
        ws_desenmascarar(body, t.largo, t.mascara);
        if (t.opcode == WS_CIERRE) web_close(w, 1000, "");
        else if (t.opcode == WS_PING) web_send(w, WS_PONG, body, t.largo);
        else if (t.opcode == accept) on(data, body, t.largo);
        else if (t.opcode != WS_PONG) web_close(w, 1003, accept == WS_TEXTO ? "text only" : "binary only");
        buf_drop(&w->in, t.cabecera + t.largo);
    }
}

// Se despide (hasta 1 s) y suelta la conexión.
static void web_end(Web* w) {
    if (w->code != 1006) {
        uint8_t body[2 + sizeof w->reason];
        size_t n = strlen(w->reason);
        body[0] = (uint8_t)(w->code >> 8);
        body[1] = (uint8_t)w->code;
        memcpy(body + 2, w->reason, n);
        web_send(w, WS_CIERRE, body, 2 + n);
        int64_t until = clock_ms() + 1000;
        while (flush(w->fd, &w->out) && buf_size(&w->out) > 0) {
            int64_t left = until - clock_ms();
            struct pollfd p = { .fd = w->fd, .events = POLLOUT };
            if (left <= 0 || poll(&p, 1, (int)left) <= 0) break;
        }
    }
    sessions_untrack(w->fd);
    shutdown(w->fd, SHUT_WR);
    buf_free(&w->in);
    buf_free(&w->out);
}

static bool ended(pid_t* pid) {
    if (*pid > 0 && waitpid(*pid, NULL, WNOHANG) != 0) *pid = 0;
    return *pid == 0;
}

// Espera al programa; si no termina, se le pide y luego se le obliga. Lo que siga
// escribiendo se lee: con la tubería llena no terminaría.
static void reap(pid_t* pid, int out, int patience) {
    int64_t start = clock_ms();
    int asked = 0;
    char part[4096];
    while (!ended(pid)) {
        int64_t passed = clock_ms() - start;
        if (asked == 0 && passed >= patience) { kill(*pid, SIGTERM); asked = 1; }
        else if (asked == 1 && passed >= 2 * patience) { kill(*pid, SIGKILL); asked = 2; }
        while (out >= 0 && read(out, part, sizeof part) > 0) { }
        usleep(20000);
    }
}

static int soonest(int64_t now, int limit, int64_t a, int64_t b) {
    int64_t wait = limit;
    if (a - now < wait) wait = a - now;
    if (b - now < wait) wait = b - now;
    return wait < 0 ? 0 : (int)wait;
}

// Cuándo caduca la sesión, en el reloj de los plazos.
static int64_t deadline(int64_t expires) { return expires == INT64_MAX ? INT64_MAX : clock_ms() + (expires - now_ms()); }

// ---------------------------------------------------------------- apps

typedef struct { Web web; Buf in, out; bool gone; } App;   // in: de la app; out: para ella

static void to_app(void* data, uint8_t* body, size_t len) {
    App* a = data;
    if (!len || a->gone) return;
    uint8_t head[4] = { (uint8_t)len, (uint8_t)(len >> 8), (uint8_t)(len >> 16), (uint8_t)(len >> 24) };
    buf_add(&a->out, head, 4);
    buf_add(&a->out, body, len);
}

// Mensajes de la app: 4 bytes con su largo y los datos. Da si llegó alguno.
static bool from_app(App* a) {
    bool any = false;
    while (!a->web.code && buf_size(&a->in) >= 4) {
        const uint8_t* d = (const uint8_t*)buf_at(&a->in);
        uint32_t len = d[0] | (uint32_t)d[1] << 8 | (uint32_t)d[2] << 16 | (uint32_t)d[3] << 24;
        if (len < 1 || len > MAX_FRAME) { web_close(&a->web, 1011, "bad message from the app"); break; }
        if (buf_size(&a->in) - 4 < len) break;
        web_send(&a->web, WS_BINARIO, d + 4, len);
        buf_drop(&a->in, 4 + (size_t)len);
        any = true;
    }
    return any;
}

static void app_failed(App* a, const char* why) {
    Buf text = { 0 };
    buf_text(&text, "E");
    buf_text(&text, why);
    web_send(&a->web, WS_BINARIO, text.data, text.len);
    buf_free(&text);
    web_close(&a->web, 1011, "the app could not start");
}

// Lo que escribe la app, a la salida de errores; el final se guarda, por si no arranca.
static bool said_more(int fd, char* said, size_t size) {
    Buf b = { 0 };
    bool open = fill(fd, &b);
    if (b.len) {
        ssize_t n = write(STDERR_FILENO, b.data, b.len);
        (void)n;
        for (size_t i = 0; i < b.len; i++) if (!b.data[i]) b.data[i] = ' ';
        size_t had = strlen(said), take = b.len < size - 1 ? b.len : size - 1, keep = had < size - 1 - take ? had : size - 1 - take;
        memmove(said, said + had - keep, keep);
        memcpy(said + keep, b.data + b.len - take, take);
        said[keep + take] = '\0';
    }
    buf_free(&b);
    return open;
}

static void app_stream(App* a, const char* program, char* const* argv, char** env, const char* cwd, int64_t expires) {
    int pair[2] = { -1, -1 }, out[2] = { -1, -1 };
    pid_t pid = 0;
    char said[2001] = "";
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) != 0 || pipe2(out, O_CLOEXEC) != 0) app_failed(a, strerror(errno));
    else {
        int problem = launch(&pid, program, argv, env, cwd, (int[]){ -1, out[1], out[1], pair[1] }, 4);
        if (problem) {
            pid = 0;
            snprintf(said, sizeof said, "%s: %s", program, strerror(problem));
            app_failed(a, said);
        }
        no_wait(pair[0]);
        no_wait(out[0]);
    }
    if (pair[1] >= 0) close(pair[1]);
    if (out[1] >= 0) close(out[1]);
    int app = pair[0], text = out[0];
    bool started = false;
    int64_t late = clock_ms() + START_MS, end = deadline(expires);
    Web* w = &a->web;
    while (!w->code) {
        struct pollfd p[3] = {
            { .fd = w->fd, .events = (short)((buf_size(&a->out) < FULL ? POLLIN : 0) | (buf_size(&w->out) ? POLLOUT : 0)) },
            { .fd = a->gone ? -1 : app, .events = (short)((buf_size(&w->out) < FULL ? POLLIN : 0) | (buf_size(&a->out) ? POLLOUT : 0)) },
            { .fd = text, .events = POLLIN },
        };
        if (poll(p, 3, soonest(clock_ms(), TICK_MS, started ? INT64_MAX : late, end)) < 0 && errno != EINTR) break;
        if ((p[0].revents & (POLLIN | POLLHUP | POLLERR)) && !fill(w->fd, &w->in)) w->code = 1006;
        web_messages(w, WS_BINARIO, MAX_APP_MESSAGE, to_app, a);
        if (text >= 0 && p[2].revents && !said_more(text, said, sizeof said)) { close(text); text = -1; }
        bool over = ended(&pid);
        // Al terminar, lo último que mandó puede seguir en el socket.
        size_t had;
        do {
            had = a->in.len;
            if (!a->gone && (over || (p[1].revents & (POLLIN | POLLHUP | POLLERR))) && !fill(app, &a->in)) a->gone = true;
            bool more = a->in.len != had;
            if (from_app(a)) started = true;
            if (!more) break;
        } while (over && !a->gone && !w->code);
        if (!a->gone && !flush(app, &a->out)) a->gone = true;
        if (a->gone) buf_free(&a->out);
        if (over && !w->code) {
            if (text >= 0) said_more(text, said, sizeof said);
            char* why = said + strspn(said, " \t\r\n");
            for (size_t n = strlen(why); n > 0 && strchr(" \t\r\n", why[n - 1]); n--) why[n - 1] = '\0';
            if (started) web_close(w, 1000, "the app closed");
            else app_failed(a, *why ? why : "It ended without opening a window");
        }
        int64_t now = clock_ms();
        if (!started && now >= late && !w->code) app_failed(a, "It did not send its window: it needs a Trama with TRAMA_REMOTE_FD");
        if (now >= end) web_close(w, 1008, "the session expired");
        if (w->code != 1006 && !flush(w->fd, &w->out)) w->code = 1006;
    }
    if (!w->code) w->code = 1011;
    web_end(w);
    leave(1);
    if (app >= 0) close(app);   // la app ve que se fue la página y cierra su ventana
    reap(&pid, text, STOP_MS);
    if (text >= 0) close(text);
    buf_free(&a->in);
    buf_free(&a->out);
}

// ---------------------------------------------------------------- la terminal

typedef struct { Web web; Buf in, out; } Shell;

static void to_bridge(void* data, uint8_t* body, size_t len) {
    Shell* s = data;
    if (!ws_utf8_valido(body, len)) { web_close(&s->web, 1007, "bad text"); return; }
    if (memchr(body, '\0', len)) { web_close(&s->web, 1008, "bad message"); return; }
    // Una orden, una línea: en un JSON, un salto solo puede ser un espacio.
    for (size_t i = 0; i < len; i++) if (body[i] == '\n' || body[i] == '\r') body[i] = ' ';
    buf_text(&s->out, "M");
    buf_add(&s->out, body, len);
    buf_text(&s->out, "\n");
}

// Las líneas del puente. Da si dijo que ya miró.
static bool from_bridge(Shell* s) {
    bool looked = false;
    size_t from = 0, size = buf_size(&s->in);
    const char* d = size ? buf_at(&s->in) : NULL;
    for (const char* end; from < size && (end = memchr(d + from, '\n', size - from)); from = (size_t)(end - d) + 1) {
        size_t len = (size_t)(end - d) - from;
        const char* line = d + from;
        if (len && line[0] == '=') web_send(&s->web, WS_TEXTO, line + 1, len - 1);
        else if (len == 1 && line[0] == '.') looked = true;
        else if (len == 1 && line[0] == '!') web_close(&s->web, 1008, "bad message");
        else fprintf(stderr, "%.*s\n", (int)(len < 4096 ? len : 4096), line);
    }
    if (from) buf_drop(&s->in, from);
    return looked;
}

static void shell_stream(Shell* s, int64_t expires) {
    int in[2] = { -1, -1 }, out[2] = { -1, -1 };
    pid_t pid = 0;
    char bridge[PATH_MAX + 64];
    snprintf(bridge, sizeof bridge, "%s/terminal/src/bridge_host.pz", host.web);
    char* argv[] = { (char*)host.kintsugictl, bridge, NULL };
    Web* w = &s->web;
    int problem = pipe2(in, O_CLOEXEC) != 0 || pipe2(out, O_CLOEXEC) != 0 ? errno
        : launch(&pid, host.kintsugictl, argv, NULL, getenv("HOME"), (int[]){ in[0], out[1], STDERR_FILENO }, 3);
    if (problem) {
        pid = 0;
        fprintf(stderr, "kintsugi-web: terminal: %s: %s\n", host.kintsugictl, strerror(problem));
        web_close(w, 1011, "the terminal program ended");
    }
    if (in[0] >= 0) close(in[0]);
    if (out[1] >= 0) close(out[1]);
    if (in[1] >= 0) no_wait(in[1]);
    if (out[0] >= 0) no_wait(out[0]);
    bool looking = false;
    int64_t next = clock_ms(), end = deadline(expires);
    while (!w->code) {
        struct pollfd p[3] = {
            { .fd = w->fd, .events = (short)((buf_size(&s->out) < FULL ? POLLIN : 0) | (buf_size(&w->out) ? POLLOUT : 0)) },
            { .fd = buf_size(&s->out) ? in[1] : -1, .events = POLLOUT },
            { .fd = buf_size(&w->out) < FULL ? out[0] : -1, .events = POLLIN },
        };
        if (poll(p, 3, soonest(clock_ms(), TICK_MS, looking ? INT64_MAX : next, end)) < 0 && errno != EINTR) break;
        if ((p[0].revents & (POLLIN | POLLHUP | POLLERR)) && !fill(w->fd, &w->in)) w->code = 1006;
        web_messages(w, WS_TEXTO, MAX_TERMINAL_MESSAGE, to_bridge, s);
        bool alive = !p[2].revents || fill(out[0], &s->in);
        if (from_bridge(s)) looking = false;
        int64_t now = clock_ms();
        // Si la página no da abasto, ya se mirará.
        if (!looking && now >= next && buf_size(&w->out) <= MAX_TERMINAL_MESSAGE) {
            buf_text(&s->out, "P\n");
            looking = true;
            next = now + POLL_MS;
        } else if (now >= next) {
            next = now + POLL_MS;
        }
        if (!flush(in[1], &s->out)) alive = false;
        if (!alive) web_close(w, 1011, "the terminal program ended");
        if (now >= end) web_close(w, 1008, "the session expired");
        if (w->code != 1006 && !flush(w->fd, &w->out)) w->code = 1006;
    }
    if (!w->code) w->code = 1011;
    web_end(w);
    leave(0);
    if (in[1] >= 0) close(in[1]);   // al acabarse su entrada, termina
    reap(&pid, out[0], 2000);
    if (out[0] >= 0) close(out[0]);
    buf_free(&s->in);
    buf_free(&s->out);
}

// ---------------------------------------------------------------- quién entra

static void refuse(int fd, const char* status) {
    char text[96];
    int n = snprintf(text, sizeof text, "HTTP/1.1 %s\r\nConnection: close\r\n\r\n", status);
    send_all(fd, text, (size_t)n);
}

static bool open_web(int fd, Request* r, Web* w, int kind) {
    char accepted[32], text[160];
    if (!r->ws_key || strlen(r->ws_key) >= 64 || !ws_aceptar(r->ws_key, accepted, sizeof accepted)) { refuse(fd, "400 Bad Request"); return false; }
    if (!enter(kind)) { refuse(fd, "503 Service Unavailable"); return false; }
    int n = snprintf(text, sizeof text, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", accepted);
    send_all(fd, text, (size_t)n);
    no_wait(fd);
    w->fd = fd;
    w->in = r->rest;
    r->rest = (Buf){ 0 };
    return true;
}

void stream_answer(int fd, Request* r) {
    // Origin: que otra página (o el mismo equipo en otro puerto) no use la cookie.
    Session s;
    bool shell = strcmp(r->target, "/_terminal") == 0, app = strncmp(r->target, "/_screen/", 9) == 0;
    bool same = r->origin && strncmp(r->origin, "http://", 7) == 0 && strcmp(r->origin + 7, r->host) == 0;
    if (!same || !(shell || app) || !sessions_find(r->cookie, &s) || !s.allow[shell ? ALLOW_TERMINAL : ALLOW_APPS]) { refuse(fd, "403 Forbidden"); return; }
    if (shell) {
        Shell t = { 0 };
        if (!sessions_track(s.id, fd, ALLOW_TERMINAL, "Terminal")) refuse(fd, "403 Forbidden");
        else if (open_web(fd, r, &t.web, 0)) shell_stream(&t, s.expires);
        else sessions_untrack(fd);
        return;
    }
    App a = { 0 };
    const char* name = r->path + 9;
    if (strncmp(name, "_run/", 5) == 0) {
        Program* p = programs_find(name + 5);
        if (!p || !p->here) { refuse(fd, "404 Not Found"); return; }
        if (!sessions_track(s.id, fd, ALLOW_APPS, p->name)) refuse(fd, "403 Forbidden");
        else if (open_web(fd, r, &a.web, 1)) {
            char** env = environment((const char*[]){ "TRAMA_REMOTE_FD=3", "TRAMA_REMOTE_HTML=1", NULL }, NULL);
            app_stream(&a, host.kintsugictl, (char*[]){ (char*)host.kintsugictl, p->file, NULL }, env, p->dir, s.expires);
            environment_free(env);
        }
        else sessions_untrack(fd);
        return;
    }
    size_t count = 0;
    Installed *list = host.apps ? installed_list(&count) : NULL, *found = NULL;
    for (size_t i = 0; i < count; i++) if (strcmp(list[i].name, name) == 0) found = &list[i];
    if (!found) refuse(fd, "404 Not Found");
    else if (!sessions_track(s.id, fd, ALLOW_APPS, found->title)) refuse(fd, "403 Forbidden");
    else if (open_web(fd, r, &a.web, 1)) {
        char** env = installed_environment(found->name);
        app_stream(&a, found->program, (char*[]){ found->program, "--app", found->name, "--", NULL }, env, getenv("HOME"), s.expires);
        environment_free(env);
    }
    else sessions_untrack(fd);
    installed_free(list, count);
}
