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

static void add_one(const char* file, const char* given, bool here) {
    if (!ends_with(file, ".pz")) fail("%s is not a .pz program", given);
    const char* base = strrchr(file, '/') + 1;
    char* name = must(strndup(base, strlen(base) - 3));
    Program* other = programs_find(name);
    if (other) {
        if (strcmp(other->file, file) != 0 || here) fail("two programs are called %s", name);
        free(name);   // en su carpeta, el que se dio con --server
        return;
    }
    Program* p = must(calloc(1, sizeof *p));
    p->name = name;
    p->file = must(strdup(file));
    p->dir = must(strndup(file, (size_t)(base - file) > 1 ? (size_t)(base - file) - 1 : 1));
    p->here = here;
    programs = must(realloc(programs, (program_count + 1) * sizeof *programs));
    programs[program_count++] = p;
    qsort(programs, program_count, sizeof *programs, by_name);
}

void programs_add(const char* path, bool here) {
    char real[PATH_MAX];
    struct stat s;
    if (!realpath(path, real) || stat(real, &s) != 0) fail("%s does not exist", path);
    if (here || !S_ISDIR(s.st_mode)) { add_one(real, path, here); return; }
    DIR* d = opendir(real);
    if (!d) fail("%s: %s", path, strerror(errno));
    for (struct dirent* e; (e = readdir(d));) {
        if (!ends_with(e->d_name, ".pz") || strlen(e->d_name) == 3) continue;
        char* file = NULL;
        if (asprintf(&file, "%s/%s", real, e->d_name) < 0) must(NULL);
        add_one(file, path, false);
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

bool programs_compile(Program* p, Buf* error) {
    char hex[16], out[PATH_MAX + 32], map[PATH_MAX + 48];
    random_hex(hex, 6);
    snprintf(out, sizeof out, "%s/%s.kbc", host.work, hex);
    snprintf(map, sizeof map, "%s.map", out);
    // Los módulos del navegador (web, karakuri) los conoce el compilador por su descriptor.
    const char* path = getenv("KINTSUGI_PLUGIN_PATH");
    char* plugins = NULL;
    if (asprintf(&plugins, "KINTSUGI_PLUGIN_PATH=%s%s%s/site/plugin", path ? path : "", path && *path ? ":" : "", host.web) < 0) must(NULL);
    char** env = environment((const char*[]){ plugins, NULL }, NULL);
    int said[2];
    if (pipe2(said, O_CLOEXEC) != 0) said[0] = said[1] = -1;
    pid_t pid = 0;
    char* argv[] = { (char*)host.kintsugictl, "-i", "-o", out, p->file, NULL };
    int problem = launch(&pid, host.kintsugictl, argv, env, NULL, (int[]){ -1, said[1], said[1] }, 3);
    environment_free(env);
    free(plugins);
    if (said[1] >= 0) close(said[1]);
    int status = -1;
    if (!problem) {
        char part[4096];
        ssize_t n;
        while (said[0] >= 0 && ((n = read(said[0], part, sizeof part)) > 0 || (n < 0 && errno == EINTR)))
            if (n > 0 && error->len < MAX_SAID) buf_add(error, part, (size_t)n);
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) { }
    } else {
        buf_printf(error, "%s: %s", host.kintsugictl, strerror(problem));
    }
    if (said[0] >= 0) close(said[0]);
    Buf kbc = { 0 }, lines = { 0 };
    bool ok = status == 0 && read_file(out, &kbc) && kbc.len > 0;
    if (ok) read_file(map, &lines);
    unlink(out);
    unlink(map);
    if (!ok) {
        if (!error->len) buf_text(error, "it does not compile");
        buf_free(&kbc);
        return false;
    }
    pthread_mutex_lock(&code_lock);
    buf_free(&p->kbc);
    buf_free(&p->map);
    p->kbc = kbc;
    p->map = lines;
    pthread_mutex_unlock(&code_lock);
    return true;
}

bool programs_code(Program* p, bool map, Buf* out) {
    pthread_mutex_lock(&code_lock);
    const Buf* from = map ? &p->map : &p->kbc;
    bool there = from->len > 0;
    if (there) buf_add(out, from->data, from->len);
    pthread_mutex_unlock(&code_lock);
    return there;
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
            list[(*count)++] = (Installed){ name, title, icon_file(share, icon), program };
            free(icon);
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
        free(list[i].program);
    }
    free(list);
}

// Lo mismo que hace `kintsugictl run` (ctl/app_files.pz), sin reinstalarla si cambió:
// eso pide la contraseña en este equipo y no lo decide una página.
char** installed_environment(const char* name) {
    char share[PATH_MAX - 32];
    share_dir(share, sizeof share);
    const char* bases[] = { share, "/usr/local/share" };
    char *set = NULL, *remote_fd = "TRAMA_REMOTE_FD=3", *remote_html = "TRAMA_REMOTE_HTML=1";
    for (size_t i = 0; i < 2 && !set; i++) {
        char* path = NULL;
        if (asprintf(&path, "%s/kintsugi/apps/%s/folder", bases[i], name) < 0) must(NULL);
        Buf folder = { 0 };
        if (read_file(path, &folder) && asprintf(&set, "KINTSUGI_APP_DIR=%s/kintsugi/apps/%s/files%s", bases[i], name, folder.data) < 0) must(NULL);
        buf_free(&folder);
        free(path);
    }
    char** env = environment((const char*[]){ remote_fd, remote_html, set, NULL },
                             (const char*[]){ "KINTSUGI_APP_DIR", "TRAMA_ROUTE", NULL });
    free(set);
    return env;
}
