// Daero's Quiz — button controller firmware (ESP32-C3).
// Spec: hardware/CONTROLLERS.md §2–§5. Board: "ESP32C3 Dev Module",
// "USB CDC On Boot: Enabled". Needs the DQRadio library (../common) and
// Adafruit NeoPixel; see ../README.md.
//
// One loop at ~1 kHz: buttons → radio in → radio out → state → lights.
// The ESP-NOW callbacks run in the Wi-Fi task, so they only hand data over.

#include <Adafruit_NeoPixel.h>
#include <Preferences.h>
#include <WiFi.h>
#include <dq_radio.h>
#include <esp_now.h>
#include <esp_sleep.h>
#include <esp_wifi.h>

#include "buttons.h"
#include "effects.h"

using namespace dq;

constexpr uint16_t FW_VERSION = 100;  // 1.0.0

// ---- Pins (§2.2) ----
constexpr uint8_t PIN_BIG = 1;  // external 10k pull-up; wakes from deep sleep
constexpr uint8_t PIN_SMALL[SMALL_BUTTONS] = {3, 4, 5, 6};
constexpr uint8_t PIN_BATTERY = 0;  // ADC1_CH0, ½ divider
constexpr uint8_t PIN_LEDS = 10;
constexpr uint8_t PIN_MOTOR = 7;
constexpr uint8_t PIN_LED_POWER = 20;

// ---- Timing (§3) ----
constexpr uint32_t HELLO_EVERY_MS = 2000;
constexpr uint32_t MASTER_LOST_MS = 5000;
constexpr uint32_t ANSWER_WAIT_MS = 60;
constexpr uint8_t STORED_TRIES = 3;
constexpr uint32_t SCAN_PAUSE_MS = 2000;
constexpr uint32_t SEARCH_GIVE_UP_MS = 2UL * 60 * 1000;
constexpr uint32_t PAIR_HOP_MS = 150;
constexpr uint32_t PAIR_GIVE_UP_MS = 60UL * 1000;
constexpr uint32_t REPAIR_HOLD_MS = 3000;
constexpr uint32_t IDLE_SLEEP_MS = 15UL * 60 * 1000;
constexpr uint32_t FRAME_MS = 20;  // 50 fps
constexpr uint32_t SEND_RETRY_WINDOW_MS = 100;
constexpr uint8_t SEND_RETRIES = 5;
constexpr uint32_t SEND_TIMEOUT_MS = 30;

// ---- Battery (§3.4, §3.5) ----
constexpr uint16_t USB_POWERED_BELOW_MV = 2500;  // no battery: don't act on it
constexpr uint16_t LOW_BATTERY_MV = 3650;
constexpr uint16_t EMPTY_BATTERY_MV = 3450;
constexpr uint8_t EMPTY_READINGS = 10;  // seconds below EMPTY in a row

// ---- Look ----
constexpr uint32_t MAX_LED_MA = 200;
constexpr uint8_t MOTOR_DUTY = 178;  // ~70 % of 8 bits: the motor sees ~3 V
constexpr uint8_t MAX_BIG_LEDS = 6;
constexpr uint8_t MIN_BIG_LEDS = 1;

enum class Mode : uint8_t { Pairing, Searching, Connected };

// ---- Stored (§3.6) ----
Preferences prefs;
bool paired = false;
uint8_t masterMac[6];
uint8_t channel = 1;
uint8_t seat = 0;
Rgb seatRgb = {255, 255, 255};
uint8_t bigLeds = 4;

// ---- State ----
Mode mode = Mode::Searching;
uint32_t modeSince = 0;
bool woke = false;
Debouncer buttons;
uint32_t bothHeldSince = 0;  // big + 1, to re-pair
uint32_t lastActivity = 0;
uint32_t pressCount = 0;

// Searching: 3 tries on the stored channel, then sweeps of 1–13.
uint8_t searchStep = 0;  // < STORED_TRIES: stored channel; then channel = step - STORED_TRIES + 1
uint32_t searchStepAt = 0;
bool searchPaused = false;

