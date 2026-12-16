# Controller enclosure

A 3D-printed, battery-powered controller: one big button and four small ones
(84 × 150 mm, 33 mm thick plus the buttons). It's designed for the Bambu Lab A1,
prints without supports and closes with four screws.

![The controller](render/front.jpg)

> **Not built yet.** The model is checked on the computer (nothing collides, every
> button clicks before it bottoms out, every plate slices), but nobody has
> printed it. Print `0_test_fit.3mf` first.

## Printing

Open these in Bambu Studio. The A1, the filament and the layout are already set:
0.20 mm layers, 3 walls, textured plate. Times and weights are Bambu Studio's
estimates.

| File | What | Filament | Time |
|---|---|---|---|
| `print/0_test_fit.3mf` | one button's corner, plus the power switch hole | any | 40 min, 14 g |
| `print/1_case_seatN_….3mf` | case with its seat number, back, battery door | the seat's colour | 2 h 15, 88 g |
| `print/2_deck.3mf` | the inside plate | any | 1 h 25, 35 g |
| `print/3_buttons.3mf` | all five buttons | white + black for the shapes (AMS); any two colours | 1 h, 28 g |

Without the AMS, delete the `inlay_…` parts: the shapes are then sunk into the
buttons. `print/stl/` has every part on its own.

### The test piece

Put a switch in the small plate, stand the plate on its feet, drop the button
in the case corner, and put the corner over the plate. Hold it down and press
the button in the middle and at each edge.

| If… | Change in `build.py` |
|---|---|
| the switch is always pressed, or the button sits high | raise `PLAY` by 0.1 |
| the button moves a lot before it clicks | lower `PLAY` by 0.1 |
| the button sticks in its hole | raise `CAP_GAP` by 0.1 |
| the switch's legs don't go in | raise `SW_LEG_HOLE` by 0.1 |
| the power switch doesn't fit | set `ROCKER_HOLE` to your switch's size |
| the LED doesn't go through its hole in the case | raise `LED_GAP` by 0.2, or open the hole with a 5.5 mm drill |

## Parts, per controller

| Part | Notes |
|---|---|
| 5 × 6×6×5 mm tactile switch, 4 pins | one per button |
| ESP32-C3 SuperMini | 22.5 × 18 mm |
| Open 3×AA holder with wires, cells side by side | about 58 × 48 × 15 mm |
| 5 mm RGB LED, **common cathode**, 4 legs | the status light. Diffused (milky) mixes the colours better. Not the common *anode* kind, nor an addressable one |
| Mini rocker switch, KCD11 (10 × 15 mm) | the power switch; snaps into the case |
| Stripboard (copper strips), 9 strips × 7 holes | 23 × 18 mm, cut from a bigger piece |
| Schottky diode, 1N5817 (the kind with wires) | between the batteries and the board |
| Resistors: 2 × 220 kΩ, 10 kΩ, 330 Ω, 2 × 100 Ω | ¼ W |
| Capacitor, 100 nF ceramic | steadies the battery reading |
| 4 × M3 × 12 countersunk screws | they cut their own thread |
| Thin stranded wire, heat-shrink tube, glue, double-sided foam tape | |

**Use 3 AAs, not 4.** Four fresh alkalines give about 6.4 V, too much for the
board. Expect very roughly 15–20 hours of play from alkalines. Rechargeable
AAs (1.2 V) work too.

## What's in it

![Every part, named](render/exploded.jpg)

## Wiring

The pins are the ones in [`../CONTROLLERS.md`](../CONTROLLERS.md) §2.2. To look around it in 3D,
open `assembly.blend`.

![All the wires, seen from the back](render/wiring.jpg)
![The boards, close up](render/boards.jpg)

| Colour | From | To |
|---|---|---|
| red | battery holder + | power switch |
| red | power switch, other leg | stripboard row 1 |
| black | battery holder − | stripboard row 6 |
| orange | stripboard row 4 | ESP32 **5V** |
| black | stripboard row 6 | ESP32 **G** |
| cyan | stripboard row 2 | ESP32 **3.3** |
| pink | stripboard row 5 | ESP32 **1** |
| pink | stripboard row 5 | big button |
| grey | stripboard row 9 | ESP32 **0** |
| yellow | button ▲ | ESP32 **3** |
| white | button ◆ | ESP32 **4** |
| purple | button ● | ESP32 **5** |
| brown | button ■ | ESP32 **6** |
| red | LED's red leg, through 330 Ω | ESP32 **7** |
| green | LED's green leg, through 100 Ω | ESP32 **10** |
| blue | LED's blue leg, through 100 Ω | ESP32 **20** |
| black | stripboard row 6 | ◆, then ■, ●, ▲, the big button and the LED's longest leg |

