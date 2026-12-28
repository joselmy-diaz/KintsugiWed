// El código de las páginas (la VM, Trama, Karakuri...) cuando no está instalado: se
// baja la primera vez que hace falta y se guarda para siempre. Lo baja un programa de
// Kintsugi (host/get.pz); aquí se comprueba que cada archivo es el de esta versión: ese
// código usa la sesión de quien abre la página.
#define _GNU_SOURCE
#include "host.h"
#include <dirent.h>
#include <errno.h>
#include <openssl/evp.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include "parts.h"   // FILES, PARTS_VERSION, GET_PROGRAM y USER_PROGRAM: cmake/parts.cmake

#define FILE_COUNT (sizeof FILES / sizeof *FILES)

static const char* source;   // de dónde; NULL: está todo en host.web
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

static bool make_folders(char* path) {
    for (char* p = path + 1; *p; p++) {
        if (*p != '/') continue;
        *p = '\0';
        bool ok = mkdir(path, 0700) == 0 || errno == EEXIST;
        *p = '/';
        if (!ok) return false;
    }
    return mkdir(path, 0700) == 0 || errno == EEXIST;
}

bool parts_from(const char* url) {
    size_t scheme = strncmp(url, "https://", 8) == 0 ? 8 : strncmp(url, "http://", 7) == 0 ? 7 : 0;
    if (!scheme || !url[scheme]) return false;
    char* clean = must(strdup(url));
    while (ends_with(clean, "/")) clean[strlen(clean) - 1] = '\0';
    const char *data = getenv("XDG_DATA_HOME"), *home = getenv("HOME");
    int n = data && data[0] == '/' ? snprintf(host.web, sizeof host.web, "%s/kintsugi-web/%s", data, PARTS_VERSION)
                                   : snprintf(host.web, sizeof host.web, "%s/.local/share/kintsugi-web/%s", home ? home : "", PARTS_VERSION);
    if (n >= (int)sizeof host.web || !make_folders(host.web)) fail("%s: %s", host.web, strerror(errno));
    source = clean;
    return true;
}

static bool right(const char* path, const char* sha256) {
    Buf data = { 0 };
    unsigned char sum[EVP_MAX_MD_SIZE];
    unsigned int n = 0;
    char hex[2 * EVP_MAX_MD_SIZE + 1] = "";
    bool ok = read_file(path, &data) && EVP_Digest(data.data ? data.data : "", data.len, sum, &n, EVP_sha256(), NULL) == 1;
    buf_free(&data);
    for (unsigned int i = 0; ok && i < n; i++) snprintf(hex + 2 * i, 3, "%02x", sum[i]);
    return ok && strcmp(hex, sha256) == 0;
}

static void remove_tree(const char* path) {
    DIR* d = opendir(path);
    for (struct dirent* e; d && (e = readdir(d));) {
        char inner[PATH_MAX];
        if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0 || snprintf(inner, sizeof inner, "%s/%s", path, e->d_name) >= (int)sizeof inner) continue;
        if (e->d_type == DT_DIR) remove_tree(inner);
        else unlink(inner);
    }
    if (d) closedir(d);
    rmdir(path);
}

bool parts_program(const char* name, char* path, size_t size) {
    bool get = strcmp(name, "get.pz") == 0;
    const unsigned char* code = get ? GET_PROGRAM : USER_PROGRAM;
    size_t length = get ? sizeof GET_PROGRAM : sizeof USER_PROGRAM;
    if (snprintf(path, size, "%s/%s", host.work, name) >= (int)size) return false;
    if (access(path, R_OK) == 0) return true;
    FILE* f = fopen(path, "we");
    bool ok = f && fwrite(code, 1, length, f) == length;
    if (f && fclose(f) != 0) ok = false;
    if (!ok) unlink(path);
    return ok;
}

/** Ejecuta get.pz; en `said`, por qué no pudo. */
static bool download(const char* part, const char* to, Buf* said) {
    char program[PATH_MAX + 32];
    bool ok = parts_program("get.pz", program, sizeof program);
    int in[2], out[2];
    if (!ok || pipe2(in, O_CLOEXEC) != 0) return false;
    if (pipe2(out, O_CLOEXEC) != 0) { close(in[0]); close(in[1]); return false; }
    char** env = environment((const char*[]){ "NO_COLOR=1", NULL }, (const char*[]){ "NO_COLOR", "KINTSUGI_PLACE", NULL });
    pid_t pid;
    int problem = launch(&pid, host.kintsugictl, (char*[]){ (char*)host.kintsugictl, program, "--", (char*)source, (char*)to, NULL }, env, NULL, (int[]){ in[0], out[1], out[1] }, 3);
    environment_free(env);
    close(in[0]);
    close(out[1]);
    // La lista (unos KB) cabe en la tubería: no espera a que la lea.
    for (size_t i = 0; !problem && i < FILE_COUNT; i++)
        if (strncmp(FILES[i].path, part, strlen(part)) == 0 && FILES[i].path[strlen(part)] == '/') dprintf(in[1], "%s\n", FILES[i].path);
    close(in[1]);
    char text[4096];
    ssize_t n;
    while (!problem && ((n = read(out[0], text, sizeof text)) > 0 || (n < 0 && errno == EINTR))) if (n > 0 && said->len < 16384) buf_add(said, text, (size_t)n);
    close(out[0]);
    if (problem) { buf_printf(said, "%s: %s", host.kintsugictl, strerror(problem)); return false; }
    int status = -1;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) { }
    return status == 0;
}

bool parts_need(const char* part) {
    if (!source) return true;
    char at[PATH_MAX + 32], temporary[PATH_MAX + 64], file[PATH_MAX + 256];
    snprintf(at, sizeof at, "%s/%s", host.web, part);
    if (access(at, R_OK) == 0) return true;
    pthread_mutex_lock(&lock);
    bool ok = access(at, R_OK) == 0;   // otro la acaba de bajar
    if (!ok) {
        fprintf(stderr, "kintsugi-web: downloading %s from %s\n", part, source);
        Buf said = { 0 };
        snprintf(temporary, sizeof temporary, "%s/.new-XXXXXX", host.web);
        bool made = mkdtemp(temporary) != NULL;
        ok = made && download(part, temporary, &said);
        if (!ok) fprintf(stderr, "kintsugi-web: %s\n", said.len ? said.data : "it could not be downloaded");
        for (size_t i = 0; ok && i < FILE_COUNT; i++) {
            if (strncmp(FILES[i].path, part, strlen(part)) != 0 || FILES[i].path[strlen(part)] != '/') continue;
            snprintf(file, sizeof file, "%s/%s", temporary, FILES[i].path);
            ok = right(file, FILES[i].sha256);
            if (!ok) fprintf(stderr, "kintsugi-web: %s/%s is not the one of this version: it is not used\n", source, FILES[i].path);
        }
        // Entera o nada: la carpeta aparece cuando ya vale.
        snprintf(file, sizeof file, "%s/%s", temporary, part);
        if (ok && rename(file, at) != 0) ok = access(at, R_OK) == 0;   // otro kintsugi-web
        if (made) remove_tree(temporary);
        buf_free(&said);
    }
    pthread_mutex_unlock(&lock);
    return ok;
}
