// kintsugi-web: programas .pz y apps de este equipo en el navegador, sin Node.
// Falta el primer HTML de --site (site/README.md). Solo escucha en 127.0.0.1. Un hilo por conexión.
//
//   main.c      opciones, arranque y fin
//   util.c      textos que crecen, escapes, archivos y procesos
//   sessions.c  quién entra: el enlace, las sesiones y /_control
//   order.c     `web link` y `web user`
//   account.c   entrar con nombre y contraseña (/_login y /_account)
//   http.c      leer peticiones y contestar
//   pages.c     las páginas y sus archivos
//   export.c    una app como carpeta de archivos (--export)
//   apps.c      los programas dados y las apps instaladas
//   modules.c   los módulos de los programas, que corren aquí (modules/README.md)
//   parts.c     bajar el código de las páginas, si no está instalado
//   worker.c    un programa de Kintsugi que contesta por líneas
//   site.c      una página web escrita en Kintsugi (--site, site/README.md)
//   reload.c    cargar otra vez la página al guardar un .pz
#ifndef KINTSUGI_WEB_HOST_H
#define KINTSUGI_WEB_HOST_H

#include <fcntl.h>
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

typedef struct { char id[16], cookie[96]; bool apps; int64_t expires; } Session;   // una copia. apps: puede usar las apps y los módulos sin límites

void sessions_start(bool gives_apps, int64_t lasts_ms, int port, const char* link_path);
bool sessions_publish(void);                // el archivo del control
void sessions_unpublish(void);
char* sessions_link(void);                  // hay que liberarlo
bool sessions_key_opens(const char* key);
/** La sesión de esa cookie (la cabecera entera). */
bool sessions_find(const char* cookies, Session* out);
/** Una nueva; `cookie` recibe NOMBRE=VALOR. */
void sessions_create(const char* agent, char* cookie, size_t size);
void sessions_close(const char* id);
/** Contesta a /_control...; da el código HTTP y deja el JSON en `out`. */
int sessions_control(const char* method, const char* path, const char* authorization, bool from_page, Buf* out);

// ---- account.c

typedef struct Request Request;
bool account_exists(void);                               // ¿hay alguna cuenta?
/** La respuesta a quien no tiene sesión: el formulario para entrar. */
void account_closed(int fd, const Request* r);
/** /_login, y /_account con sesión (`s`, o NULL). false si no es una de ellas. */
bool account_answer(int fd, Request* r, const Session* s);

// ---- http.c

struct Request {
    char* head;             // la petición, partida en textos
    const char *method, *target, *host, *origin, *cookie, *agent, *authorization, *fetch_site, *type, *length,
        *from_http;         // la marca del plugin http de un programa (vm/src/plugins/http.js)
    bool upgrade;           // pide un WebSocket: aquí no hay
    char* (*fields)[2];     // todas las cabeceras: nombre y valor
    size_t field_count;
    char* path;             // sin la pregunta y sin %XX
    const char* query;      // lo de detrás de ?, o ""
    Buf rest;               // lo que llegó detrás de la cabecera
};

bool request_read(int fd, Request* r);      // false: ya se contestó o se fue
/** El cuerpo entero en r->rest, de `max` bytes como mucho. Da 0, o el código HTTP del error. */
int request_body(int fd, Request* r, size_t max);
void request_free(Request* r);
bool send_all(int fd, const void* data, size_t len);
/** `headers`: líneas enteras de más (ganan a las de siempre), o "". `csp`: NULL, la normal. */
void respond(int fd, const Request* r, int status, const char* type, const char* csp, const char* headers, const void* body, size_t len);
/** La cabecera de una respuesta que se queda abierta: acaba al cerrar. */
bool respond_open(int fd, const char* type);
bool respond_file(int fd, const Request* r, const char* path, const char* csp, const char* headers);
const char* request_header(const Request* r, const char* name);   // o NULL
bool headers_have(const char* headers, const char* name);
/** Sin %XX (y con `plus`, + es un espacio); NULL si está mal. */
char* url_decode(const char* text, size_t len, bool plus);
const char* type_of(const char* path);
#define TYPE_HTML "text/html; charset=utf-8"
#define TYPE_TEXT "text/plain; charset=utf-8"

// ---- apps.c

// url: su dirección, sin la barra del final
typedef struct { char *name, *file, *dir, *url; Buf kbc, map, modules; } Program;   // modules: ver modules.c
typedef struct { char *name, *title, *icon; } Installed;

void program_set(Program* p, const char* file);
void program_clear(Program* p);
void programs_add(const char* path);
size_t programs_count(void);
const Program* programs_at(size_t i);       // por nombre
Program* programs_find(const char* name);
bool programs_compile(Program* p, Buf* error);
bool programs_code(Program* p, bool map, Buf* out);
/** El icono de su proyecto (project.pz: !# icon), o NULL. Hay que liberarlo. */
char* programs_icon(const Program* p);
/** Las del menú de aplicaciones, por título. */
Installed* installed_list(size_t* count);
void installed_free(Installed* list, size_t count);
/** El programa de una app instalada, para el navegador; NULL si no está su código. */
Program* installed_program(const char* name);
/** Ejecuta kintsugictl como al compilar un programa de una página; en `said`, lo que escribe. true si acaba bien. */
bool programs_tool(char* const* argv, Buf* said);

// ---- parts.c

