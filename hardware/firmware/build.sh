#!/bin/sh
# Builds both firmwares with arduino-cli, and flashes one if asked.
#   ./build.sh                          build both
#   ./build.sh controller /dev/ttyACM0  build + flash a controller
#   ./build.sh master /dev/ttyUSB0      build + flash the master
# An ESP32-C3 as the receiver: MASTER_FQBN=esp32:esp32:esp32c3:CDCOnBoot=cdc
# ARDUINO_CLI / ARDUINO_CONFIG pick another arduino-cli or config file.
set -e
cd "$(dirname "$0")"
cli="${ARDUINO_CLI:-arduino-cli}"
[ -n "$ARDUINO_CONFIG" ] && cli="$cli --config-file $ARDUINO_CONFIG"
build="${TMPDIR:-/tmp}/dq-firmware-build"

fqbn() {
  case "$1" in
    controller) echo "esp32:esp32:esp32c3:CDCOnBoot=cdc" ;;
    master) echo "${MASTER_FQBN:-esp32:esp32:esp32}" ;;
    *) echo "unknown sketch: $1 (controller or master)" >&2; exit 2 ;;
  esac
}

compile() {
  $cli compile --warnings default --fqbn "$(fqbn "$1")" --library common --build-path "$build/$1" "$1"
}

if [ -z "$1" ]; then
  compile controller
  compile master
elif [ -z "$2" ]; then
  compile "$1"
else
  compile "$1"
  $cli upload --fqbn "$(fqbn "$1")" --input-dir "$build/$1" --port "$2" "$1"
fi
