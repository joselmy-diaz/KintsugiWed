// Una página web escrita en Kintsugi (--site site.pz; site/README.md). site.pz corre
// en su proceso, con site/server/bridge.pz: da la configuración al arrancar y contesta
// a su `api`, una petición detrás de otra. Lo demás (rutas, páginas, archivos y
// redirecciones) se hace aquí, sin esperarle.
#define _GNU_SOURCE
#include "host.h"
#include <dirent.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

#define START_MS 15000
#define CALL_MS 30000
#define MAX_QUEUE 100
#define MAX_BODY (1024 * 1024)
#define MAX_PARAMS 16

typedef struct {
    char *pattern, *title, *description, *head;
    Program program;
    pthread_mutex_t build;   // se compila una vez
    bool built, unsafe;      // unsafe: sus módulos no valen para un sitio público
    Buf error;
} Page;
typedef struct { char *a, *b, *c; } Entry;
typedef struct { Entry* at; size_t count; } List;

struct Site {
    atomic_int refs;
    char* problem;           // si no vale: lo demás puede faltar
    char *title, *description, *lang, *head, *icon;
    bool public, apps;
    int port;                // -1: no lo dice
    double hours;            // 0: no lo dice
    Page* pages;
    size_t page_count;
    Page* not_found;
    List files, api, redirects, headers, domains;   // {ruta, carpeta}, {método, ruta, clave}, {de, a}, {nombre, valor}, {nombre}
    Buf themes;              // JSON
    char** theme_files;      // hasta NULL
    int64_t since;           // cuándo se leyó (reload_clock)
};

static char *site_file, *site_dir, *main_file;
static bool was_public;      // solo se elige al arrancar: así se mira la sesión
static pthread_mutex_t site_lock = PTHREAD_MUTEX_INITIALIZER;   // current, look_again y seen
static Site* current;
static int64_t look_again;   // mirar si cambió algún .pz: en cada petición, salvo que cueste
static uint64_t seen;
static bool stale;           // cambió un archivo de fuera de la carpeta, que look() no ve
static pthread_mutex_t turn = PTHREAD_MUTEX_INITIALIZER;        // worker
static Worker worker;
static atomic_int waiting;

// ---------------------------------------------------------------- la configuración

static char* copy(const char* text) { return must(strdup(text)); }

static void list_add(List* l, const char* a, const char* b, const char* c) {
    l->at = must(realloc(l->at, (l->count + 1) * sizeof *l->at));
    l->at[l->count++] = (Entry){ copy(a), copy(b), copy(c) };
}
static void list_free(List* l) {
    for (size_t i = 0; i < l->count; i++) { free(l->at[i].a); free(l->at[i].b); free(l->at[i].c); }
    free(l->at);
}
static void page_free(Page* p) {
    free(p->pattern); free(p->title); free(p->description); free(p->head);
    program_clear(&p->program);
    pthread_mutex_destroy(&p->build);
    buf_free(&p->error);
}

void site_release(Site* s) {
    if (!s || atomic_fetch_sub(&s->refs, 1) != 1) return;
    for (size_t i = 0; i < s->page_count; i++) page_free(&s->pages[i]);
    if (s->not_found) page_free(s->not_found);
    free(s->pages); free(s->not_found);
    list_free(&s->files); list_free(&s->api); list_free(&s->redirects); list_free(&s->headers); list_free(&s->domains);
    free(s->problem); free(s->title); free(s->description); free(s->lang); free(s->head); free(s->icon);
    buf_free(&s->themes);
    for (char** f = s->theme_files; f && *f; f++) free(*f);
    free(s->theme_files);
    free(s);
}

static bool wrong(Site* s, const char* format, ...) __attribute__((format(printf, 2, 3)));
static bool wrong(Site* s, const char* format, ...) {
    if (s->problem) return false;   // el primero
    va_list args;
    va_start(args, format);
    if (vasprintf(&s->problem, format, args) < 0) must(NULL);
    va_end(args);
    return false;
}

static bool inside(const char* dir, const char* file) {
    size_t n = strlen(dir);
    return strncmp(dir, file, n) == 0 && (!file[n] || file[n] == '/' || dir[n - 1] == '/');
}
static bool address(Site* s, const char* path, const char* where) {
    if (path[0] != '/' || path[1] == '/' || path[strcspn(path, "?#\\% \t\r\n")]) return wrong(s, "%s: \"%s\" must start with / and be only a path", where, path);
    if (path[1] == '_') return wrong(s, "%s: \"%s\": what starts with /_ is for the server", where, path);
    return true;
}
/** Ese archivo o carpeta del sitio, entero; NULL si no vale. */
static char* find(Site* s, const char* path, const char* where, bool folder) {
    char *joined = NULL, real[PATH_MAX];
    struct stat st;
    if (asprintf(&joined, "%s%s%s", path[0] == '/' ? "" : site_dir, path[0] == '/' ? "" : "/", path) < 0) must(NULL);
    bool there = realpath(joined, real) && stat(real, &st) == 0;
    free(joined);
    if (!there) wrong(s, "%s: %s does not exist", where, path);
    else if (!inside(site_dir, real)) wrong(s, "%s: %s is outside the folder of the site", where, path);
    else if (folder ? !S_ISDIR(st.st_mode) : !S_ISREG(st.st_mode)) wrong(s, "%s: %s is not a %s", where, path, folder ? "folder" : "file");
    else return copy(real);
    return NULL;
}
static bool page_start(Site* s, Page* p, const char* program, const char* where) {
    pthread_mutex_init(&p->build, NULL);
    if (!ends_with(program, ".pz")) return wrong(s, "%s: give a .pz program", where);
    char* file = find(s, program, where, false);
    if (!file) return false;
    program_set(&p->program, file);
    free(file);
    return true;
}

