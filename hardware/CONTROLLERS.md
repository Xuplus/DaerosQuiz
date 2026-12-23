# Daero's Quiz — physical controllers (spec v1)

Up to **6 wireless controllers** (one big button + four small buttons each)
talk by radio to one **master** plugged into the laptop by USB. The laptop runs
the normal **presenter page** in Chrome or Edge on the TV. That page reads the
master through **Web Serial** and plays each controller as a seat in a normal
online game ("option A"). Scoring, timing and reports stay on the server, and
phone players can join the same game.

```
 controller ×6 (ESP32-C3 mini, 3 AAs)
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
| Feedback | one status LED, of one colour (the web app decides how it blinks during a game) |
| Range | ≥ 10 m indoors, through people |
| Battery | 3 AAs, ≥ 10 h of play |
| Robustness | power-cycling any part (controller, master, browser tab) recovers on its own within 5 s with no re-pairing |
| No Wi-Fi network needed | the radio link is ESP-NOW, point to point; the laptop's internet is independent |

---

## 2. Controller hardware

### 2.1 Bill of materials (per controller)

The parts to buy, the wiring and how to build it, with pictures:
[`enclosure/README.md`](./enclosure/README.md).

| Ref | Part | Notes |
|---|---|---|
| U1 | **ESP32-C3 SuperMini** | any board exposing GPIO 0–7, 10, 20 works electrically; the case fits this one |
| SW1–SW5 | **6×6×5 mm tactile switches**, 4 pins | under 3D-printed buttons: one big, four small marked **▲ ◆ ● ■** |
| LED | **5 mm LED**, any colour | the status light |
| BAT | **3 × AA**, alkaline or rechargeable, in an open holder | 4.5 V (3.6 V rechargeable) |
| SW6 | KCD11 mini rocker switch | the power switch |
| D1 | **1N5817** Schottky diode | stops USB 5 V reaching the batteries when the C3 board is plugged in to flash |
| R3 | 220 Ω | LED (anything from 100 to 330 Ω works) |

### 2.2 Pin assignment (ESP32-C3)

| GPIO | Use | Why this pin |
|---|---|---|
| **1** | Big button (to GND, internal pull-up, which stays on in deep sleep) | GPIO 0–5 are the only ones that can **wake the C3 from deep sleep** |
| **3** | Button 1 — ▲ (to GND, internal pull-up) | |
| **4** | Button 2 — ◆ | |
| **5** | Button 3 — ● | |
| **6** | Button 4 — ■ | |
| 0 | not connected. Battery voltage, if you add the optional divider (§2.3) | ADC1 works while the radio is on (ADC2 doesn't) |
| **10** | Status LED (via R3) | PWM |
| 2, 8, 9 | **don't use** | strapping pins (boot mode). On the SuperMini, GPIO 8 is the blue on-board LED and GPIO 9 is the BOOT button |
| 7, 20, 21 | spare | |
| 18, 19 | USB D−/D+ | |

> Check your exact board's pinout before wiring.

### 2.3 Power

```
 3 × AA + ──► SW6 (power switch) ──► VBAT_SW
 3 × AA − ─────────────────────────► GND

 VBAT_SW ──►|── D1 (1N5817) ──► C3 board "5V" pin      (its regulator makes 3.3 V)
```

- **Down to 3.3 V:** D1 drops ~0.3 V and the regulator a little more, so at 3.3 V
  (1.1 V per AA) the chip is at about its 3 V minimum. The firmware warns below
  3.5 V and switches off below 3.3 V (§3.4, §3.5).
- **Why D1 matters:** without it, plugging USB into the C3 board while the
  switch is on puts 5 V straight onto the batteries.
- **No battery reading:** to keep the build simple, nothing measures the
  batteries. There's no low-battery warning, and the controller doesn't switch
  itself off when they run out: fine for alkalines, but rechargeables should be
  switched off after playing.
- **Optional battery reading:** VBAT_SW → 220 kΩ → GPIO 0 → 220 kΩ → GND, with
  100 nF from GPIO 0 to GND, and `BATTERY_SENSE = true` in `controller.ino`.
  VBAT = 2 × `analogReadMilliVolts()`. It draws ~10 µA while the switch is on.

### 2.4 Status LED

- **Wiring:** GPIO 10 goes through R3 to the long leg. The short leg goes to GND.
- **Current:** about 2–6 mA, depending on its colour, straight from the pin. It draws nothing when
  dark, so it needs no power switch.

### 2.5 Buttons and enclosure

- **Wiring:** each switch goes between its GPIO and GND.
- **Case:** 3D-printed, 84 × 150 × 33 mm plus the buttons, with the LED in the top
  left corner and the seat number on the front: [`enclosure/`](./enclosure/README.md).

```
      ┌───────────────┐
      │ ○             │   status LED
      │   ( BIG ● )   │   big button, easy to slam
      │   ▲       ◆   │   2 × 2, the same as the answer tiles on the TV:
      │   ●       ■   │   1 ▲ top-left, 2 ◆ top-right, 3 ● bottom-left, 4 ■ bottom-right
      │      [3]      │   seat number
      └───────────────┘
