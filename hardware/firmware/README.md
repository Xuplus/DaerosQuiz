# Controller and master firmware

The firmware for the physical controllers in [`../CONTROLLERS.md`](../CONTROLLERS.md):

| Folder | What | Board |
|---|---|---|
| `controller/` | each wireless controller: buttons, lights, motor, sleep, pairing | ESP32-C3 (SuperMini or similar) |
| `master/` | the USB receiver: ESP-NOW ↔ the serial lines the presenter page reads | ESP32 DevKit (WROOM-32) |
| `common/` | `dq_radio.h`, the radio packets both sides share (an Arduino library, "DQRadio") | — |
| `test/` | native tests of the pure parts (debounce, light effects, the command parser) | your computer |

The pure logic is in plain headers (`controller/buttons.h`, `controller/effects.h`,
`master/commands.h`), so it's tested without a board. The `.ino` files only wire
it to the hardware.

## What you need

- **Arduino-ESP32 core 3.x** (tested with 3.3.10, ESP-IDF 5.5).
- The **Adafruit NeoPixel** library (controller only).
- The **DQRadio** library from `common/`.

## Building with arduino-cli

```bash
arduino-cli core install esp32:esp32
```

```bash
arduino-cli lib install "Adafruit NeoPixel"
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

1. Install the "esp32" boards (Espressif, 3.x) and the "Adafruit NeoPixel"
   library.
2. Copy the `common` folder into your sketchbook's `libraries` folder, renamed
   to `DQRadio` (or make a link to it). The sketches include `<dq_radio.h>`.
3. Open `controller/controller.ino`, pick **ESP32C3 Dev Module**, set **USB CDC
   On Boot: Enabled**, and upload. For `master/master.ino`, pick **ESP32 Dev
   Module**.

If you change `common/dq_radio.h`, copy it again (a link avoids that).

## Tests

```bash
./test/run.sh
```

It needs only `g++`.

## First run

1. Flash the master and open its serial monitor at 115200. It prints
   `HELLO DQM 1 100 <channel> <mac>`. Type `SEATS?` to see the seats.
2. Flash a controller. Never paired, it starts pairing on its own (a fast
   white blink).
3. Open a pairing window on the master: type `PAIR 1`, or press its **BOOT**
   button (the next empty seat). The master prints `PAIRED 1 <mac>`, and the
   controller flashes its seat colour and buzzes.
4. Press its buttons: the master prints `P 1 B`, `R 1 B`, `P 1 2`…
5. Try `L 1 3e8ef7:p e5484d 3e8ef7 e2a400 30a46c` and `V 1 300`.

Then use the presenter page (🎮 → 🔌 Connect controllers) as usual.

## Debugging

**The controller** prints `#` lines on its own USB serial (115200) and takes
these commands there:

| Command | |
|---|---|
| `info` | firmware, mode, seat, master, channel, LED count, battery, presses so far |
| `big_leds N` | how many LEDs the big button has (1–6, default 4); saved, then restarts |
| `pair` | pairing mode (as holding big + ▲ for 3 s) |
| `forget` | forget the master, then pairing mode |
| `sleep` | deep sleep now |

Each press also prints `# press <button> (<count>)`: compare the counts with
the master's `P` lines for the "six at once" test.

**The master** logs only as `#` lines, which the web app ignores. Send it
`# latency on` (and `# latency off`) to get `# latency <µs>` after each `P`/`R`
line: the time from the radio to the serial write.

## Notes

- The C3's battery reading is ignored below 2.5 V (it's on USB with no
  battery), and sent as `0`, which the web app shows as "no reading".
- A controller that loses the master for 5 s goes back to searching; after
  2 min without one it sleeps. Press the big button to wake it.
- The master sends each controller its whole look in every `LIGHTS` packet
  (keep groups already folded in), so a re-sent packet is harmless and a
  controller that restarted gets its lights back on its next `HELLO`.