- **The ESP32's pins:** go by the names printed on the board. Most pinout drawings
  online show its underside, with left and right swapped.
- **The LED's legs:** the longest one is ground. Red is alone on one side of it; green and
  blue are on the other, green usually next to it. If the switch-on test shows
  red, blue, green, swap those two wires.
- **Switches:** the legs are joined in pairs inside. Two legs that are diagonal from
  each other always work.
- **The diode stays:** without it, plugging the board into USB would push 5 V into the
  batteries. Still, switch the controller off before plugging it in.
- **Switch it off after playing.** It goes to sleep by itself, but many of these boards
  have a small power light that stays on and slowly empties the batteries.
- **Battery limits** (in the firmware): low at 3.5 V, off at 3.3 V, for all three together.

### The stripboard

![Where each part goes](render/stripboard.jpg)

It's seen from the side with the parts; the copper is behind, and no strip needs
cutting. Check with a multimeter that neighbouring rows aren't touching.

## Assembly

1. **Flash the ESP32** first. Its USB port is inside once the case is closed.
2. **Stripboard:** solder the diode, the 220 kΩ and 10 kΩ resistors and the capacitor.
3. **Deck, front side:** push the five switches in flat. A drop of glue holds each
   one. Keep glue out of the gaps: the tongue under each switch has to bend.
   Then stand the LED in its slot in the corner, its longest leg second from the
   end nearest you, with a drop of glue under its rim.

   ![The front of the deck](render/deck_top.jpg)
4. **LED, back side:** solder a resistor to each of the three short legs, 330 Ω on red
   and 100 Ω on green and blue, then a wire to each. Cover the bare legs with
   heat-shrink tube: they're only 1 mm apart.
5. **Deck, back side:** stick down the ESP32 (USB towards the batteries) and the
   stripboard (foam tape, so its copper touches nothing). Solder the rest of the
   wires. Be quick at the switches, because PLA softens, and leave the wires
   there a little slack.
6. **Batteries:** glue the holder to its two pads, open side out, over the wires.
7. **Power switch:** pass its two wires through the hole in the case from inside, solder
   them to the switch, and leave it hanging outside for now.
8. **Test it now:** at switch-on the LED shows red, green, blue. Then try every button.
9. Lay the case face down on a towel, drop in the five **buttons** (each shape in
   its place), then the deck, guiding the LED into its hole. Click the power
   switch in from outside.

   ![Ready for the back plate](render/inside.jpg)
10. Screw the **back** on, not too tight. The battery **door** slides in from the bottom
    until it clicks.

## What the LED says

| LED | Meaning |
|---|---|
| dark | off, or asleep (press the big button) |
| red, green, blue | just switched on |
| a short white blink every 2 s | not connected: looking for the USB receiver |
| fast white blinking | ready to be paired |
| the seat's colour, steady | connected |
| white, breathing | press the big button (to join, send, buzz…) |
| the seat's colour, three flashes | answer received |
| green, yellow or red after a question | right, partly right, wrong |
| two red blinks every 30 s | the batteries are running low |

## How the buttons work

The small switches only move 0.25 mm and wouldn't survive being slammed. So each
one sits on a springy tongue cut into the deck. After the click the tongue gives
about another millimetre, and then the button's rim lands on the deck, which
stands on the back plate. The switch never takes more than about 5 N (calculated).

## Changing the design

Every size is a constant at the top of `build.py`. After a change:

```bash
blender --background --factory-startup --python build.py -- --render
```

```bash
python package.py
```

```bash
blender --background --factory-startup --python assembly.py
```

```bash
python labels.py
```

`build.py` makes the STLs and `controller.blend` (the assembled model), and fails if
parts collide, a button can't reach its click, or a part isn't a closed solid.
`package.py` makes and slices the Bambu projects. `assembly.py` draws the parts
and wires (and fails if a wire goes through something), and `labels.py` (needs
Pillow) adds the names. Leave out `-- --render` to skip `build.py`'s pictures.
