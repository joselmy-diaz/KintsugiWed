# kintsugi-web: programas .pz y apps de este equipo en el navegador, sin Node
# (host/README.md). El código de las páginas es el de vm/, trama/ y demás.
find_package(OpenSSL REQUIRED)
find_package(Threads REQUIRED)
# De dónde baja el código de las páginas si no está instalado (host/README.md), y si se instala.
set(KINTSUGI_WEB_URL "" CACHE STRING "Address of the KintsugiWed folder to download the pages code from")
option(KINTSUGI_WEB_BUNDLE "Install the pages code next to kintsugi-web" ON)
file(GLOB_RECURSE page_files CONFIGURE_DEPENDS ${PROJECT_SOURCE_DIR}/vm/src/* ${PROJECT_SOURCE_DIR}/trama/src/* ${PROJECT_SOURCE_DIR}/terminal/src/*
    ${PROJECT_SOURCE_DIR}/karakuri/src/* ${PROJECT_SOURCE_DIR}/site/src/* ${PROJECT_SOURCE_DIR}/site/plugin/* ${PROJECT_SOURCE_DIR}/site/server/*)
add_custom_command(OUTPUT ${CMAKE_CURRENT_BINARY_DIR}/parts.h
    COMMAND ${CMAKE_COMMAND} -DSOURCE=${PROJECT_SOURCE_DIR} -DOUT=${CMAKE_CURRENT_BINARY_DIR}/parts.h -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/parts.cmake
    DEPENDS ${page_files} get.pz ${PROJECT_SOURCE_DIR}/serve/user.pz cmake/parts.cmake VERBATIM)
add_executable(kintsugi-web ${CMAKE_CURRENT_BINARY_DIR}/parts.h src/parts.c src/main.c src/util.c src/sessions.c src/account.c src/order.c src/export.c src/http.c src/apps.c src/pages.c src/modules.c src/worker.c src/site.c src/reload.c)
target_link_libraries(kintsugi-web PRIVATE OpenSSL::Crypto Threads::Threads)
target_compile_definitions(kintsugi-web PRIVATE KINTSUGI_WEB_SOURCE="${PROJECT_SOURCE_DIR}" KINTSUGI_WEB_DEFAULT_URL="${KINTSUGI_WEB_URL}")
target_include_directories(kintsugi-web PRIVATE ${CMAKE_CURRENT_BINARY_DIR})
target_compile_options(kintsugi-web PRIVATE -Wall -Wextra)

# cmake --install out/build/release --component kintsugi-web --prefix /usr/local
# Es la orden `kintsugictl web` (kintsugi-web.plugin). En la compilación, con
# KINTSUGI_PLUGIN_PATH=out/build/PRESET/plugins.
configure_file(kintsugi-web.plugin ${CMAKE_BINARY_DIR}/plugins/kintsugi-web.plugin COPYONLY)
file(MAKE_DIRECTORY ${CMAKE_BINARY_DIR}/plugins/kintsugi-web)
file(CREATE_LINK ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-web ${CMAKE_BINARY_DIR}/plugins/kintsugi-web/kintsugi-web SYMBOLIC)
install(FILES kintsugi-web.plugin DESTINATION ${KINTSUGI_PLUGINS_DIR} COMPONENT kintsugi-web)
install(TARGETS kintsugi-web RUNTIME DESTINATION ${KINTSUGI_PLUGINS_DIR}/kintsugi-web COMPONENT kintsugi-web)
if(NOT KINTSUGI_WEB_BUNDLE)
    return()
endif()
foreach(part vm trama terminal site karakuri)
    install(DIRECTORY ${PROJECT_SOURCE_DIR}/${part}/src DESTINATION share/kintsugi-web/${part} COMPONENT kintsugi-web)
endforeach()
install(DIRECTORY ${PROJECT_SOURCE_DIR}/site/plugin ${PROJECT_SOURCE_DIR}/site/server DESTINATION share/kintsugi-web/site COMPONENT kintsugi-web)
