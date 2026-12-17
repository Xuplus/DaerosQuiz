// Native tests for the firmwares' pure parts: run ./run.sh (needs g++).
#include <stdio.h>
#include <stdlib.h>

#include "../controller/buttons.h"
#include "../controller/effects.h"
#include "../master/commands.h"
#include "dq_radio.h"

using namespace dq;

static int failures = 0, checks = 0;
#define CHECK(cond)                                                \
  do {                                                             \
    checks++;                                                      \
    if (!(cond)) {                                                 \
      failures++;                                                  \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);      \
    }                                                              \
  } while (0)

// ---------------------------------------------------------------- radio

static void testRadio() {
  uint8_t buf[MAX_PACKET] = {};
  Hello& h = *reinterpret_cast<Hello*>(buf);
  header(h.h, T_HELLO, 0x1234);
  CHECK(buf[0] == 'D' && buf[1] == 'Q' && buf[2] == 1 && buf[3] == T_HELLO);
  CHECK(buf[4] == 0x34 && buf[5] == 0x12);  // little-endian seq
  CHECK(packetType(buf, sizeof(Hello)) == T_HELLO);
  CHECK(packetType(buf, sizeof(Hello) - 1) == 0);  // too short for its type
  CHECK(seqOf(buf) == 0x1234);
  buf[2] = 2;
  CHECK(packetType(buf, sizeof(Hello)) == 0);  // another version
  buf[2] = 1;
  buf[0] = 'X';
  CHECK(packetType(buf, sizeof(Hello)) == 0);  // not ours
  buf[0] = 'D';
  buf[3] = 0x42;
  CHECK(packetType(buf, sizeof(Hello)) == 0);  // unknown type
  header(h.h, T_SLEEP, 1);
  CHECK(packetType(buf, sizeof(Header)) == T_SLEEP);

  CHECK(seqNewer(2, 1));
  CHECK(!seqNewer(1, 1));
  CHECK(!seqNewer(1, 2));
  CHECK(seqNewer(0, 0xFFFF));   // wraps around
  CHECK(seqNewer(5, 0xFFF0));
  CHECK(!seqNewer(0xFFF0, 5));
}

// ---------------------------------------------------------------- buttons

static void testButtons() {
  Debouncer d;
  ButtonEvent ev[BUTTONS];
  d.begin(0, 1000);

  // The first edge counts at once.
  CHECK(d.update(0b10, 1001, ev) == 1 && ev[0].button == 1 && ev[0].pressed);
  CHECK(d.held() == 0b10);
  // Bounces in the next 40 ms: nothing.
  uint8_t n = 0;
  for (uint32_t t = 1002; t < 1041; t++) n += d.update(t % 3 ? 0 : 0b10, t, ev);
  CHECK(n == 0);
  // Held, then released: the release counts after 20 ms up.
  CHECK(d.update(0b10, 1050, ev) == 0);
  CHECK(d.update(0, 1060, ev) == 0);
  CHECK(d.update(0, 1079, ev) == 0);
  CHECK(d.update(0, 1080, ev) == 1 && ev[0].button == 1 && !ev[0].pressed);
  CHECK(d.held() == 0);

  // A bounce while releasing restarts the 20 ms.
  CHECK(d.update(1, 2000, ev) == 1 && ev[0].button == 0);
  CHECK(d.update(0, 2100, ev) == 0);
  CHECK(d.update(1, 2110, ev) == 0);
  CHECK(d.update(0, 2115, ev) == 0);
  CHECK(d.update(0, 2134, ev) == 0);
  CHECK(d.update(0, 2135, ev) == 1 && !ev[0].pressed);

  // A tap shorter than the lock: its release waits for the lock to end.
  CHECK(d.update(0b100, 3000, ev) == 1);
  CHECK(d.update(0, 3005, ev) == 0);
  CHECK(d.update(0, 3039, ev) == 0);
  CHECK(d.update(0, 3040, ev) == 1 && ev[0].button == 2 && !ev[0].pressed);

  // Two at once: two events, held mask has both.
  CHECK(d.update(0b10001, 4000, ev) == 2);
  CHECK(d.held() == 0b10001);

  // What's held at begin() (the wake-up press) gives no press and no release.
  Debouncer w;
  w.begin(1, 0);
  CHECK(w.held() == 1);
  CHECK(w.update(1, 10, ev) == 0);
  CHECK(w.update(0, 100, ev) == 0);
  CHECK(w.update(0, 200, ev) == 0);
  CHECK(w.held() == 0);
  CHECK(w.update(1, 300, ev) == 1 && ev[0].pressed);  // the next press counts
  CHECK(w.update(0, 400, ev) == 0 && w.update(0, 420, ev) == 1 && !ev[0].pressed);

  // millis() wrapping around.
  Debouncer z;
  z.begin(0, 0xFFFFFFF0);
  CHECK(z.update(1, 0xFFFFFFF5, ev) == 1);
  CHECK(z.update(0, 0x10, ev) == 0);  // lock until 0x1D
  CHECK(z.update(0, 0x30, ev) == 1 && !ev[0].pressed);
}

