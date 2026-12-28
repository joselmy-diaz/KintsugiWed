# KintsugiWed: lo que se compila en C (la pasarela y kintsugi-web) y las pruebas de
# todo. La VM y Trama en JavaScript no se compilan: se usan desde su carpeta.
#
# Las pruebas en Node compilan sus .pz con el kintsugictl de Kintsugi.
cmake_minimum_required(VERSION 3.14)
project(KintsugiWed C)
set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)

set(KINTSUGICTL "$ENV{HOME}/Desktop/Kintsugi/out/build/release/kintsugictl" CACHE FILEPATH "kintsugictl para las pruebas en Node")

include(cmake/Flags.cmake)   # KINTSUGI_SANITIZER y las opciones de Release

# Donde busca Kintsugi los complementos, dentro del prefijo: aquí deja cada parte su .plugin,
# con la orden que añade a kintsugictl, y al lado una carpeta con sus programas.
set(KINTSUGI_PLUGINS_DIR lib/kintsugi/plugins CACHE STRING "Folder of the Kintsugi plugins, inside the prefix")

enable_testing()
add_subdirectory(gateway)
add_subdirectory(host)
add_subdirectory(serve)

# --- JavaScript: la VM y Trama, con los programas que compila kintsugictl -----
find_program(PYTHON3_PROGRAM python3)
if(PYTHON3_PROGRAM AND EXISTS "${KINTSUGICTL}")
    add_test(NAME WebOrder COMMAND ${PYTHON3_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/order.py ${KINTSUGICTL} ${CMAKE_BINARY_DIR}/plugins)
    set_tests_properties(WebOrder PROPERTIES TIMEOUT 90)
    add_test(NAME WebExport COMMAND ${PYTHON3_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/export.py ${KINTSUGICTL} ${CMAKE_BINARY_DIR}/plugins)
    set_tests_properties(WebExport PROPERTIES TIMEOUT 90)
endif()
find_program(NODE_PROGRAM node)
if(NODE_PROGRAM AND EXISTS "${KINTSUGICTL}")
    add_test(NAME WebVmLanguage COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/vm/tests/run_lenguaje.js ${KINTSUGICTL})
    add_test(NAME WebVmLimit COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/vm/tests/run_limit.js ${KINTSUGICTL})
    set_tests_properties(WebVmLimit PROPERTIES TIMEOUT 60)
    add_test(NAME WebVmPageModules COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/vm/tests/run_page_modules.js ${KINTSUGICTL})
    add_test(NAME WebVmPick COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/vm/tests/run_pick.js ${KINTSUGICTL})
    add_test(NAME WebModules COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/modules/tests/run_modules.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    add_test(NAME WebDownload COMMAND sh ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/download.sh ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    add_test(NAME WebVmFuzz COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/vm/tests/fuzz_kbc.js 10 1 ${KINTSUGICTL})
    add_test(NAME WebTrama COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/trama/tests/run_trama.js ${KINTSUGICTL})
    # En un navegador sin ventana (Chromium o Brave); sin ninguno se salta.
    add_test(NAME WebTramaDom COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/trama/tests/run_dom.js ${KINTSUGICTL} 8 $<TARGET_FILE:kintsugi-web>)
    set_tests_properties(WebTramaDom PROPERTIES SKIP_RETURN_CODE 77)
    add_test(NAME WebKarakuri COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/karakuri/tests/run_karakuri.js ${KINTSUGICTL})
    add_test(NAME WebHostSite COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/site/tests/run_site.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    add_test(NAME WebHost COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/host.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    # Con el mismo navegador que WebTramaDom; sin ninguno se salta esa parte.
    add_test(NAME WebReload COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/reload.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    set_tests_properties(WebReload PROPERTIES TIMEOUT 300 SKIP_RETURN_CODE 77)
    add_test(NAME WebLogin COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/login.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    add_test(NAME WebCache COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/cache.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
    add_test(NAME WebNoSockets COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/host/tests/no_sockets.js ${KINTSUGICTL} $<TARGET_FILE:kintsugi-web>)
else()
    message(STATUS "Sin node o sin kintsugictl (${KINTSUGICTL}): no se prueban vm/ ni trama/")
endif()
