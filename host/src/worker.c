// Un proceso de kintsugictl que contesta por líneas: los módulos y site.pz. Sus
// respuestas empiezan por una marca al azar; lo demás es lo que imprime el programa.
#define _GNU_SOURCE
#include "host.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#define MAX_ANSWER (128 * 1024 * 1024)
#define MAX_NOISE 4000

void worker_mark(Worker* w) {
    char hex[24];
    random_hex(hex, 8);
    snprintf(w->mark, sizeof w->mark, "@%s:", hex);
}

int worker_stop(Worker* w) {
    if (!w->pid) return -1;
    int status = -1;
    close(w->in);    // al acabarse su entrada termina y borra lo suyo
    close(w->out);
    pid_t gone = 0;
    for (int i = 0; i < 100 && (gone = waitpid(w->pid, &status, WNOHANG)) == 0; i++) usleep(10000);
    if (gone == 0) {
        kill(w->pid, SIGKILL);
        waitpid(w->pid, &status, 0);
    }
    w->pid = 0;
    buf_free(&w->said);
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

void worker_kill(Worker* w) {
    if (w->pid) kill(w->pid, SIGKILL);
    worker_stop(w);
}

bool worker_alive(Worker* w) {
    struct pollfd gone = { .fd = w->pid ? w->out : -1, .events = POLLIN };
    if (w->pid && poll(&gone, 1, 0) > 0 && (gone.revents & (POLLHUP | POLLERR))) worker_stop(w);
    return w->pid != 0;
}

bool worker_talk(Worker* w, const char* send, size_t len, int64_t until, Buf* answer, Buf* noise) {
    size_t mark = strlen(w->mark), looked = 0;
    for (;;) {
        // ¿Hay ya una línea entera?
        char* start = buf_size(&w->said) ? buf_at(&w->said) : NULL;
        char* end = start ? memchr(start + looked, '\n', buf_size(&w->said) - looked) : NULL;
        if (end) {
            size_t n = (size_t)(end - start);
            bool ours = n >= mark && strncmp(start, w->mark, mark) == 0;
            if (ours) {
                buf_add(answer, start + mark, n - mark);
            } else {
                fprintf(stderr, "%.*s\n", (int)n, start);
                if (noise && noise->len < MAX_NOISE) buf_add(noise, start, n + 1);
            }
            buf_drop(&w->said, n + 1);
            looked = 0;
            if (ours) return true;
            continue;
        }
        looked = buf_size(&w->said);
        int64_t left = until - clock_ms();
        struct pollfd p[2] = { { .fd = w->out, .events = POLLIN }, { .fd = len ? w->in : -1, .events = POLLOUT } };
        if (left <= 0 || looked > MAX_ANSWER) return false;
        if (poll(p, 2, (int)left) < 0) { if (errno == EINTR) continue; return false; }
        if (p[1].revents) {
            ssize_t n = write(w->in, send, len);
            if (n < 0 && errno != EAGAIN && errno != EINTR) len = 0;   // murió: lo dirá su salida
            if (n > 0) { send += n; len -= (size_t)n; }
        }
        if (p[0].revents) {
            char part[65536];
            ssize_t n = read(w->out, part, sizeof part);
            if (n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR)) return false;
            if (n > 0) buf_add(&w->said, part, (size_t)n);
        }
    }
}

bool worker_start(Worker* w, char* const* argv, char** env, const char* cwd, bool errors) {
    int in[2], out[2];
    if (pipe2(in, O_CLOEXEC) != 0) return false;
    if (pipe2(out, O_CLOEXEC) != 0) { close(in[0]); close(in[1]); return false; }
    int problem = launch(&w->pid, host.kintsugictl, argv, env, cwd, (int[]){ in[0], out[1], errors ? out[1] : STDERR_FILENO }, 3);
    close(in[0]);
    close(out[1]);
    if (problem) {
        close(in[1]);
        close(out[0]);
        w->pid = 0;
        fprintf(stderr, "kintsugi-web: %s: %s\n", host.kintsugictl, strerror(problem));
        return false;
    }
    w->in = in[1];
    w->out = out[0];
    fcntl(w->in, F_SETFL, O_NONBLOCK);
    fcntl(w->out, F_SETFL, O_NONBLOCK);
    return true;
}