static size_t colons(const char* text) { size_t n = 0; for (; *text; text++) n += *text == ':'; return n; }
// Las fijas antes que las que tienen :nombre.
static int by_colons(const void* a, const void* b) {
    const Page *x = a, *y = b;
    size_t n = colons(x->pattern), m = colons(y->pattern);
    return n != m ? (n < m ? -1 : 1) : strcmp(x->pattern, y->pattern);
}
static int by_length(const void* a, const void* b) {
    size_t n = strlen(((const Entry*)a)->a), m = strlen(((const Entry*)b)->a);
    return n < m ? 1 : n > m ? -1 : 0;
}

// clean() de bridge.pz, al revés.
static void unescape(char* text) {
    char* out = text;
    for (; *text; text++) {
        if (*text != '\\' || !text[1]) { *out++ = *text; continue; }
        text++;
        *out++ = *text == 'n' ? '\n' : *text == 'r' ? '\r' : *text == 't' ? '\t' : *text;
    }
    *out = '\0';
}
/** "clave a\tb\tc" partido; los que faltan, "". */
static char* fields(char* line, char* out[5]) {
    char* rest = line + strcspn(line, " ");
    if (*rest) *rest++ = '\0';
    for (int i = 0; i < 5; i++) {
        size_t n = strcspn(rest, "\t");
        out[i] = rest;
        rest += n;
        if (*rest) *rest++ = '\0';
        unescape(out[i]);
    }
    return line;
}

#define NAME_CHARS "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-"
static bool plain(const char* text, const char* allowed) { return *text && !text[strspn(text, allowed)]; }
static bool header_ok(const char* name, const char* value) {
    for (const char* c = value; *c; c++) if (*c != '\t' && ((unsigned char)*c < ' ' || (unsigned char)*c > '~')) return false;
    return plain(name, NAME_CHARS);
}
static bool redirect_ok(const char* to) {
    bool local = to[0] == '/' && to[1] != '/' && to[1] != '\\', far = strncmp(to, "http://", 7) == 0 || strncmp(to, "https://", 8) == 0;
    for (const char* c = to; *c; c++) if (*c <= ' ' || *c > '~') return false;
    return local || far;
}
static void set(char** to, const char* text) { free(*to); *to = copy(text); }

static void setting(Site* s, char* line) {
    char *f[5], where[600];
    const char* key = fields(line, f);
    if (strcmp(key, "error") == 0) wrong(s, "%s", f[0]);
    else if (strcmp(key, "title") == 0) set(&s->title, f[0]);
    else if (strcmp(key, "description") == 0) set(&s->description, f[0]);
    else if (strcmp(key, "head") == 0) set(&s->head, f[0]);
    else if (strcmp(key, "lang") == 0) {
        if (plain(f[0], NAME_CHARS)) set(&s->lang, f[0]);
        else wrong(s, "lang: a code like \"en\" or \"es\"");
    }
    else if (strcmp(key, "icon") == 0) { free(s->icon); s->icon = find(s, f[0], "icon", false); }
    else if (strcmp(key, "public") == 0) s->public = strcmp(f[0], "true") == 0;
    else if (strcmp(key, "apps") == 0) s->apps = strcmp(f[0], "true") == 0;
    else if (strcmp(key, "port") == 0) {
        s->port = plain(f[0], "0123456789") && strlen(f[0]) < 6 ? atoi(f[0]) : 65536;
        if (s->port > 65535) wrong(s, "port: from 0 to 65535");
    }
    else if (strcmp(key, "hours") == 0) {
        s->hours = strtod(f[0], NULL);
        if (!(s->hours > 0 && s->hours <= 24)) wrong(s, "hours: from 0 to 24");
    }
    else if (strcmp(key, "domain") == 0) {
        size_t name = strspn(f[0], NAME_CHARS ".");
        if (name && (!f[0][name] || (f[0][name] == ':' && plain(f[0] + name + 1, "0123456789")))) list_add(&s->domains, f[0], "", "");
        else wrong(s, "domains: \"%s\" is not a name like example.com", f[0]);
    }
    else if (strcmp(key, "header") == 0) {
        if (header_ok(f[0], f[1])) list_add(&s->headers, f[0], f[1], "");
        else wrong(s, "headers: \"%s\" is not valid (a name and a text of one line)", f[0]);
    }
    else if (strcmp(key, "redirect") == 0) {
        if (!redirect_ok(f[1])) wrong(s, "redirects, %s: give a path or an http(s) address", f[0]);
        else if (address(s, f[0], "redirects")) list_add(&s->redirects, f[0], f[1], "");
    }
    else if (strcmp(key, "api") == 0) { if (address(s, f[1], "api")) list_add(&s->api, f[0], f[1], f[2]); }
    else if (strcmp(key, "files") == 0) {
        snprintf(where, sizeof where, "files, %s", f[0]);
        char* dir = address(s, f[0], "files") ? find(s, f[1], where, true) : NULL;
        if (!dir) return;
        Buf at = { 0 };   // con una barra al final, y solo una
        buf_text(&at, f[0]);
        while (at.len && at.data[at.len - 1] == '/') at.data[--at.len] = '\0';
        buf_text(&at, "/");
        list_add(&s->files, at.data, dir, "");
        buf_free(&at);
        free(dir);
    }
    else if (strcmp(key, "not_found") == 0) {
        s->not_found = must(calloc(1, sizeof *s->not_found));
        *s->not_found = (Page){ .pattern = copy("404"), .title = copy(s->title), .description = copy(""), .head = copy(s->head) };
        page_start(s, s->not_found, f[0], "not_found");
    }
    else if (strcmp(key, "page") == 0) {
        snprintf(where, sizeof where, "pages, %s", f[0]);
        if (!address(s, f[0], "pages")) return;
        s->pages = must(realloc(s->pages, (s->page_count + 1) * sizeof *s->pages));
        Page* p = &s->pages[s->page_count++];
        *p = (Page){ .pattern = copy(f[0]), .title = copy(f[2]), .description = copy(f[3]), .head = copy(f[4]) };
        page_start(s, p, f[1], where);
    }
    else if (strcmp(key, "theme") == 0 || strcmp(key, "theme_file") == 0) {
        buf_printf(&s->themes, "%s\"%s\":", s->themes.len ? "," : "{", f[0]);
        if (key[5]) {
            Buf conf = { 0 };
            char* file = find(s, f[1], "theme", false);
            if (file && read_file(file, &conf)) buf_json(&s->themes, conf.data ? conf.data : "");
            buf_free(&conf);
            size_t n = 0;
            while (s->theme_files && s->theme_files[n]) n++;
            s->theme_files = must(realloc(s->theme_files, (n + 2) * sizeof *s->theme_files));
            s->theme_files[n] = file;
            s->theme_files[n + 1] = NULL;
        } else {   // es JSON; "<" solo puede estar en un texto
            for (const char* c = f[1]; *c; c++) if (*c == '<') buf_text(&s->themes, "\\u003c"); else buf_add(&s->themes, c, 1);
        }
    }
}

