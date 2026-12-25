# KintsugiWed: lo que se compila en C (la pasarela y TramaWeb) y las pruebas de
# todo. La VM y Trama en JavaScript no se compilan: se usan desde su carpeta.
#
# Los otros proyectos están al lado: Trama (para server/) y Kintsugi (su
# kintsugictl compila los .pz de las pruebas en Node).
cmake_minimum_required(VERSION 3.14)
project(KintsugiWed C CXX)
set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)

set(TRAMA_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../Trama" CACHE PATH "Carpeta del proyecto Trama")
set(KINTSUGICTL "$ENV{HOME}/Desktop/Kintsugi/out/build/release/kintsugictl" CACHE FILEPATH "kintsugictl para las pruebas en Node")

set(HAVE_TRAMA OFF)
if(EXISTS "${TRAMA_DIR}/CMakeLists.txt")
    set(HAVE_TRAMA ON)
    include("${TRAMA_DIR}/cmake/Flags.cmake")   # KINTSUGI_SANITIZER y las opciones de Release
    # Solo sus bibliotecas; sus pruebas se pasan en su proyecto (por eso va
    # antes de enable_testing).
    set(TRAMA_WITH_KINTSUGI OFF CACHE BOOL "" FORCE)
    add_subdirectory("${TRAMA_DIR}" trama-c EXCLUDE_FROM_ALL)
else()
    message(WARNING "Trama no está en ${TRAMA_DIR}: sin TramaWeb (server/). Se cambia con -DTRAMA_DIR=...")
endif()

enable_testing()
add_subdirectory(gateway)
add_subdirectory(host)
if(HAVE_TRAMA)
    add_subdirectory(server)
endif()

# --- JavaScript: la VM y Trama, con los programas que compila kintsugictl -----
find_program(NODE_PROGRAM node)
if(NODE_PROGRAM AND EXISTS "${KINTSUGICTL}")
    add_test(NAME WebVmLanguage COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/vm/tests/run_lenguaje.js ${KINTSUGICTL})
    add_test(NAME WebVmFuzz COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/vm/tests/fuzz_kbc.js 10 1 ${KINTSUGICTL})
    add_test(NAME WebTrama COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/trama/tests/run_trama.js ${KINTSUGICTL})
    add_test(NAME WebKarakuri COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/karakuri/tests/run_karakuri.js ${KINTSUGICTL})
    add_test(NAME WebServer COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/terminal/tests/run_terminal.js ${KINTSUGICTL})
    # La misma prueba, con el servidor en C (host/).
    add_test(NAME WebHost COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/terminal/tests/run_terminal.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    add_test(NAME WebSite COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/site/tests/run_site.js ${KINTSUGICTL})
else()
    message(STATUS "Sin node o sin kintsugictl (${KINTSUGICTL}): no se prueban vm/ ni trama/")
endif()
