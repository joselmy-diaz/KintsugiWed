// kintsugi-web: probar programas .pz en el navegador, y exportarlos. Solo para este equipo:
// escucha en 127.0.0.1, sin clave, y no da más que los programas que se le dicen. Sitios,
// módulos, cuentas y apps instaladas son de KintsugiServer. Un hilo por conexión.
//
//   main.c      opciones, arranque y fin
//   util.c      textos que crecen, escapes, archivos y procesos
//   http.c      leer peticiones y contestar
//   pages.c     las páginas y sus archivos
//   programs.c  los programas dados, y compilarlos
//   export.c    un programa como carpeta de archivos (--export)
//   reload.c    cargar la página otra vez al guardar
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
void buf_free(Buf* b);

void* must(void* p);                        // sin memoria: se acaba
int64_t clock_ms(void);                     // reloj monótono, para plazos
bool read_file(const char* path, Buf* out);
bool ends_with(const char* text, const char* end);
void fail(const char* format, ...) __attribute__((format(printf, 1, 2), noreturn));

/** Una copia del entorno con `set` ("A=b", hasta NULL) y sin las de `drop`. */
char** environment(const char* const* set, const char* const* drop);
void environment_free(char** env);
/** Lanza un programa. fds[i] pasa a ser el i (-1: /dev/null). Da 0 o un errno. */
int launch(pid_t* pid, const char* program, char* const* argv, char** env, const char* cwd, const int* fds, int count);

// ---- http.c

typedef struct Request {
    char* head;             // la petición, partida en textos
    const char *method, *target, *host, *origin, *cookie, *agent, *authorization, *fetch_site, *type, *length,
        *from_http;         // la marca del plugin http de un programa (vm/src/plugins/http.js)
    bool upgrade;           // pide un WebSocket: aquí no hay
    char* (*fields)[2];     // todas las cabeceras: nombre y valor
    size_t field_count;
    char* path;             // sin la pregunta y sin %XX
    const char* query;      // lo de detrás de ?, o ""
    Buf rest;               // lo que llegó detrás de la cabecera
} Request;

bool request_read(int fd, Request* r);      // false: ya se contestó o se fue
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

// ---- programs.c

// url: su dirección, sin la barra del final. modules: lo que dice kintsugictl de los que conecta
typedef struct { char *name, *file, *dir, *url; Buf kbc, map, modules; } Program;

void programs_add(const char* path);        // un .pz o una carpeta; si no vale, acaba el programa
size_t programs_count(void);
const Program* programs_at(size_t i);       // por nombre
Program* programs_find(const char* name);
bool programs_compile(Program* p, Buf* error);
bool programs_code(Program* p, bool map, Buf* out);
/** Los nombres de los módulos que conecta, con comas. false: ninguno. Recién compilado. */
bool programs_modules(Program* p, Buf* names);
/** El icono de su proyecto (project.pz: !# icon), o NULL. Hay que liberarlo. */
char* programs_icon(const Program* p);
/** Ejecuta kintsugictl como al compilar un programa de una página; en `said`, lo que escribe. true si acaba bien. */
bool programs_tool(char* const* argv, Buf* said);

// ---- pages.c

/** Un archivo abierto como página podría llevar código, y con la dirección de este
 *  servidor usaría la sesión: en una caja, sin permisos. */
#define BOXED "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
typedef struct { int status; const char *title, *lang, *description, *head, *headers; bool icon; } Look;   // NULL: lo de siempre
void page_html(Buf* b, const Look* look, const char* body);
void page_with(int fd, const Request* r, const Look* look, const char* body);
void pages_answer(int fd, Request* r);

void host_work(void);    // main.c: crea la carpeta de lo temporal (host.work)
void host_clean(void);   // y la borra

// ---- reload.c

int64_t reload_clock(void);     // ahora, para `since`: antes de leer los archivos
/** Lo que lleva la página para enterarse. `address` es quien llama a reload_answer. */
void reload_script(Buf* b, const char* address, int64_t since);
/** Deja la petición abierta hasta que cambie un archivo de `program` después de su `since`. */
void reload_answer(int fd, const Request* r, const char* program);

// ---- export.c

/** Deja la app en la carpeta `to`; `with`: archivos y carpetas suyos de más. Da el código de salida. */
int export_app(Program* p, const char* to, const char* const* with, size_t with_count);

/** Lo que se eligió al arrancar; no cambia. */
typedef struct {
    const char* kintsugictl;
    char web[PATH_MAX];         // la carpeta con el código de las páginas
    char work[PATH_MAX];        // lo temporal, solo de este usuario
    int port;
} Host;
extern Host host;

#endif