static void check_site(Site* s) {
    if (s->public && s->apps) wrong(s, "a public site cannot give the apps of this computer");
    // Una carpeta de `files` se da entera: no puede tener los programas dentro.
    for (size_t i = 0; i < s->files.count; i++) {
        const char* open = s->files.at[i].b;
        bool has = inside(open, site_dir);
        for (size_t j = 0; j < s->page_count; j++) has = has || (s->pages[j].program.file && inside(open, s->pages[j].program.file));
        if (has) wrong(s, "files, %s: that folder has the programs of the site; put what visitors can see in its own folder", s->files.at[i].a);
    }
    if (!s->page_count && !s->api.count && !s->files.count) wrong(s, "the site has no pages, files or api");
    if (s->problem) return;
    if (s->page_count) qsort(s->pages, s->page_count, sizeof *s->pages, by_colons);
    if (s->files.count) qsort(s->files.at, s->files.count, sizeof *s->files.at, by_length);
    // Cada programa, en su dirección. Los mutex no se copian: se inician donde se quedan.
    for (size_t i = 0; i < s->page_count; i++) {
        pthread_mutex_init(&s->pages[i].build, NULL);
        free(s->pages[i].program.url);
        if (asprintf(&s->pages[i].program.url, "/_page/%zu", i) < 0) must(NULL);
    }
    if (s->not_found) set(&s->not_found->program.url, "/_page/404");
    buf_text(&s->themes, "}");
}

// ---------------------------------------------------------------- site.pz

// Con `turn`. Lo arranca otra vez y lee lo que dice.
static Site* start(void) {
    Site* s = must(calloc(1, sizeof *s));
    atomic_init(&s->refs, 1);
    s->port = -1;
    s->since = reload_clock();
    s->title = copy("Kintsugi"); s->description = copy(""); s->lang = copy("en"); s->head = copy("");
    worker_stop(&worker);
    worker_mark(&worker);
    // Lo que se ejecuta importa site.pz; sus rutas (fs) son relativas a su carpeta.
    Buf text = { 0 }, noise = { 0 };
    buf_printf(&text, "!# import \"%s\" in kintsugi_site\n!# import \"%s/site/server/bridge.pz\" in kintsugi_bridge\n"
        "kintsugi_bridge.serve(kintsugi_site.site, \"%s\");\n", site_file, host.web, worker.mark);
    FILE* f = fopen(main_file, "we");
    bool ok = f && fwrite(text.data, 1, text.len, f) == text.len;
    if (f && fclose(f) != 0) ok = false;
    buf_free(&text);
    char* app_dir = NULL;
    if (asprintf(&app_dir, "KINTSUGI_APP_DIR=%s", site_dir) < 0) must(NULL);
    char** env = environment((const char*[]){ "NO_COLOR=1", app_dir, NULL }, (const char*[]){ "KINTSUGI_APP_DIR", "NO_COLOR", NULL });
    free(app_dir);
    // Los errores, por la misma tubería: así uno va antes que su respuesta.
    ok = ok && worker_start(&worker, (char*[]){ (char*)host.kintsugictl, main_file, NULL }, env, site_dir, true);
    environment_free(env);
    int64_t until = clock_ms() + START_MS;
    for (bool more = ok; more;) {
        Buf line = { 0 };
        ok = more = worker_talk(&worker, NULL, 0, until, &line, &noise);
        if (more && strncmp(line.data, "end", 3) == 0) more = false;
        else if (more) setting(s, line.data);
        buf_free(&line);
    }
    if (!ok) {
        wrong(s, "%s", noise.len ? noise.data : "it did not start");
        worker_kill(&worker);
    } else {
        check_site(s);
    }
    buf_free(&noise);
    return s;
}

