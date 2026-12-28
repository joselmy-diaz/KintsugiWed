// Los programas dados en la línea de órdenes y las apps instaladas (las que puso
// kintsugictl en el menú de aplicaciones: ctl/menu.pz de Kintsugi).
#define _GNU_SOURCE
#include "host.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define MAX_SAID (256 * 1024)   // de los errores del compilador

static Program** programs;      // no cambian después de arrancar, salvo kbc y map
static size_t program_count;
static pthread_mutex_t code_lock = PTHREAD_MUTEX_INITIALIZER;   // kbc y map

static int by_name(const void* a, const void* b) { return strcmp((*(Program* const*)a)->name, (*(Program* const*)b)->name); }

void program_set(Program* p, const char* file) {
    const char* base = strrchr(file, '/') + 1;
    Buf url = { 0 };
    *p = (Program){ .name = must(strndup(base, strlen(base) - 3)), .file = must(strdup(file)),
        .dir = must(strndup(file, (size_t)(base - file) > 1 ? (size_t)(base - file) - 1 : 1)) };
    buf_text(&url, "/");
    buf_uri(&url, p->name);
    p->url = url.data;
}

void program_clear(Program* p) {
    free(p->name);
    free(p->file);
    free(p->dir);
    free(p->url);
    buf_free(&p->kbc);
    buf_free(&p->map);
    buf_free(&p->modules);
}

static void add_one(const char* file, const char* given) {
    if (!ends_with(file, ".pz")) fail("%s is not a .pz program", given);
    const char* base = strrchr(file, '/') + 1;
    char* name = must(strndup(base, strlen(base) - 3));
    Program* other = programs_find(name);
    if (other) {
        if (strcmp(other->file, file) != 0) fail("two programs are called %s", name);
        free(name);
        return;
    }
    free(name);
    Program* p = must(malloc(sizeof *p));
    program_set(p, file);
    programs = must(realloc(programs, (program_count + 1) * sizeof *programs));
    programs[program_count++] = p;
    qsort(programs, program_count, sizeof *programs, by_name);
}

/* Un módulo (!# module) lo usa otro programa: no se abre. */
static bool is_module(const char* file) {
    Buf text = { 0 };
    bool yes = false;
    if (read_file(file, &text) && text.len > 0) {
        for (const char* line = text.data; line && !yes; line = strchr(line, '\n')) {
            line += *line == '\n';
            yes = strncmp(line, "!# module", 9) == 0 && strchr(" \t\r\n", line[9]) != NULL;
        }
    }
    free(text.data);
    return yes;
}

void programs_add(const char* path) {
    char real[PATH_MAX];
    struct stat s;
    if (!realpath(path, real) || stat(real, &s) != 0) fail("%s does not exist", path);
    if (!S_ISDIR(s.st_mode)) { add_one(real, path); return; }
    DIR* d = opendir(real);
    if (!d) fail("%s: %s", path, strerror(errno));
    for (struct dirent* e; (e = readdir(d));) {
        if (!ends_with(e->d_name, ".pz") || strlen(e->d_name) == 3) continue;
        char* file = NULL;
        if (asprintf(&file, "%s/%s", real, e->d_name) < 0) must(NULL);
        if (!is_module(file)) add_one(file, path);
        free(file);
    }
    closedir(d);
}

size_t programs_count(void) { return program_count; }
const Program* programs_at(size_t i) { return programs[i]; }
Program* programs_find(const char* name) {
    for (size_t i = 0; i < program_count; i++) if (strcmp(programs[i]->name, name) == 0) return programs[i];
    return NULL;
}

