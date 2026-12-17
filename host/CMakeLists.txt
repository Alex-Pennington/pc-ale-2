cmake_minimum_required(VERSION 3.16)
project(pcale_host LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
enable_testing()

set(PNA_ALE_ONLY ON CACHE BOOL "Build only the ALE library" FORCE)
add_subdirectory(../phoenix_nest_mars/src/appliance-core appliance-core)

get_filename_component(SCREEN_DIR "../screen" ABSOLUTE)
add_executable(pcale-host main.cpp handler.cpp spectrum.cpp)
target_compile_definitions(pcale-host PRIVATE DEFAULT_SCREEN_DIR="${SCREEN_DIR}")
target_link_libraries(pcale-host PRIVATE pna_ale)

add_executable(test_host test/test_host.cpp handler.cpp spectrum.cpp)
target_link_libraries(test_host PRIVATE pna_ale)
add_test(NAME host_t0 COMMAND test_host "${SCREEN_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/test/station.conf")
set_tests_properties(host_t0 PROPERTIES TIMEOUT 15)

add_test(NAME station_startup_errors COMMAND ${CMAKE_COMMAND}
    -DHOST=$<TARGET_FILE:pcale-host> -P "${CMAKE_CURRENT_SOURCE_DIR}/test/startup.cmake")
