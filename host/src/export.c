// `web APP.pz --export FOLDER`: la app en una carpeta que da cualquier servidor de
// archivos. Lleva el programa compilado, la VM y Trama, y los archivos que el programa
// nombra. Los demás se piden con --with: la carpeta es pública y no se adivina qué va.
#define _GNU_SOURCE
#include "host.h"
#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

// Sin _ delante: GitHub Pages no da esas carpetas.
#define CODE "kintsugi-web"
#define PROGRAM "app.kbc"
#define TYPE_STRING 7   // TYPE.STRING de vm/src/kbc.js

typedef struct {
    char from[PATH_MAX], to[PATH_MAX];   // la carpeta de la app y la de salida, reales
    struct { char *real, *name; } * own;  // los archivos de la app que van
    size_t count, files;
    size_t bytes;
} Export;

static void write_file(Export* e, const char* name, const void* data, size_t len) {
    char path[PATH_MAX + 8];
    if (snprintf(path, sizeof path, "%s/%s", e->to, name) >= PATH_MAX) fail("%s: %s", name, strerror(ENAMETOOLONG));
    for (char* at = path + strlen(e->to) + 1; (at = strchr(at, '/')); *at++ = '/') {
        *at = '\0';
        if (mkdir(path, 0777) != 0 && errno != EEXIST) fail("%s: %s", path, strerror(errno));
    }
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0666);
    FILE* f = fd < 0 ? NULL : fdopen(fd, "w");
    if (!f) fail("%s: %s", path, strerror(errno));
    bool ok = !len || fwrite(data, 1, len, f) == len;
    if (fclose(f) != 0 || !ok) fail("%s: %s", path, strerror(errno));
    e->files++;
    e->bytes += len;
}

static void copy_file(Export* e, const char* path, const char* name) {
    Buf data = { 0 };
    if (!read_file(path, &data)) fail("%s: it cannot be read", path);
    write_file(e, name, data.data, data.len);
    buf_free(&data);
}

// El código de una parte: PARTE/src, entera.
static void copy_code(Export* e, const char* inner) {
    char dir[PATH_MAX + 512], name[1024];
    snprintf(dir, sizeof dir, "%s/%s", host.web, inner);
    DIR* d = opendir(dir);
    if (!d) fail("%s: %s", dir, strerror(errno));
    for (struct dirent* f; (f = readdir(d));) {
        struct stat s;
        if (f->d_name[0] == '.' || fstatat(dirfd(d), f->d_name, &s, 0) != 0) continue;
        if (snprintf(name, sizeof name, "%s/%s", inner, f->d_name) >= (int)sizeof name) fail("%s: %s", dir, strerror(ENAMETOOLONG));
        if (S_ISDIR(s.st_mode)) { copy_code(e, name); continue; }
        char path[PATH_MAX + 1024], out[1100];
        snprintf(path, sizeof path, "%s/%s", host.web, name);
        snprintf(out, sizeof out, CODE "/%s", name);
        copy_file(e, path, out);
    }
    closedir(d);
}

// ---------------------------------------------------------------- lo de la app

static bool is_code(const char* name) { return ends_with(name, ".pz") || ends_with(name, ".kbc") || ends_with(name, ".kbc.map"); }

/** Su nombre dentro de la app, o NULL si sale de ella, es oculto o no existe. */
static const char* inside(const Export* e, const char* path, char* real, struct stat* s) {
    if (!realpath(path, real) || stat(real, s) != 0) return NULL;
    size_t n = strcmp(e->from, "/") == 0 ? 0 : strlen(e->from);
    if (strncmp(real, e->from, n) != 0 || real[n] != '/' || strstr(real + n, "/.")) return NULL;
    return real + n + 1;
}

/** `name`: como lo pide el programa. */
static void add_file(Export* e, const char* real, const char* name) {
    for (size_t i = 0; i < e->count; i++) if (strcmp(e->own[i].name, name) == 0) return;
    if (strcmp(name, "index.html") == 0 || strcmp(name, PROGRAM) == 0 || strncmp(name, CODE "/", strlen(CODE) + 1) == 0)
        fail("%s: the export makes a file with that name. Rename yours", name);
    if (access(real, R_OK) != 0) fail("%s: it cannot be read", real);
    e->own = must(realloc(e->own, (e->count + 1) * sizeof *e->own));
    e->own[e->count].real = must(strdup(real));
    e->own[e->count++].name = must(strdup(name));
}