bool programs_tool(char* const* argv, Buf* said) {
    // Los módulos del navegador (web, karakuri) los conoce el compilador por su descriptor.
    const char* path = getenv("KINTSUGI_PLUGIN_PATH");
    char* plugins = NULL;
    if (asprintf(&plugins, "KINTSUGI_PLUGIN_PATH=%s%s%s/site/plugin", path ? path : "", path && *path ? ":" : "", host.web) < 0) must(NULL);
    // Y cuáles hay: importar otro (fs, dbus...) es un error con su línea.
    char place_file[PATH_MAX + 32], *place = NULL;
    Buf list = { 0 };
    snprintf(place_file, sizeof place_file, "%s/site/plugin/place", host.web);
    if (!read_file(place_file, &list)) buf_text(&list, "");
    if (asprintf(&place, "KINTSUGI_PLACE=%.*s", (int)strcspn(list.data, "\n"), list.data) < 0) must(NULL);
    buf_free(&list);
    char** env = environment((const char*[]){ plugins, place, NULL }, NULL);
    int out[2];
    if (pipe2(out, O_CLOEXEC) != 0) out[0] = out[1] = -1;
    pid_t pid = 0;
    int problem = launch(&pid, host.kintsugictl, argv, env, NULL, (int[]){ -1, out[1], out[1] }, 3);
    environment_free(env);
    free(plugins);
    free(place);
    if (out[1] >= 0) close(out[1]);
    int status = -1;
    if (!problem) {
        char part[4096];
        ssize_t n;
        while (out[0] >= 0 && ((n = read(out[0], part, sizeof part)) > 0 || (n < 0 && errno == EINTR)))
            if (n > 0 && said->len < MAX_SAID) buf_add(said, part, (size_t)n);
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) { }
    } else {
        buf_printf(said, "%s: %s", host.kintsugictl, strerror(problem));
    }
    if (out[0] >= 0) close(out[0]);
    return status == 0;
}

bool programs_compile(Program* p, Buf* error) {
    char hex[16], out[PATH_MAX + 32], map[PATH_MAX + 48];
    random_hex(hex, 6);
    snprintf(out, sizeof out, "%s/%s.kbc", host.work, hex);
    snprintf(map, sizeof map, "%s.map", out);
    bool done = programs_tool((char*[]){ (char*)host.kintsugictl, "-i", "-o", out, p->file, NULL }, error);
    Buf kbc = { 0 }, lines = { 0 };
    bool ok = done && read_file(out, &kbc) && kbc.len > 0;
    if (ok) read_file(map, &lines);
    unlink(out);
    unlink(map);
    if (!ok) {
        if (!error->len) buf_text(error, "it does not compile");
        buf_free(&kbc);
        return false;
    }
    // Los que conecta. Solo se pregunta si llama a alguno: es otra orden.
    Buf modules = { 0 };
    if ((memmem(kbc.data, kbc.len, "_call", 5) || memmem(kbc.data, kbc.len, "_get", 4)) && !modules_find(p, &modules)) {
        buf_add(error, modules.data, modules.len);
        if (!error->len) buf_text(error, "kintsugictl module does not work: is it up to date?");
        buf_free(&modules);
        buf_free(&kbc);
        buf_free(&lines);
        return false;
    }
    pthread_mutex_lock(&code_lock);
    buf_free(&p->modules);
    p->modules = modules;
    buf_free(&p->kbc);
    buf_free(&p->map);
    p->kbc = kbc;
    p->map = lines;
    pthread_mutex_unlock(&code_lock);
    return true;
}

bool programs_modules(Program* p, Buf* out) {
    pthread_mutex_lock(&code_lock);
    if (p->modules.len) buf_add(out, p->modules.data, p->modules.len);
    pthread_mutex_unlock(&code_lock);
    return out->len > 0;
}

bool programs_code(Program* p, bool map, Buf* out) {
    pthread_mutex_lock(&code_lock);
    const Buf* from = map ? &p->map : &p->kbc;
    bool there = from->len > 0;
    if (there) buf_add(out, from->data, from->len);
    pthread_mutex_unlock(&code_lock);
    return there;
}

// ---------------------------------------------------------------- el icono

/** project.pz de la carpeta del programa o de las de arriba, hasta la del repositorio o la
 *  personal: como find_project en el compilador de Kintsugi. Deja la carpeta en `dir`. */