/** Desde ahora host.web es una carpeta propia, que se llena desde esa dirección. false si no es http(s). */
bool parts_from(const char* url);
/** Que esté esa parte ("vm", "trama"...): la baja si falta. */
bool parts_need(const char* part);
/** Deja en la carpeta temporal uno de los programas que van dentro (get.pz o user.pz). */
bool parts_program(const char* name, char* path, size_t size);

// ---- worker.c

/** Lo usa un solo hilo a la vez. */
typedef struct {
    pid_t pid;      // 0: parado
    int in, out;    // su entrada y su salida
    char mark[40];  // delante de sus respuestas
    Buf said;       // lo leído y sin usar
} Worker;
void worker_mark(Worker* w);        // una marca nueva, para dársela al arrancar
/** `errors`: su salida de errores, por la misma tubería. */
bool worker_start(Worker* w, char* const* argv, char** env, const char* cwd, bool errors);
bool worker_alive(Worker* w);
/** Manda `send` y deja en `answer` la primera línea con la marca. false: murió o tarda. `noise`: lo que imprimió antes, o NULL. */
bool worker_talk(Worker* w, const char* send, size_t len, int64_t until, Buf* answer, Buf* noise);
int worker_stop(Worker* w);         // con qué código salió, o -1
void worker_kill(Worker* w);

// ---- modules.c

/** Lo que dice kintsugictl de los módulos de `p` (recién compilado). */
bool modules_find(const Program* p, Buf* out);
/** {"nombre":"dirección"...} para la página. */
void modules_json(const Program* p, const Buf* found, Buf* out);
/** Sus nombres, con comas. */
void modules_names(const Buf* found, Buf* out);
/** Por qué no se pueden dar a cualquiera (un sitio público), o NULL. Hay que liberarlo. */
char* modules_unsafe(const Buf* found);
/** Lo que falta para poder usarlos (HTML), o nada. `computer`: si la sesión puede usar los que no tienen límites. */
void modules_missing(const Buf* found, bool computer, Buf* html);
/** POST /PROGRAMA/_module/NOMBRE con {"name", "args"}. `folder`: la de la app, de quien son las
 *  cuentas; `at`: desde qué dirección vale su sesión. */
void modules_answer(int fd, Request* r, Program* p, const char* name, const Session* s, const char* folder, const char* at);
bool programs_modules(Program* p, Buf* out);   // una copia de p->modules (apps.c)

// ---- pages.c

/** Un archivo abierto como página podría llevar código, y con la dirección de este
 *  servidor usaría la sesión: en una caja, sin permisos. */
#define BOXED "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
typedef struct { int status; const char *title, *lang, *description, *head, *headers; bool icon; } Look;   // NULL: lo de siempre
void page_html(Buf* b, const Look* look, const char* body);
void page_with(int fd, const Request* r, const Look* look, const char* body);
/** La página de un programa ya compilado. args y themes: JSON, o NULL; more: HTML de más, o NULL. */
void program_with(int fd, const Request* r, const Look* look, Program* p, const char* args, const char* themes, const char* more, const Session* s);
/** El archivo de `dir` que se puede dar (sin salir de ella ni los ocultos). false si no hay. */
bool file_from(int fd, const Request* r, const char* dir, const char* path, const char* csp, const char* headers);
void pages_answer(int fd, Request* r);

// ---- site.c

typedef struct Site Site;
typedef struct { bool public, apps; int port; double hours; } SiteOptions;   // port -1, hours 0: no los dice
void site_open(const char* path, SiteOptions* options);   // si no vale, acaba el programa
bool site_public(void);
bool site_domain(const char* name);
void site_print(void);
void site_answer(int fd, Request* r, const Session* session);
/** ¿`address` es http(s)://NAME...? En `rest`, lo que sigue. */
bool same_site(const char* address, const char* name, const char** rest);

void host_work(void);    // main.c: crea la carpeta de lo temporal (host.work)
void host_clean(void);   // y la borra

// ---- reload.c

/** ¿Se vuelven a cargar las páginas al cambiar sus archivos? En un sitio público, solo con --reload. */
bool reload_on(void);
int64_t reload_clock(void);     // ahora, para `since`: antes de leer los archivos
/** Lo que lleva la página para enterarse (nada, si no se vuelve a cargar). `address` es quien llama a reload_answer. */
void reload_script(Buf* b, const char* address, int64_t since);
/** Deja la petición abierta hasta que cambie un archivo de `program`, de `site` (pueden ser NULL) o de `more`
 *  (hasta NULL) después de su `since`. `then`: antes de decírselo a la página. */
void reload_answer(int fd, const Request* r, const char* program, const char* site, const char* const* more, void (*then)(int64_t since));

// ---- export.c

/** Deja la app en la carpeta `to`; `with`: archivos y carpetas suyos de más. Da el código de salida. */
int export_app(Program* p, const char* to, const char* const* with, size_t with_count);

// ---- order.c

int order_link(int argc, char** argv);
int order_user(int argc, char** argv);

/** Lo que se eligió al arrancar; no cambia. */
typedef struct {
    const char* kintsugictl;
    char web[PATH_MAX];         // la carpeta con el código de las páginas
    char work[PATH_MAX];        // lo temporal, solo de este usuario
    bool apps, site, computer, reload;
    int port;
} Host;
extern Host host;

#endif
