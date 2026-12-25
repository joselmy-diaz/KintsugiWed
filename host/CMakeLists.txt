# kintsugi-web: programas .pz y apps de este equipo en el navegador, sin Node
# (host/README.md). El código de las páginas es el mismo de bin/kintsugi-web.js.
find_package(OpenSSL REQUIRED)
find_package(Threads REQUIRED)
add_executable(kintsugi-web src/main.c src/util.c src/sessions.c src/http.c src/apps.c src/pages.c src/stream.c)
target_link_libraries(kintsugi-web PRIVATE kintsugi_gateway_ws OpenSSL::Crypto Threads::Threads)
target_compile_definitions(kintsugi-web PRIVATE KINTSUGI_WEB_SOURCE="${PROJECT_SOURCE_DIR}")
target_compile_options(kintsugi-web PRIVATE -Wall -Wextra)

# cmake --install out/build/release --component kintsugi-web --prefix /usr/local
install(TARGETS kintsugi-web RUNTIME DESTINATION bin COMPONENT kintsugi-web)
foreach(part vm trama terminal screen site karakuri)
    install(DIRECTORY ${PROJECT_SOURCE_DIR}/${part}/src DESTINATION share/kintsugi-web/${part} COMPONENT kintsugi-web)
endforeach()
install(DIRECTORY ${PROJECT_SOURCE_DIR}/site/plugin DESTINATION share/kintsugi-web/site COMPONENT kintsugi-web)