uint32_t lastWelcome = 0;
uint32_t lastHello = 0;
uint8_t pairChannel = 1;
uint32_t pairHopAt = 0;
bool pairSecondSent = false;

uint16_t txSeq = 0;
bool haveRxSeq = false;
uint16_t rxSeq = 0;

// What the web app set; `appSet` = a LIGHTS since connecting.
GroupState app[GROUPS];
bool appSet = false;
uint32_t pairedFlashAt = 0;  // "just paired" flash
bool showPairedFlash = false;

uint16_t batteryMv = 0;
uint32_t lastBatteryAt = 0;
uint8_t emptyReadings = 0;

uint32_t buzzUntil = 0;
uint32_t lastFrame = 0;

Adafruit_NeoPixel strip;
Rgb frame[MAX_BIG_LEDS + SMALL_BUTTONS];

const uint8_t BROADCAST[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

// ---------------------------------------------------------------- radio in

struct RxPacket {
  uint8_t mac[6];
  uint8_t len;
  uint8_t data[MAX_PACKET];
};
QueueHandle_t rxQueue;

void onReceive(const esp_now_recv_info_t* info, const uint8_t* data, int len) {
  if (len <= 0 || len > MAX_PACKET) return;
  RxPacket p;
  memcpy(p.mac, info->src_addr, 6);
  p.len = (uint8_t)len;
  memcpy(p.data, data, len);
  xQueueSend(rxQueue, &p, 0);
}

// ---------------------------------------------------------------- radio out
// An outbox ring, one packet in the air at a time: the send callback says how
// it went, and a failed press is re-sent with the same seq (§3.2).

struct Outgoing {
  uint8_t to[6];
  uint8_t len;
  uint8_t data[MAX_PACKET];
  uint8_t retries;  // how many re-sends it may still get
};
constexpr uint8_t OUTBOX = 16;
Outgoing outbox[OUTBOX];
uint8_t outHead = 0, outCount = 0;
bool inFlight = false;
uint32_t sentAt = 0, firstSentAt = 0;
volatile uint8_t sendResult = 0;  // 0 none, 1 ok, 2 failed

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 5, 0)
void onSent(const wifi_tx_info_t*, esp_now_send_status_t status) {
#else
void onSent(const uint8_t*, esp_now_send_status_t status) {
#endif
  sendResult = status == ESP_NOW_SEND_SUCCESS ? 1 : 2;
}

void queuePacket(const uint8_t* to, const void* data, uint8_t len, uint8_t retries) {
  if (outCount == OUTBOX) {  // full: drop the oldest that isn't in the air
    if (inFlight) return;
    outHead = (outHead + 1) % OUTBOX;
    outCount--;
  }
  Outgoing& o = outbox[(outHead + outCount) % OUTBOX];
  memcpy(o.to, to, 6);
  memcpy(o.data, data, len);
  o.len = len;
  o.retries = retries;
  outCount++;
}

void pumpOutbox(uint32_t now) {
  if (inFlight) {
    uint8_t r = sendResult;
    if (!r && now - sentAt < SEND_TIMEOUT_MS) return;
    sendResult = 0;
    inFlight = false;
    Outgoing& o = outbox[outHead];
    if (r == 1 || !o.retries || now - firstSentAt >= SEND_RETRY_WINDOW_MS) {
      outHead = (outHead + 1) % OUTBOX;
      outCount--;
    } else {
      o.retries--;  // send the same bytes again below
      if (esp_now_send(o.to, o.data, o.len) == ESP_OK) {
        inFlight = true;
        sentAt = now;
      }
      return;
    }
  }
  if (!outCount) return;
  Outgoing& o = outbox[outHead];
  sendResult = 0;
  if (esp_now_send(o.to, o.data, o.len) == ESP_OK) {
    inFlight = true;
    sentAt = firstSentAt = now;
  } else {  // e.g. no such peer any more
    outHead = (outHead + 1) % OUTBOX;
    outCount--;
  }
}

void clearOutbox() {
  if (inFlight) {  // keep the one in the air so the callback still matches it
    outCount = 1;
    outbox[outHead].retries = 0;
  } else {
    outCount = 0;
  }
}

void addPeer(const uint8_t* mac) {
  if (esp_now_is_peer_exist(mac)) return;
  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, mac, 6);
  peer.channel = 0;  // whatever channel the radio is on
  peer.ifidx = WIFI_IF_STA;
  peer.encrypt = false;
  esp_now_add_peer(&peer);
}

