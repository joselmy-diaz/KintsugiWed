# kintsugi-gateway: pasarela WebSocket entre programas de otras máquinas y el demonio
# (README.md). Solo necesita OpenSSL (3.5 o posterior).
find_package(OpenSSL 3.5 REQUIRED)   # 3.5: ML-KEM
find_package(Threads REQUIRED)

add_executable(kintsugi-gateway src/main.c src/canal.c src/pair.c src/websocket.c)
target_link_libraries(kintsugi-gateway PRIVATE OpenSSL::SSL OpenSSL::Crypto Threads::Threads)
target_compile_options(kintsugi-gateway PRIVATE -Wall -Wextra)
# La orden `kintsugictl gateway` (kintsugi-gateway.plugin y gateway.pz), con el programa al lado.
configure_file(kintsugi-gateway.plugin ${CMAKE_BINARY_DIR}/plugins/kintsugi-gateway.plugin COPYONLY)
file(MAKE_DIRECTORY ${CMAKE_BINARY_DIR}/plugins/kintsugi-gateway)
file(CREATE_LINK ${CMAKE_CURRENT_SOURCE_DIR}/gateway.pz ${CMAKE_BINARY_DIR}/plugins/kintsugi-gateway/gateway.pz SYMBOLIC)
install(FILES kintsugi-gateway.plugin DESTINATION ${KINTSUGI_PLUGINS_DIR})
install(FILES gateway.pz DESTINATION ${KINTSUGI_PLUGINS_DIR}/kintsugi-gateway)
install(TARGETS kintsugi-gateway RUNTIME DESTINATION ${KINTSUGI_PLUGINS_DIR}/kintsugi-gateway)

# --- Servicio (Linux): se instala sin activar; lo pone en marcha `kintsugictl gateway setup` ---
# KINTSUGI_INIT: dinit, systemd o none; por defecto, el sistema de inicio en marcha
# (igual que en kit/vm/CMakeLists.txt de Kintsugi).
if(UNIX AND NOT APPLE)
    if(EXISTS "/run/dinitctl" OR EXISTS "/etc/dinit.d")
        set(_kintsugi_init_auto dinit)
    elseif(EXISTS "/run/systemd/system")
        set(_kintsugi_init_auto systemd)
    else()
        set(_kintsugi_init_auto none)
    endif()
    set(KINTSUGI_INIT "${_kintsugi_init_auto}" CACHE STRING "Service to install: dinit, systemd or none")
    set_property(CACHE KINTSUGI_INIT PROPERTY STRINGS dinit systemd none)
    if(NOT KINTSUGI_INIT MATCHES "^(dinit|systemd|none)$")
        message(FATAL_ERROR "KINTSUGI_INIT: dinit, systemd or none, not \"${KINTSUGI_INIT}\"")
    endif()
    set(KINTSUGI_GATEWAY_USER "kintsugi-gateway" CACHE STRING "User kintsugi-gateway runs as")
    # No en ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway: ahí está el ejecutable.
    configure_file(kintsugi-gateway.dinit.in ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.dinit @ONLY)
    configure_file(kintsugi-gateway.service.in ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.service @ONLY)
    if(KINTSUGI_INIT STREQUAL "dinit")
        install(FILES ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.dinit DESTINATION lib/dinit.d RENAME kintsugi-gateway)
    elseif(KINTSUGI_INIT STREQUAL "systemd")
        install(FILES ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.service DESTINATION lib/systemd/system)
    endif()
    message(STATUS "Gateway service: ${KINTSUGI_INIT} (user ${KINTSUGI_GATEWAY_USER})")
endif()

# La pasarela de verdad con un demonio de mentira (no toca el del sistema): emparejar, los mensajes y
# los límites. GatewayReal, con el kintsugid, el kintsugictl y el instalador de al lado de KINTSUGICTL.
add_executable(gateway_pair_test tests/pair_test.c src/pair.c src/canal.c)
target_include_directories(gateway_pair_test PRIVATE src)
target_link_libraries(gateway_pair_test PRIVATE OpenSSL::SSL OpenSSL::Crypto Threads::Threads)
target_compile_options(gateway_pair_test PRIVATE -Wall -Wextra)
add_test(NAME GatewayPairUnit COMMAND gateway_pair_test)
find_program(PYTHON3_PROGRAM python3)
find_program(OPENSSL_PROGRAM openssl)
if(PYTHON3_PROGRAM AND OPENSSL_PROGRAM)
    add_test(NAME GatewayPair COMMAND ${PYTHON3_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/tests/pair.py $<TARGET_FILE:kintsugi-gateway> ${OPENSSL_PROGRAM})
    add_test(NAME GatewayLimits COMMAND ${PYTHON3_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/tests/limits.py $<TARGET_FILE:kintsugi-gateway> ${OPENSSL_PROGRAM})
    add_test(NAME GatewayReal COMMAND ${PYTHON3_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/tests/real.py $<TARGET_FILE:kintsugi-gateway> ${OPENSSL_PROGRAM} ${KINTSUGICTL})
    if(EXISTS "${KINTSUGICTL}")
        add_test(NAME GatewayOrder COMMAND ${PYTHON3_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/tests/order.py ${KINTSUGICTL} ${CMAKE_BINARY_DIR}/plugins)
        set_tests_properties(GatewayOrder PROPERTIES TIMEOUT 60)
    endif()
    set_tests_properties(GatewayPair GatewayLimits GatewayReal PROPERTIES TIMEOUT 180)
    set_tests_properties(GatewayReal PROPERTIES SKIP_RETURN_CODE 77)
    if(KINTSUGI_SANITIZER)
        set_tests_properties(GatewayLimits PROPERTIES ENVIRONMENT "GATEWAY_SANITIZER=1")
    endif()
else()
    message(STATUS "Sin python3 o sin openssl: no se prueba la pasarela en marcha")
endif()

# El archivo del servicio que se instala con cada sistema de inicio.
if(UNIX AND NOT APPLE)
    foreach(init dinit systemd)
        add_test(NAME GatewayInstall_${init} COMMAND sh ${CMAKE_CURRENT_SOURCE_DIR}/tests/install.sh
            ${init} ${CMAKE_COMMAND} ${PROJECT_SOURCE_DIR} $<TARGET_FILE:kintsugi-gateway> ${CMAKE_C_COMPILER})
    endforeach()
endif()

# Fuzzing de lo que llega de la red (clang), con KINTSUGI_SANITIZER=address:
#   cmake --preset debug-asan -DKINTSUGI_GATEWAY_FUZZ=ON
option(KINTSUGI_GATEWAY_FUZZ "Fuzz the WebSocket reader of the gateway for 30 s in ctest" OFF)
if(KINTSUGI_GATEWAY_FUZZ)
    add_executable(fuzz_websocket tests/fuzz/fuzz_websocket.c src/websocket.c)
    target_include_directories(fuzz_websocket PRIVATE src)
    target_compile_options(fuzz_websocket PRIVATE -fsanitize=fuzzer-no-link)
    target_link_options(fuzz_websocket PRIVATE -fsanitize=fuzzer)
    target_link_libraries(fuzz_websocket PRIVATE OpenSSL::Crypto)
    file(MAKE_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/corpus_websocket)
    add_test(NAME GatewayFuzz COMMAND fuzz_websocket -max_total_time=30 -timeout=10
        ${CMAKE_CURRENT_BINARY_DIR}/corpus_websocket ${CMAKE_CURRENT_SOURCE_DIR}/tests/fuzz/corpus)
endif()
