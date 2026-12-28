#define _GNU_SOURCE
#include "host.h"
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <fcntl.h>
#include <unistd.h>

#define MAX_CONNECTIONS 128

Host host;
static atomic_int connections;

static const char USAGE[] =
    "usage: kintsugictl web APP.pz|DIR... [options]\n"
    "       kintsugictl web APP.pz --export FOLDER [--with PATH]...\n"
    "Try .pz programs in the browser, at http://127.0.0.1:PORT/NAME. The page loads again when you\n"
    "save the program. Only for this computer, and for programs without modules\n\n"
    "  --port N            port (8090; 0: a free one)\n"
    "  --open              open the browser\n"
    "  --kintsugictl PATH  the compiler (kintsugictl)\n\n"
    "--export: leave the program in that folder, ready for any web server, like GitHub Pages.\n"
    "  It takes the files that the program names; --with adds another file or folder of the\n"
    "  program. Anyone can see what is in it\n"
    "Web sites, modules, installed apps and accounts: kintsugictl server\n";

// Host: que un nombre de fuera apuntado a 127.0.0.1 no valga.
static bool right_host(const char* name) {
    char a[32], b[32];
    snprintf(a, sizeof a, "127.0.0.1:%d", host.port);
    snprintf(b, sizeof b, "localhost:%d", host.port);
    return name && (strcmp(name, a) == 0 || strcmp(name, b) == 0);
}

static void* serve(void* data) {
    int fd = (int)(intptr_t)data;
    Request r;
    if (request_read(fd, &r)) {
        if (!right_host(r.host)) respond(fd, &r, 403, TYPE_TEXT, NULL, "", "forbidden\n", 10);
        else if (r.upgrade) respond(fd, &r, 403, TYPE_TEXT, NULL, "", "no WebSockets\n", 14);
        else pages_answer(fd, &r);
    }
    request_free(&r);
    // Que lea la respuesta entera antes de cerrar, si aún manda algo.
    shutdown(fd, SHUT_WR);
    char rest[1024];
    struct pollfd p = { .fd = fd, .events = POLLIN };
    int64_t until = clock_ms() + 500;
    while (clock_ms() < until && poll(&p, 1, 100) >= 0)
        if (p.revents && recv(fd, rest, sizeof rest, MSG_DONTWAIT) <= 0) break;
    close(fd);
    atomic_fetch_sub(&connections, 1);
    return NULL;
}

static void* accept_all(void* data) {
    int listener = (int)(intptr_t)data;
    pthread_attr_t detached;
    pthread_attr_init(&detached);
    pthread_attr_setdetachstate(&detached, PTHREAD_CREATE_DETACHED);
    for (;;) {
        int fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC);
        if (fd < 0) {
            if (errno != EINTR && errno != ECONNABORTED) usleep(50000);   // sin descriptores: a ver si se libera alguno
            continue;
        }
        struct timeval wait = { .tv_sec = 30 };   // una página que no lee no se queda el hilo
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &wait, sizeof wait);
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &(int){ 1 }, sizeof(int));
        pthread_t thread;
        if (atomic_fetch_add(&connections, 1) >= MAX_CONNECTIONS || pthread_create(&thread, &detached, serve, (void*)(intptr_t)fd) != 0) {
            atomic_fetch_sub(&connections, 1);
            close(fd);
        }
    }
    return NULL;
}

static bool is_web(const char* dir) {
    char path[PATH_MAX + 32];
    snprintf(path, sizeof path, "%s/vm/src/index.js", dir);
    return access(path, R_OK) == 0 && realpath(dir, host.web);
}

// El código de las páginas: KINTSUGI_WEB_DIR, lo instalado junto al programa o el proyecto.
static void find_web(void) {
    const char* given = getenv("KINTSUGI_WEB_DIR");
    if (given && *given) {
        if (!is_web(given)) fail("KINTSUGI_WEB_DIR: %s has no pages code", given);
        return;
    }
    char exe[PATH_MAX], dir[PATH_MAX + 32];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    if (n > 0) {
        exe[n] = '\0';
        // PREFIJO/lib/kintsugi/plugins/kintsugi-web/kintsugi-web
        for (int i = 0; i < 5 && strrchr(exe, '/'); i++) *strrchr(exe, '/') = '\0';
        snprintf(dir, sizeof dir, "%s/share/kintsugi-web", exe);
        if (is_web(dir)) return;
    }
    if (!is_web(KINTSUGI_WEB_SOURCE)) fail("the code of the pages is missing: install KintsugiWed again, or say where it is with KINTSUGI_WEB_DIR");
}

void host_work(void) {
    const char* tmp = getenv("TMPDIR");
    snprintf(host.work, sizeof host.work, "%s/kintsugi-web-XXXXXX", tmp && *tmp ? tmp : "/tmp");
    if (!mkdtemp(host.work)) { host.work[0] = '\0'; fail("no temporary folder: %s", strerror(errno)); }
}

void host_clean(void) {
    DIR* d = host.work[0] ? opendir(host.work) : NULL;
    if (!d) return;
    for (struct dirent* e; (e = readdir(d));)
        if (strcmp(e->d_name, ".") != 0 && strcmp(e->d_name, "..") != 0) unlinkat(dirfd(d), e->d_name, 0);
    closedir(d);
    rmdir(host.work);
}