void setChannel(uint8_t ch) { esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE); }

uint8_t helloFlags() {
  uint8_t f = 0;
  if (woke) f |= F_WOKE;
  if (batteryMv >= USB_POWERED_BELOW_MV && batteryMv < LOW_BATTERY_MV) f |= F_LOW_BATTERY;
  if (mode == Mode::Pairing) f |= F_PAIRING;
  if (!appSet) f |= F_FRESH;
  return f;
}

void sendHello(uint32_t now) {
  Hello p;
  header(p.h, T_HELLO, ++txSeq);
  p.fw = FW_VERSION;
  p.battMv = batteryMv >= USB_POWERED_BELOW_MV ? batteryMv : 0;  // 0: no battery (on USB)
  p.flags = helloFlags();
  p.held = buttons.held();
  queuePacket(masterMac, &p, sizeof p, 0);
  lastHello = now;
}

void sendButton(uint8_t button, bool pressed) {
  Button p;
  header(p.h, pressed ? T_PRESS : T_RELEASE, ++txSeq);
  p.button = button;
  p.held = buttons.held();
  queuePacket(masterMac, &p, sizeof p, SEND_RETRIES);
}

void sendPairRequest() {
  PairReq p;
  header(p.h, T_PAIR_REQ, ++txSeq);
  p.fw = FW_VERSION;
  queuePacket(BROADCAST, &p, sizeof p, 0);
}

// ---------------------------------------------------------------- settings

void loadSettings() {
  prefs.begin("dq", true);
  paired = prefs.getBytes("master_mac", masterMac, 6) == 6;
  channel = prefs.getUChar("channel", 1);
  seat = prefs.getUChar("seat", 0);
  uint8_t rgb[3];
  if (prefs.getBytes("seat_rgb", rgb, 3) == 3) seatRgb = {rgb[0], rgb[1], rgb[2]};
  bigLeds = prefs.getUChar("big_leds", 4);
  prefs.end();
  if (channel < 1 || channel > 13) channel = 1;
  if (seat < 1 || seat > MAX_SEATS) paired = false;
  if (bigLeds < MIN_BIG_LEDS || bigLeds > MAX_BIG_LEDS) bigLeds = 4;
}

void saveChannel(uint8_t ch) {
  if (ch == channel) return;
  channel = ch;
  prefs.begin("dq", false);
  prefs.putUChar("channel", ch);
  prefs.end();
}

void savePairing(const uint8_t* mac, const Welcome& w) {
  memcpy(masterMac, mac, 6);
  seat = w.seat;
  seatRgb = {w.rgb[0], w.rgb[1], w.rgb[2]};
  channel = w.channel;
  paired = true;
  prefs.begin("dq", false);
  prefs.putBytes("master_mac", masterMac, 6);
  prefs.putUChar("channel", channel);
  prefs.putUChar("seat", seat);
  prefs.putBytes("seat_rgb", w.rgb, 3);
  prefs.end();
}

void forgetPairing() {
  prefs.begin("dq", false);
  prefs.remove("master_mac");
  prefs.remove("seat");
  prefs.remove("seat_rgb");
  prefs.end();
  if (paired) esp_now_del_peer(masterMac);
  paired = false;
}

// ---------------------------------------------------------------- modes

void startSearching(uint32_t now) {
  mode = Mode::Searching;
  modeSince = now;
  searchStep = 0;
  searchStepAt = now - ANSWER_WAIT_MS;  // the first try goes out now
  searchPaused = false;
  appSet = false;
  clearOutbox();
  Serial.println("# searching");
}

