# Controller and master firmware

The firmware for the physical controllers in [`../CONTROLLERS.md`](../CONTROLLERS.md):

| Folder | What | Board |
|---|---|---|
| `controller/` | each wireless controller: buttons, status LED, sleep, pairing | ESP32-C3 (SuperMini or similar) |
| `master/` | the USB receiver: ESP-NOW ↔ the serial lines the presenter page reads | ESP32 DevKit (WROOM-32), or another ESP32-C3 |
| `common/` | `dq_radio.h`, the radio packets both sides share (an Arduino library, "DQRadio") | — |
| `test/` | native tests of the pure parts (debounce, light effects, the command parser) | your computer |

The pure logic is in plain headers (`controller/buttons.h`, `controller/effects.h`,
`master/commands.h`), so it's tested without a board. The `.ino` files only wire
it to the hardware.

## What you need

- **Arduino-ESP32 core 3.x** (tested with 3.3.10, ESP-IDF 5.5).
  Controller 1.2.0 and receiver 1.1.0 have been run on two ESP32-C3 boards:
  they start, pair and stay connected.
- The **DQRadio** library from `common/`.

## Building with arduino-cli

```bash
arduino-cli core install esp32:esp32 --additional-urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
```

Then, from this folder:

```bash
./build.sh
```

It builds both, passing `--library common` so nothing has to be copied. To flash
one, give the sketch and the port:

```bash
./build.sh controller /dev/ttyACM0
```

```bash
./build.sh master /dev/ttyUSB0
```

The board settings it uses: the controller is `esp32:esp32:esp32c3` with
**USB CDC On Boot** enabled (`CDCOnBoot=cdc`, so its debug lines come out of the
C3's own USB), the master is `esp32:esp32:esp32` ("ESP32 Dev Module").

## Building with the Arduino IDE

1. Install the "esp32" boards (Espressif, 3.x) in the Boards Manager. If they
   aren't listed, add this in Preferences → Additional boards manager URLs:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
2. Copy the `common` folder into your sketchbook's `libraries` folder, renamed
   to `DQRadio` (or make a link to it). The sketches include `<dq_radio.h>`.
3. Open `controller/controller.ino`, pick **ESP32C3 Dev Module**, set **USB CDC
   On Boot: Enabled**, and upload. For `master/master.ino`, pick **ESP32 Dev
   Module**, or the same settings as the controller if the receiver is a C3 too.

If you change `common/dq_radio.h`, copy it again (a link avoids that).

## Tests

```bash
./test/run.sh
```

It needs only `g++`.

## Trying a controller board on its own

No receiver, batteries or wiring needed, just the ESP32-C3 and a USB cable:

1. Flash `controller/` and open the serial monitor at 115200. If the upload can't
   find the board, hold **BOOT** while plugging it in.
2. Type `info` (line ending: New Line). It answers
   `# fw 120, pairing, seat 0, master -, …`.
3. Join pin **1** to **G** with a wire: it prints `# press 0 (1)`. Pins 3, 4, 5 and
   6 are buttons 1 to 4.
4. With an LED (long leg to pin **10** through 220 Ω, short leg to **G**): lit for
   half a second when it starts, then fast blinking (ready to pair).

## A controller on a breadboard

The final firmware and pins, without the case, batteries or power switch: an
ESP32-C3, five 6×6×5 mm tactile switches, an LED and a resistor.

![Where every wire goes](breadboard/wiring.png)

The same, [step by step](breadboard/steps.png). (`breadboard/draw.py` draws both and
checks them against the pins in `controller.ino`.)

| ESP32-C3 pin | To |
|---|---|
| 3, 4, 5, 6 | buttons ▲ ◆ ● ■, left legs |
| 1 | big button, left legs |
| 10 | 220 Ω resistor (100–330), then the LED's long leg |
| G | the buttons' right legs, the LED's short leg |
| 0 | G in the picture. From firmware 130 it isn't used and can stay unconnected; before that, left loose, it could look like an empty battery |

- **The switches go over the groove**, the only way their legs fit: the legs facing
  each other over it are joined inside. One that always reads as pressed is turned
  the wrong way.
- **Power:** over USB. A computer to test, a phone charger to be wireless.

## First run

1. Flash the master and open its serial monitor at 115200. It prints
   `HELLO DQM 1 100 <channel> <mac>`. Type `SEATS?` to see the seats.
2. Flash a controller. Never paired, it starts pairing on its own (a fast
   blink).
3. Open a pairing window on the master: type `PAIR 1`, or press its **BOOT**
   button (the next empty seat). The master prints `PAIRED 1 <mac>`, and the
   controller's LED flashes three times.
4. Press its buttons: the master prints `P 1 B`, `R 1 B`, `P 1 2`…
5. Try `L 1 3e8ef7:p 0 0 0 0` (the LED breathes).

Then use the presenter page (🎮 → 🔌 Connect controllers) as usual.

## Debugging

**The controller** prints `#` lines on its own USB serial (115200) and takes
these commands there:

| Command | |
|---|---|
| `info` | firmware, mode, seat, master, channel, battery, presses so far |
| `pins` | what each button pin reads: 1 = up, 0 = joined to ground (pressed, or wired wrong) |
| `pair` | pairing mode (as holding big + ▲ for 3 s) |
| `forget` | forget the master, then pairing mode |
| `sleep` | deep sleep now |

Each press also prints `# press <button> (<count>)`: compare the counts with
the master's `P` lines for the "six at once" test.

**The master** logs only as `#` lines, which the web app ignores. Send it
`# latency on` (and `# latency off`) to get `# latency <µs>` after each `P`/`R`
line: the time from the radio to the serial write. It also prints `# held <seat> B1234`
with every heartbeat (every 2 s): the buttons that seat holds down, `-` for the others. One
that shows without being pressed is wired wrong.

## Notes

- The controllers don't measure their batteries: they send `0`, which the web
  app takes as "no reading". With the optional divider (CONTROLLERS.md §2.3), set
  `BATTERY_SENSE` in `controller.ino`; below 2.5 V the reading is then ignored
  (it's on USB with no battery).
- **Testing a bare board:** plugged into a computer, a controller doesn't go to
  sleep by itself and ignores the battery reading, so it works with nothing
  wired to it. Joining pin 1, 3, 4, 5 or 6 to G with a wire is a button press.
- A controller that loses the master for 5 s goes back to searching; after
  2 min without one it sleeps. Press the big button to wake it.
- The master sends each controller its whole look in every `LIGHTS` packet
  (keep groups already folded in), so a re-sent packet is harmless and a
  controller that restarted gets its lights back on its next `HELLO`.
