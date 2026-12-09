#!/usr/bin/env python3
"""Builds cc14.oxie16: a scene that shows how the E16 reads nr1 and nr2 of a CC14 encoder.

Page 1 (channel 1):
  E1 "A"   CC14, nr1 33, nr2 1
  E2 "B"   CC14, nr1 40, nr2 8
  E3 "C"   CC14, nr1 1,  nr2 33
  E4 "REF" CC Abs 7 as a reference
nr1 = LSB and nr2 = MSB means: A sends CC 1 + CC 33, B sends CC 8 + CC 40, C sends CC 33 + CC 1 (MSB 33).
"""

import json
from pathlib import Path

OUT = Path(__file__).resolve().parent / "cc14.oxie16"


def turn(kind=0, nr1=0, nr2=0, upper=127):
    return {
        "instrument": 127, "parameter": 0, "type": kind, "display": 10, "mode": 14,
        "channel": 0, "lower": 0, "upper": upper, "defaultValue": 0,
        "nr1": nr1, "nr2": nr2, "output": 12, "scriptId": 0,
    }


def encoder(abbr="", action=None, color=0):
    return {
        "name": abbr, "abbr": abbr, "color": color,
        "push_action": {
            "instrument": 127, "parameter": 0, "type": 0, "display": 0, "mode": 0,
            "channel": 0, "lower": 0, "upper": 0, "nr1": 0, "nr2": 0, "output": 15, "scriptId": 0,
        },
        "turn_actions": [action or turn(), turn()],
        "color2": 0,
    }


def page(title, encoders):
    return {"title": title, "output": 0, "channel": 1, "encoders": encoders}


def main():
    p1 = [
        encoder("A", turn(4, 33, 1, 16383), 18),
        encoder("B", turn(4, 40, 8, 16383), 34),
        encoder("C", turn(4, 1, 33, 16383), 50),
        encoder("REF", turn(3, 7, 0), 6),
    ]
    p1 += [encoder() for _ in range(12)]
    pages = [page("CC14", p1)] + [page(f"P.{n}", [encoder() for _ in range(16)]) for n in range(2, 13)]

    scene = {
        "title": "knobOx CC14", "icon": "list", "selectedPreset": 0, "color": 82,
        "transmitMode": 0, "pcOnEntry": 0, "bankOnEntry": 65535, "recentPage": 0, "recentPreset": 0,
        "transmitOnSceneEntry": 0, "transmitOnPageSwitch": 0, "transmitOnPresetLoad": 0,
        "smartTransmit": 15, "outputOnEntry": 0, "holdMode": 0, "acceleration": 5,
        "code": {"code": "", "fullScript": "", "scriptName": ""},
        "pages": pages,
    }
    OUT.write_text(json.dumps(scene, indent=4) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