void startPairing(uint32_t now) {
  mode = Mode::Pairing;
  modeSince = now;
  pairChannel = 1;
  pairHopAt = now - PAIR_HOP_MS;
  appSet = false;
  clearOutbox();
  addPeer(BROADCAST);
  Serial.println("# pairing");
}

void connected(uint32_t now) {
  if (mode != Mode::Connected) {
    mode = Mode::Connected;
    modeSince = now;
    appSet = false;
    Serial.printf("# connected: seat %u, channel %u\n", seat, channel);
    sendHello(now);  // says F_FRESH: the master sends this seat's lights
  }
  lastWelcome = now;
}

void goToSleep(const char* why);

void runSearching(uint32_t now) {
  if (now - modeSince >= SEARCH_GIVE_UP_MS) return goToSleep("no master");
  if (searchPaused) {
    if (now - searchStepAt < SCAN_PAUSE_MS) return;
    searchPaused = false;
    searchStep = STORED_TRIES;
  } else if (now - searchStepAt < ANSWER_WAIT_MS) {
    return;
  } else if (searchStep >= STORED_TRIES + 13) {
    searchPaused = true;  // a whole sweep without an answer
    searchStepAt = now;
    return;
  }
  const uint8_t ch = searchStep < STORED_TRIES ? channel : searchStep - STORED_TRIES + 1;
  setChannel(ch);
  sendHello(now);
  searchStep++;
  searchStepAt = now;
}

void runPairing(uint32_t now) {
  if (now - modeSince >= PAIR_GIVE_UP_MS) {
    Serial.println("# pairing timed out");
    if (paired) return startSearching(now);
    return goToSleep("not paired");
  }
  if (now - pairHopAt < PAIR_HOP_MS) {
    // A second request halfway through, in case the first one was missed.
    if (!pairSecondSent && now - pairHopAt >= PAIR_HOP_MS / 2) {
      sendPairRequest();
      pairSecondSent = true;
    }
    return;
  }
  pairChannel = pairChannel % 13 + 1;
  setChannel(pairChannel);
  sendPairRequest();
  pairHopAt = now;
  pairSecondSent = false;
}

void runConnected(uint32_t now) {
  if (now - lastWelcome >= MASTER_LOST_MS) return startSearching(now);
  if (now - lastHello >= HELLO_EVERY_MS) sendHello(now);
}

// ---------------------------------------------------------------- packets

void handlePacket(const RxPacket& p, uint32_t now) {
  const uint8_t type = packetType(p.data, p.len);
  if (!type) return;
  const uint16_t seq = seqOf(p.data);

  if (type == T_PAIR_ACK) {
    if (mode != Mode::Pairing) return;
    const Welcome& w = *reinterpret_cast<const Welcome*>(p.data);
    if (w.seat < 1 || w.seat > MAX_SEATS || w.channel < 1 || w.channel > 13) return;
    if (paired && memcmp(masterMac, p.mac, 6)) esp_now_del_peer(masterMac);
    savePairing(p.mac, w);
    addPeer(masterMac);
    setChannel(channel);
    haveRxSeq = true;
    rxSeq = seq;
    Serial.printf("# paired to seat %u\n", seat);
    showPairedFlash = true;
    pairedFlashAt = now;
    buzzUntil = now + 150;
    connected(now);
    return;
  }

  if (!paired || memcmp(p.mac, masterMac, 6)) return;  // only our master counts

  if (type == T_WELCOME) {
    // Always taken, and it restarts the seq count: the master may have rebooted.
    const Welcome& w = *reinterpret_cast<const Welcome*>(p.data);
    haveRxSeq = true;
    rxSeq = seq;
    if (mode == Mode::Pairing) return;
    if (w.seat >= 1 && w.seat <= MAX_SEATS && (w.seat != seat || memcmp(w.rgb, &seatRgb, 3))) {
      // The master moved us (or changed the colour): remember it.
      savePairing(p.mac, w);
    }
    uint8_t ch = 0;
    esp_wifi_get_channel(&ch, nullptr);
    if (ch >= 1 && ch <= 13) saveChannel(ch);
    connected(now);
    return;
  }

  if (mode != Mode::Connected || !haveRxSeq || !seqNewer(seq, rxSeq)) return;
  rxSeq = seq;
  switch (type) {
    case T_LIGHTS: {
      const Lights& l = *reinterpret_cast<const Lights*>(p.data);
      if (!appSet) {  // start from the "nothing set" look, so `keep` keeps that
        for (int i = 0; i < GROUPS; i++) app[i] = {{0, 0, 0}, FX_SOLID, now};
        app[0].rgb = scaled(seatRgb, 64);
      }
      for (int i = 0; i < GROUPS; i++) applyGroup(app[i], l.group[i], now);
      appSet = true;
      lastActivity = now;
      break;
    }
    case T_BUZZ: {
      const Buzz& b = *reinterpret_cast<const Buzz*>(p.data);
      buzzUntil = now + (b.ms > 1000 ? 1000 : b.ms);
      break;
    }
    case T_SLEEP:
      goToSleep("asked by the master");
      break;
  }
}

