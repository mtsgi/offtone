"""Generate three phase-continuous synthetic tracks and independent encodes."""
import argparse
import json
import math
from pathlib import Path
import struct
import subprocess
import tempfile
import wave
import zlib

RATE = 48_000
SECONDS = 6
CARRIER_HZ = 400
CARRIER_LEVEL = 0.78
PILOT_LEVEL = 0.12
PILOTS = (800, 1400, 2200)
ENCODERS = {
    "mp3": ("-c:a", "libmp3lame", "-b:a", "192k", "-write_xing", "1"),
    "m4a": ("-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-use_editlist", "1"),
    "flac": ("-c:a", "flac", "-compression_level", "8"),
}


def pcm(pilot, start):
    for frame in range(start, start + RATE * SECONDS):
        time = math.tau * frame / RATE
        value = CARRIER_LEVEL * math.sin(CARRIER_HZ * time) + PILOT_LEVEL * math.sin(pilot * time)
        yield round(32767 * value)


def artwork(path, size, color):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    points = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            bar = min(4, x * 5 // size)
            height = (3, 6, 4, 7, 2)[bar]
            line = size // 6 < x < size * 5 // 6 and x * 20 % (size * 4) < size * 2
            row.extend(color if line and abs(y - size // 2) < height * size // 22 else (22, 29, 41))
        points.append(row)
    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
                     + chunk(b"IDAT", zlib.compress(b"".join(points), 9)) + chunk(b"IEND", b""))


def generate(output, reference):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temporary:
        segment = Path(temporary) / "part.wav"
        full = Path(temporary) / "reference.wav"
        with wave.open(str(full), "wb") as original:
            original.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            for index, pilot in enumerate(PILOTS):
                frames = struct.pack("<" + "h" * (RATE * SECONDS), *pcm(pilot, index * RATE * SECONDS))
                original.writeframes(frames)
                with wave.open(str(segment), "wb") as part:
                    part.setparams(original.getparams())
                    part.writeframes(frames)
                for extension, options in ENCODERS.items():
                    subprocess.run(
                        ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(segment),
                         "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
                         *options, str(output / f"track-{index + 1}.{extension}")],
                        check=True,
                    )
        if reference:
            reference.write_bytes(full.read_bytes())
    for index, color in enumerate(((86, 199, 233), (254, 182, 103), (158, 220, 150)), 1):
        artwork(output / f"track-{index}.png", 192, color)
    artwork(output / "icon-512.png", 512, (86, 199, 233))
    settings = {
        "sampleRate": RATE, "seconds": SECONDS, "carrierHz": CARRIER_HZ,
        "carrierLevel": CARRIER_LEVEL, "pilotLevel": PILOT_LEVEL, "pilots": PILOTS,
    }
    lines = [f'  "{key}": {json.dumps(value)}' for key, value in settings.items()]
    (output / "reference.json").write_text("{\n" + ",\n".join(lines) + "\n}\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("public/poc/gapless/fixtures"))
    parser.add_argument("--reference", type=Path, help="optional unencoded WAV of the full sequence")
    arguments = parser.parse_args()
    generate(arguments.output, arguments.reference)
