// The laptop → master serial commands (hardware/CONTROLLERS.md §6.2), parsed.
// Pure, so it's tested natively (../test); master.ino only acts on the result.
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "dq_radio.h"

namespace dq {

enum class Cmd : uint8_t { None, Hello, Seats, Lights, Vibrate, Pair, Unpair, Sleep, Chan, Bad };

constexpr uint16_t MAX_BUZZ_MS = 1000;
constexpr int MAX_LINE = 200;

struct Command {
  Cmd kind = Cmd::None;
  /** 0 = every seat (`*`), else 1–6. */
  uint8_t target = 0;
  Group group[GROUPS] = {};
  uint16_t ms = 0;
  uint8_t channel = 0;
  /** Why it's Bad: "bad_command" or "bad_seat". */
  const char* error = nullptr;
  /** The command's name, for the `OK <name>` reply. */
  const char* name = "";
};

namespace detail {

inline int hexDigit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

/** `-` (keep), `0` (off) or `RRGGBB` with an optional `:b`, `:p`, `:f`. */
inline bool parseGroup(const char* s, Group& g) {
  if (!strcmp(s, "-")) {
    g = {0, 0, 0, FX_KEEP};
    return true;
  }
  if (!strcmp(s, "0")) {
    g = {0, 0, 0, FX_SOLID};
    return true;
  }
  uint8_t rgb[3];
  for (int i = 0; i < 3; i++) {
    const int hi = hexDigit(s[2 * i]), lo = hi < 0 ? -1 : hexDigit(s[2 * i + 1]);
    if (hi < 0 || lo < 0) return false;
    rgb[i] = (uint8_t)(hi * 16 + lo);
  }
  uint8_t fx = FX_SOLID;
  const char* rest = s + 6;
  if (*rest == ':') {
    if (rest[2] != '\0') return false;
    switch (rest[1]) {
      case 'b': fx = FX_BLINK; break;
      case 'p': fx = FX_PULSE; break;
      case 'f': fx = FX_FLASH; break;
      default: return false;
    }
  } else if (*rest != '\0') {
    return false;
  }
  g = {rgb[0], rgb[1], rgb[2], fx};
  return true;
}

/** A whole decimal number in [lo, hi]. */
inline bool parseInt(const char* s, long lo, long hi, long& out) {
  if (!s || !*s) return false;
  long v = 0;
  for (const char* p = s; *p; p++) {
    if (*p < '0' || *p > '9' || v > 100000) return false;
    v = v * 10 + (*p - '0');
  }
  if (v < lo || v > hi) return false;
  out = v;
  return true;
}

/** `*` (0) or a seat 1–6; anything else numeric is a bad seat. */
inline bool parseTarget(const char* s, bool allowAll, Command& c) {
  if (allowAll && s && !strcmp(s, "*")) {
    c.target = 0;
    return true;
  }
  long v;
  if (parseInt(s, 1, MAX_SEATS, v)) {
    c.target = (uint8_t)v;
    return true;
  }
  long any;
  c.error = parseInt(s, 0, 100000, any) ? "bad_seat" : "bad_command";
  return false;
}

}  // namespace detail

/** One line (without its `\n`; a trailing `\r` is fine). */
inline Command parseCommand(const char* line) {
  Command c;
  char buf[MAX_LINE + 1];
  size_t len = strlen(line);
  if (len > MAX_LINE) {
    c.kind = Cmd::Bad;
    c.error = "bad_command";
    return c;
  }
  memcpy(buf, line, len + 1);
  while (len && (buf[len - 1] == '\r' || buf[len - 1] == ' ')) buf[--len] = '\0';
  if (!len) return c;  // empty line: nothing to do

  const char* f[8];
  int n = 0;
  char* tok = strtok(buf, " ");
  for (; tok && n < 8; tok = strtok(nullptr, " ")) f[n++] = tok;
  if (tok) n = 9;  // more fields than any command has

  auto bad = [&](const char* why = "bad_command") {
    c.kind = Cmd::Bad;
    if (!c.error) c.error = why;
    return c;
  };
  const char* cmd = f[0];
  if (!strcmp(cmd, "HELLO?") && n == 1) {
    c.kind = Cmd::Hello;
    c.name = "HELLO?";
  } else if (!strcmp(cmd, "SEATS?") && n == 1) {
    c.kind = Cmd::Seats;
    c.name = "SEATS?";
  } else if (!strcmp(cmd, "L")) {
    c.name = "L";
    if (n != 2 + GROUPS) return bad();
    if (!detail::parseTarget(f[1], true, c)) return bad();
    for (int i = 0; i < GROUPS; i++)
      if (!detail::parseGroup(f[2 + i], c.group[i])) return bad();
    c.kind = Cmd::Lights;
  } else if (!strcmp(cmd, "V")) {
    c.name = "V";
    long ms;
    if (n != 3 || !detail::parseTarget(f[1], true, c)) return bad();
    if (!detail::parseInt(f[2], 1, MAX_BUZZ_MS, ms)) return bad();
    c.ms = (uint16_t)ms;
    c.kind = Cmd::Vibrate;
  } else if (!strcmp(cmd, "PAIR") || !strcmp(cmd, "UNPAIR")) {
    const bool pair = cmd[0] == 'P';
    c.name = pair ? "PAIR" : "UNPAIR";
    if (n != 2 || !detail::parseTarget(f[1], false, c)) return bad();
    c.kind = pair ? Cmd::Pair : Cmd::Unpair;
  } else if (!strcmp(cmd, "SLEEP")) {
    c.name = "SLEEP";
    if (n != 2 || !detail::parseTarget(f[1], true, c)) return bad();
    c.kind = Cmd::Sleep;
  } else if (!strcmp(cmd, "CHAN")) {
    c.name = "CHAN";
    long ch;
    if (n != 2 || !detail::parseInt(f[1], 1, 13, ch)) return bad();
    c.channel = (uint8_t)ch;
    c.kind = Cmd::Chan;
  } else {
    return bad();
  }
  return c;
}

/** Folds a LIGHTS command into what a seat shows: `keep` groups stay as they were. */
inline void mergeLights(Group* shown, const Group* cmd) {
  for (int i = 0; i < GROUPS; i++)
    if (cmd[i].effect != FX_KEEP) shown[i] = cmd[i];
}

/** The look a seat falls back to when no app drives it: its colour at 25 %, small buttons off. */
inline void idleLights(uint8_t seat, Group* out) {
  const uint8_t* rgb = SEAT_RGB[(seat - 1) % MAX_SEATS];
  out[0] = {(uint8_t)((rgb[0] + 2) / 4), (uint8_t)((rgb[1] + 2) / 4), (uint8_t)((rgb[2] + 2) / 4), FX_SOLID};
  for (int i = 1; i < GROUPS; i++) out[i] = {0, 0, 0, FX_SOLID};
}

/** "24:6F:28:AA:BB:CC" (needs 18 bytes). */
inline void macString(const uint8_t* mac, char* out) {
  snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

}  // namespace dq
