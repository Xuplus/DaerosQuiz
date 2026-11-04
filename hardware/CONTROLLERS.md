# Daero's Quiz — physical controllers (spec v1)

Up to **6 wireless controllers** (one big button + four small buttons each)
talk by radio to one **master** plugged into the laptop by USB. The laptop runs
the normal **presenter page** in Chrome or Edge on the TV. That page reads the
master through **Web Serial** and plays each controller as a seat in a normal
online game ("option A"). Scoring, timing and reports stay on the server, and
phone players can join the same game.

```
 controller ×6 (ESP32-C3 mini, battery)
        │  ESP-NOW radio (2.4 GHz, no router)
        ▼
 master (ESP32 DevKit) ──USB serial──▶ laptop: Chrome, presenter page ──internet──▶ elnuevos.es/daerosquiz
                                              (Web Serial)
```

This document is the contract for three pieces that can be built in parallel:

1. **Controller:** its hardware and firmware.
2. **Master:** its hardware and firmware.
3. **Web app side:** the serial protocol (§6) is all it needs.

---

## 1. Requirements

| | |
|---|---|
| Players | up to 6 controllers per master |
| Buttons | 1 big (top) + 4 small. Small buttons 1–4 = the 4 answer tiles on screen |
| Latency | button press → line on the USB port **≤ 15 ms** typical, ≤ 40 ms worst case |
| Fairness | every seat goes through the same radio → USB → browser → server path; nothing is timestamped on the controller |
| Feedback | RGB light in every button (the web app decides colours), optional vibration |
| Range | ≥ 10 m indoors, through people |
| Battery | ≥ 6 h of play per charge, months of standby, USB-C charging |
| Robustness | power-cycling any part (controller, master, browser tab) recovers on its own within 5 s with no re-pairing |
| No Wi-Fi network needed | the radio link is ESP-NOW, point to point; the laptop's internet is independent |

---

## 2. Controller hardware

### 2.1 Bill of materials (per controller)

