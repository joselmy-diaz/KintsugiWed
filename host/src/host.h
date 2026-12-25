// kintsugi-web: programas .pz y apps de este equipo en el navegador, sin Node.
// Hace lo mismo que bin/kintsugi-web.js (menos --site), con las mismas direcciones
// y el mismo control. Solo escucha en 127.0.0.1. Un hilo por conexión.
//
//   main.c      opciones, arranque y fin
//   util.c      textos que crecen, escapes, archivos y procesos
//   sessions.c  quién entra: el enlace, las sesiones y /_control
//   http.c      leer peticiones y contestar
//   pages.c     las páginas y sus archivos
//   apps.c      los programas dados y las apps instaladas
//   stream.c    los WebSocket: la terminal y las apps que corren aquí
#ifndef KINTSUGI_WEB_HOST_H
#define KINTSUGI_WEB_HOST_H

#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

// ---- util.c

/** Bytes que crecen; `data` acaba siempre en \0. Los ya usados del principio, en `off`. */
typedef struct { char* data; size_t len, cap, off; } Buf;
void buf_add(Buf* b, const void* data, size_t len);
void buf_text(Buf* b, const char* text);
void buf_printf(Buf* b, const char* format, ...) __attribute__((format(printf, 2, 3)));
void buf_html(Buf* b, const char* text);    // escapado para HTML
void buf_json(Buf* b, const char* text);    // con comillas; vale dentro de <script>
void buf_uri(Buf* b, const char* text);     // encodeURIComponent
void buf_drop(Buf* b, size_t len);          // quita del principio
void buf_free(Buf* b);
static inline size_t buf_size(const Buf* b) { return b->len - b->off; }
static inline char* buf_at(const Buf* b) { return b->data + b->off; }

void* must(void* p);                        // sin memoria: se acaba
int64_t now_ms(void);                       // hora del sistema
int64_t clock_ms(void);                     // reloj monótono, para plazos
void random_url(char* out, size_t bytes);   // base64url; out: bytes * 4 / 3 + 5
void random_hex(char* out, size_t bytes);   // out: bytes * 2 + 1
bool read_file(const char* path, Buf* out);
bool ends_with(const char* text, const char* end);
void fail(const char* format, ...) __attribute__((format(printf, 1, 2), noreturn));

/** Una copia del entorno con `set` ("A=b", hasta NULL) y sin las de `drop`. */
char** environment(const char* const* set, const char* const* drop);
void environment_free(char** env);
/** Lanza un programa. fds[i] pasa a ser el i (-1: /dev/null). Da 0 o un errno. */
int launch(pid_t* pid, const char* program, char* const* argv, char** env, const char* cwd, const int* fds, int count);

// ---- sessions.c

enum { ALLOW_TERMINAL, ALLOW_APPS, ALLOW_DAEMON, ALLOW_COUNT };
typedef struct { char id[16], cookie[96]; bool allow[ALLOW_COUNT]; int64_t expires; } Session;   // una copia

void sessions_start(const bool gives[ALLOW_COUNT], int64_t lasts_ms, int port, const char* link_path);
bool sessions_publish(void);                // el archivo del control
void sessions_unpublish(void);
char* sessions_link(void);                  // hay que liberarlo
bool sessions_key_opens(const char* key);
/** La sesión de esa cookie (la cabecera entera). */
bool sessions_find(const char* cookies, Session* out);
/** Una nueva; `cookie` recibe NOMBRE=VALOR. */
void sessions_create(const char* agent, char* cookie, size_t size);
/** Una conexión abierta de una sesión: se corta al cerrarla o quitarle el permiso.
 *  false si mientras tanto dejó de poder. Hay que llamar a untrack antes de close(fd). */
bool sessions_track(const char* id, int fd, int kind, const char* what);
void sessions_untrack(int fd);
/** Contesta a /_control...; da el código HTTP y deja el JSON en `out`. */
int sessions_control(const char* method, const char* path, const char* authorization, bool from_page, Buf* out);

// ---- http.c

typedef struct {
    char* head;             // la petición, partida en textos
    const char *method, *target, *host, *origin, *cookie, *agent, *authorization, *fetch_site, *ws_key;
    bool upgrade;
    char* path;             // sin la pregunta y sin %XX
    const char* query;      // lo de detrás de ?, o ""
    Buf rest;               // lo que llegó detrás de la cabecera
} Request;

bool request_read(int fd, Request* r);      // false: ya se contestó o se fue
void request_free(Request* r);
bool send_all(int fd, const void* data, size_t len);
/** `headers`: líneas enteras de más, o "". `csp`: NULL, la normal. */
void respond(int fd, const Request* r, int status, const char* type, const char* csp, const char* headers, const void* body, size_t len);
bool respond_file(int fd, const Request* r, const char* path, const char* csp);
const char* type_of(const char* path);
#define TYPE_HTML "text/html; charset=utf-8"
#define TYPE_TEXT "text/plain; charset=utf-8"

// ---- apps.c

typedef struct { char *name, *file, *dir; bool here; Buf kbc, map; } Program;
typedef struct { char *name, *title, *icon, *program; } Installed;

void programs_add(const char* path, bool here);
size_t programs_count(void);
const Program* programs_at(size_t i);       // por nombre
Program* programs_find(const char* name);
bool programs_compile(Program* p, Buf* error);
bool programs_code(Program* p, bool map, Buf* out);
/** Las del menú de aplicaciones, por título. */
Installed* installed_list(size_t* count);
void installed_free(Installed* list, size_t count);
/** El entorno de una app instalada. */
char** installed_environment(const char* name);

// ---- pages.c y stream.c

void pages_answer(int fd, Request* r);
void stream_answer(int fd, Request* r);

/** Lo que se eligió al arrancar; no cambia. */
typedef struct {
    const char* kintsugictl;
    char web[PATH_MAX];         // la carpeta con el código de las páginas
    char work[PATH_MAX];        // lo temporal, solo de este usuario
    const char *remote, *remote_token;   // el demonio de las páginas, o NULL
    bool terminal, apps, served;
    int port;
} Host;
extern Host host;

#endif
