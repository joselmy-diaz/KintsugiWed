# kintsugi-gateway: pasarela WebSocket entre páginas con la VM web y el demonio
# (README.md). Solo necesita OpenSSL.
find_package(OpenSSL REQUIRED)
find_package(Threads REQUIRED)

# La parte pura de WebSocket va aparte: la usa también su fuzzer.
add_library(kintsugi_gateway_ws STATIC src/websocket.c)
target_include_directories(kintsugi_gateway_ws PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(kintsugi_gateway_ws PUBLIC OpenSSL::Crypto)
# Va también dentro del plugin daemon (un .so).
set_target_properties(kintsugi_gateway_ws PROPERTIES POSITION_INDEPENDENT_CODE ON)

# El cliente (src/remoto.c): usar el demonio de otra máquina desde C. Lo
# usan el plugin daemon (daemon.connect, KINTSUGI_REMOTE) y kintsugictl remote check.
add_library(kintsugi_remoto STATIC src/remoto.c)
target_include_directories(kintsugi_remoto PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(kintsugi_remoto PUBLIC kintsugi_gateway_ws OpenSSL::SSL OpenSSL::Crypto Threads::Threads)
set_target_properties(kintsugi_remoto PROPERTIES POSITION_INDEPENDENT_CODE ON)

add_executable(kintsugi-gateway src/main.c)
target_link_libraries(kintsugi-gateway PRIVATE kintsugi_gateway_ws OpenSSL::SSL OpenSSL::Crypto Threads::Threads)
foreach(t kintsugi_gateway_ws kintsugi_remoto kintsugi-gateway)
    if(CMAKE_C_COMPILER_ID MATCHES "Clang|GNU")
        target_compile_options(${t} PRIVATE -Wall -Wextra)
    endif()
endforeach()
install(TARGETS kintsugi-gateway RUNTIME DESTINATION bin)

# Servicio (no se activa al instalar: ver kintsugi-gateway.dinit.in).
if(UNIX AND NOT APPLE AND DEFINED KINTSUGI_INIT)
    set(KINTSUGI_GATEWAY_USER "kintsugi-gateway" CACHE STRING "User kintsugi-gateway runs as")
    # No en ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway: ahí está el ejecutable.
    configure_file(kintsugi-gateway.dinit.in ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.dinit @ONLY)
    configure_file(kintsugi-gateway.service.in ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.service @ONLY)
    if(KINTSUGI_INIT STREQUAL "dinit")
        install(FILES ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.dinit DESTINATION lib/dinit.d RENAME kintsugi-gateway)
    elseif(KINTSUGI_INIT STREQUAL "systemd")
        install(FILES ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-gateway.service DESTINATION lib/systemd/system)
    endif()
endif()

# La pasarela de verdad con un demonio de mentira (no toca el del sistema).
find_program(NODE_PROGRAM node)
if(NODE_PROGRAM)
    add_test(NAME GatewayTests COMMAND ${NODE_PROGRAM} ${CMAKE_CURRENT_SOURCE_DIR}/tests/run_gateway.js $<TARGET_FILE:kintsugi-gateway>)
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
