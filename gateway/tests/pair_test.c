// Lo de pair.c que no se puede ver con la pasarela en marcha: el formato exacto y
// cuándo se olvidan los intentos de una dirección (dura 10 minutos).
#include "pair.h"
#include <stdio.h>
#include <string.h>

static int fallos;
static void comprobar(bool vale, const char* que) {
    if (!vale) {
        fallos++;
        printf("FAIL: %s\n", que);
    }
}

static bool formato(const char* s, size_t len) { return pair_formato((const uint8_t*)s, len); }

int main(void) {
    char bueno[135], malo[136];
    memset(bueno, 'a', sizeof bueno);
    memcpy(bueno, "pair ", 5);
    bueno[69] = ' ';
    bueno[134] = '\0';
    comprobar(formato(bueno, 134), "a good message");
    comprobar(!formato(bueno, 133), "a digit missing");
    memcpy(malo, bueno, 134);
    malo[134] = '\n';
    comprobar(!formato(malo, 135), "something after the proof");
    for (int i = 0; i < 134; i++) {
        const char otros[] = { 'A', 'g', '\n', '\0', '\t', '/', ':', '`', '\r', (char)0xC3 };
        for (size_t k = 0; k < sizeof otros; k++) {
            memcpy(malo, bueno, 134);
            malo[i] = otros[k];
            if (formato(malo, 134)) comprobar(false, "a character that is not valid");
        }
    }
    comprobar(pair_es((const uint8_t*)"pair", 4) && pair_es((const uint8_t*)"pair x", 6), "pair, although badly formed");
    comprobar(!pair_es((const uint8_t*)"pairABCD", 8) && !pair_es((const uint8_t*)"pai", 3), "a token that starts with pair");

    // La ventana de cada intento es la suya, no una para todos.
    for (int i = 0; i < PAIR_INTENTOS; i++) comprobar(pair_intento("10.0.0.1", 100.0 + i), "the first attempts");
    comprobar(!pair_intento("10.0.0.1", 200), "one more is refused");
    comprobar(pair_intento("10.0.0.2", 200), "another address has its own");
    comprobar(!pair_intento("10.0.0.1", 100 + PAIR_VENTANA - 1), "still refused just before the window ends");
    comprobar(pair_intento("10.0.0.1", 100 + PAIR_VENTANA), "the oldest is forgotten");
    comprobar(!pair_intento("10.0.0.1", 100 + PAIR_VENTANA), "but only that one");
    pair_perdonar("10.0.0.1");
    comprobar(pair_intento("10.0.0.1", 100 + PAIR_VENTANA), "a forgiven attempt does not count");

    // Tabla llena: los nuevos esperan y los de antes no se olvidan.
    char ip[32];
    int caben = 0;
    for (int i = 0; i < 3000; i++) {
        snprintf(ip, sizeof ip, "10.1.%d.%d", i / 256, i % 256);
        caben += pair_intento(ip, 5000);
    }
    comprobar(caben > 500 && caben < 3000, "the table has a size");
    for (int i = 1; i < PAIR_INTENTOS; i++) comprobar(pair_intento("10.1.0.0", 5000), "an address of the table keeps its attempts");
    comprobar(!pair_intento("10.1.0.0", 5000), "and its limit");
    comprobar(pair_intento("10.9.9.9", 5000 + PAIR_VENTANA), "it empties with time");
    printf(fallos ? "%d failed\n" : "ok\n", fallos);
    return fallos != 0;
}
