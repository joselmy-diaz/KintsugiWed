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
    "usage: kintsugi-web APP.pz|DIR... [options]\n"
    "Opens .pz programs in the browser at http://127.0.0.1:PORT/NAME\n\n"
    "  --port N            port (8090; 0: a free one)\n"
    "  --open              open the browser\n"
    "  --server FILE.pz    run it on this computer, as you, and show its interface in the page\n"
    "                      (repeat for more); for what a browser lacks: files, cores, plugins\n"
    "  --terminal          let the pages use a shell of this machine, as you\n"
    "  --apps              the installed apps too: they run here, as you, and open in the page\n"
    "  --hours N           how long the session lasts with --terminal, --server or --apps (12, at most 24)\n"
    "  --kintsugictl PATH  the compiler (kintsugictl)\n\n"
    "The link again, later: kintsugictl web link\n";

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
        else if (r.upgrade) stream_answer(fd, &r);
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
        for (int i = 0; i < 2 && strrchr(exe, '/'); i++) *strrchr(exe, '/') = '\0';
        snprintf(dir, sizeof dir, "%s/share/kintsugi-web", exe);
        if (is_web(dir)) return;
    }
    if (!is_web(KINTSUGI_WEB_SOURCE)) fail("the code of the pages is missing: install it, or set KINTSUGI_WEB_DIR");
}

static void remove_work(void) {
    DIR* d = host.work[0] ? opendir(host.work) : NULL;
    if (!d) return;
    for (struct dirent* e; (e = readdir(d));)
        if (strcmp(e->d_name, ".") != 0 && strcmp(e->d_name, "..") != 0) unlinkat(dirfd(d), e->d_name, 0);
    closedir(d);
    rmdir(host.work);
}

// Los argumentos de un proceso los ve cualquier usuario del equipo, y el enlace
// lleva la clave: se abre un archivo que solo puedes leer tú, y él va al enlace.
static void open_browser(const char* link) {
    char door[PATH_MAX + 16];
    snprintf(door, sizeof door, "%s/open.html", host.work);
    int fd = open(door, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0) return;
    dprintf(fd, "<!doctype html><meta name=\"referrer\" content=\"no-referrer\"><title>Kintsugi</title>"
        "<meta http-equiv=\"refresh\" content=\"0;url=%s\"><a href=\"%s\">Open Kintsugi</a>", link, link);
    close(fd);
    pid_t pid;
    int problem = launch(&pid, "xdg-open", (char*[]){ "xdg-open", door, NULL }, NULL, NULL, (int[]){ -1, -1, -1 }, 3);
    if (problem) fprintf(stderr, "kintsugi-web: xdg-open: %s\n", strerror(problem));
}

static double number_of(const char* option, const char* text, double max) {
    char* end;
    double n = strtod(text, &end);
    if (end == text || *end || !(n >= 0 && n <= max)) fail("%s: %s is not valid", option, text);
    return n;
}