// Cuándo cambió cada .pz y .conf de la carpeta.
static void look(const char* dir, int depth, int* left, uint64_t* sum) {
    DIR* d = opendir(dir);
    if (!d) return;
    for (struct dirent* e; *left > 0 && (e = readdir(d));) {
        if (e->d_name[0] == '.' || strcmp(e->d_name, "node_modules") == 0) continue;
        (*left)--;
        char* path = NULL;
        struct stat st;
        if (asprintf(&path, "%s/%s", dir, e->d_name) < 0) must(NULL);
        if (e->d_type == DT_DIR) {
            if (depth > 0) look(path, depth - 1, left, sum);
        } else if ((ends_with(e->d_name, ".pz") || ends_with(e->d_name, ".conf")) && stat(path, &st) == 0) {
            uint64_t h = 1469598103934665603u;
            for (const char* c = path; *c; c++) h = (h ^ (unsigned char)*c) * 1099511628211u;
            h = (h ^ (uint64_t)st.st_mtim.tv_sec) * 1099511628211u;
            h = (h ^ (uint64_t)st.st_mtim.tv_nsec) * 1099511628211u;
            *sum += (h ^ (uint64_t)st.st_size) * 1099511628211u;   // sumado: el orden de la carpeta da igual
        }
        free(path);
    }
    closedir(d);
}

/** Con `turn`: site.pz otra vez. */
static void restart(uint64_t sum) {
    Site* fresh = start();
    pthread_mutex_lock(&site_lock);
    Site* old = current;
    current = fresh;
    seen = sum;
    stale = false;
    pthread_mutex_unlock(&site_lock);
    site_release(old);
}

Site* site_now(void) {
    pthread_mutex_lock(&site_lock);
    bool time = !current || stale || clock_ms() >= look_again;
    bool old = stale;
    uint64_t before = seen;
    pthread_mutex_unlock(&site_lock);
    uint64_t sum = 0;
    int left = 20000;
    if (time) {
        int64_t began = clock_ms();
        look(site_dir, 8, &left, &sum);
        int64_t now = clock_ms();
        pthread_mutex_lock(&site_lock);
        look_again = now + (now - began) * 20;   // una carpeta enorme: el 5 % del tiempo, como mucho
        pthread_mutex_unlock(&site_lock);
    }
    if (time && (old || sum != before)) {
        pthread_mutex_lock(&turn);
        pthread_mutex_lock(&site_lock);
        bool done = current && seen == sum && !stale;   // otro ya lo hizo
        pthread_mutex_unlock(&site_lock);
        if (!done) restart(sum);
        pthread_mutex_unlock(&turn);
    }
    pthread_mutex_lock(&site_lock);
    Site* s = current;
    atomic_fetch_add(&s->refs, 1);
    pthread_mutex_unlock(&site_lock);
    return s;
}

/** Cambió algo que la página de `since` no tiene. */
static void site_changed(int64_t since) {
    pthread_mutex_lock(&site_lock);
    stale = stale || (current && current->since <= since);
    pthread_mutex_unlock(&site_lock);
}

static bool build(Page* p);

void site_open(const char* path, SiteOptions* options) {
    char real[PATH_MAX];
    if (!realpath(path, real)) fail("%s does not exist", path);
    if (!ends_with(real, ".pz")) fail("%s is not a .pz program", path);
    if (strpbrk(real, "\"\\\n")) fail("%s: that name does not work for a site", path);
    site_file = copy(real);
    site_dir = copy(real);
    char* last = strrchr(site_dir, '/');
    last[last == site_dir] = '\0';
    if (asprintf(&main_file, "%s%s", host.work, strrchr(site_file, '/')) < 0) must(NULL);   // con su nombre: es su identidad en el demonio
    Site* s = site_now();
    if (s->problem) {
        char* problem = copy(s->problem);
        worker_kill(&worker);
        host_clean();
        fail("%s: %s", path, problem);
    }
    was_public = s->public;
    // Público: que nada quede abierto por olvido se mira antes de atender a nadie.
    for (size_t i = 0; was_public && i < s->page_count; i++) {
        if (build(&s->pages[i]) || !s->pages[i].unsafe) continue;
        worker_kill(&worker);
        host_clean();
        fail("%s: %s", s->pages[i].pattern, s->pages[i].error.data);
    }
    *options = (SiteOptions){ s->public, s->apps, s->port, s->hours };
    site_release(s);
}

bool site_public(void) { return was_public; }

