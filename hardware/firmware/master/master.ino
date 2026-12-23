// Daero's Quiz — USB master firmware (ESP32 DevKit).
// Spec: hardware/CONTROLLERS.md §4–§7. Board: "ESP32 Dev Module", or an ESP32-C3
// ("ESP32C3 Dev Module", "USB CDC On Boot: Enabled"). Needs the
// DQRadio library (../common); see ../README.md.
//
// Radio callbacks only push events into a queue; the loop turns them into
// serial lines right away (presses jump the queue), parses the laptop's
// commands and keeps the seats' state.

#include <Preferences.h>
#include <WiFi.h>
#include <dq_radio.h>
#include <esp_now.h>
#include <esp_wifi.h>

#include "commands.h"

using namespace dq;

constexpr uint16_t FW_VERSION = 110;  // 1.1.0
constexpr uint8_t SERIAL_VERSION = 1;

#if CONFIG_IDF_TARGET_ESP32C3  // a C3 SuperMini as the receiver: its blue LED lights on LOW
constexpr uint8_t PIN_STATUS_LED = 8;
constexpr uint8_t PIN_BOOT = 9;
constexpr bool LED_ON = LOW;
#else
constexpr uint8_t PIN_STATUS_LED = 2;
constexpr uint8_t PIN_BOOT = 0;
constexpr bool LED_ON = HIGH;
#endif

constexpr uint32_t SEAT_OFF_MS = 6000;
constexpr uint32_t SEAT_REPORT_MS = 10000;
constexpr uint32_t APP_GONE_MS = 15000;
constexpr uint32_t PAIR_WINDOW_MS = 30000;
constexpr uint8_t LIGHTS_TRIES = 3;  // re-sends after a failed send

// ---------------------------------------------------------------- seats

struct Seat {
  bool paired = false;
  uint8_t mac[6] = {};
  bool online = false;
  uint32_t lastSeen = 0;
  uint32_t lastReport = 0;
  int8_t rssi = 0;
  uint16_t battMv = 0;
  uint16_t fw = 0;
  bool haveSeq = false;
  uint16_t lastSeq = 0;
  /** The latest lights, merged (`keep` folded in): what the seat should show. */
  Group shown[GROUPS];
  bool appLights = false;  // `shown` came from the app (not the idle look)
  uint8_t lightsRetries = 0;
  // Types of the packets in the air to this seat, oldest first (send callbacks come in order).
  uint8_t inFlight[8];
  uint8_t flightHead = 0, flightCount = 0;
};

Seat seats[MAX_SEATS];
Preferences prefs;
uint8_t channel = 1;
uint8_t myMac[6];
uint16_t txSeq = 0;

bool appConnected = false;
uint32_t lastLineAt = 0;

uint8_t pairingSeat = 0;  // 0 = no window open
uint32_t pairingSince = 0;

uint32_t trafficAt = 0;
bool debugLatency = false;  // `# latency on` from the laptop: time from radio to serial (§8)

// The controller paired last: its PAIR_REQs get the ACK again for a while, in case it was lost.
uint8_t justPaired[6];
uint32_t justPairedAt = 0;
bool haveJustPaired = false;
constexpr uint32_t REACK_MS = 5000;

// ---------------------------------------------------------------- radio events

enum class Ev : uint8_t { Packet, Sent };

struct Event {
  Ev kind;
  uint8_t mac[6];
  int8_t rssi;
  bool ok;
  uint32_t at;  // micros(), for the latency debug line
  uint8_t len;
  uint8_t data[MAX_PACKET];
};
QueueHandle_t events;

bool isPress(const uint8_t* data, int len) {
  const uint8_t t = packetType(data, len);
  return t == T_PRESS || t == T_RELEASE;
}