// Una carpeta de --with: sin lo oculto, el código, los enlaces a otras ni la de salida.
static void add_folder(Export* e, const char* real, const char* name) {
    if (strcmp(real, e->to) == 0) return;
    DIR* d = opendir(real);
    if (!d) fail("%s: %s", real, strerror(errno));
    for (struct dirent* f; (f = readdir(d));) {
        char path[PATH_MAX + 260], within[PATH_MAX], out[PATH_MAX];
        struct stat s, link;
        if (f->d_name[0] == '.' || is_code(f->d_name)) continue;
        snprintf(path, sizeof path, "%s/%s", real, f->d_name);
        if (snprintf(out, sizeof out, "%s%s%s", name, *name ? "/" : "", f->d_name) >= (int)sizeof out) fail("%s: %s", path, strerror(ENAMETOOLONG));
        if (!inside(e, path, within, &s) || lstat(path, &link) != 0) continue;
        if (S_ISREG(s.st_mode) && !is_code(within)) add_file(e, within, out);
        else if (S_ISDIR(link.st_mode)) add_folder(e, within, out);
    }
    closedir(d);
}

static void add_given(Export* e, const char* given) {
    char path[2 * PATH_MAX], real[PATH_MAX];
    struct stat s;
    snprintf(path, sizeof path, "%s/%s", e->from, given);
    if (given[0] == '/' || access(path, F_OK) != 0) fail("--with %s: it is not in the folder of the program", given);
    if (realpath(path, real) && strcmp(real, e->from) == 0) { add_folder(e, real, ""); return; }
    const char* name = inside(e, path, real, &s);
    if (!name) fail("--with %s: it is hidden, or out of the folder of the program", given);
    if (S_ISDIR(s.st_mode)) add_folder(e, real, name);
    else if (is_code(name)) fail("--with %s: the code of the program is already in the export, compiled", given);
    else if (S_ISREG(s.st_mode)) add_file(e, real, name);
    else fail("--with %s: it is not a file", given);
}

/** Un texto del programa: si es un archivo de la app, se copia; si empieza por una de sus
 *  carpetas ("images/{n}.png", "images/" + n), se avisa, porque no se sabe cuáles usa. */
static void add_named(Export* e, const char* text, Buf* folders) {
    while (strncmp(text, "./", 2) == 0) text += 2;
    if (!*text || *text == '/' || strstr(text, "//") || strstr(text, "..")) return;
    char path[2 * PATH_MAX], real[PATH_MAX];
    struct stat s;
    snprintf(path, sizeof path, "%s/%s", e->from, text);
    if (inside(e, path, real, &s) && S_ISREG(s.st_mode)) {
        if (!is_code(text) && !is_code(real)) add_file(e, real, text);
        return;
    }
    char* start = must(strndup(text, strcspn(text, "{")));
    char* slash = strrchr(start, '/');
    if (slash && (strchr(text, '{') || !slash[1])) {
        slash[1] = '\0';
        char line[PATH_MAX];
        snprintf(path, sizeof path, "%s/%s", e->from, start);
        snprintf(line, sizeof line, "\n%s\n", start);
        if (inside(e, path, real, &s) && S_ISDIR(s.st_mode) && !(folders->data && strstr(folders->data, line))) {
            if (!folders->len) buf_text(folders, "\n");
            buf_text(folders, line + 1);
        }
    }
    free(start);
}

/** El texto que empieza en `at` (tipo, longitud en varint y él), o NULL. */
static char* text_at(const Buf* kbc, size_t at) {
    const unsigned char* b = (const unsigned char*)kbc->data;
    if (b[at] != TYPE_STRING || at + 2 >= kbc->len) return NULL;
    size_t n = b[at + 1], from = at + 2;
    if (n & 0x80) n = (n & 0x7f) | (size_t)b[from++] << 7;   // hasta 16 KB: una ruta cabe
    if (n == 0 || n >= PATH_MAX || n > kbc->len - from) return NULL;
    for (size_t i = 0; i < n; i++) if (b[from + i] < ' ') return NULL;
    return must(strndup(kbc->data + from, n));
}

// ---------------------------------------------------------------- la carpeta

// Solo una carpeta vacía o la de otra exportación: no se mezcla con nada tuyo.
static void open_folder(Export* e, const char* to) {
    if (mkdir(to, 0777) != 0 && errno != EEXIST) fail("%s: %s", to, strerror(errno));
    DIR* d = realpath(to, e->to) ? opendir(e->to) : NULL;
    if (!d) fail("%s: %s", to, strerror(errno));
    bool any = false, code = false, program = false;
    for (struct dirent* f; (f = readdir(d));) {
        if (f->d_name[0] == '.') continue;   // .git
        any = true;
        code = code || strcmp(f->d_name, CODE) == 0;
        program = program || strcmp(f->d_name, PROGRAM) == 0;
    }
    closedir(d);
    if (any && !(code && program)) fail("%s has other files: give an empty folder, a new one or the one of another export", to);
}