bool site_domain(const char* name) {
    if (!site_file || !name) return false;
    pthread_mutex_lock(&site_lock);
    bool ours = false;
    for (size_t i = 0; current && i < current->domains.count; i++) ours = ours || strcasecmp(current->domains.at[i].a, name) == 0;
    pthread_mutex_unlock(&site_lock);
    return ours;
}

void site_print(void) {
    Site* s = site_now();
    for (size_t i = 0; i < s->page_count; i++)
        printf("  http://127.0.0.1:%d%s  %s\n", host.port, s->pages[i].pattern, s->pages[i].program.file + strlen(site_dir) + 1);
    site_release(s);
    if (was_public) printf("Public: anyone who can reach that port enters, without a key\n");
    if (was_public && host.reload) printf("Reload: the pages load again when a file changes, and they show the errors: not for publishing\n");
}

// ---------------------------------------------------------------- contestar

typedef struct { const char *name[MAX_PARAMS], *value[MAX_PARAMS]; size_t name_len[MAX_PARAMS], len[MAX_PARAMS], count; } Params;

/** ¿Vale `path` para "/notes/:id"? */
static bool matches(const char* pattern, const char* path, Params* p) {
    p->count = 0;
    for (;;) {
        pattern += strspn(pattern, "/");
        path += strspn(path, "/");
        if (!*pattern || !*path) return !*pattern && !*path;
        size_t n = strcspn(pattern, "/"), m = strcspn(path, "/");
        if (*pattern == ':') {
            if (p->count == MAX_PARAMS) return false;
            p->name[p->count] = pattern + 1;
            p->name_len[p->count] = n - 1;
            p->value[p->count] = path;
            p->len[p->count++] = m;
        } else if (n != m || strncmp(pattern, path, n) != 0) {
            return false;
        }
        pattern += n;
        path += m;
    }
}
static void json_part(Buf* b, const char* text, size_t len) {
    char* part = must(strndup(text, len));
    buf_json(b, part);
    free(part);
}

/** a=1&b=2 como objeto JSON. */
static void query_json(Buf* b, const char* q) {
    bool any = false;
    buf_text(b, "{");
    while (*q) {
        size_t len = strcspn(q, "&"), name = strcspn(q, "=&");
        char *key = url_decode(q, name, true), *value = name < len ? url_decode(q + name + 1, len - name - 1, true) : copy("");
        if (len && key && value) {
            if (any) buf_text(b, ",");
            any = true;
            buf_json(b, key);
            buf_text(b, ":");
            buf_json(b, value);
        }
        free(key);
        free(value);
        q += len + (q[len] == '&');
    }
    buf_text(b, "}");
}

/** Las cabeceras del sitio, menos las que trae `own` ("Nombre: valor\r\n"...). */
static char* headers_with(const Site* s, const char* own) {
    Buf b = { 0 };
    buf_text(&b, own);
    for (size_t i = 0; i < s->headers.count; i++) if (!headers_have(own, s->headers.at[i].a)) buf_printf(&b, "%s: %s\r\n", s->headers.at[i].a, s->headers.at[i].b);
    // Origin y Referer hacen falta para los formularios; fuera del sitio, nada.
    if (!headers_have(b.data, "Referrer-Policy")) buf_text(&b, "Referrer-Policy: same-origin\r\n");
    return b.data;
}
static void give(int fd, const Request* r, const Site* s, int status, const char* type, const char* own, const char* body, size_t len) {
    char* headers = headers_with(s, own);
    respond(fd, r, status, type, NULL, headers, body, len);
    free(headers);
}
static void give_error(int fd, const Request* r, const Site* s, int status, const char* error) {
    Buf b = { 0 };
    buf_text(&b, "{\"error\":");
    buf_json(&b, error);
    buf_text(&b, "}");
    give(fd, r, s, status, "application/json", "", b.data, b.len);
    buf_free(&b);
}
static void give_page(int fd, const Request* r, const Site* s, int status, const char* title, const char* body) {
    char* headers = headers_with(s, "");
    page_with(fd, r, &(Look){ .status = status, .title = title, .lang = s->lang, .icon = s->icon != NULL, .headers = headers }, body);
    free(headers);
}
static void nothing_there(int fd, const Request* r, const Site* s) {
    give_page(fd, r, s, 404, "Not found", "<main><h1>Not found</h1><p><a href=\"/\">Home</a></main>");
}
/** Lo que lleva una página del sitio para volver a cargarse. page: la suya, o NULL. */
static void again(Buf* b, const Site* s, const Page* page) {
    Buf address = { 0 };
    buf_printf(&address, "%s/_reload", page ? page->program.url : "");
    reload_script(b, address.data, s->since);
    buf_free(&address);
}
static void give_problem(int fd, const Request* r, const Site* s, const Page* page, const char* title, const char* text) {
    Buf b = { 0 };
    buf_text(&b, "<main><h1>");
    buf_html(&b, title);
    buf_text(&b, "</h1><pre>");
    buf_html(&b, was_public && !host.reload ? "" : text);   // a quien la visita no se le cuenta
    buf_text(&b, "</pre></main>");
    again(&b, s, page);
    give_page(fd, r, s, 500, title, b.data);
    buf_free(&b);
}

typedef struct { int status; char* type; Buf headers, body; bool location; } Answer;