// ---------------------------------------------------------------- buttons

uint8_t readButtons() {
  uint8_t raw = digitalRead(PIN_BIG) == LOW ? 1 : 0;
  for (uint8_t i = 0; i < SMALL_BUTTONS; i++)
    if (digitalRead(PIN_SMALL[i]) == LOW) raw |= 1 << (i + 1);
  return raw;
}

void pollButtons(uint32_t now) {
  ButtonEvent ev[BUTTONS];
  const uint8_t n = buttons.update(readButtons(), now, ev);
  for (uint8_t i = 0; i < n; i++) {
    if (ev[i].pressed) {
      lastActivity = now;
      pressCount++;
      Serial.printf("# press %u (%lu)\n", ev[i].button, (unsigned long)pressCount);
    }
    // Presses only make sense live: never queued for later.
    if (mode == Mode::Connected) sendButton(ev[i].button, ev[i].pressed);
  }
  // Big + button 1 held for 3 s: pair again.
  if ((buttons.held() & 0b11) == 0b11) {
    if (!bothHeldSince) bothHeldSince = now ? now : 1;
    else if (now - bothHeldSince >= REPAIR_HOLD_MS && mode != Mode::Pairing) startPairing(now);
  } else {
    bothHeldSince = 0;
  }
}

// ---------------------------------------------------------------- lights

void fill(Rgb c, int from, int to) {
  for (int i = from; i < to; i++) frame[i] = c;
}

void show(uint16_t scale = 256) {
  const int n = bigLeds + SMALL_BUTTONS;
  const uint16_t cap = capScale(frame, n, MAX_LED_MA);
  const uint32_t s = (uint32_t)scale * cap >> 8;
  for (int i = 0; i < n; i++) {
    const Rgb c = scaled(frame[i], s);
    strip.setPixelColor(i, c.r, c.g, c.b);
  }
  strip.show();
}

/** Builds the frame for this moment (§3.4's table): the firmware's own looks win over the app's. */
void render(uint32_t now) {
  const int n = bigLeds + SMALL_BUTTONS;
  fill({0, 0, 0}, 0, n);
  if (mode == Mode::Pairing) {
    fill((now / 100) % 2 ? Rgb{0, 0, 0} : Rgb{255, 255, 255}, 0, bigLeds);
  } else if (mode == Mode::Searching) {
    const uint8_t l = effectLevel(FX_PULSE, (now - modeSince) / 2);  // a 2 s breath
    fill(scaled({120, 120, 120}, l), 0, bigLeds);
  } else if (showPairedFlash && now - pairedFlashAt < 6 * FLASH_MS) {
    fill(groupColour({seatRgb, FX_FLASH, pairedFlashAt}, now), 0, bigLeds);
  } else if (!appSet) {
    showPairedFlash = false;
    fill(scaled(seatRgb, 64), 0, bigLeds);
  } else {
    fill(groupColour(app[0], now), 0, bigLeds);
    for (int i = 0; i < SMALL_BUTTONS; i++) frame[bigLeds + i] = groupColour(app[1 + i], now);
  }
  // Low battery: a red double-blink every 30 s, over whatever is showing.
  if (batteryMv >= USB_POWERED_BELOW_MV && batteryMv < LOW_BATTERY_MV) {
    const uint32_t t = now % 30000;
    if (t < 120 || (t >= 240 && t < 360)) fill({255, 0, 0}, 0, bigLeds);
  }
}