int main(int argc, char** argv) {
    host.kintsugictl = "kintsugictl";
    int port = 8090;
    double hours = 12;
    bool browser = false;
    for (int i = 1; i < argc; i++) {
        const char *a = argv[i], *value = i + 1 < argc ? argv[i + 1] : NULL;
        if (strcmp(a, "-h") == 0 || strcmp(a, "--help") == 0) { fputs(USAGE, stdout); return 0; }
        if (strncmp(a, "--", 2) != 0) continue;
        if (strcmp(a, "--open") == 0) browser = true;
        else if (strcmp(a, "--terminal") == 0) host.terminal = true;
        else if (strcmp(a, "--apps") == 0) host.apps = true;
        else if (strcmp(a, "--site") == 0) fail("--site still needs Node: node bin/kintsugi-web.js --site FILE.pz");
        else if (strcmp(a, "--port") != 0 && strcmp(a, "--hours") != 0 && strcmp(a, "--server") != 0 && strcmp(a, "--kintsugictl") != 0) fail("unknown option %s\n%s", a, USAGE);
        else if (!value) fail("%s needs a value", a);
        else {
            i++;
            if (strcmp(a, "--port") == 0) {
                port = (int)number_of(a, value, 65535);
            } else if (strcmp(a, "--hours") == 0) {
                hours = number_of(a, value, 24);
                if (hours <= 0) fail("--hours: from 0 to 24");
            } else if (strcmp(a, "--kintsugictl") == 0) {
                host.kintsugictl = value;
            } else {
                programs_add(value, true);   // antes que las carpetas, que pueden tenerlo
                host.served = true;
            }
        }
    }
    for (int i = 1; i < argc; i++) {
        if (strncmp(argv[i], "--", 2) != 0) programs_add(argv[i], false);
        else if (strcmp(argv[i], "--port") == 0 || strcmp(argv[i], "--hours") == 0 || strcmp(argv[i], "--server") == 0 || strcmp(argv[i], "--kintsugictl") == 0) i++;
    }
    if (!programs_count() && !host.apps) fail("which programs?\n%s", USAGE);
    find_web();

    // Solo para las páginas con ese permiso: ni la terminal, ni el compilador, ni el
    // navegador que abre --open lo heredan.
    const char *remote = getenv("KINTSUGI_REMOTE"), *token = getenv("KINTSUGI_REMOTE_TOKEN");
    if (remote && *remote && token && *token) {
        host.remote = must(strdup(remote));
        host.remote_token = must(strdup(token));
    }
    unsetenv("KINTSUGI_REMOTE");
    unsetenv("KINTSUGI_REMOTE_TOKEN");

    // Las señales las espera este hilo; los demás las heredan bloqueadas.
    signal(SIGPIPE, SIG_IGN);
    sigset_t stop;
    sigemptyset(&stop);
    sigaddset(&stop, SIGINT);
    sigaddset(&stop, SIGTERM);
    sigaddset(&stop, SIGHUP);
    pthread_sigmask(SIG_BLOCK, &stop, NULL);

    int listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &(int){ 1 }, sizeof(int));
    struct sockaddr_in at = { .sin_family = AF_INET, .sin_port = htons((uint16_t)port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    socklen_t size = sizeof at;
    if (listener < 0 || bind(listener, (struct sockaddr*)&at, sizeof at) != 0 || listen(listener, 64) != 0 || getsockname(listener, (struct sockaddr*)&at, &size) != 0)
        fail("port %d: %s", port, strerror(errno));
    host.port = ntohs(at.sin_port);

    const char* tmp = getenv("TMPDIR");
    snprintf(host.work, sizeof host.work, "%s/kintsugi-web-XXXXXX", tmp && *tmp ? tmp : "/tmp");
    if (!mkdtemp(host.work)) { host.work[0] = '\0'; fail("no temporary folder: %s", strerror(errno)); }

    bool gives[ALLOW_COUNT] = { host.terminal, host.apps || host.served, host.remote != NULL };
    bool as_you = gives[ALLOW_TERMINAL] || gives[ALLOW_APPS];
    Buf first = { 0 };
    buf_text(&first, "/");
    if (programs_count() == 1) buf_uri(&first, programs_at(0)->name);
    sessions_start(gives, as_you ? (int64_t)(hours * 3600e3) : 0, host.port, first.data);
    buf_free(&first);
    bool managed = sessions_publish();

    pthread_t thread;
    if (pthread_create(&thread, NULL, accept_all, (void*)(intptr_t)listener) != 0) fail("no threads");
    char* link = sessions_link();
    printf("Open: %s\n", link);
    for (size_t i = 0; i < programs_count() && i < 20; i++) {
        Buf name = { 0 };
        buf_uri(&name, programs_at(i)->name);
        printf("%s http://127.0.0.1:%d/%s\n", i ? "     " : "Then:", host.port, name.data);
        buf_free(&name);
    }
    if (as_you) printf("Whoever has that key %s as you, for %g h\n", host.terminal ? "runs programs" : "uses your apps", hours);
    if (managed) printf("Sessions: Kintsugi Settings, Web sessions. The link again: kintsugictl web link\n");
    printf("(Ctrl+C stops it)\n");
    fflush(stdout);
    if (browser) open_browser(link);
    free(link);

    int signal_number;
    sigwait(&stop, &signal_number);
    // Al salir se cierran los sockets y tuberías, y con ellos las apps y las terminales.
    usleep(100000);   // la respuesta de /_control/stop
    sessions_unpublish();
    remove_work();
    _exit(0);
}