/** Lo que contesta la función: false si falló (ya se escribió por qué). */
static bool call(const char* line, size_t len, const char* key, Answer* a) {
    pthread_mutex_lock(&turn);
    if (!worker_alive(&worker)) {   // se había parado
        uint64_t sum;
        pthread_mutex_lock(&site_lock);
        sum = seen;
        pthread_mutex_unlock(&site_lock);
        restart(sum);
    }
    Buf noise = { 0 };
    bool ok = worker.pid != 0, failed = false;
    int64_t until = clock_ms() + CALL_MS;
    for (bool more = ok; more;) {
        Buf answer = { 0 };
        ok = more = worker_talk(&worker, line, len, until, &answer, &noise);
        len = 0;
        char* f[5];
        const char* k = more ? fields(answer.data, f) : "";
        if (strcmp(k, "end") == 0) more = false;
        else if (strcmp(k, "failed") == 0) failed = true;
        else if (strcmp(k, "status") == 0) a->status = atoi(f[0]);
        else if (strcmp(k, "type") == 0) set(&a->type, f[0]);
        else if (strcmp(k, "body") == 0) buf_text(&a->body, f[0]);
        else if (strcmp(k, "header") == 0) {
            // Las de la conexión son de este servidor.
            static const char* const OURS[] = { "content-length", "connection", "transfer-encoding", "keep-alive", "upgrade" };
            bool skip = false;
            for (size_t i = 0; i < sizeof OURS / sizeof *OURS; i++) skip = skip || strcasecmp(f[0], OURS[i]) == 0;
            if (!header_ok(f[0], f[1])) {
                fprintf(stderr, "%s: the header \"%s\" is not valid\n", key, f[0]);
                failed = true;
            } else if (strcasecmp(f[0], "content-type") == 0) {
                set(&a->type, f[1]);
            } else if (!skip) {
                buf_printf(&a->headers, "%s: %s\r\n", f[0], f[1]);
                a->location = a->location || strcasecmp(f[0], "location") == 0;
            }
        }
        buf_free(&answer);
    }
    if (!ok) worker_kill(&worker);
    // Tras un error de la VM la función da null: no es un «no está».
    if (noise.len && strstr(noise.data, "[ERROR]")) failed = true;
    if (ok && !failed && (a->status < 200 || a->status > 599 || !header_ok("type", a->type))) {
        fprintf(stderr, "%s: its status or its type is not valid\n", key);
        failed = true;
    }
    buf_free(&noise);
    pthread_mutex_unlock(&turn);
    return ok && !failed;
}

bool same_site(const char* address, const char* name, const char** rest) {
    size_t skip = strncmp(address, "http://", 7) == 0 ? 7 : strncmp(address, "https://", 8) == 0 ? 8 : 0, n = strlen(name);
    if (!skip || strncmp(address + skip, name, n) != 0 || (address[skip + n] && address[skip + n] != '/')) return false;
    *rest = address + skip + n;
    return true;
}

// Lo que ve quien envía un formulario de HTML: vuelve a su página, o el error.
static void form_answer(int fd, const Request* r, const Site* s, const Answer* a) {
    const char *referer = request_header(r, "referer"), *back = "";
    if (!referer || !same_site(referer, r->host, &back)) back = "";
    back += strspn(back, "/\\");
    Buf b = { 0 };
    if (a->status < 400) {
        buf_printf(&b, "Location: /%s\r\n", back);
        give(fd, r, s, 303, TYPE_TEXT, b.data, "", 0);
    } else {
        // {"error":"..."}: su texto; otra cosa, tal cual.
        const char* text = a->body.len ? a->body.data : "";
        size_t len = a->body.len;
        char* error = NULL;
        if (strncmp(text, "{\"error\":\"", 10) == 0 && len > 12 && strcmp(text + len - 2, "\"}") == 0 && !memchr(text + 10, '\\', len - 12)) error = must(strndup(text + 10, len - 12));
        buf_text(&b, "<main><h1>");
        buf_html(&b, error ? error : text);
        buf_text(&b, "</h1><p><a href=\"/");
        buf_html(&b, back);
        buf_text(&b, "\">Back</a></main>");
        give_page(fd, r, s, a->status, s->title, b.data);
        free(error);
    }
    buf_free(&b);
}