// ---------------------------------------------------------------- effects

static void testEffects() {
  CHECK(effectLevel(FX_SOLID, 12345) == 255);
  CHECK(effectLevel(FX_BLINK, 0) == 255 && effectLevel(FX_BLINK, 249) == 255);
  CHECK(effectLevel(FX_BLINK, 250) == 0 && effectLevel(FX_BLINK, 499) == 0);
  CHECK(effectLevel(FX_BLINK, 500) == 255);
  CHECK(effectLevel(FX_PULSE, 0) == 255);
  CHECK(effectLevel(FX_PULSE, 500) == PULSE_MIN);
  CHECK(effectLevel(FX_PULSE, 1000) == 255);
  CHECK(effectLevel(FX_PULSE, 250) > PULSE_MIN && effectLevel(FX_PULSE, 250) < 255);
  // Flash: on, off three times, then solid for good.
  int offs = 0;
  bool wasOn = true;
  for (uint32_t t = 0; t < 2000; t++) {
    const bool on = effectLevel(FX_FLASH, t) == 255;
    if (wasOn && !on) offs++;
    wasOn = on;
  }
  CHECK(offs == 3);
  CHECK(effectLevel(FX_FLASH, 5 * FLASH_MS) == 0 && effectLevel(FX_FLASH, 6 * FLASH_MS) == 255);

  const GroupState g = {{200, 100, 50}, FX_BLINK, 1000};
  CHECK(groupLevel(g, 1000) == 255);  // any colour is just "lit"
  CHECK(groupLevel(g, 1300) == 0);
  // Switched off by the app: dim, never dark (dark = off or asleep).
  CHECK(groupLevel({{0, 0, 0}, FX_SOLID, 0}, 500) == DIM && dutyOf(DIM) > 0);
  CHECK(groupLevel({{0, 0, 1}, FX_SOLID, 0}, 500) == 255);

  // applyGroup: keep, unknown effects, and no restart for the same look.
  GroupState s = {{1, 2, 3}, FX_SOLID, 0};
  applyGroup(s, {9, 9, 9, FX_KEEP}, 100);
  CHECK(s.rgb.r == 1 && s.since == 0);
  applyGroup(s, {9, 9, 9, FX_FLASH}, 100);
  CHECK(s.rgb.r == 9 && s.effect == FX_FLASH && s.since == 100);
  applyGroup(s, {9, 9, 9, FX_FLASH}, 500);
  CHECK(s.since == 100);  // a re-sent packet doesn't re-run the flash
  applyGroup(s, {9, 9, 9, 7}, 600);
  CHECK(s.effect == FX_SOLID && s.since == 600);

  // Searching: one short blink every 2 s.
  CHECK(searchBlink(0) && searchBlink(99) && !searchBlink(100) && !searchBlink(1999) && searchBlink(2000));

  // Low battery: two blinks every 30 s, dark before, between and after.
  int blinks = 0;
  for (uint32_t t = 1; t < LOW_EVERY_MS; t++)
    if (lowBatteryLevel(t) == 255 && lowBatteryLevel(t - 1) == 0) blinks++;
  CHECK(blinks == 2);
  CHECK(lowBatteryLevel(0) == 0 && lowBatteryLevel(899) == 0 && lowBatteryLevel(900) == -1);
  CHECK(lowBatteryLevel(LOW_EVERY_MS + 350) == 255);

  // A right answer after "answer received": another colour, so it flashes again.
  GroupState f = {{0, 0, 255}, FX_FLASH, 0};
  applyGroup(f, {0, 255, 0, FX_FLASH}, 5000);
  CHECK(groupLevel(f, 5000 + FLASH_MS) == 0);

  // Duties: off is off, full is full, and nothing that's lit rounds down to off.
  CHECK(dutyOf(0) == 0 && dutyOf(255) == 255 && dutyOf(1) == 1);
  for (int i = 1; i < 256; i++) CHECK(dutyOf(i) >= dutyOf(i - 1));
}

// ---------------------------------------------------------------- commands