void rainbow() {
  const int n = bigLeds + SMALL_BUTTONS;
  const uint32_t start = millis();
  for (uint32_t t = 0; t < 400; t = millis() - start) {
    for (int i = 0; i < n; i++) {
      const uint32_t c = strip.ColorHSV((uint16_t)(65536UL * t / 400 + 65536UL * i / n));
      frame[i] = {(uint8_t)(c >> 16), (uint8_t)(c >> 8), (uint8_t)c};
    }
    show();
    delay(FRAME_MS);
  }
}

// ---------------------------------------------------------------- motor

void runMotor(uint32_t now) {
  static bool on = false;
  const bool want = reached(buzzUntil, now + 1);  // buzzUntil is still ahead
  if (want != on) {
    ledcWrite(PIN_MOTOR, want ? MOTOR_DUTY : 0);
    on = want;
  }
}

// ---------------------------------------------------------------- battery

void readBattery(uint32_t now) {
  if (now - lastBatteryAt < 1000 && lastBatteryAt) return;
  lastBatteryAt = now;
  const uint16_t mv = analogReadMilliVolts(PIN_BATTERY) * 2;
  // Smoothed, so an LED flash's sag doesn't count as an empty battery.
  batteryMv = batteryMv ? (uint16_t)((batteryMv * 7 + mv) / 8) : mv;
  if (batteryMv >= USB_POWERED_BELOW_MV && batteryMv < EMPTY_BATTERY_MV) {
    if (++emptyReadings >= EMPTY_READINGS) {
      for (int i = 0; i < 3; i++) {  // 3 red flashes, then off to save the cell
        fill({255, 0, 0}, 0, bigLeds + SMALL_BUTTONS);
        show();
        delay(200);
        fill({0, 0, 0}, 0, bigLeds + SMALL_BUTTONS);
        show();
        delay(200);
      }
      goToSleep("battery empty");
    }
  } else {
    emptyReadings = 0;
  }
}

// ---------------------------------------------------------------- sleep

void goToSleep(const char* why) {
  Serial.printf("# sleep: %s\n", why);
  const uint32_t start = millis();
  for (uint32_t t = 0; t < 500; t = millis() - start) {  // fade out over 0.5 s
    render(millis());
    show((uint16_t)(256 * (500 - t) / 500));
    delay(FRAME_MS);
  }
  fill({0, 0, 0}, 0, bigLeds + SMALL_BUTTONS);
  show();
  ledcWrite(PIN_MOTOR, 0);
  // Data low before LED power off, or the chain runs half-powered from the data pin.
  pinMode(PIN_LEDS, OUTPUT);
  digitalWrite(PIN_LEDS, LOW);
  digitalWrite(PIN_LED_POWER, LOW);
  while (digitalRead(PIN_BIG) == LOW) delay(10);  // or it wakes straight away
  delay(50);
  Serial.flush();
  esp_deep_sleep_enable_gpio_wakeup(1ULL << PIN_BIG, ESP_GPIO_WAKEUP_GPIO_LOW);
  esp_deep_sleep_start();
}

// ---------------------------------------------------------------- USB debug
// Over the C3's own USB serial (§8): info, big_leds N, pair, forget, sleep.

void printInfo() {
  char mac[18] = "-";
  if (paired)
    snprintf(mac, sizeof mac, "%02X:%02X:%02X:%02X:%02X:%02X", masterMac[0], masterMac[1], masterMac[2],
             masterMac[3], masterMac[4], masterMac[5]);
  static const char* names[] = {"pairing", "searching", "connected"};
  Serial.printf("# fw %u, %s, seat %u, master %s, channel %u, big_leds %u, battery %u mV, presses %lu\n", FW_VERSION,
                names[(int)mode], seat, mac, channel, bigLeds, batteryMv, (unsigned long)pressCount);
}