static bool api(int fd, Request* r, const Site* s) {
    const char* method = strcmp(r->method, "HEAD") == 0 ? "GET" : r->method;
    const Entry* hit = NULL;
    Params params, p;
    bool any = false, reads = strcmp(method, "GET") == 0;
    // La que dice ese método; si no, la que vale para GET y POST. Antes, las fijas.
    for (int own = 1; own >= 0 && !hit; own--) {
        for (size_t i = 0; i < s->api.count; i++) {
            const Entry* e = &s->api.at[i];
            if (!matches(e->b, r->path, &p)) continue;
            any = true;
            if (own ? strcmp(e->a, method) != 0 : *e->a || !(reads || strcmp(method, "POST") == 0)) continue;
            if (hit && colons(hit->b) <= colons(e->b)) continue;
            hit = e;
            params = p;
        }
    }
    if (!any) return false;
    if (!hit) { give_error(fd, r, s, 405, "method not allowed"); return true; }
    // Una petición que cambia algo, solo desde sus páginas (o sin navegador).
    const char* rest;
    if (!reads && r->origin && !(same_site(r->origin, r->host, &rest) && !*rest)) { give_error(fd, r, s, 403, "forbidden"); return true; }
    int status = r->length || request_header(r, "transfer-encoding") ? request_body(fd, r, MAX_BODY) : 0;
    if (!r->length) buf_free(&r->rest);
    if (!status && r->rest.len && strlen(r->rest.data) != r->rest.len) status = 400;
    if (status) { give_error(fd, r, s, status, status == 413 ? "the body is too long" : "bad body"); return true; }
    const char* text = r->rest.len ? r->rest.data : "";
    bool form = r->type && strncasecmp(r->type, "application/x-www-form-urlencoded", 33) == 0;

    Buf b = { 0 };
    buf_text(&b, "{\"key\":");
    buf_json(&b, hit->c);
    buf_text(&b, ",\"request\":{\"method\":");
    buf_json(&b, method);
    buf_text(&b, ",\"path\":");
    buf_json(&b, r->path);
    buf_text(&b, ",\"params\":{");
    for (size_t i = 0; i < params.count; i++) {
        if (i) buf_text(&b, ",");
        json_part(&b, params.name[i], params.name_len[i]);
        buf_text(&b, ":");
        json_part(&b, params.value[i], params.len[i]);
    }
    buf_text(&b, "},\"query\":");
    query_json(&b, r->query);
    buf_text(&b, ",\"headers\":{");
    bool comma = false;
    for (size_t i = 0; i < r->field_count; i++) {
        if (strcasecmp(r->fields[i][0], "cookie") == 0) continue;   // la cookie es del servidor
        char* name = copy(r->fields[i][0]);
        for (char* c = name; *c; c++) if (*c >= 'A' && *c <= 'Z') *c = (char)(*c + 32);
        if (comma) buf_text(&b, ",");
        comma = true;
        buf_json(&b, name);
        buf_text(&b, ":");
        buf_json(&b, r->fields[i][1]);
        free(name);
    }
    buf_text(&b, "},\"body\":");
    buf_json(&b, text);
    if (form) { buf_text(&b, ",\"json\":"); query_json(&b, text); }
    buf_text(&b, "}}\n");

    Answer a = { 0 };
    if (atomic_fetch_add(&waiting, 1) >= MAX_QUEUE) give_error(fd, r, s, 503, "too many requests");
    else if (!call(b.data, b.len, hit->c, &a)) give_error(fd, r, s, 500, "internal error");
    else {
        const char* accept = request_header(r, "accept");
        if (form && accept && strstr(accept, "text/html") && strncmp(a.type, "text/html", 9) != 0 && !a.location) form_answer(fd, r, s, &a);
        else give(fd, r, s, a.status, a.type, a.headers.len ? a.headers.data : "", a.body.len ? a.body.data : "", a.body.len);
    }
    atomic_fetch_sub(&waiting, 1);
    free(a.type);
    buf_free(&a.headers);
    buf_free(&a.body);
    buf_free(&b);
    return true;
}

/** Compilado, una vez hasta que cambie algún archivo. */
static bool build(Page* p) {
    pthread_mutex_lock(&p->build);
    if (!p->built) {
        p->built = true;
        Buf modules = { 0 };
        if (programs_compile(&p->program, &p->error)) {
            buf_free(&p->error);
            char* why = was_public && programs_modules(&p->program, &modules) && modules.len ? modules_unsafe(&modules) : NULL;
            if (why) buf_text(&p->error, why);
            p->unsafe = why != NULL;
            free(why);
            buf_free(&modules);
        }
        if (p->error.len) fprintf(stderr, "%s\n", p->error.data);
    }
    bool ok = !p->error.len;
    pthread_mutex_unlock(&p->build);
    return ok;
}

static void give_program(int fd, const Request* r, const Site* s, Page* p, int status, const Params* params, const Session* session) {
    if (!build(p)) { give_problem(fd, r, s, p, p->title, p->error.data); return; }
    Buf args = { 0 };
    buf_text(&args, "[");
    for (size_t i = 0; i < params->count; i++) {
        if (i) buf_text(&args, ",");
        json_part(&args, params->value[i], params->len[i]);
    }
    buf_text(&args, "]");
    Buf more = { 0 };
    again(&more, s, p);
    char* headers = headers_with(s, "");
    program_with(fd, r, &(Look){ status, p->title, s->lang, p->description, p->head, headers, s->icon != NULL }, &p->program, args.data, s->themes.data, more.data, session);
    free(headers);
    buf_free(&more);
    buf_free(&args);
}

static bool give_file(int fd, const Request* r, const Site* s, const char* dir, const char* path) {
    char* headers = headers_with(s, "");
    // Un .html de sus `files` es una página suya; un dibujo con código, no.
    bool ok = file_from(fd, r, dir, path, ends_with(path, ".svg") ? BOXED : "frame-ancestors 'none'", headers);
    free(headers);
    return ok;
}

/** La página de /_page/N/..., o NULL. */
static Page* page_of(const Site* s, const char* path) {
    if (strncmp(path, "/_page/", 7) != 0) return NULL;
    const char *number = path + 7, *rest = strchr(number, '/');
    size_t digits = strspn(number, "0123456789");
    if (!rest || !digits || digits > 5 || number + digits != rest) return NULL;
    if (strncmp(number, "404/", 4) == 0) return s->not_found;
    return (size_t)atoi(number) < s->page_count ? &s->pages[atoi(number)] : NULL;
}

