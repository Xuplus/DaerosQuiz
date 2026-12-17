// What the status LED shows at a given moment (hardware/CONTROLLERS.md §3.4).
// Pure, so it's tested natively (../test).
#pragma once
#include <stdint.h>

#include "dq_radio.h"

namespace dq {

struct Rgb {
  uint8_t r, g, b;
};

/** A group as the web app last set it. `since`: when the effect started (ms). */
struct GroupState {
  Rgb rgb;
  uint8_t effect;
  uint32_t since;
};

/**
 * Sets a group from a LIGHTS packet. `keep` leaves it as it is, and the same
 * colour and effect again doesn't restart the effect (so a re-sent packet
 * never re-runs a flash).
 */
inline void applyGroup(GroupState& g, const Group& in, uint32_t now) {
  if (in.effect == FX_KEEP) return;
  const uint8_t fx = in.effect <= FX_FLASH ? in.effect : FX_SOLID;
  if (g.rgb.r == in.r && g.rgb.g == in.g && g.rgb.b == in.b && g.effect == fx) return;
  g = {{in.r, in.g, in.b}, fx, now};
}

constexpr uint32_t BLINK_MS = 250;   // on 250, off 250
constexpr uint32_t PULSE_MS = 1000;  // one breath
constexpr uint32_t FLASH_MS = 120;   // 3 × (on 120, off 120), then solid
constexpr uint8_t PULSE_MIN = 40;

/** 0–255: how lit an effect is `t` ms after it started. Every effect starts lit. */
inline uint8_t effectLevel(uint8_t effect, uint32_t t) {
  switch (effect) {
    case FX_BLINK:
      return (t / BLINK_MS) % 2 == 0 ? 255 : 0;
    case FX_PULSE: {
      const uint32_t half = PULSE_MS / 2;
      const uint32_t p = t % PULSE_MS;
      const uint32_t x = p < half ? p : PULSE_MS - p;  // 0 → half → 0
      return (uint8_t)(255 - (255 - PULSE_MIN) * x / half);
    }
    case FX_FLASH:
      return t < 6 * FLASH_MS && (t / FLASH_MS) % 2 == 1 ? 0 : 255;
    default:
      return 255;
  }
}

constexpr uint8_t DIM = 40;

/**
 * 0–255: a group on a one-colour LED. Any colour is just "lit", and black is dim,
 * not dark: a dark LED always means the controller is off, asleep or searching.
 */
inline uint8_t groupLevel(const GroupState& g, uint32_t now) {
  if (!g.rgb.r && !g.rgb.g && !g.rgb.b) return DIM;
  return effectLevel(g.effect, now - g.since);
}

constexpr uint32_t SEARCH_EVERY_MS = 2000;
constexpr uint32_t SEARCH_BLINK_MS = 100;

/** Searching for the master: one short blink every 2 s, unlike anything the app sets. */
inline bool searchBlink(uint32_t t) { return t % SEARCH_EVERY_MS < SEARCH_BLINK_MS; }

constexpr uint32_t LOW_EVERY_MS = 30000;

/**
 * Low battery, every 30 s: two short blinks with dark around them, so they stand
 * out from a lit LED too. 0–255, or -1 while there's nothing to show.
 */
inline int lowBatteryLevel(uint32_t t) {
  t %= LOW_EVERY_MS;
  if (t >= 900) return -1;
  return (t >= 300 && t < 400) || (t >= 500 && t < 600) ? 255 : 0;
}

/** A level 0–255 → the PWM duty that looks like it (a plain LED looks too bright at low duties). */
inline uint8_t dutyOf(uint8_t c) { return (uint8_t)(((uint32_t)c * c + 254) / 255); }

}  // namespace dq