```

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

1. **LED test:** lit for half a second.
2. **Radio:** `WiFi.mode(WIFI_STA)`, no connection, `WiFi.setTxPower(WIFI_POWER_8_5dBm)`
   (see the note below), `esp_wifi_set_ps(WIFI_PS_NONE)`.
3. **Stored pairing:** load `master_mac`, `channel` and `seat` from
   NVS. If there is no master yet, go to pairing mode (§5).
4. **Connect:** go to the stored channel, add the master as a peer, and send
   `HELLO` (with the "woke from sleep" flag if this start was a wake-up). Wait
   up to 60 ms for `WELCOME`, and try 3 times.
5. **Search:** if there's no answer, scan channels 1–13. On each, send `HELLO`
   and wait 60 ms. Save the channel that answers, then keep scanning every 2 s
   until one does. Meanwhile, the LED gives a short blink every
   2 s ("searching").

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

### 3.4 The status LED

- **`LIGHTS`** sets the colour and effect of 5 groups: big, 1, 2, 3, 4. The LED
  shows the **big** group, in its own colour: any colour is "lit", and black (off)
  is **dim**, so a dark LED always means off, asleep or searching. The small buttons have no lights, so the controller
  ignores the other four (the protocol keeps them: the on-screen pads use the
  same model).
  - Effects: `solid`, `blink` (250 ms on/off), `pulse` (1 s breathe), and
    `flash` (3 quick flashes, then solid).
  - "Keep" leaves a group as it is.
  - The firmware runs the effects itself at 50 fps, so the master only sends
    changes.
- **`BUZZ`** is accepted and ignored: there's no motor.
- **Firmware-owned states** override what the web app set:

| State | Look |
|---|---|
| Starting | lit (0.5 s) |
| Searching for the master | a 100 ms blink every 2 s |
| Pairing mode | fast blink (100 ms on, 100 ms off) |
| Just paired | `flash` |
| Connected, nothing set yet | solid |
| Low battery (< 3.5 V; only with the optional battery reading) | two short blinks every 30 s, with a dark gap around them |
| Going to sleep | fades out over 0.5 s |

### 3.5 Sleep

- **When:** the controller goes to deep sleep:
  - when the master sends `SLEEP`;
  - after **15 min** with no button press and no `LIGHTS` command;
  - after **2 min** without finding a master;
  - only with the optional battery reading: when the battery is below **3.3 V** (1.1 V per AA) for 10 s: after 3 slow
    flashes. Below that the chip gets less than the ~3 V it needs and would
    restart at random.
- **Plugged into a computer's USB**, it doesn't go to sleep by itself (only when
  asked) and the battery reading is ignored, so a bare board can be tested.
- **Going to sleep:**
  1. Fade the LED out.
  2. Wait until the big button is released (or it wakes straight away).
  3. Call `esp_deep_sleep_enable_gpio_wakeup(1ULL << 1, ESP_GPIO_WAKEUP_GPIO_LOW)`
     and `esp_deep_sleep_start()`.
- **Waking up:** the big button wakes it. That press is **not** sent as
  `PRESS`; it only starts the controller, whose LED lights up
  at once.

### 3.6 Stored settings (NVS, namespace `dq`)

`master_mac` (6 bytes), `channel` (u8), `seat` (u8, 1–6).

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
| `0x81` | `WELCOME` | `seat` u8, `seat_rgb` 3 × u8, `channel` u8 | the reply to `HELLO`; also proves the link is alive. The one-LED controller ignores `seat_rgb` |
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
| or an **ESP32-C3 SuperMini** | works as the receiver too: no driver needed, its blue LED (GPIO 8) is the status light and BOOT is GPIO 9. Its aerial is weaker, so check the range |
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

1. **Each controller on the bench:** the LED lights up at start-up. Every button gives a `P n b` / `R n b` pair, and holding big + 1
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
   - Close and reopen the browser tab: the LEDs go steady
     after 15 s, then come back.
6. **Sleep:** the LED is dark (the board's own power light may stay on). Big
   button → connected and lit in < 1.5 s.
7. **Battery:** from fresh AAs, a demo loop (lights changing every 2 s, a
   press every 2 s) runs ≥ 10 h. With the
   optional battery reading, the low-battery double-blink appears before it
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
- **Lights by phase** (the status LED shows the big button's): breathing when
  the big button does something, blinking on your turn (Buzz in), steady
  otherwise. After answering it flashes three times; only *that* is shown on the
  TV ("✓ answered"), never the choice.
- **At the reveal** it flashes three times too. The app sends green, yellow or red,
  but with a one-colour LED only the TV says who was right.
- **No lights on the small buttons:** a player can't see on the controller which
  ones they have ticked (multiple choice) or pressed so far (order). **Echo**
  shows its sequence only on the small buttons' lights, so it can't be
  played on these controllers yet.
- **Questions that can't be played with buttons** are flagged in the question
  registry. These are match, pin, coin catch, and choice/order questions with
  too many options. Before the game starts, the host sees the list and can
  **skip them** or cancel.
- **First build without hardware:** the first version simulates the 6 seats on
  the keyboard, so the whole flow can be built and tested before the
  controllers exist.

---

## If a controller breaks during a game

A phone can take its place: on the big screen press **📱 Use a phone** in the
controllers' strip, choose the team and scan the code. The phone shows the same five
buttons and lights; the team keeps its score. **Stop** gives the seat back to the
controller.