| Ref | Part | Notes |
|---|---|---|
| U1 | **ESP32-C3 mini board** (ESP32-C3 SuperMini, or LOLIN C3 Mini) | any board exposing GPIO 0–7, 10, 20 |
| SW1 | **Big arcade button**, 60 mm dome, **translucent white** cap, with microswitch | the LED it ships with is removed (often 12 V) |
| SW2–SW5 | **4 × 24 mm arcade buttons**, translucent white caps, with microswitch | engrave or print **▲ ◆ ● ■** on the caps (works without colour and without LEDs) |
| LED | **WS2812B** addressable RGB LEDs: 3–6 in the big button (a small ring or strip piece) + 1 per small button | 5050 or 3535 size; one chain, see §2.4 |
| BAT | **1S LiPo 1000–1500 mAh** (3.7 V), ideally with its own protection board | ~50 × 34 × 10 mm for 1000 mAh |
| CHG | **TP4056 USB-C charger module *with protection*** (the 6-pad one: B+ B− OUT+ OUT−, has DW01 + 8205A) | its red/blue LEDs show charging; put a light pipe or a hole in the case |
| SW6 | Slide switch, SPDT, ≥ 500 mA | the power switch |
| D1 | **SS14** (or 1N5817) Schottky diode | stops USB 5 V back-feeding the battery when the C3 board is plugged in to flash |
| Q1 | **AO3401** P-MOSFET (SOT-23) | switches LED power (WS2812s draw ~1 mA each even when dark) |
| Q2, Q3 | **AO3400** or 2N7002 N-MOSFET (SOT-23) | Q2 drives Q1's gate, Q3 drives the motor |
| M1 | *(optional)* 10 mm coin vibration motor, 3 V, ≤ 80 mA | |
| D2 | *(optional)* 1N4148 | flyback diode across the motor |
| R1, R2 | 220 kΩ | battery voltage divider |
| R3, R5, R7 | 100 kΩ | gate pull-up/pull-downs |
| R4, R6 | 220 Ω | gate series resistors |
| R8 | 330 Ω | LED data series resistor, close to the first LED |
| R9 | 10 kΩ | external pull-up on the big button (it's the wake-up pin) |
| C1 | 100 nF | on the ADC pin |
| C2 | 220–470 µF, 6.3 V electrolytic | across LED power, close to the first LED |
| C3 | 100 nF ceramic per LED (if your LEDs/ring don't have them) | |
| — | Enclosure (3D-printed), screws, JST-PH 2-pin for the battery, wire | |

The rough cost is €15–20 per controller (the big button and the battery are
most of it).

### 2.2 Pin assignment (ESP32-C3)

| GPIO | Use | Why this pin |
|---|---|---|
| **1** | Big button (to GND, external 10 kΩ pull-up R9) | GPIO 0–5 are the only ones that can **wake the C3 from deep sleep** |
| **3** | Button 1 — ▲ (to GND, internal pull-up) | |
| **4** | Button 2 — ◆ | |
| **5** | Button 3 — ● | |
| **6** | Button 4 — ■ | |
| **0** | Battery voltage (ADC1_CH0, via divider R1/R2) | ADC1 works while the radio is on (ADC2 doesn't) |
| **10** | WS2812 data (via R8) | RMT output |
| **7** | Vibration motor (gate of Q3, via R6) | |
| **20** | LED power enable (gate of Q2, via R4) | free on these boards: the C3's USB serial is native, so UART0 isn't needed |
| 2, 8, 9 | **don't use** | strapping pins (boot mode). On the SuperMini, GPIO 8 is the blue on-board LED and GPIO 9 is the BOOT button |
| 21 | spare | |
| 18, 19 | USB D−/D+ | |

> Check your exact board's pinout before wiring. Some C3 mini boards have an
> on-board RGB LED on GPIO 7 or 8. If yours uses GPIO 7, swap the motor to
> GPIO 21.

### 2.3 Power

```
 LiPo ──► TP4056(+protection) B+/B−
                OUT+ ──► SW6 (power switch) ──► VBAT_SW
                OUT− ───────────────────────────► GND

 VBAT_SW ──►|── D1 (SS14) ──► C3 board "5V" pin      (its LDO makes 3.3 V)
 VBAT_SW ──► Q1 (P-FET) ──► VLED  (LEDs' VDD, + C2)
 VBAT_SW ──► M1 (+) ; M1 (−) ──► Q3 drain ; Q3 source ──► GND ; D2 across M1
 VBAT_SW ──► R1 220k ──┬── R2 220k ── GND
                       └── GPIO0 (+ C1 100 nF to GND)
```

- **Battery into the 5 V pin through D1:** the board's 3.3 V regulator works
  from ~3.4 V in. D1 drops ~0.3 V, so the controller runs until the battery
  is at ~3.6 V. That's most of a LiPo's capacity.
- **Why D1 matters:** without it, plugging USB into the C3 board while the
  switch is on puts 5 V straight onto the LiPo. With D1 it's safe to flash the
  firmware with the switch on or off.
- **Charging:** use the TP4056's USB-C port. It's best to charge with the
  switch off, so the charger sees only the battery and ends the charge
  cleanly.
- **Battery reading:** VBAT = 2 × the reading on GPIO 0. Use
  `analogReadMilliVolts()`, which is calibrated. The divider draws ~10 µA,
  and only while the switch is on.

### 2.4 LEDs

- **One chain** on GPIO 10: first the big button's LEDs (index 0 … BIG_LEDS−1),
  then buttons 1, 2, 3, 4, one LED each. `BIG_LEDS` is a firmware constant
  (3–6).
- **Power:** WS2812Bs run from VLED = the battery voltage (3.6–4.2 V). 3.3 V
  data works with them in practice at these voltages. If the first LED
  flickers, add a 74AHCT1G125 buffer, or power just the first LED through a
  1N4148 diode so it runs a bit lower.
- **LED power switch:** Q2 + Q1, with GPIO 20 high = LEDs powered.
  - Q1's gate is pulled up to VBAT_SW by R3, so the LEDs are off by default.
  - Q2's gate has R5 to GND, so they stay off while the C3 boots or sleeps.
  - Before switching LED power off, the firmware drives the data pin low.
    Otherwise the chain can be half-powered through the data pin.
- **Brightness cap:** the firmware limits total brightness to ~200 mA, about
  25 % of full white on 10 LEDs. That's still bright inside a translucent
  cap.

### 2.5 Buttons

- **Wiring:** each microswitch is wired normally-open, with COM to GND and NO
  to the GPIO.
- **Mounting:** 24 mm buttons need a 24 mm hole in a 2–4 mm panel. For the
  60 mm dome, follow its datasheet. Big domes have a threaded body and need
  ~40 mm of depth for the switch.

### 2.6 Layout and enclosure

```
      ┌───────────────┐
      │   ( BIG ● )   │   big 60 mm dome on top, easy to slam
      │               │
      │   ▲       ◆   │   2 × 2, the same as the answer tiles on the TV:
      │   ●       ■   │   1 ▲ top-left, 2 ◆ top-right, 3 ● bottom-left, 4 ■ bottom-right
      │      [3]      │   seat number + a coloured sticker
      └───────────────┘
```

- **Shape:** handheld, about 80 × 170 × 50 mm, or a tabletop puck with the same
  layout. Inside go the battery, the charger and the C3 board, with the board's
  **antenna end at the top, away from the battery and any metal**.
- **Openings:** the TP4056's USB-C port goes through the case, next to the
  power switch and a small window for the charge LEDs. The C3 board's own USB
  port is reached by opening the case; it's only needed for reflashing.
- **Seat number:** label each case with its seat number (1–6) to match the
  pairing (§5).

### 2.7 Power budget

| State | Current (approx.) |
|---|---|
| Playing (radio always listening + LEDs at the brightness cap) | 100–150 mA → ~7–10 h on 1000 mAh |
| Deep sleep (switch on) | < 0.1 mA (C3 ~5 µA, regulator, divider, charger protection) → months |
| Switch off | 0 (the charger's protection still draws a few µA from the cell) |

---

## 3. Controller firmware

- **Toolchain:** Arduino-ESP32 core **3.x** (ESP-IDF 5), with PlatformIO or the
  Arduino IDE.
  - Board: "ESP32C3 Dev Module", with "USB CDC On Boot: Enabled".
  - Libraries: Adafruit NeoPixel (or FastLED) and Preferences (NVS).
  - Note that core 3.x changed the ESP-NOW receive callback to
    `(const esp_now_recv_info_t*, const uint8_t*, int)`.
- **Source:** `hardware/firmware/controller/`. The packet definitions shared
  with the master are in `hardware/firmware/common/dq_radio.h`. How to build,
  flash and debug both firmwares: [`firmware/README.md`](./firmware/README.md).

### 3.1 Start-up

1. **LEDs on:** set GPIO 20 high, then do a 0.4 s rainbow sweep over every LED
   (a self-test: a dead LED is obvious).
2. **Radio:** `WiFi.mode(WIFI_STA)`, no connection, `WiFi.setTxPower(WIFI_POWER_8_5dBm)`
   (see the note below), `esp_wifi_set_ps(WIFI_PS_NONE)`.
3. **Stored pairing:** load `master_mac`, `channel`, `seat` and `seat_rgb` from
   NVS. If there is no master yet, go to pairing mode (§5).
4. **Connect:** go to the stored channel, add the master as a peer, and send
   `HELLO` (with the "woke from sleep" flag if this start was a wake-up). Wait
   up to 60 ms for `WELCOME`, and try 3 times.
5. **Search:** if there's no answer, scan channels 1–13. On each, send `HELLO`
   and wait 60 ms. Save the channel that answers, then keep scanning every 2 s
   until one does. Meanwhile, the big button shows a slow white pulse
   ("searching").

> **C3 SuperMini radio quirk:** many SuperMini batches have a poorly matched
> antenna, and they become *more* reliable at **8.5 dBm** than at full power.
> Keep 8.5 dBm unless range tests (§8) say otherwise.

### 3.2 Buttons

- **Sampling:** poll the five pins every 1 ms, from a hardware timer or a
  high-priority task. Interrupts are fine too.
- **Eager debounce:** report the **first** press edge immediately, then ignore
  that button for 40 ms. A release counts after 20 ms of stable high. This
  keeps the latency at the switch's own speed.
- **Reporting:** each press sends `PRESS` and each release sends `RELEASE`.
  Both carry the button (0 = big, 1–4) and the mask of buttons held at the
  time.
- **Retries:** ESP-NOW unicast retries at the radio level. If the send callback
  still reports failure, resend **the same packet (same `seq`)** up to 5 times
  within 100 ms. The master drops duplicates.
- **Sending on:** presses are sent even when the controller doesn't know
  whether they matter. The web app decides what a press means.

### 3.3 Staying connected

- **Heartbeat:** send `HELLO` every **2 s**. The master answers `WELCOME`.
- **Losing the master:** with no `WELCOME` for 5 s, go back to searching
  (§3.1 step 5). Commands from the web app (§4.3) are kept until then, and
  replaced by "searching" after that.
- **Only the master counts:** accept packets only from `master_mac`, with the
  right magic and version, and with a `seq` newer than the last applied (a
  16-bit wrap-around compare). Drop everything else.

### 3.4 Lights and vibration

- **`LIGHTS`** sets the colour and effect of 5 groups: big, 1, 2, 3, 4.
  - Effects: `solid`, `blink` (250 ms on/off), `pulse` (1 s breathe), and
    `flash` (3 quick flashes, then solid).
  - "Keep" leaves a group as it is.
  - The firmware runs the effects itself at 50 fps, so the master only sends
    changes.
- **`BUZZ`** runs the motor for *n* ms (≤ 1000), at about 70 % PWM so the
  motor sees ~3 V.
- **Firmware-owned states** override what the web app set:

| State | Look |
|---|---|
| Starting | rainbow sweep (0.4 s) |
| Searching for the master | big: slow white pulse; small: off |
| Pairing mode | big: fast white blink; small: off |
| Just paired | big: seat colour `flash` + 150 ms buzz |
| Connected, nothing set yet | big: seat colour at 25 %, solid; small: off |
| Low battery (< 3.65 V) | a short red double-blink of the big button every 30 s, on top of the current look |
| Going to sleep | everything fades out over 0.5 s |

### 3.5 Sleep

- **When:** the controller goes to deep sleep:
  - when the master sends `SLEEP`;
  - after **15 min** with no button press and no `LIGHTS` command;
  - after **2 min** without finding a master;
  - when the battery is below **3.45 V**: after 3 red flashes, to protect the
    cell (the protection board cuts it at ~2.5–3.0 V anyway).
- **Going to sleep:**
  1. Fade the LEDs out.
  2. Drive the data pin low, then set GPIO 20 low.
  3. Wait until the big button is released (or it wakes straight away).
  4. Call `esp_deep_sleep_enable_gpio_wakeup(1ULL << 1, ESP_GPIO_WAKEUP_GPIO_LOW)`
     and `esp_deep_sleep_start()`.
- **Waking up:** the big button wakes it. That press is **not** sent as
  `PRESS`; it only starts the controller, which shows the seat colour within
  about a second.

### 3.6 Stored settings (NVS, namespace `dq`)

`master_mac` (6 bytes), `channel` (u8), `seat` (u8, 1–6), `seat_rgb` (3 bytes),
`big_leds` (u8, default 4).

---

## 4. Radio protocol (ESP-NOW, controller ↔ master)

All packets are binary, little-endian and packed, and at most 32 bytes (ESP-NOW
allows 250).

### 4.1 Header (6 bytes, in every packet)

| Offset | Field | |
|---|---|---|
| 0 | `magic` | `0x44 0x51` ("DQ") |
| 2 | `ver` | `1` |
| 3 | `type` | see below |
| 4 | `seq` | u16; each side counts its own packets |

### 4.2 Controller → master

| Type | Name | Payload | When |
|---|---|---|---|
| `0x01` | `HELLO` | `fw` u16, `batt_mv` u16, `flags` u8 (bit 0 woke from sleep, bit 1 low battery, bit 2 pairing, bit 3 fresh: no `LIGHTS` since it connected), `held` u8. `batt_mv` is 0 when there's no reading (on USB, no battery) | at start-up, then every 2 s |
| `0x02` | `PRESS` | `button` u8 (0 big, 1–4), `held` u8 | button down |
| `0x03` | `RELEASE` | `button` u8, `held` u8 | button up |
| `0x04` | `PAIR_REQ` | `fw` u16 | broadcast to `FF:FF:FF:FF:FF:FF`, in pairing mode |

### 4.3 Master → controller

| Type | Name | Payload | |
|---|---|---|---|
| `0x81` | `WELCOME` | `seat` u8, `seat_rgb` 3 × u8, `channel` u8 | the reply to `HELLO`; also proves the link is alive |
| `0x82` | `LIGHTS` | 5 × { `r` `g` `b` u8, `effect` u8 } (big, 1, 2, 3, 4) | `effect`: 0 solid, 1 blink, 2 pulse, 3 flash, `0xFF` keep (the colour is ignored) |
| `0x83` | `BUZZ` | `ms` u16 | |
| `0x84` | `SLEEP` | — | |
| `0x85` | `PAIR_ACK` | `seat` u8, `seat_rgb` 3 × u8, `channel` u8 | unicast to the controller that asked; the controller stores the sender's MAC as `master_mac` |

- **Who listens to what:** controllers only listen to their own master's MAC.
  The master only listens to paired MACs, plus `PAIR_REQ` while a pairing
  window is open.
- **No encryption:** a neighbour with an ESP32 could fake presses. That's
  acceptable for a party game. Encrypted ESP-NOW peers (with a key exchanged
  at pairing) can be added later without changing the packets.

---

## 5. Pairing

Each controller is paired once to a **seat** (1–6). The pairing survives
reboots and battery changes.

- **On the controller:** pairing starts automatically if it has never been
  paired. To re-pair, hold **big + button 1 for 3 s**. In pairing mode it
  broadcasts `PAIR_REQ` on channels 1–13 in turn (150 ms each), for up to 60 s.
- **On the master**, a pairing window opens for 30 s either way:
  - From the web app (Controllers panel → "Pair seat 3"), which sends `PAIR 3`
    over serial (§6).
  - With no laptop: a short press of the master's **BOOT** button pairs the
    **next empty seat**.
- **When a request arrives:** the first `PAIR_REQ` heard in the window gets
  that seat.
  1. The master stores the MAC for the seat and answers `PAIR_ACK`.
  2. The controller stores the master and the seat, then flashes its seat
     colour and buzzes.
  3. If that MAC already had another seat, it moves.
  4. If the controller asks again within 5 s (its `PAIR_ACK` was lost), the
     master answers it again.
- **Default seat colours** (the master's, sent in `PAIR_ACK`/`WELCOME`; the
  web app shows the same ones on screen):
  - 1 blue `3e8ef7`, 2 orange `f76b15`, 3 purple `8e4ec6`
  - 4 cyan `12b5cb`, 5 pink `e93d82`, 6 yellow `e2a400`
  - They deliberately avoid pure red and green, which the reveal uses for
    wrong and right.

---

## 6. Serial protocol (master ↔ laptop, USB)

**115200 baud, 8N1**, ASCII lines ending in `\n` (the master accepts `\r\n`).
Fields are separated by single spaces.

- **Debug lines:** any line starting with `#` is a comment or debug output. The
  web app ignores it, so the firmware can log freely without breaking the
  protocol.
- **Start of stream:** the web app ignores everything before the first `HELLO`
  line. This skips the boot ROM's noise when the board resets on connect.

### 6.1 Master → laptop

| Line | Meaning |
|---|---|
| `HELLO DQM 1 <fw> <channel> <mac>` | at boot and in answer to `HELLO?`. `1` = the serial protocol version |
| `SEAT <n> ON <batt_mv> <fw> <rssi>` | seat *n*'s controller connected; repeated every 10 s while connected (battery and signal). `batt_mv` 0 = no reading |
| `SEAT <n> OFF` | no packet from it for 6 s |
| `SEAT <n> EMPTY` | no controller paired to this seat (only in answer to `SEATS?`) |
| `P <n> <b>` | seat *n* pressed button `b` ∈ `B 1 2 3 4` |
| `R <n> <b>` | released |
| `PAIRING <n>` / `PAIRED <n> <mac>` / `PAIRING OFF` | the pairing window opened, succeeded, or timed out |
| `OK <command>` / `ERR <code>` | the reply to every command. Codes: `bad_command`, `bad_seat`, `empty_seat`, `offline` |
| `END` | ends a multi-line reply (`SEATS?`) |

### 6.2 Laptop → master

| Line | Meaning |
|---|---|
| `HELLO?` | "who are you?" (the master answers `HELLO …`) |
| `SEATS?` | one `SEAT` line per seat 1–6, then `END`. The web app sends it every 5 s, which is also its keep-alive (§7.2) |
| `L <t> <big> <b1> <b2> <b3> <b4>` | lights. `<t>` = seat `1`–`6` or `*` (all). Each group is `-` (keep), `0` (off) or `RRGGBB` with an optional effect: `:b` blink, `:p` pulse, `:f` flash. Example: `L 3 3e8ef7:p e5484d 3e8ef7 e2a400 30a46c` |
| `V <t> <ms>` | vibrate (≤ 1000 ms) |
| `PAIR <n>` | open a 30 s pairing window for seat *n* |
| `UNPAIR <n>` | forget seat *n* |
| `SLEEP <t>` | put a controller (or `*` all) to sleep |
| `CHAN <1-13>` | change the radio channel. Saved; controllers find it again by scanning |

### 6.3 Example session

```
→ HELLO?
← HELLO DQM 1 100 1 24:6F:28:AA:BB:CC
→ SEATS?
← SEAT 1 ON 4012 100 -48
← SEAT 2 ON 3890 100 -55
← SEAT 3 OFF
← SEAT 4 EMPTY
← SEAT 5 EMPTY
← SEAT 6 EMPTY
← END
→ L * 0 e5484d 3e8ef7 0 0          (true/false question open: buttons 1 and 2 lit)
← OK L
← P 2 1                             (seat 2 picked ▲)
→ L 2 3e8ef7:f e5484d 0 0 0         (lock it in: seat colour flash, only the chosen button stays lit)
← OK L
```

---

## 7. Master

### 7.1 Hardware

| Part | Notes |
|---|---|
| **ESP32 DevKitC** (ESP32-WROOM-32, 38 or 30 pin) | a **CP2102** USB chip is the easiest: drivers come with Windows, macOS and Linux. **CH340** works too, but older Windows may need its driver. The **WROOM-32U** with an external antenna helps if range is short |
| A **good USB data cable** | charge-only cables are the #1 "it doesn't show up" cause |
| *(optional)* 1 × WS2812B status LED on **GPIO 16** (5 V pin + GND), or use the board's LED on GPIO 2 if it has one | |
| *(optional)* a small case | **not metal**. Put it in front of or on top of the TV stand, not behind the TV (its metal back blocks 2.4 GHz) |

The master's **BOOT** button (GPIO 0) doubles as the pairing button once the
firmware is running.

### 7.2 Firmware

- **Source:** `hardware/firmware/master/`, same toolchain as the controller.
  Board: "ESP32 Dev Module". `Serial` at 115200, and `CORE_DEBUG_LEVEL=0`
  (logs only as `#` lines).
- **Radio:** `WIFI_STA`, no connection, the channel from NVS (default **1**),
  `WIFI_PS_NONE`.
- **Peers:** at boot, add the 6 seat MACs from NVS as ESP-NOW peers.
- **Callbacks don't print.** The receive and send callbacks run in the Wi-Fi
  task, so they only push events into a FreeRTOS queue. The main loop turns
  them into serial lines **as soon as it gets them**. Presses jump the queue
  ahead of status lines.
- **Duplicates:** keep the last `seq` per seat and drop repeats (controller
  retries).
- **Connection state:** on every packet, update the seat's last-seen time and
  RSSI (`esp_now_recv_info_t::rx_ctrl->rssi`). Print `SEAT n ON …` when a seat
  comes back, then every 10 s. Print `SEAT n OFF` after 6 s of silence.
- **`HELLO` → `WELCOME`** right away.
- **Commands:** parse each line from the laptop, apply it, and reply
  `OK …`/`ERR …`.
  - `L`/`V`/`SLEEP` with `*` go out as one unicast per online seat (unicast
    gets radio acks; broadcast doesn't).
  - Each `LIGHTS` packet gets a new `seq`. If a send fails, retry up to 3
    times. The latest `LIGHTS` per seat is kept and re-sent when that seat
    comes back online, or when its `HELLO` says "fresh" (it restarted).
  - The master folds `-` (keep) into what it keeps per seat and always sends
    the whole look, so a re-sent `LIGHTS` changes nothing. The controller
    doesn't restart an effect that is set again unchanged (a `flash` runs
    once).
- **App keep-alive:** if no line comes from the laptop for **15 s** (the
  browser tab was closed), the master sends every seat a `LIGHTS` of "seat
  colour at 25 %", so nobody is left with a stale "answer now" light.
- **Status LED:**
  - Slow blink: no app connected.
  - Solid: app connected.
  - Fast blink: pairing window open.
  - Short flicker: traffic.
- **NVS (namespace `dqm`):** `seat1`…`seat6` (MAC or empty) and `channel`.

### 7.3 Connecting from the browser (for the web app)

- **Support:** Chrome or Edge on desktop, from an HTTPS page (the presenter
  page on elnuevos.es is HTTPS).
- **First time:** `navigator.serial.requestPort()` after a click on "Connect
  controllers". On later visits, `navigator.serial.getPorts()` gives the
  already-allowed port back without asking.
- **Opening:** `port.open({ baudRate: 115200 })`, then
  `port.setSignals({ dataTerminalReady: false, requestToSend: false })`.
  Opening the port may **reset** a DevKit through its auto-reset circuit. That's
  harmless: the app sends `HELLO?` every second until it gets `HELLO`.
- **Unplugged:** listen for `navigator.serial`'s `disconnect` event (master
  unplugged) and reconnect when the port reappears (`connect` event).
- **One tab only:** only one tab can hold the port at a time.

---

## 8. Build and acceptance tests

Run these with the master's serial monitor (Arduino IDE / `pio device monitor`)
before involving the web app.

1. **Each controller on the bench:** start-up shows the rainbow (every LED
   works). Every button gives a `P n b` / `R n b` pair, and holding big + 1
   for 3 s enters pairing.
2. **Latency:** send the master `# latency on`: it then prints a `#` line with
   the time from radio receive to the serial write after each press (should be
   < 2 ms). Then, filming at 240 fps, the time
   from the button going down to the line in the monitor on the laptop's screen
   should be ≤ 40 ms.
3. **Six at once:** all 6 controllers mashed for 60 s. Compare press counts
   (the controller counts in `#` debug output over its own USB) with the
   master's: **no press lost**, no duplicates.
4. **Range:** 10 m, people in between, the master in its final spot: no `SEAT
   OFF`, and RSSI better than −80 dBm. If it fails, try the
   other TX power settings (§3.1 note) and move the master off the back of the
   TV.
5. **Recovery:**
   - Unplug and replug the master: every controller is back within 5 s, with
     no re-pairing.
   - Switch a controller off and on: same.
   - Close and reopen the browser tab: the controllers drop to "seat colour"
     after 15 s, then come back.
6. **Sleep:** with the switch on, the current in deep sleep is < 0.2 mA. Big
   button → connected and lit in < 1.5 s.
7. **Battery:** from a full charge, a demo loop (lights changing every 2 s, a
   press every 2 s) runs ≥ 6 h. The low-battery double-blink appears before it
   shuts itself down.
8. **Safety:** with the switch on, plug USB into the C3 board and check that
   the battery's voltage doesn't rise to 5 V (D1 in place).

---

## 9. How the web app will use it (for reference)

The firmware is in `hardware/firmware/` (see its README). The software side
(phase 16) is built too: `shared/controllerSerial.ts` (this
serial protocol), `shared/controllers.ts` (lights) and `client/src/controllers/`
(Web Serial, seats, the on-screen strip). It's summarised here so the LED and
button behaviour above makes sense.

- **Seats:** in the presenter page, "🎮 Controllers" then "🔌 Connect
  controllers (USB)" connects the master (the browser asks for the port once). Each
  online seat becomes a player in the game with a seat flag, named "Blue",
  "Orange"… (the host can rename them in the lobby). "Press your big button"
  shows each one ready on screen.
- **Mapping:** button *k* = the *k*-th tile on the TV (same colour, same
  shape). Seats always use the TV's option order, not a per-player shuffle.
  - True/false and single choice: lit buttons = the options shown (≤ 4).
  - Multiple choice: small buttons toggle, big button submits.
  - Wager: buttons 1–4 = the 0 / 25 / 50 / 100 % stakes.
- **Lights by phase:** buttons light in the tile colours while a question is
  open. After answering, the chosen button stays lit and the big button
  flashes the seat colour; only *that* is shown on the TV ("✓ answered"), never
  the choice. At the reveal, the big button flashes green or red, with a buzz
  when right.
- **Questions that can't be played with buttons** are flagged in the question
  registry. These are match, pin, coin catch, and choice/order questions with
  too many options. Before the game starts, the host sees the list and can
  **skip them** or cancel.
- **First build without hardware:** the first version simulates the 6 seats on
  the keyboard, so the whole flow can be built and tested before the
  controllers exist.