void onReceive(const esp_now_recv_info_t* info, const uint8_t* data, int len) {
  if (len <= 0 || len > MAX_PACKET) return;
  Event e;
  e.kind = Ev::Packet;
  memcpy(e.mac, info->src_addr, 6);
  e.rssi = info->rx_ctrl ? info->rx_ctrl->rssi : 0;
  e.at = micros();
  e.len = (uint8_t)len;
  memcpy(e.data, data, len);
  // Presses jump ahead of everything else.
  if (isPress(data, len)) xQueueSendToFront(events, &e, 0);
  else xQueueSend(events, &e, 0);
}

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 5, 0)
void onSent(const wifi_tx_info_t* info, esp_now_send_status_t status) {
  const uint8_t* mac = info->des_addr;
#else
void onSent(const uint8_t* mac, esp_now_send_status_t status) {
#endif
  Event e;
  e.kind = Ev::Sent;
  memcpy(e.mac, mac, 6);
  e.ok = status == ESP_NOW_SEND_SUCCESS;
  e.len = 0;
  xQueueSend(events, &e, 0);
}

int seatOf(const uint8_t* mac) {
  for (int i = 0; i < MAX_SEATS; i++)
    if (seats[i].paired && !memcmp(seats[i].mac, mac, 6)) return i + 1;
  return 0;
}

// ---------------------------------------------------------------- radio out

void addPeer(const uint8_t* mac) {
  if (esp_now_is_peer_exist(mac)) return;
  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, mac, 6);
  peer.channel = 0;
  peer.ifidx = WIFI_IF_STA;
  peer.encrypt = false;
  esp_now_add_peer(&peer);
}

/** Sends a packet and notes its type, so the send callback (which only gives the MAC) can be matched to it. */
bool sendRaw(const uint8_t* mac, const void* data, uint8_t len) {
  if (esp_now_send(mac, (const uint8_t*)data, len) != ESP_OK) return false;
  trafficAt = millis();
  const int n = seatOf(mac);
  if (!n) return true;
  Seat& s = seats[n - 1];
  if (s.flightCount == sizeof s.inFlight) {  // a lost callback: forget the oldest
    s.flightHead = (s.flightHead + 1) % sizeof s.inFlight;
    s.flightCount--;
  }
  s.inFlight[(s.flightHead + s.flightCount++) % sizeof s.inFlight] = reinterpret_cast<const Header*>(data)->type;
  return true;
}

bool sendTo(int n, const void* data, uint8_t len) { return sendRaw(seats[n - 1].mac, data, len); }

void sendWelcome(const uint8_t* mac, uint8_t type, int n) {
  Welcome w;
  header(w.h, type, ++txSeq);
  w.seat = n;
  memcpy(w.rgb, SEAT_RGB[n - 1], 3);
  w.channel = channel;
  sendRaw(mac, &w, sizeof w);
}

/** Sends a seat its whole current look (never `keep`: a re-send is then harmless). A fresh seq each time. */
void sendLights(int n) {
  Lights l;
  header(l.h, T_LIGHTS, ++txSeq);
  memcpy(l.group, seats[n - 1].shown, sizeof l.group);
  sendTo(n, &l, sizeof l);
}

void lightsFor(int n, const Group* cmd, bool fromApp) {
  Seat& s = seats[n - 1];
  mergeLights(s.shown, cmd);
  s.appLights = fromApp;
  s.lightsRetries = LIGHTS_TRIES;
  if (s.online) sendLights(n);
}

void buzz(int n, uint16_t ms) {
  Buzz b;
  header(b.h, T_BUZZ, ++txSeq);
  b.ms = ms;
  sendTo(n, &b, sizeof b);
}

void sleepSeat(int n) {
  Header h;
  header(h, T_SLEEP, ++txSeq);
  sendTo(n, &h, sizeof h);
}

// ---------------------------------------------------------------- settings

void seatKey(int n, char* key) { snprintf(key, 8, "seat%d", n); }

void loadSettings() {
  prefs.begin("dqm", true);
  channel = prefs.getUChar("channel", 1);
  if (channel < 1 || channel > 13) channel = 1;
  for (int n = 1; n <= MAX_SEATS; n++) {
    char key[8];
    seatKey(n, key);
    Seat& s = seats[n - 1];
    s.paired = prefs.getBytes(key, s.mac, 6) == 6;
    idleLights(n, s.shown);
  }
  prefs.end();
}

void saveSeat(int n) {
  char key[8];
  seatKey(n, key);
  prefs.begin("dqm", false);
  if (seats[n - 1].paired) prefs.putBytes(key, seats[n - 1].mac, 6);
  else prefs.remove(key);
  prefs.end();
}