// /_page/N/...: el programa de una página, sus módulos y lo que pide al lado, que solo sale de `files`.
static void page_part(int fd, Request* r, const Site* s, const Session* session) {
    const char* rest = strchr(r->path + 7, '/');
    Page* p = page_of(s, r->path);
    if (!p) { nothing_there(fd, r, s); return; }
    rest++;
    if (strncmp(rest, "_module/", 8) == 0 && strcmp(r->method, "POST") == 0) {
        if (build(p)) modules_answer(fd, r, &p->program, rest + 8, session, site_dir, "/");
        else nothing_there(fd, r, s);
        return;
    }
    if (strcmp(r->method, "GET") != 0 && strcmp(r->method, "HEAD") != 0) { give(fd, r, s, 405, TYPE_TEXT, "", "method not allowed\n", 19); return; }
    bool map = strcmp(rest, "_app.kbc.map") == 0;
    if (map || strcmp(rest, "_app.kbc") == 0) {
        Buf code = { 0 };
        if (!(map && was_public) && build(p) && programs_code(&p->program, map, &code)) give(fd, r, s, 200, "application/octet-stream", "", code.data, code.len);
        else nothing_there(fd, r, s);
        buf_free(&code);
        return;
    }
    char *joined = NULL, real[PATH_MAX];
    if (asprintf(&joined, "%s/%s", p->program.dir, rest) < 0) must(NULL);
    bool there = realpath(joined, real) != NULL;
    free(joined);
    for (size_t i = 0; there && i < s->files.count; i++) {
        const char* dir = s->files.at[i].b;
        if (inside(dir, real) && real[strlen(dir)] == '/' && give_file(fd, r, s, dir, real + strlen(dir) + 1)) return;
    }
    nothing_there(fd, r, s);
}

static void answer(int fd, Request* r, const Site* s, const Session* session) {
    if (s->problem) {
        fprintf(stderr, "the site: %s\n", s->problem);
        give_problem(fd, r, s, NULL, "The site has a problem", s->problem);
        return;
    }
    if (s->public != was_public) {
        fprintf(stderr, "the site: `public` changed; restart the server to apply it\n");
        give_problem(fd, r, s, NULL, "The site has a problem", "`public` changed: restart the server");
        return;
    }
    if (strncmp(r->path, "/_page/", 7) == 0) { page_part(fd, r, s, session); return; }
    if (api(fd, r, s)) return;
    if (strcmp(r->method, "GET") != 0 && strcmp(r->method, "HEAD") != 0) { give(fd, r, s, 405, TYPE_TEXT, "", "method not allowed\n", 19); return; }
    for (size_t i = 0; i < s->redirects.count; i++) {
        if (strcmp(s->redirects.at[i].a, r->path) != 0) continue;
        Buf to = { 0 };
        buf_printf(&to, "Location: %s\r\n", s->redirects.at[i].b);
        give(fd, r, s, 302, TYPE_TEXT, to.data, "", 0);
        buf_free(&to);
        return;
    }
    if (strcmp(r->path, "/favicon.ico") == 0 && s->icon) {
        if (!give_file(fd, r, s, site_dir, s->icon + strlen(site_dir) + 1)) nothing_there(fd, r, s);
        return;
    }
    Params params;
    for (size_t i = 0; i < s->page_count; i++)
        if (matches(s->pages[i].pattern, r->path, &params)) { give_program(fd, r, s, &s->pages[i], 200, &params, session); return; }
    for (size_t i = 0; i < s->files.count; i++) {
        const Entry* f = &s->files.at[i];
        if (strncmp(r->path, f->a, strlen(f->a)) == 0 && give_file(fd, r, s, f->b, r->path + strlen(f->a))) return;
    }
    if (!s->not_found) { nothing_there(fd, r, s); return; }
    params = (Params){ .value = { r->path }, .len = { strlen(r->path) }, .count = 1 };
    give_program(fd, r, s, s->not_found, 404, &params, session);
}

// /_reload y /_page/N/_reload. El sitio no se guarda mientras se espera: mañana es otro.
static void wait_again(int fd, const Request* r, Site* s) {
    const Page* p = page_of(s, r->path);
    char *program = p ? copy(p->program.file) : NULL, **themes = NULL;
    size_t n = 0;
    while (s->theme_files && s->theme_files[n]) n++;
    themes = must(calloc(n + 1, sizeof *themes));
    for (size_t i = 0; i < n; i++) themes[i] = copy(s->theme_files[i]);
    site_release(s);
    reload_answer(fd, r, program, site_file, (const char* const*)themes, site_changed);
    for (size_t i = 0; i < n; i++) free(themes[i]);
    free(themes);
    free(program);
}

void site_answer(int fd, Request* r, const Session* session) {
    Site* s = site_now();
    if (reload_on() && (strcmp(r->path, "/_reload") == 0 || (strncmp(r->path, "/_page/", 7) == 0 && ends_with(r->path, "/_reload")))) {
        wait_again(fd, r, s);
        return;
    }
    answer(fd, r, s, session);
    site_release(s);
}
