// Daero's Quiz: the ESP-NOW packets between a controller and its master
// (hardware/CONTROLLERS.md §4). Shared by both firmwares; plain C++ with no
// Arduino dependency, so the native tests in ../test use it too.
//
// Every packet starts with the same 6-byte header, then its payload. All
// fields are little-endian (both chips are) and the structs are packed.
#pragma once
#include <stdint.h>
#include <string.h>

namespace dq {

constexpr uint8_t MAGIC0 = 0x44;  // 'D'
constexpr uint8_t MAGIC1 = 0x51;  // 'Q'
constexpr uint8_t RADIO_VERSION = 1;
constexpr uint8_t MAX_SEATS = 6;
constexpr uint8_t SMALL_BUTTONS = 4;
/** Light groups in a LIGHTS packet: big, then buttons 1–4. */
constexpr uint8_t GROUPS = 5;
constexpr uint8_t MAX_PACKET = 32;

// Controller → master
constexpr uint8_t T_HELLO = 0x01;
constexpr uint8_t T_PRESS = 0x02;
constexpr uint8_t T_RELEASE = 0x03;
constexpr uint8_t T_PAIR_REQ = 0x04;
// Master → controller
constexpr uint8_t T_WELCOME = 0x81;
constexpr uint8_t T_LIGHTS = 0x82;
constexpr uint8_t T_BUZZ = 0x83;
constexpr uint8_t T_SLEEP = 0x84;
constexpr uint8_t T_PAIR_ACK = 0x85;

// HELLO flags
constexpr uint8_t F_WOKE = 1 << 0;
constexpr uint8_t F_LOW_BATTERY = 1 << 1;
constexpr uint8_t F_PAIRING = 1 << 2;
/** No LIGHTS since it (re)connected: the master re-sends the seat's latest. */
constexpr uint8_t F_FRESH = 1 << 3;

// LIGHTS effects
constexpr uint8_t FX_SOLID = 0;
constexpr uint8_t FX_BLINK = 1;
constexpr uint8_t FX_PULSE = 2;
constexpr uint8_t FX_FLASH = 3;
constexpr uint8_t FX_KEEP = 0xFF;

/** Seat 1–6's colour (index 0–5), the same as the web app's SEAT_COLOURS. */
constexpr uint8_t SEAT_RGB[MAX_SEATS][3] = {
    {0x3e, 0x8e, 0xf7},  // 1 blue
    {0xf7, 0x6b, 0x15},  // 2 orange
    {0x8e, 0x4e, 0xc6},  // 3 purple
    {0x12, 0xb5, 0xcb},  // 4 cyan
    {0xe9, 0x3d, 0x82},  // 5 pink
    {0xe2, 0xa4, 0x00},  // 6 yellow
};

#pragma pack(push, 1)
struct Header {
  uint8_t magic[2];
  uint8_t ver;
  uint8_t type;
  uint16_t seq;
};

struct Hello {
  Header h;
  uint16_t fw;
  uint16_t battMv;
  uint8_t flags;
  uint8_t held;
};

/** PRESS and RELEASE. `button`: 0 big, 1–4 small. `held`: bit 0 big, bits 1–4 the small ones. */
struct Button {
  Header h;
  uint8_t button;
  uint8_t held;
};

struct PairReq {
  Header h;
  uint16_t fw;
};

/** WELCOME and PAIR_ACK. */
struct Welcome {
  Header h;
  uint8_t seat;
  uint8_t rgb[3];
  uint8_t channel;
};

struct Group {
  uint8_t r, g, b, effect;
};

struct Lights {
  Header h;
  Group group[GROUPS];
};

struct Buzz {
  Header h;
  uint16_t ms;
};
#pragma pack(pop)

static_assert(sizeof(Header) == 6, "header is 6 bytes");
static_assert(sizeof(Hello) == 12, "HELLO");
static_assert(sizeof(Button) == 8, "PRESS/RELEASE");
static_assert(sizeof(Welcome) == 11, "WELCOME/PAIR_ACK");
static_assert(sizeof(Lights) == 26, "LIGHTS");
static_assert(sizeof(Lights) <= MAX_PACKET, "packets stay small");

inline void header(Header& h, uint8_t type, uint16_t seq) {
  h.magic[0] = MAGIC0;
  h.magic[1] = MAGIC1;
  h.ver = RADIO_VERSION;
  h.type = type;
  h.seq = seq;
}

/** The packet's type if it's one of ours (right magic, version and a size that fits its type), else 0. */
inline uint8_t packetType(const uint8_t* data, int len) {
  if (len < (int)sizeof(Header)) return 0;
  const Header* h = reinterpret_cast<const Header*>(data);
  if (h->magic[0] != MAGIC0 || h->magic[1] != MAGIC1 || h->ver != RADIO_VERSION) return 0;
  int need = 0;
  switch (h->type) {
    case T_HELLO: need = sizeof(Hello); break;
    case T_PRESS:
    case T_RELEASE: need = sizeof(Button); break;
    case T_PAIR_REQ: need = sizeof(PairReq); break;
    case T_WELCOME:
    case T_PAIR_ACK: need = sizeof(Welcome); break;
    case T_LIGHTS: need = sizeof(Lights); break;
    case T_BUZZ: need = sizeof(Buzz); break;
    case T_SLEEP: need = sizeof(Header); break;
    default: return 0;
  }
  return len >= need ? h->type : 0;
}

inline uint16_t seqOf(const uint8_t* data) { return reinterpret_cast<const Header*>(data)->seq; }

/** `a` is newer than `b` on a 16-bit counter that wraps around. */
inline bool seqNewer(uint16_t a, uint16_t b) { return (int16_t)(uint16_t)(a - b) > 0; }

}  // namespace dq