// ---------------------------------------------------------------- serial out

const char BUTTON_NAMES[] = {'B', '1', '2', '3', '4'};

void printHello() {
  char mac[18];
  macString(myMac, mac);
  Serial.printf("HELLO DQM %u %u %u %s\n", SERIAL_VERSION, FW_VERSION, channel, mac);
}

void printSeat(int n) {
  const Seat& s = seats[n - 1];
  if (!s.paired) Serial.printf("SEAT %d EMPTY\n", n);
  else if (s.online) Serial.printf("SEAT %d ON %u %u %d\n", n, s.battMv, s.fw, s.rssi);
  else Serial.printf("SEAT %d OFF\n", n);
}

// ---------------------------------------------------------------- pairing

void openPairing(int n, uint32_t now) {
  pairingSeat = n;
  pairingSince = now;
  Serial.printf("PAIRING %d\n", n);
}

/** A PAIR_REQ: the first one heard in a window gets the seat. */
void handlePairRequest(const uint8_t* mac, uint32_t now) {
  const int had = seatOf(mac);
  if (!pairingSeat) {
    // The one just paired is still asking: its PAIR_ACK was lost.
    if (had && haveJustPaired && !memcmp(mac, justPaired, 6) && now - justPairedAt < REACK_MS)
      sendWelcome(mac, T_PAIR_ACK, had);
    return;
  }
  const int n = pairingSeat;
  pairingSeat = 0;
  Seat& s = seats[n - 1];
  if (had && had != n) {  // it moves
    seats[had - 1] = Seat();
    idleLights(had, seats[had - 1].shown);
    saveSeat(had);
    printSeat(had);
  }
  if (s.paired && memcmp(s.mac, mac, 6)) esp_now_del_peer(s.mac);
  s = Seat();
  s.paired = true;
  memcpy(s.mac, mac, 6);
  idleLights(n, s.shown);
  saveSeat(n);
  addPeer(mac);
  sendWelcome(mac, T_PAIR_ACK, n);
  char m[18];
  macString(mac, m);
  Serial.printf("PAIRED %d %s\n", n, m);
  memcpy(justPaired, mac, 6);
  justPairedAt = now;
  haveJustPaired = true;
}

// ---------------------------------------------------------------- radio in

void handlePacket(const Event& e, uint32_t now) {
  const uint8_t type = packetType(e.data, e.len);
  if (!type) return;
  trafficAt = now;
  if (type == T_PAIR_REQ) return handlePairRequest(e.mac, now);

  const int n = seatOf(e.mac);
  if (!n) return;  // only paired controllers count
  Seat& s = seats[n - 1];
  const uint16_t seq = seqOf(e.data);

  if (type == T_HELLO) {
    // Always taken, and it restarts the seq count: the controller may have rebooted.
    const Hello& h = *reinterpret_cast<const Hello*>(e.data);
    s.haveSeq = true;
    s.lastSeq = seq;
    s.battMv = h.battMv;
    s.fw = h.fw;
    if (debugLatency) {  // what it holds down, to check its wiring: big, 1, 2, 3, 4
      Serial.printf("# held %d ", n);
      for (int b = 0; b < GROUPS; b++) Serial.print(h.held & (1 << b) ? BUTTON_NAMES[b] : '-');
      Serial.println();
    }
    sendWelcome(e.mac, T_WELCOME, n);
    // It shows its own idle look until told otherwise: send what it should show.
    if ((h.flags & F_FRESH) && s.online && s.appLights) {
      s.lightsRetries = LIGHTS_TRIES;
      sendLights(n);
    }
  } else if (type == T_PRESS || type == T_RELEASE) {
    if (s.haveSeq && !seqNewer(seq, s.lastSeq)) return;  // a retry we already have
    s.haveSeq = true;
    s.lastSeq = seq;
  } else {
    return;
  }

  s.lastSeen = now;
  s.rssi = e.rssi;
  if (!s.online) {
    s.online = true;
    s.lastReport = now;
    printSeat(n);
    if (s.appLights) {
      s.lightsRetries = LIGHTS_TRIES;
      sendLights(n);
    }
  }
  if (type == T_PRESS || type == T_RELEASE) {
    const Button& b = *reinterpret_cast<const Button*>(e.data);
    if (b.button >= GROUPS) return;
    Serial.printf("%c %d %c\n", type == T_PRESS ? 'P' : 'R', n, BUTTON_NAMES[b.button]);
    if (debugLatency) Serial.printf("# latency %lu us\n", (unsigned long)(micros() - e.at));
  }
}