static bool project_of(const Program* p, char dir[PATH_MAX], Buf* text) {
    const char* home = getenv("HOME");
    snprintf(dir, PATH_MAX, "%s", p->dir);
    for (int depth = 0; depth < 32; depth++) {
        char path[PATH_MAX + 16];
        snprintf(path, sizeof path, "%s/project.pz", dir);
        if (read_file(path, text)) return true;
        snprintf(path, sizeof path, "%s/.git", dir);
        if (access(path, F_OK) == 0 || (home && strcmp(dir, home) == 0)) return false;
        char* slash = strrchr(dir, '/');
        if (!slash || slash == dir) return false;
        *slash = '\0';
    }
    return false;
}

char* programs_icon(const Program* p) {
    char dir[PATH_MAX], path[2 * PATH_MAX], real[PATH_MAX], real_dir[PATH_MAX];
    Buf text = { 0 };
    char* icon = NULL;
    if (project_of(p, dir, &text) && text.len > 0) {
        for (const char* line = text.data; line && !icon; line = strchr(line, '\n')) {
            line += *line == '\n';
            if (strncmp(line, "!#", 2) != 0) continue;
            const char* at = line + 2 + strspn(line + 2, " \t");
            if (strncmp(at, "icon", 4) != 0) continue;
            at += 4 + strspn(at + 4, " \t");
            size_t n = *at == '"' ? strcspn(at + 1, "\"\n") : 0;
            if (n > 0 && at[1 + n] == '"') icon = must(strndup(at + 1, n));
        }
    }
    buf_free(&text);
    if (!icon) return NULL;
    // Lo verá quien abra la página: solo una imagen de la carpeta del proyecto, y no oculta.
    snprintf(path, sizeof path, "%s%s%s", icon[0] == '/' ? "" : dir, icon[0] == '/' ? "" : "/", icon);
    free(icon);
    if (!realpath(dir, real_dir) || !realpath(path, real)) return NULL;
    size_t n = strlen(real_dir);
    if (strncmp(real, real_dir, n) != 0 || real[n] != '/' || strstr(real + n, "/.") || !(ends_with(real, ".svg") || ends_with(real, ".png"))) return NULL;
    return must(strdup(real));
}

// ---------------------------------------------------------------- apps instaladas

static void share_dir(char* out, size_t size) {
    const char *data = getenv("XDG_DATA_HOME"), *home = getenv("HOME");
    if (data && *data) snprintf(out, size, "%s", data);
    else snprintf(out, size, "%s/.local/share", home ? home : "");
}

// Lo de detrás de KEY= en su línea, o NULL.
static char* field(const char* text, const char* key) {
    size_t n = strlen(key);
    for (const char* line = text; line && *line; line = strchr(line, '\n'), line = line ? line + 1 : NULL)
        if (strncmp(line, key, n) == 0 && line[n] == '=') return must(strndup(line + n + 1, strcspn(line + n + 1, "\n")));
    return NULL;
}

// Solo los iconos que copió kintsugictl.
static char* icon_file(const char* share, const char* path) {
    char folder[PATH_MAX], real_folder[PATH_MAX], real[PATH_MAX];
    if (!path || !*path || snprintf(folder, sizeof folder, "%s/kintsugi/icons", share) >= (int)sizeof folder) return NULL;
    if (!realpath(folder, real_folder) || !realpath(path, real)) return NULL;
    size_t n = strlen(real_folder);
    if (strncmp(real, real_folder, n) != 0 || real[n] != '/' || !(ends_with(real, ".svg") || ends_with(real, ".png"))) return NULL;
    return must(strdup(real));
}

// Exec="PROGRAMA" run ...: lo que escribe kintsugictl; otra cosa no es suya.
static char* exec_program(const char* exec) {
    if (!exec || exec[0] != '"') return NULL;
    size_t n = strcspn(exec + 1, "\"\\%");
    return n > 0 && strncmp(exec + 1 + n, "\" run ", 6) == 0 ? must(strndup(exec + 1, n)) : NULL;
}