static void testCommands() {
  Command c = parseCommand("HELLO?");
  CHECK(c.kind == Cmd::Hello);
  CHECK(parseCommand("SEATS?\r").kind == Cmd::Seats);
  CHECK(parseCommand("").kind == Cmd::None);
  CHECK(parseCommand("\r").kind == Cmd::None);

  c = parseCommand("L 3 3e8ef7:p e5484d 3e8ef7 E2A400 0");
  CHECK(c.kind == Cmd::Lights && c.target == 3 && !strcmp(c.name, "L"));
  CHECK(c.group[0].r == 0x3e && c.group[0].g == 0x8e && c.group[0].b == 0xf7 && c.group[0].effect == FX_PULSE);
  CHECK(c.group[1].r == 0xe5 && c.group[1].effect == FX_SOLID);
  CHECK(c.group[3].r == 0xe2 && c.group[3].b == 0x00);
  CHECK(c.group[4].r == 0 && c.group[4].effect == FX_SOLID);
  c = parseCommand("L * - 0 ffffff:b 000000:f -");
  CHECK(c.kind == Cmd::Lights && c.target == 0);
  CHECK(c.group[0].effect == FX_KEEP && c.group[4].effect == FX_KEEP);
  CHECK(c.group[2].effect == FX_BLINK && c.group[3].effect == FX_FLASH);

  // Bad ones.
  CHECK(parseCommand("L 3 0 0 0 0").kind == Cmd::Bad);         // a group short
  CHECK(parseCommand("L 3 0 0 0 0 0 0").kind == Cmd::Bad);     // a group too many
  CHECK(parseCommand("L 3 12345 0 0 0 0").kind == Cmd::Bad);   // not 6 hex digits
  CHECK(parseCommand("L 3 1234567 0 0 0 0").kind == Cmd::Bad);
  CHECK(parseCommand("L 3 12345g 0 0 0 0").kind == Cmd::Bad);
  CHECK(parseCommand("L 3 123456:x 0 0 0 0").kind == Cmd::Bad);
  CHECK(parseCommand("L 3 123456:pp 0 0 0 0").kind == Cmd::Bad);
  c = parseCommand("L 7 0 0 0 0 0");
  CHECK(c.kind == Cmd::Bad && !strcmp(c.error, "bad_seat"));
  c = parseCommand("L 0 0 0 0 0 0");
  CHECK(c.kind == Cmd::Bad && !strcmp(c.error, "bad_seat"));
  c = parseCommand("L x 0 0 0 0 0");
  CHECK(c.kind == Cmd::Bad && !strcmp(c.error, "bad_command"));
  c = parseCommand("BOGUS");
  CHECK(c.kind == Cmd::Bad && !strcmp(c.error, "bad_command"));
  CHECK(parseCommand("HELLO? extra").kind == Cmd::Bad);
  CHECK(parseCommand("hello?").kind == Cmd::Bad);

  c = parseCommand("V * 250");
  CHECK(c.kind == Cmd::Vibrate && c.target == 0 && c.ms == 250);
  CHECK(parseCommand("V 2 1000").ms == 1000);
  CHECK(parseCommand("V 2 1001").kind == Cmd::Bad);
  CHECK(parseCommand("V 2 0").kind == Cmd::Bad);
  CHECK(parseCommand("V 2 -5").kind == Cmd::Bad);
  CHECK(parseCommand("V 2").kind == Cmd::Bad);

  c = parseCommand("PAIR 6");
  CHECK(c.kind == Cmd::Pair && c.target == 6 && !strcmp(c.name, "PAIR"));
  CHECK(parseCommand("PAIR *").kind == Cmd::Bad);  // one seat at a time
  c = parseCommand("UNPAIR 1");
  CHECK(c.kind == Cmd::Unpair && c.target == 1 && !strcmp(c.name, "UNPAIR"));
  c = parseCommand("SLEEP *");
  CHECK(c.kind == Cmd::Sleep && c.target == 0);
  c = parseCommand("CHAN 11");
  CHECK(c.kind == Cmd::Chan && c.channel == 11);
  CHECK(parseCommand("CHAN 14").kind == Cmd::Bad);
  CHECK(parseCommand("CHAN 0").kind == Cmd::Bad);

  // Overlong lines and too many fields.
  char longLine[300];
  memset(longLine, 'a', sizeof longLine - 1);
  longLine[sizeof longLine - 1] = '\0';
  CHECK(parseCommand(longLine).kind == Cmd::Bad);
  CHECK(parseCommand("L 1 0 0 0 0 0 0 0 0 0").kind == Cmd::Bad);

  // Lights merging and the idle look (the same as the web app's idleLights: 10243e for seat 1).
  Group shown[GROUPS];
  idleLights(1, shown);
  CHECK(shown[0].r == 0x10 && shown[0].g == 0x24 && shown[0].b == 0x3e && shown[0].effect == FX_SOLID);
  CHECK(shown[1].r == 0 && shown[4].effect == FX_SOLID);
  c = parseCommand("L 1 - ff0000 - - 00ff00:b");
  mergeLights(shown, c.group);
  CHECK(shown[0].r == 0x10 && shown[1].r == 0xff && shown[2].r == 0 && shown[4].g == 0xff && shown[4].effect == FX_BLINK);
  for (const Group& g : shown) CHECK(g.effect != FX_KEEP);  // what's sent never says keep

  char mac[18];
  const uint8_t m[6] = {0x24, 0x6f, 0x28, 0xaa, 0xbb, 0x0c};
  macString(m, mac);
  CHECK(!strcmp(mac, "24:6F:28:AA:BB:0C"));
}

int main() {
  testRadio();
  testButtons();
  testEffects();
  testCommands();
  printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
