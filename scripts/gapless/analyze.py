"""Read Chromium's stereo float32le PulseAudio monitor captures and PoC JSON."""
import argparse
from array import array
import json
import math
from pathlib import Path
from statistics import median
import sys

WINDOW_MS = 5
PILOT_GATE = 0.05
SILENCE_GATE = 10 ** (-55 / 20)


def db(value):
    return round(20 * math.log10(value), 2) if value > 0 else None


def profile(path, reference, output_gain):
    rate = reference["sampleRate"]
    size = rate * WINDOW_MS // 1000
    frequencies = [*reference["pilots"], reference["carrierHz"]]
    basis = []
    for hz in frequencies:
        angle = [math.tau * hz * frame / rate for frame in range(size)]
        basis.append(([math.sin(value) for value in angle], [math.cos(value) for value in angle]))
    windows = []
    with path.open("rb") as capture:
        while chunk := capture.read(size * 2 * 4):
            if len(chunk) < size * 2 * 4:
                break
            stereo = array("f", chunk)
            if sys.byteorder != "little":
                stereo.byteswap()
            samples = stereo[::2]
            amplitudes = [
                2 / size * math.hypot(sum(map(multiply, samples, sine)),
                                      sum(map(multiply, samples, cosine)))
                for sine, cosine in basis
            ]
            pilots = [value / (reference["pilotLevel"] * output_gain) for value in amplitudes[:-1]]
            peak = max(map(abs, stereo))
            rms = math.sqrt(sum(value * value for value in samples) / size)
            windows.append((pilots, amplitudes[-1], peak, rms))
    return windows


def multiply(left, right):
    return left * right


def spans(flags, minimum_windows=1):
    ranges = []
    start = None
    for index, active in enumerate([*flags, False]):
        if active and start is None:
            start = index
        if not active and start is not None:
            if index - start >= minimum_windows:
                ranges.append((start, index))
            start = None
    return ranges


def marker_ranges(windows, count):
    markers = []
    for pilot in range(count):
        candidates = spans([row[0][pilot] >= PILOT_GATE for row in windows], 6)
        merged = []
        for start, end in candidates:
            # Count interruptions within a track. Repeated copies of the same
            # pilot start more than 6 s after the previous copy ends.
            if merged and start - merged[-1][1] <= 1000 // WINDOW_MS:
                start, _ = merged.pop()
            merged.append((start, end))
        markers.extend((start, end, pilot) for start, end in merged if end - start >= 250 // WINDOW_MS)
    return sorted(markers)


def envelope(windows, outgoing, incoming, curve):
    early, late = [], []
    for offset, (pilots, _, _, _) in enumerate(windows):
        out_gain, in_gain = pilots[outgoing], pilots[incoming]
        if min(out_gain, in_gain) < 0.1:
            continue
        if curve == "equal-power":
            progress = math.atan2(in_gain, out_gain) / (math.pi / 2)
        else:
            progress = in_gain / (in_gain + out_gain)
        if 0.2 <= progress <= 0.35:
            early.append((offset, progress))
        if 0.65 <= progress <= 0.8:
            late.append((offset, progress))
    if len(early) < 3 or len(late) < 3:
        return None
    early_time, early_gain = (median(values) for values in zip(*early))
    late_time, late_gain = (median(values) for values in zip(*late))
    if early_time >= late_time:
        return None
    return round((late_time - early_time) * WINDOW_MS / (late_gain - early_gain), 1)


def summarize(path, reference):
    report = json.loads(path.read_text())
    config = report["config"]
    fade = config["fade"]
    output_gain = 10 ** (config["headroom"] / 20) if fade else 1
    windows = profile(path.with_suffix(".f32le"), reference, output_gain)
    marker_count = len(reference["pilots"])
    markers = marker_ranges(windows, marker_count)
    expected_order = [index % marker_count for index in range(config["tracks"])]
    ordered = [pilot for _, _, pilot in markers] == expected_order
    boundaries = []
    tracks = []
    gate_fraction = PILOT_GATE
    if config["curve"] == "equal-power":
        gate_fraction = math.asin(PILOT_GATE) / (math.pi / 2)

    if ordered:
        for index, (start, end, pilot) in enumerate(markers):
            active = sum(row[0][pilot] >= PILOT_GATE for row in windows[start:end]) * WINDOW_MS
            edges = int(index > 0) + int(index + 1 < len(markers))
            expected = reference["seconds"] * 1000 - edges * fade * 1000 * gate_fraction
            tracks.append({
                "activeMs": active,
                "dropoutMs": (end - start) * WINDOW_MS - active,
                "contentDeficitMs": round(max(0, expected - active), 1),
                "contentExcessMs": round(max(0, active - expected), 1),
            })
        for (_, end, outgoing), (incoming_start, _, incoming) in zip(markers, markers[1:]):
            gap = (incoming_start - end) * WINDOW_MS
            middle = windows[(end + incoming_start) // 2]
            interior = windows[min(end, incoming_start):max(end, incoming_start)]
            measure = {
                "gapMs": max(0, gap),
                "overlapMs": max(0, -gap),
                "silenceMs": sum(row[3] <= SILENCE_GATE for row in interior) * WINDOW_MS if gap > 0 else 0,
            }
            if fade:
                measure.update({
                    "fadeMs": envelope(interior, outgoing, incoming, config["curve"]) if gap < 0 else None,
                    "midCarrierDbfs": db(middle[1]) if gap < 0 else None,
                    "overlapPeakDbfs": db(max(row[2] for row in interior)) if gap < 0 else None,
                })
            boundaries.append(measure)

    events = report["events"]
    decoded = [event for event in events if event["event"] == "decoded"]
    commits = [event for event in events if event["event"] == "commit"]
    planned = [event for event in events if event["event"] == "fade"]
    return {
        "case": path.stem,
        "config": config,
        "browser": report["browserVersion"],
        "state": report["state"],
        "validPilotOrder": ordered,
        "detectedTracks": len(markers),
        "commits": len(commits),
        "hiddenCommits": sum(event["visibility"] == "hidden" for event in commits),
        "measurement": report["measurement"],
        "fixtureBytes": report["fixtureBytes"],
        "peakPcmBytes": max((event["livePcmBytes"] for event in decoded), default=0),
        "decodedFrames": sorted({event["frames"] for event in decoded}),
        "decodeRate": sorted({event["sampleRate"] for event in decoded}),
        "medianDecodeMs": round(median([event["ms"] for event in decoded]), 2) if decoded else None,
        "peakDbfs": db(max((row[2] for row in windows), default=0)),
        "fullScaleWindows": sum(row[2] >= 0.9999 for row in windows),
        "maxScheduledFadeErrorMs": round(1000 * max(
            (abs(event["seconds"] - event["requested"]) for event in planned), default=0), 1
        ) if planned else None,
        "deadlineMisses": [round(event["ms"], 2) for event in events if event["event"] == "deadline-miss"],
        "errors": [event["message"] for event in events if event["event"] == "error"],
        "tracks": tracks,
        "boundaries": boundaries,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path, nargs="+", help="JSON files with matching .f32le captures")
    parser.add_argument("--reference", type=Path,
                        default=Path("public/poc/gapless/fixtures/reference.json"))
    args = parser.parse_args()
    ref = json.loads(args.reference.read_text())
    print(json.dumps([summarize(path, ref) for path in sorted(args.inputs)], indent=2))