void serialCommand(char* line, uint32_t now) {
  if (!strcmp(line, "info")) {
    printInfo();
  } else if (!strncmp(line, "big_leds ", 9)) {
    const int n = atoi(line + 9);
    if (n < MIN_BIG_LEDS || n > MAX_BIG_LEDS) {
      Serial.printf("# big_leds is %d–%d\n", MIN_BIG_LEDS, MAX_BIG_LEDS);
      return;
    }
    prefs.begin("dq", false);
    prefs.putUChar("big_leds", (uint8_t)n);
    prefs.end();
    Serial.println("# saved; restarting");
    Serial.flush();
    ESP.restart();
  } else if (!strcmp(line, "pair")) {
    startPairing(now);
  } else if (!strcmp(line, "forget")) {
    forgetPairing();
    Serial.println("# forgot the master");
    startPairing(now);
  } else if (!strcmp(line, "sleep")) {
    goToSleep("asked over USB");
  } else if (*line) {
    Serial.println("# commands: info, big_leds N, pair, forget, sleep");
  }
}

void readSerial(uint32_t now) {
  static char line[40];
  static uint8_t len = 0;
  while (Serial.available()) {
    const char c = Serial.read();
    if (c == '\n' || c == '\r') {
      line[len] = '\0';
      serialCommand(line, now);
      len = 0;
    } else if (len < sizeof line - 1) {
      line[len++] = c;
    }
  }
}

// ---------------------------------------------------------------- main

void setup() {
  woke = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_GPIO;
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial.setTxTimeoutMs(0);  // never wait for a USB host that isn't there
#endif

  pinMode(PIN_BIG, INPUT);  // external pull-up
  for (uint8_t p : PIN_SMALL) pinMode(p, INPUT_PULLUP);
  pinMode(PIN_LED_POWER, OUTPUT);
  digitalWrite(PIN_LED_POWER, HIGH);
  ledcAttach(PIN_MOTOR, 20000, 8);
  ledcWrite(PIN_MOTOR, 0);
  analogSetPinAttenuation(PIN_BATTERY, ADC_11db);

  loadSettings();
  strip.updateType(NEO_GRB + NEO_KHZ800);
  strip.updateLength(bigLeds + SMALL_BUTTONS);
  strip.setPin(PIN_LEDS);
  strip.begin();

  const uint32_t now = millis();
  buttons.begin(readButtons(), now);  // the wake-up press isn't sent
  readBattery(now);
  rainbow();

  rxQueue = xQueueCreate(16, sizeof(RxPacket));
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  esp_wifi_set_ps(WIFI_PS_NONE);
  if (esp_now_init() != ESP_OK) {
    Serial.println("# esp_now_init failed");
    delay(1000);
    ESP.restart();
  }
  esp_now_register_recv_cb(onReceive);
  esp_now_register_send_cb(onSent);

  printInfo();
  lastActivity = millis();
  if (paired) {
    addPeer(masterMac);
    setChannel(channel);
    startSearching(millis());
  } else {
    startPairing(millis());
  }
}

void loop() {
  const uint32_t now = millis();
  pollButtons(now);

  RxPacket p;
  while (xQueueReceive(rxQueue, &p, 0) == pdTRUE) handlePacket(p, now);

  switch (mode) {
    case Mode::Pairing: runPairing(now); break;
    case Mode::Searching: runSearching(now); break;
    case Mode::Connected: runConnected(now); break;
  }
  pumpOutbox(now);
  runMotor(now);
  readBattery(now);
  readSerial(now);

  if (mode == Mode::Connected && now - lastActivity >= IDLE_SLEEP_MS) goToSleep("15 min idle");
  if (now - lastFrame >= FRAME_MS) {
    lastFrame = now;
    render(now);
    show();
  }
  vTaskDelay(1);  // ~1 kHz, and the idle task gets to run
}
