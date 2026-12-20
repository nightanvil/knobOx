# OXI E16 scene transfer over USB-MIDI SysEx

Unofficial description, reverse-engineered from passive USB captures (Wireshark + USBPcap) of OXI App 2.1.0 on Windows talking to an E16. It may be incomplete and may change with firmware or app updates. Use at your own risk.

The reference implementation is [src/sysex.js](../src/sysex.js). It reproduces the captured uploads and decodes the captured downloads byte for byte; [test/index.html](../test/index.html) checks this against the fixtures in [test/fixtures/](../test/fixtures/).

### Related official material

OXI Instruments publishes the [E16 SDK](https://github.com/OXI-Instruments/E16-SDK) for custom firmware. It does not describe scenes, but it is consistent with this document:

- MCU: GigaDevice GD32F405RG (STM32F405-compatible). The scene checksum below is the STM32 hardware CRC.
- The firmware bootloader (`tools/e16_upload.py` in the SDK) uses the same `F0 00 21 5B 02 01` prefix with its own commands (`00 7E` page, `00 53` ACK, `00 54` NACK). Its pages are nibble-encoded with a byte-sum checksum, unlike the scene transfer described here.
- Recovery: with the E16 off, hold encoders 15 and 16 and press Shift to enter bootloader mode ("OXI E16 FW Update").

## Transport

- The E16 enumerates as a USB-MIDI device with three port pairs. Scene transfer uses the first one ("OXI E16", not "MIDIIN2/MIDIOUT2 (OXI E16)"), cable 0.
- Everything is SysEx. The host sends one message and waits for the reply before sending the next one.

## Message frame

```
F0 00 21 5B 02 01 <dir> <cmd> <slot> <idx> <7-bit packed payload> F7
```

| Byte(s) | Meaning |
|---|---|
| `00 21 5B` | OXI manufacturer ID |
| `02 01` | constant (product / protocol) |
| `dir` | `08` = data from host or device, ACK from device; `07` = request from host |
| `cmd` | `00` scene header, `01` page, `04` script |
| `slot` | scene slot **0–15** (the OXI App shows 1–16) |
| `idx` | page index 0–11 for `cmd 01`, otherwise 0 |

### 7-bit packing

Each group of up to 7 data bytes is preceded by one byte that holds their top bits: bit *j* of that byte is bit 7 of data byte *j*. The data bytes are sent with bit 7 cleared. The last group may be shorter.

### Checksum

STM32 hardware CRC: polynomial `0x04C11DB7`, initial value `0xFFFFFFFF`, no reflection, no final XOR, computed over the body read as **little-endian 32-bit words** (zero-padded to a multiple of 4). The result is stored big-endian. The OXI App calls this `HalCRC`.

## Upload (host → device)

For every block the host sends a `dir 08` message. The unpacked payload is:

```
u32 BE   8 + bodyLen
u8       0x14
u16 BE   bodyLen
u8       0x00
...      body
u32 BE   CRC of body
```

The device answers every message with the ACK `F0 00 21 5B 02 01 08 53 F7`. A full upload is: header (`cmd 00`), 12 pages (`cmd 01`, `idx` 0–11), script (`cmd 04`). It takes about 0.6 s.

- The E16 only finishes a block at `F7`. If the end of a block is lost, it treats the next incoming message as the rest of that block and answers it with an ACK, even though the block is broken. The editor sends a short read request after a timeout so the next transfer starts cleanly.
- **Linux/ALSA:** the sequencer's MIDI output buffer (`snd_seq_midi` parameter `output_buffer_size`) is 4096 bytes by default. The kernel drops whatever does not fit of a larger SysEx event ("seq_midi: MIDI output buffer overrun"), so the 9387-byte script block arrives incomplete. A buffer of at least 16 KB avoids this. Header and pages (117 and 1141 bytes) are not affected and are stored even when the script block fails. Whether the E16 accepts a script block shorter than 8192 bytes (the body length is part of the payload) is not tested.

| cmd | Body size | Wire size |
|---|---|---|
| `00` header | 80 bytes | 117 bytes |
| `01` page | 976 bytes | 1141 bytes |
| `04` script | 8192 bytes | 9387 bytes |

## Download (device → host)

The host sends a request with `dir 07`; its payload is a packed 32-bit zero (`00 00 00 00 00`):

```
F0 00 21 5B 02 01 07 <cmd> <slot> <idx> 00 00 00 00 00 F7
```

The device replies with a `dir 08` message for the same `cmd/slot/idx`. Its unpacked payload is the upload payload **without** the leading u32 length:

```
u8 0x14 | u16 BE bodyLen | u8 0x00 | body | u32 BE CRC
```

- **Slot list:** the OXI App requests the header (`cmd 00`) of slots 0–15 and shows their titles. Empty slots report default titles such as "S. 4".
- **Download:** header, then pages 0–11. **Scripts are not read back.** A capture of OXI App 2.1.0 downloading a scene with a script (once with the script in its local library, once without) shows byte-identical traffic: header and 12 pages, no `cmd 04` request, no script data from the device, and the saved file has an empty `code`. The app shows the script by looking up `scriptName` in its `Scripts` folder. The E16 does not answer a `07 04` request either. knobOx does the same as the app: it keeps a script library on the computer and fills in the code by name; a scene whose script is not found is refused for upload, so the script on the device cannot be erased by accident.
- After a download the OXI App also sends `F0 00 21 5B 02 01 07 52 F7` and gets no answer; then it reads the headers of all 16 slots again. Its meaning is unknown (possibly "transfer finished"); the editor does not send it.

- **Empty slot / delete:** no delete command is known. An unused slot holds a default scene that is identical for every slot except the scene title (`S. 6`, `S. 16`), the page titles (`P. 1` … `P. 9`, `P.10` … `P.12`) and each page's MIDI channel (1–12); its script block is empty. The editor "deletes" a slot by uploading exactly this scene (`emptyScene()` in `src/sysex.js`, read from slots 6 and 16 of a device).

## Body layouts

Multi-byte values are **big-endian**. Strings are Latin-1, zero-padded, not necessarily zero-terminated.

### Scene header (80 bytes)

| Offset | Size | Field |
|---|---|---|
| 0 | 16 | `title` |
| 16 | 32 | `icon` |
| 48 | 1 | `color` |
| 49 | 1 | `transmitMode` |
| 50 | 1 | `pcOnEntry` |
| 51 | 2 | `bankOnEntry` |
| 53 | 1 | `recentPage` |
| 54 | 1 | `recentPreset` |
| 55 | 1 | `transmitOnSceneEntry` |
| 56 | 1 | `transmitOnPageSwitch` |
| 57 | 1 | `transmitOnPresetLoad` |
| 58 | 1 | `smartTransmit` |
| 59 | 1 | `outputOnEntry` |
| 60 | 1 | `holdMode` |
| 61 | 1 | `acceleration` |
| 62 | 18 | `code.scriptName` |

`selectedPreset` is not transferred (the OXI App writes 0 after a download).

### Page (976 bytes)

| Offset | Size | Field |
|---|---|---|
| 0 | 12 | `title` |
| 12 | 1 | `output` |
| 13 | 1 | `channel` |
| 14 | 2 | 0 |
| 16 | 16 × 60 | encoders |

### Encoder (60 bytes)

| Offset | Size | Field |
|---|---|---|
| 0 | 8 | `name` |
| 8 | 4 | `abbr` |
| 12 | 1 | `color` |
| 13 | 14 | `push_action` |
| 27 | 16 | `turn_actions[0]` |
| 43 | 16 | `turn_actions[1]` |
| 59 | 1 | `color2` |

The editor does not show `color2`; it keeps the value read from the file or device and writes it back unchanged. Older files (e.g. from the community project) have a `bipolar` field instead of `color2`; how it maps to this byte is unknown, and the editor sends 0.

### Action

`instrument`, `parameter`, `type`, `display`, `mode`, `channel` (1 byte each), `lower` (2), `upper` (2), **turn actions only:** `defaultValue` (2), then `nr1`, `nr2`, `output`, `scriptId` (1 byte each). Push actions are 14 bytes, turn actions 16 bytes.

### Script (8192 bytes)

The `code.code` field of the scene file (the minified Lua script, UTF-8), zero-padded. Scenes without a script send 8192 zero bytes. `code.fullScript` (the unminified source) stays on the computer and is not transferred.

## Lua debug output

While switched on, the E16 sends what scripts print on the same port, also in the middle of a transfer. Neither command is answered.

| Message | Meaning |
|---|---|
| `F0 00 21 5B 02 01 09 01 F7` | host: send Lua output (the OXI App sends this on its Lua Debug page) |
| `F0 00 21 5B 02 01 09 00 F7` | host: stop |
| `F0 00 21 5B 02 01 09 <type> t0 t1 t2 t3 t4 <text> F7` | device: one line |

- `type`: `02` = `print()` output, `04` = note from the firmware (seen: `"N messages dropped (console full)"`, sent when a script prints faster than the E16 sends, about one line per 50 ms).
- `t0..t4`: milliseconds since power-on, 7 bits per byte, least significant first.
- `text`: UTF-8 without a line break, 7-bit packed like the scene data (no length, no checksum).

A host waiting for a reply has to skip these messages (byte 6 is `09`, never `08`).

## Open questions

- Meaning of `07 52`, error replies of the device (e.g. on CRC mismatch), behaviour with other firmware versions.
- Mapping of the legacy `bipolar` field.
- Other transfer types of the OXI App (instruments, scripts library, firmware) were not examined. Firmware updates are deliberately out of scope.
