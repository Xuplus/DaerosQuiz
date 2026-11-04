#!/bin/sh
# Native tests for the firmwares' pure headers (no board needed).
set -e
cd "$(dirname "$0")"
out="${TMPDIR:-/tmp}/dq-firmware-test"
g++ -std=c++17 -Wall -Wextra -Werror -I ../common -o "$out" test.cpp
"$out"