static void open_browser(const char* address) {
    pid_t pid;
    int problem = launch(&pid, "xdg-open", (char*[]){ "xdg-open", (char*)address, NULL }, NULL, NULL, (int[]){ -1, -1, -1 }, 3);
    if (problem) fprintf(stderr, "kintsugi-web: xdg-open: %s\n", strerror(problem));
}

static int port_of(const char* text) {
    char* end;
    long n = strtol(text, &end, 10);
    if (end == text || *end || n < 0 || n > 65535) fail("--port: %s is not valid", text);
    return (int)n;
}

int main(int argc, char** argv) {
    const char* cli = getenv("KINTSUGI_CLI");   // el kintsugictl que lo abre
    host.kintsugictl = cli && *cli ? cli : "kintsugictl";
    int port = 8090;
    bool browser = false;
    const char *export = NULL, *other = NULL;   // other: una opción que no va con --export
    static const char** with;   // aquí, y no en la pila: al salir por un error no es una fuga
    with = must(calloc((size_t)argc + 1, sizeof *with));
    size_t with_count = 0;
    for (int i = 1; i < argc; i++) {
        const char *a = argv[i], *value = i + 1 < argc ? argv[i + 1] : NULL;
        if (strcmp(a, "-h") == 0 || strcmp(a, "--help") == 0) { fputs(USAGE, stdout); return 0; }
        if (strncmp(a, "--", 2) != 0) { programs_add(a); continue; }
        if (strcmp(a, "--open") == 0) { browser = true; other = a; continue; }
        bool known = strcmp(a, "--port") == 0 || strcmp(a, "--export") == 0 || strcmp(a, "--with") == 0 || strcmp(a, "--kintsugictl") == 0;
        if (!known) fail("unknown option %s\n%s", a, USAGE);
        if (!value) fail("%s needs a value", a);
        i++;
        if (strcmp(a, "--port") == 0) { port = port_of(value); other = a; }
        else if (strcmp(a, "--export") == 0) export = value;
        else if (strcmp(a, "--with") == 0) with[with_count++] = value;
        else host.kintsugictl = value;
    }
    if (with_count && !export) fail("--with goes with --export");
    if (export && other) fail("--export does not open a server: it does not go with %s", other);
    if (export && programs_count() != 1) fail("--export: give one program");
    if (!programs_count()) fail("which programs?\n%s", USAGE);
    find_web();
    // El token del demonio de otra máquina no es para el compilador ni el navegador: no lo heredan.
    const char* remote = getenv("KINTSUGI_REMOTE");
    if (remote && *remote && !export) fprintf(stderr, "kintsugi-web: KINTSUGI_REMOTE is not used: the pages have no WebSockets\n");
    unsetenv("KINTSUGI_REMOTE");
    unsetenv("KINTSUGI_REMOTE_TOKEN");
    if (export) {
        int code = export_app(programs_find(programs_at(0)->name), export, with, with_count);
        free(with);
        return code;
    }
    free(with);

    // Las señales las espera este hilo; los demás las heredan bloqueadas.
    signal(SIGPIPE, SIG_IGN);
    sigset_t stop;
    sigemptyset(&stop);
    sigaddset(&stop, SIGINT);
    sigaddset(&stop, SIGTERM);
    sigaddset(&stop, SIGHUP);
    pthread_sigmask(SIG_BLOCK, &stop, NULL);
    host_work();

    int listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &(int){ 1 }, sizeof(int));
    struct sockaddr_in at = { .sin_family = AF_INET, .sin_port = htons((uint16_t)port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    socklen_t size = sizeof at;
    if (listener < 0 || bind(listener, (struct sockaddr*)&at, sizeof at) != 0 || listen(listener, 64) != 0 || getsockname(listener, (struct sockaddr*)&at, &size) != 0)
    {
        int problem = errno;
        host_clean();
        fail("port %d: %s", port, strerror(problem));
    }
    host.port = ntohs(at.sin_port);

    pthread_t thread;
    if (pthread_create(&thread, NULL, accept_all, (void*)(intptr_t)listener) != 0) { host_clean(); fail("no threads"); }
    Buf first = { 0 };
    for (size_t i = 0; i < programs_count() && i < 20; i++) {
        Buf address = { 0 };
        buf_printf(&address, "http://127.0.0.1:%d/", host.port);
        if (!i && programs_count() > 1) printf("Open: %s\n", address.data);
        if (!i && programs_count() > 1) buf_text(&first, address.data);
        buf_uri(&address, programs_at(i)->name);
        printf("%s %s\n", programs_count() == 1 ? "Open:" : "     ", address.data);
        if (!first.len) buf_text(&first, address.data);
        buf_free(&address);
    }
    printf("(Ctrl+C stops it)\n");
    fflush(stdout);
    if (browser) open_browser(first.data);
    buf_free(&first);

    int signal_number;
    sigwait(&stop, &signal_number);
    host_clean();
    _exit(0);
}
