// Eager debounce for the controller's five buttons (hardware/CONTROLLERS.md §3.2).
// Pure: give it the raw state and the time, it gives back press/release events.
// The first press edge counts at once (latency = the switch's own), then that
// button is ignored for PRESS_LOCK_MS; a release counts after RELEASE_STABLE_MS
// of being up.
#pragma once
#include <stdint.h>

namespace dq {

constexpr uint8_t BUTTONS = 5;  // 0 = big, 1–4 = small
constexpr uint32_t PRESS_LOCK_MS = 40;
constexpr uint32_t RELEASE_STABLE_MS = 20;

struct ButtonEvent {
  uint8_t button;
  bool pressed;
};

inline bool reached(uint32_t now, uint32_t at) { return (int32_t)(now - at) >= 0; }

class Debouncer {
 public:
  /**
   * Start from what's held now, without events: the press that woke the
   * controller isn't sent, and neither is its release.
   */
  void begin(uint8_t raw, uint32_t now) {
    stable_ = raw & ALL;
    quiet_ = stable_;
    for (uint8_t i = 0; i < BUTTONS; i++) {
      lockUntil_[i] = now;
      upSince_[i] = now;
      upSeen_[i] = false;
    }
  }

  /** `raw`: bit i set = button i is down right now. Writes up to BUTTONS events to `out`; returns how many. */
  uint8_t update(uint8_t raw, uint32_t now, ButtonEvent* out) {
    uint8_t n = 0;
    for (uint8_t i = 0; i < BUTTONS; i++) {
      const uint8_t bit = 1 << i;
      const bool down = raw & bit;
      if (!(stable_ & bit)) {
        if (down && reached(now, lockUntil_[i])) {
          stable_ |= bit;
          lockUntil_[i] = now + PRESS_LOCK_MS;
          upSeen_[i] = false;
          out[n++] = {i, true};
        }
      } else if (down) {
        upSeen_[i] = false;
      } else {
        if (!upSeen_[i]) {
          upSeen_[i] = true;
          upSince_[i] = now;
        }
        if (reached(now, upSince_[i] + RELEASE_STABLE_MS) && reached(now, lockUntil_[i])) {
          stable_ &= ~bit;
          upSeen_[i] = false;
          if (quiet_ & bit) quiet_ &= ~bit;
          else out[n++] = {i, false};
        }
      }
    }
    return n;
  }

  /** Bit i = button i is held (debounced). */
  uint8_t held() const { return stable_; }

 private:
  static constexpr uint8_t ALL = (1 << BUTTONS) - 1;
  uint8_t stable_ = 0;
  uint8_t quiet_ = 0;  // held at begin(): their release isn't an event
  uint32_t lockUntil_[BUTTONS] = {};
  uint32_t upSince_[BUTTONS] = {};
  bool upSeen_[BUTTONS] = {};
};

}  // namespace dq