static int by_title(const void* a, const void* b) {
    const Installed *x = a, *y = b;
    int order = strcasecmp(x->title, y->title);
    return order ? order : strcmp(x->name, y->name);
}

Installed* installed_list(size_t* count) {
    Installed* list = NULL;
    *count = 0;
    char share[PATH_MAX - 32], dir[PATH_MAX];
    share_dir(share, sizeof share);
    snprintf(dir, sizeof dir, "%s/applications", share);
    DIR* d = opendir(dir);
    if (!d) return NULL;
    for (struct dirent* e; (e = readdir(d));) {
        size_t len = strlen(e->d_name);
        if (len <= 17 || strncmp(e->d_name, "kintsugi-", 9) != 0 || !ends_with(e->d_name, ".desktop")) continue;
        char* name = must(strndup(e->d_name + 9, len - 17));
        bool plain = name[strspn(name, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")] == '\0';
        char* path = NULL;
        if (asprintf(&path, "%s/%s", dir, e->d_name) < 0) must(NULL);
        Buf text = { 0 };
        bool read = plain && read_file(path, &text);
        free(path);
        char *exec = read ? field(text.data, "Exec") : NULL, *program = exec_program(exec);
        if (program) {
            char *title = field(text.data, "Name"), *icon = field(text.data, "Icon");
            if (!title || !*title) { free(title); title = must(strdup(name)); }
            list = must(realloc(list, (*count + 1) * sizeof *list));
            list[(*count)++] = (Installed){ name, title, icon_file(share, icon) };
            free(icon);
            free(program);
        } else {
            free(name);
        }
        free(exec);
        buf_free(&text);
    }
    closedir(d);
    if (*count) qsort(list, *count, sizeof *list, by_title);
    return list;
}

void installed_free(Installed* list, size_t count) {
    for (size_t i = 0; i < count; i++) {
        free(list[i].name);
        free(list[i].title);
        free(list[i].icon);
    }
    free(list);
}

// Las que se han abierto: una por archivo, y no se quitan.
typedef struct Opened { struct Opened* next; Program program; } Opened;
static Opened* opened;
static pthread_mutex_t opened_lock = PTHREAD_MUTEX_INITIALIZER;

Program* installed_program(const char* name) {
    char share[PATH_MAX - 32], real[PATH_MAX], folder[PATH_MAX];
    share_dir(share, sizeof share);
    const char* bases[] = { share, "/usr/local/share" };
    for (size_t i = 0; i < 2; i++) {
        char *path = NULL, *files = NULL, *file = NULL;
        Buf main_file = { 0 };
        if (asprintf(&path, "%s/kintsugi/apps/%s/main", bases[i], name) < 0 ||
            asprintf(&files, "%s/kintsugi/apps/%s/files", bases[i], name) < 0) must(NULL);
        bool there = read_file(path, &main_file) && main_file.len > 0;
        if (there && asprintf(&file, "%s/%s", files, main_file.data) < 0) must(NULL);
        there = there && realpath(file, real) && realpath(files, folder) && ends_with(real, ".pz") &&
                strncmp(real, folder, strlen(folder)) == 0 && real[strlen(folder)] == '/';
        free(path);
        free(files);
        free(file);
        buf_free(&main_file);
        if (!there) continue;
        pthread_mutex_lock(&opened_lock);
        Opened* o = opened;
        while (o && (strcmp(o->program.file, real) != 0 || strcmp(o->program.name, name) != 0)) o = o->next;
        if (!o) {
            o = must(calloc(1, sizeof *o));
            program_set(&o->program, real);
            free(o->program.name);
            free(o->program.url);
            o->program.name = must(strdup(name));
            if (asprintf(&o->program.url, "/_app/%s", name) < 0) must(NULL);
            o->next = opened;
            opened = o;
        }
        pthread_mutex_unlock(&opened_lock);
        return &o->program;
    }
    return NULL;
}
