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
| 5 mm LED, any colour | the status light. An ordinary one with two legs |
| Mini rocker switch, KCD11 (10 × 15 mm) | the power switch; snaps into the case |
| Schottky diode, 1N5817 (the kind with wires) | in the wire from the power switch to the board |
| Resistor, 220 Ω, ¼ W | for the LED. Anything from 100 to 330 Ω works |
| 4 × M3 × 12 countersunk screws | they cut their own thread |
| Thin stranded wire: 28 AWG (0.08 mm²) with silicone insulation, several colours | about 2–3 m per controller. Silicone doesn't melt back from the iron, and stays soft in the tight spots |
| Heat-shrink tube, glue, double-sided foam tape | |

**Use 3 AAs, not 4.** Four fresh alkalines give about 6.4 V, too much for the
board. Expect very roughly 15–20 hours of play from alkalines. Rechargeable
AAs (1.2 V) work too.

## What's in it

![Every part, named](render/exploded.jpg)

## Wiring

The pins are the ones in [`../CONTROLLERS.md`](../CONTROLLERS.md) §2.2. To look around it in 3D,
open `assembly.blend`.

![All the wires, seen from the back](render/wiring.jpg)
![The electronics, close up](render/boards.jpg)

| Colour | From | To |
|---|---|---|
| red | battery holder + | power switch |
| red | power switch, other leg | diode, the end without the stripe |
| orange | diode, the end with the stripe | ESP32 **5V** |
| black | battery holder − | ESP32 **G** |
| pink | big button | ESP32 **1** |
| yellow | button ▲ | ESP32 **3** |
| white | button ◆ | ESP32 **4** |
| purple | button ● | ESP32 **5** |
| brown | button ■ | ESP32 **6** |
| blue | LED's long leg, through 220 Ω | ESP32 **10** |
| black | ESP32 **G** | ◆, then ■, ●, ▲, the big button and the LED's short leg |

- **The ESP32's pins:** go by the names printed on the board. Most pinout drawings
  online show its underside, with left and right swapped.
- **The LED's legs:** the short one is ground (its rim is flat on that side). The wrong
  way round it just stays dark, and nothing breaks.
- **Switches:** the legs are joined in pairs inside. Two legs that are diagonal from
  each other always work.
- **The diode:** its stripe goes towards the ESP32. The wrong way round, the controller
  doesn't turn on, and nothing breaks. Don't leave it out: plugging the board into USB
  would push 5 V into the batteries. Still, switch the controller off before plugging it in.
- **Pin G gets two wires:** twist their bare ends together, then put them through the hole.
- **Switch it off after playing.** It goes to sleep by itself, but many of these boards
  have a small power light that stays on and slowly empties the batteries.
- **No battery warning:** nothing measures the batteries, so when they run out it just stops
  or restarts. With rechargeables this matters more: draining them completely damages them.
- **Used an earlier firmware?** Before 130, pin **0** has to be joined to **G**. That does no
  harm later either.

## Assembly

1. **Flash the ESP32** first. Its USB port is inside once the case is closed.
2. **Diode:** slip a piece of heat-shrink tube over the orange wire, solder the wire to
   the diode's striped end and a red one to the other end, then cover it all with the tube.
3. **Deck, front side:** push the five switches in flat. A drop of glue holds each
   one. Keep glue out of the gaps: the tongue under each switch has to bend.
   Then stand the LED in its slot in the corner, its long leg nearest you, with a
   drop of glue under its rim.

   ![The front of the deck](render/deck_top.jpg)
4. **LED, back side:** solder the 220 Ω resistor to the long leg, then a wire to the
   resistor. Cover the bare leg with heat-shrink tube.
5. **ESP32, on the table:** solder its nine wires now (two on G, one on each of 5V, 1, 3, 4, 5, 6 and 10), a bit longer than
   needed. No pin headers: they don't fit. Push each wire in from the side with the
   parts, solder it underneath, and cut the end short (there's 3 mm of room). Check
   with a multimeter that no two neighbours are joined, above all 5V and G.
6. **Deck, back side:** stick the ESP32 on its pad (USB towards the batteries) with foam
   tape: it comes off if the board dies, glue doesn't. Solder the other ends of the wires. Be quick at the switches, because PLA softens, and leave the wires
   there a little slack.
7. **Batteries:** glue the holder to its two pads, open side out, over the wires.
8. **Power switch:** pass its two wires through the hole in the case from inside, solder
   them to the switch, and leave it hanging outside for now.
9. **Test it now:** at switch-on the LED lights up for half a second, then blinks. Then try
   every button. Also leave the USB receiver unplugged for 2 minutes: the LED goes dark
   (asleep), and the big button should wake it.
10. Lay the case face down on a towel, drop in the five **buttons** (each shape in
   its place), then the deck, guiding the LED into its hole. Click the power
   switch in from outside.

   ![Ready for the back plate](render/inside.jpg)
11. Screw the **back** on, not too tight. The battery **door** slides in from the bottom
    until it clicks.

## What the LED says

| LED | Meaning |
|---|---|
| dark | off, or asleep (press the big button) |
| lit for half a second | just switched on |
| a short blink every 2 s | not connected: looking for the USB receiver |
| fast blinking (5 a second) | ready to be paired |
| steady | connected |
| steady, but dim | connected, and it's someone else's turn |
| breathing | press the big button (to join, send, buzz…) |
| slower blinking (2 a second) | your turn (Buzz in) |
| three flashes | answer received. Also when the right answer is shown: look at the TV for who was right |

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