int export_app(Program* p, const char* to, const char* const* with, size_t with_count) {
    atexit(host_clean);   // también si falla
    host_work();
    Export e = { 0 };
    Buf error = { 0 }, modules = { 0 }, folders = { 0 }, page = { 0 };
    if (!realpath(p->dir, e.from)) fail("%s: %s", p->dir, strerror(errno));
    if (!parts_need("site") || !parts_need("vm") || !parts_need("trama")) return 1;
    if (!programs_compile(p, &error)) fail("%s cannot run in the browser:\n%s", p->name, error.data);
    if (programs_modules(p, &modules)) {
        Buf names = { 0 };
        modules_names(&modules, &names);
        fail("%s uses modules (%s), and they need a computer that runs them: a folder of files cannot. Use kintsugictl web --site", p->name, names.len ? names.data : "!# connect");
    }

    // Primero, todo lo que puede estar mal; la carpeta se toca después.
    if (!realpath(to, e.to)) e.to[0] = '\0';   // aún no está
    static const char* const OPTIONAL[][2] = { { "terminal", "terminal" }, { "web", "site" }, { "karakuri", "karakuri" } };   // como en trama/src/page.js
    bool named[sizeof OPTIONAL / sizeof *OPTIONAL] = { false };
    for (size_t at = 0; at < p->kbc.len; at++) {
        char* text = text_at(&p->kbc, at);
        if (!text) continue;
        for (size_t i = 0; i < sizeof OPTIONAL / sizeof *OPTIONAL; i++) {
            if (named[i] || strcmp(text, OPTIONAL[i][0]) != 0) continue;
            if (!parts_need(OPTIONAL[i][1])) return 1;
            named[i] = true;
        }
        add_named(&e, text, &folders);
        free(text);
    }
    for (size_t i = 0; i < with_count; i++) add_given(&e, with[i]);

    open_folder(&e, to);
    copy_code(&e, "vm/src");
    copy_code(&e, "trama/src");
    for (size_t i = 0; i < sizeof OPTIONAL / sizeof *OPTIONAL; i++) {
        char part[32];
        snprintf(part, sizeof part, "%s/src", OPTIONAL[i][1]);
        if (named[i]) copy_code(&e, part);
    }
    for (size_t i = 0; i < e.count; i++) copy_file(&e, e.own[i].real, e.own[i].name);

    // Sin las líneas para los errores (el .map): lleva las rutas de este equipo.
    write_file(&e, PROGRAM, p->kbc.data, p->kbc.len);
    char *icon = programs_icon(p), head[64] = "";
    if (icon) {
        const char* name = ends_with(icon, ".svg") ? CODE "/icon.svg" : CODE "/icon.png";
        copy_file(&e, icon, name);
        snprintf(head, sizeof head, "<link rel=\"icon\" href=\"%s\">", name);
        free(icon);
    }
    page_html(&page, &(Look){ .title = p->name, .head = head }, "<body><script type=\"module\">import { start } from \"./" CODE "/trama/src/page.js\"; start({\"kbc\":\"" PROGRAM "\",\"modules\":{},\"lines\":false});</script>");
    write_file(&e, "index.html", page.data, page.len);

    printf("Exported %s to %s (%zu files, %zu KB)\n", p->name, to, e.files, (e.bytes + 1023) / 1024);
    printf(e.count ? "Files of the program in it, that anyone will be able to see:\n" : "No other files of the program are in it. To add them: --with PATH\n");
    for (size_t i = 0; i < e.count; i++) printf("  %s\n", e.own[i].name);
    for (char *at = folders.data ? folders.data + 1 : NULL, *end; at && (end = strchr(at, '\n')); at = end + 1) {
        *end = '\0';
        bool given = false;
        for (size_t i = 0; i < e.count && !given; i++) given = strncmp(e.own[i].name, at, strlen(at)) == 0;
        if (!given) fprintf(stderr, "kintsugi-web: the program uses files of %s, but not by their whole name. To add them: --with %s\n", at, at);
    }
    printf("Upload the whole folder to a web server: opening index.html from the disk does not work\n");
    for (size_t i = 0; i < e.count; i++) { free(e.own[i].real); free(e.own[i].name); }
    free(e.own);
    buf_free(&error);
    buf_free(&folders);
    buf_free(&page);
    return 0;
}