void handleSent(const Event& e) {
  const int n = seatOf(e.mac);
  if (!n) return;
  Seat& s = seats[n - 1];
  if (!s.flightCount) return;
  const uint8_t type = s.inFlight[s.flightHead];
  s.flightHead = (s.flightHead + 1) % sizeof s.inFlight;
  s.flightCount--;
  if (type != T_LIGHTS) return;
  if (e.ok) {
    s.lightsRetries = 0;
  } else if (s.lightsRetries && s.online) {
    s.lightsRetries--;
    sendLights(n);
  }
}

// ---------------------------------------------------------------- commands

const char* forSeats(const Command& c, void (*each)(int n, const Command& c), bool onlineOnly) {
  if (c.target) {
    const Seat& s = seats[c.target - 1];
    if (!s.paired) return "empty_seat";
    if (onlineOnly && !s.online) return "offline";
    each(c.target, c);
    return nullptr;
  }
  for (int n = 1; n <= MAX_SEATS; n++)
    if (seats[n - 1].paired && (!onlineOnly || seats[n - 1].online)) each(n, c);
  return nullptr;
}

void runCommand(const Command& c, uint32_t now) {
  const char* err = nullptr;
  switch (c.kind) {
    case Cmd::None: return;
    case Cmd::Bad: err = c.error; break;
    case Cmd::Hello: printHello(); return;
    case Cmd::Seats:
      for (int n = 1; n <= MAX_SEATS; n++) printSeat(n);
      Serial.println("END");
      return;
    case Cmd::Lights:
      // Offline seats keep it too: they get it when they're back.
      err = forSeats(c, [](int n, const Command& c) { lightsFor(n, c.group, true); }, false);
      break;
    case Cmd::Vibrate:
      err = forSeats(c, [](int n, const Command& c) { buzz(n, c.ms); }, true);
      break;
    case Cmd::Sleep:
      err = forSeats(c, [](int n, const Command&) { sleepSeat(n); }, true);
      break;
    case Cmd::Pair:
      openPairing(c.target, now);
      break;
    case Cmd::Unpair: {
      Seat& s = seats[c.target - 1];
      if (!s.paired) {
        err = "empty_seat";
        break;
      }
      if (s.online) sleepSeat(c.target);  // it can't reach us any more anyway
      esp_now_del_peer(s.mac);
      s = Seat();
      idleLights(c.target, s.shown);
      saveSeat(c.target);
      if (pairingSeat == c.target) pairingSeat = 0;
      break;
    }
    case Cmd::Chan:
      channel = c.channel;
      prefs.begin("dqm", false);
      prefs.putUChar("channel", channel);
      prefs.end();
      esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);
      // The controllers lose us for 5 s, then find this channel by scanning.
      break;
  }
  if (err) Serial.printf("ERR %s\n", err);
  else Serial.printf("OK %s\n", c.name);
  if (c.kind == Cmd::Unpair && !err) printSeat(c.target);
}

void readSerial(uint32_t now) {
  static char line[MAX_LINE + 2];
  static int len = 0;
  static bool tooLong = false;
  while (Serial.available()) {
    const char ch = Serial.read();
    if (ch != '\n') {
      if (len < MAX_LINE + 1) line[len++] = ch;
      else tooLong = true;
      continue;
    }
    if (len && line[len - 1] == '\r') len--;
    line[len] = '\0';
    const bool skip = len == 0 || line[0] == '#';
    len = 0;
    // Any line is the app's keep-alive.
    lastLineAt = now;
    if (!appConnected) {
      appConnected = true;
      Serial.println("# app connected");
    }
    if (tooLong) {
      tooLong = false;
      Serial.println("ERR bad_command");
      continue;
    }
    if (!strcmp(line, "# latency on") || !strcmp(line, "# latency off")) {
      debugLatency = line[11] == 'n';
      continue;
    }
    if (skip) continue;
    runCommand(parseCommand(line), now);
  }
}

