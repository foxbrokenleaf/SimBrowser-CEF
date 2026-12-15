# SimBrowser - GNU make front-end for the C++/CEF project.
#
# Usage:
#   make              Build the Release executable.
#   make install      Build and stage a self-contained copy under dist\.
#   make clean        Remove build\cmake (logs and third_party are preserved).
#   make rebuild      Clean and rebuild.
#
# Requirements: GNU make (mingw32-make on Windows), PowerShell, CMake 3.21+,
# and Visual Studio Build Tools with the MSVC x64 toolchain.
#
# The Makefile selects the newest installed Visual Studio generator, so it can
# be used directly from a normal shell without first running vcvars64.bat.

SHELL := cmd.exe
.SHELLFLAGS := /c

ROOT := $(patsubst %/,%,$(abspath $(dir $(lastword $(MAKEFILE_LIST)))))
BUILD_DIR ?= $(ROOT)/build/cmake
DIST_DIR ?= $(ROOT)/dist
CMAKE ?= cmake
POWERSHELL ?= powershell

# Recursive variable: the Visual Studio detection runs only when a target needs
# it, so `make clean` and `make help` work even without Visual Studio installed.
GENERATOR ?= $(strip $(shell $(POWERSHELL) -NoProfile -ExecutionPolicy Bypass -File "$(ROOT)/scripts/vs-generator.ps1"))

ROOT_WIN := $(subst /,\,$(ROOT))
BUILD_DIR_WIN := $(subst /,\,$(BUILD_DIR))
DIST_DIR_WIN := $(subst /,\,$(DIST_DIR))

.PHONY: all deps configure build install clean rebuild help

all: build

help:
	@echo SimBrowser C++/CEF build targets:
	@echo   make            Build Release (uses the installed Visual Studio generator).
	@echo   make install    Build and stage dist\\SimBrowser.exe.
	@echo   make clean      Remove build\\cmake (logs and third_party are preserved).
	@echo   make rebuild    Clean and rebuild.
	@echo   make help       Show this help.

deps:
	$(POWERSHELL) -NoProfile -ExecutionPolicy Bypass -File "$(ROOT_WIN)\scripts\fetch-cef.ps1"

configure: deps
	@if "$(GENERATOR)"=="" (echo Visual Studio with the MSVC x64 toolchain was not found. & exit /b 1)
	$(CMAKE) -S "$(ROOT)" -B "$(BUILD_DIR)" -G "$(GENERATOR)" -A x64 -DUSE_SANDBOX=OFF

build: configure
	$(CMAKE) --build "$(BUILD_DIR)" --config Release --parallel

install: build
	$(CMAKE) --install "$(BUILD_DIR)" --prefix "$(DIST_DIR)" --config Release

clean:
	@if exist "$(BUILD_DIR_WIN)" rmdir /S /Q "$(BUILD_DIR_WIN)"

rebuild: clean all
