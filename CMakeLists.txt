cmake_minimum_required(VERSION 3.21)

# The minimal CEF binary distribution only ships Release binaries. Keep the
# generated project/IDE configuration aligned with that.
set(CMAKE_CONFIGURATION_TYPES "Release" CACHE STRING "Supported configurations" FORCE)

project(SimBrowserCef VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# CEF binary distribution. The build scripts download and extract it here.
set(CEF_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/third_party/cef" CACHE PATH "CEF binary distribution root")
if(NOT IS_DIRECTORY "${CEF_ROOT}/cmake")
  message(FATAL_ERROR
    "CEF was not found at ${CEF_ROOT}.\n"
    "Run build.bat, scripts/build.ps1, or scripts/fetch-cef.ps1 to download it, "
    "or pass -DCEF_ROOT=<path>.")
endif()

list(APPEND CMAKE_MODULE_PATH "${CEF_ROOT}/cmake")
set(USE_SANDBOX OFF CACHE BOOL "Use the CEF Windows sandbox" FORCE)
find_package(CEF REQUIRED)

# CEF 156 defines NTDDI_VERSION=NTDDI_WIN10_FE. That symbol does not exist in
# older Windows SDKs (for example 10.0.19041) and makes Windows headers hide
# types such as FILE_INFO_BY_HANDLE_CLASS. Using NTDDI_WIN10_VB keeps the CEF
# wrapper and client buildable with VS2019 + Windows SDK 10.0.19041.
set(_simbrowser_cef_defs)
foreach(_def IN LISTS CEF_COMPILER_DEFINES)
  if(_def MATCHES "^NTDDI_VERSION=")
    list(APPEND _simbrowser_cef_defs "NTDDI_VERSION=NTDDI_WIN10_VB")
  else()
    list(APPEND _simbrowser_cef_defs "${_def}")
  endif()
endforeach()
set(CEF_COMPILER_DEFINES "${_simbrowser_cef_defs}")

# Build CEF's C++ wrapper (libcef_dll_wrapper) from the binary distribution.
add_subdirectory("${CEF_LIBCEF_DLL_WRAPPER_PATH}" "${CMAKE_BINARY_DIR}/libcef_dll_wrapper")
ADD_LOGICAL_TARGET("libcef_lib" "${CEF_LIB_DEBUG}" "${CEF_LIB_RELEASE}")

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

set(SIMBROWSER_SOURCES
  cpp/main.cc
  cpp/browser_manager.cc
  cpp/browser_ui_queries.cc
  cpp/browser_network.cc
  cpp/clients.cc
  cpp/util.cc
  cpp/url_utils.cc
  cpp/network_markdown.cc
  cpp/report_writer.cc
  cpp/session_logger.cc
)

set(SIMBROWSER_BIN_DIR "${CMAKE_BINARY_DIR}/bin")
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${SIMBROWSER_BIN_DIR}")
foreach(_config DEBUG RELEASE RELWITHDEBINFO MINSIZEREL)
  set(CMAKE_RUNTIME_OUTPUT_DIRECTORY_${_config} "${SIMBROWSER_BIN_DIR}")
endforeach()

add_executable(SimBrowser WIN32 ${SIMBROWSER_SOURCES})
SET_EXECUTABLE_TARGET_PROPERTIES(SimBrowser)
target_include_directories(SimBrowser PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/cpp")
# Keep the client code buildable while CEF's own flags remain strict.
target_compile_options(SimBrowser PRIVATE /WX-)
target_link_libraries(SimBrowser PRIVATE libcef_lib libcef_dll_wrapper shell32 ${CEF_STANDARD_LIBS})

# Stage the CEF runtime next to the executable.
foreach(_file IN LISTS CEF_BINARY_FILES)
  add_custom_command(TARGET SimBrowser POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
      "${CEF_BINARY_DIR_RELEASE}/${_file}"
      "$<TARGET_FILE_DIR:SimBrowser>/${_file}"
    VERBATIM)
endforeach()
foreach(_file IN LISTS CEF_RESOURCE_FILES)
  if(IS_DIRECTORY "${CEF_RESOURCE_DIR}/${_file}")
    add_custom_command(TARGET SimBrowser POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E copy_directory
        "${CEF_RESOURCE_DIR}/${_file}"
        "$<TARGET_FILE_DIR:SimBrowser>/${_file}"
      VERBATIM)
  else()
    add_custom_command(TARGET SimBrowser POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${CEF_RESOURCE_DIR}/${_file}"
        "$<TARGET_FILE_DIR:SimBrowser>/${_file}"
      VERBATIM)
  endif()
endforeach()

# Web UI assets used by the shell and the report generator.
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/resources/web")
  add_custom_command(TARGET SimBrowser POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_directory
      "${CMAKE_CURRENT_SOURCE_DIR}/resources/web"
      "$<TARGET_FILE_DIR:SimBrowser>/web"
    VERBATIM)
endif()

# `cmake --install` produces a self-contained distribution directory.
install(TARGETS SimBrowser RUNTIME DESTINATION .)
foreach(_file IN LISTS CEF_BINARY_FILES)
  install(FILES "${CEF_BINARY_DIR_RELEASE}/${_file}" DESTINATION .)
endforeach()
foreach(_file IN LISTS CEF_RESOURCE_FILES)
  if(IS_DIRECTORY "${CEF_RESOURCE_DIR}/${_file}")
    install(DIRECTORY "${CEF_RESOURCE_DIR}/${_file}" DESTINATION .)
  else()
    install(FILES "${CEF_RESOURCE_DIR}/${_file}" DESTINATION .)
  endif()
endforeach()
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/resources/web")
  install(DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/resources/web" DESTINATION .)
endif()

# Keep license notices alongside the self-contained distribution.
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/LICENSE")
  install(FILES "${CMAKE_CURRENT_SOURCE_DIR}/LICENSE"
          DESTINATION "licenses/SimBrowser")
endif()
if(EXISTS "${CEF_ROOT}/LICENSE.txt")
  install(FILES "${CEF_ROOT}/LICENSE.txt" DESTINATION "licenses/CEF")
endif()
if(EXISTS "${CEF_ROOT}/CREDITS.html")
  install(FILES "${CEF_ROOT}/CREDITS.html" DESTINATION "licenses/CEF")
endif()
if(EXISTS "${CEF_ROOT}/README.txt")
  install(FILES "${CEF_ROOT}/README.txt" DESTINATION "licenses/CEF")
endif()

PRINT_CEF_CONFIG()