// ---------------------------------------------------------------- housekeeping

void checkSeats(uint32_t now) {
  for (int n = 1; n <= MAX_SEATS; n++) {
    Seat& s = seats[n - 1];
    if (!s.online) continue;
    if (now - s.lastSeen >= SEAT_OFF_MS) {
      s.online = false;
      s.flightCount = 0;
      printSeat(n);
    } else if (now - s.lastReport >= SEAT_REPORT_MS) {
      s.lastReport = now;
      printSeat(n);
    }
  }
}

/** The browser tab went away: nobody should be left with a stale "answer now" light. */
void checkApp(uint32_t now) {
  if (!appConnected || now - lastLineAt < APP_GONE_MS) return;
  appConnected = false;
  Serial.println("# app gone: idle lights");
  for (int n = 1; n <= MAX_SEATS; n++) {
    if (!seats[n - 1].paired) continue;
    Group idle[GROUPS];
    idleLights(n, idle);
    lightsFor(n, idle, false);  // the same as the controller's own idle look
  }
}

void checkPairing(uint32_t now) {
  if (pairingSeat && now - pairingSince >= PAIR_WINDOW_MS) {
    pairingSeat = 0;
    Serial.println("PAIRING OFF");
  }
}

/** BOOT button: a short press pairs the next empty seat. */
void checkBootButton(uint32_t now) {
  static bool down = false;
  static uint32_t downAt = 0;
  const bool pressed = digitalRead(PIN_BOOT) == LOW;
  if (pressed && !down) {
    down = true;
    downAt = now;
  } else if (!pressed && down) {
    down = false;
    const uint32_t held = now - downAt;
    if (held < 30 || held > 1500) return;  // a bounce, or not a short press
    for (int n = 1; n <= MAX_SEATS; n++) {
      if (!seats[n - 1].paired) return openPairing(n, now);
    }
    Serial.println("# no empty seat: unpair one first");
  }
}

void statusLed(uint32_t now) {
  bool on;
  if (pairingSeat) on = (now / 100) % 2;          // fast blink: pairing
  else if (appConnected) on = true;               // solid: app connected
  else on = (now / 1000) % 2;                     // slow blink: no app
  if (now - trafficAt < 30) on = !on;             // flicker: traffic
  digitalWrite(PIN_STATUS_LED, on ? LED_ON : !LED_ON);
}

// ---------------------------------------------------------------- main

void setup() {
#if CONFIG_IDF_TARGET_ESP32C3
  Serial.setTxBufferSize(1024);  // the C3's own USB: room for a burst, and no long
  Serial.setTxTimeoutMs(20);     // wait when nobody reads it
#endif
  Serial.begin(115200);
  pinMode(PIN_STATUS_LED, OUTPUT);
  pinMode(PIN_BOOT, INPUT_PULLUP);

  loadSettings();
  events = xQueueCreate(64, sizeof(Event));
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
#if CONFIG_IDF_TARGET_ESP32C3
  WiFi.setTxPower(WIFI_POWER_8_5dBm);  // the SuperMini's aerial (§3.1)
#endif
  esp_wifi_set_ps(WIFI_PS_NONE);
  esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);
  esp_wifi_get_mac(WIFI_IF_STA, myMac);
  if (esp_now_init() != ESP_OK) {
    Serial.println("# esp_now_init failed");
    delay(1000);
    ESP.restart();
  }
  esp_now_register_recv_cb(onReceive);
  esp_now_register_send_cb(onSent);
  for (int n = 1; n <= MAX_SEATS; n++)
    if (seats[n - 1].paired) addPeer(seats[n - 1].mac);

  printHello();
}

void loop() {
  const uint32_t now = millis();
  Event e;
  while (xQueueReceive(events, &e, 0) == pdTRUE) {
    if (e.kind == Ev::Packet) handlePacket(e, now);
    else handleSent(e);
  }
  readSerial(now);
  checkSeats(now);
  checkApp(now);
  checkPairing(now);
  checkBootButton(now);
  statusLed(now);
  vTaskDelay(1);
}
