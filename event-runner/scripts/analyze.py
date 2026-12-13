#!/usr/bin/env python3
"""
Bộ phân tích cấu trúc nhạc offline cho CSG event-runner Automix (theo automix-guide.md).
Tạo file `<ten_bai>.analysis.json` nằm cạnh file nhạc (BPM, Beat Grid, Downbeat, Phrases 16 beat, Key/Camelot, LUFS).

Cài đặt:
    pip install librosa numpy pyloudnorm soundfile

Chạy:
    python scripts/analyze.py "path/to/song1.mp3" "path/to/song2.mp3"
"""
import json
import sys
from pathlib import Path

import librosa
import numpy as np
import pyloudnorm as pyln

MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
CAMELOT_MAJOR = {
    'B': '1B', 'F#': '2B', 'C#': '3B', 'G#': '4B', 'D#': '5B', 'A#': '6B',
    'F': '7B', 'C': '8B', 'G': '9B', 'D': '10B', 'A': '11B', 'E': '12B'
}
CAMELOT_MINOR = {
    'G#': '1A', 'D#': '2A', 'A#': '3A', 'F': '4A', 'C': '5A', 'G': '6A',
    'D': '7A', 'A': '8A', 'E': '9A', 'B': '10A', 'F#': '11A', 'C#': '12A'
}

PHRASE_BEATS = 16  # 1 câu nhạc = 4 ô nhịp x 4 beat


def detect_key(y, sr):
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr).mean(axis=1)
    best = (-2.0, 'C', 'major')
    for i in range(12):
        for profile, mode in ((MAJOR, 'major'), (MINOR, 'minor')):
            corr = float(np.corrcoef(chroma, np.roll(profile, i))[0, 1])
            if corr > best[0]:
                best = (corr, NOTES[i], mode)
    _, note, mode = best
    camelot = CAMELOT_MAJOR[note] if mode == 'major' else CAMELOT_MINOR[note]
    return f"{note} {mode}", camelot


def analyze(path):
    y, sr = librosa.load(path, sr=22050, mono=True)
    duration = float(librosa.get_duration(y=y, sr=sr))

    # Beat grid
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr)
    bpm = float(np.atleast_1d(tempo)[0])
    # Chống lỗi half-time / double-time (automix-guide.md mục 5)
    while bpm > 0 and bpm < 80:
        bpm *= 2.0
    while bpm > 170:
        bpm /= 2.0
    beat_times = librosa.frames_to_time(beat_frames, sr=sr)

    # Năng lượng mỗi beat (chuẩn hóa 0..1)
    rms = librosa.feature.rms(y=y)[0]
    idx = np.clip(beat_frames, 0, len(rms) - 1)
    beat_energy = rms[idx] / (rms.max() + 1e-9)

    # Đoán downbeat: beat nào (0..3) có tiếng bass/kick mạnh nhất cứ mỗi 4 beat
    bass_env = librosa.onset.onset_strength(y=y, sr=sr, fmax=150)
    bidx = np.clip(beat_frames, 0, len(bass_env) - 1)
    offset = int(np.argmax([bass_env[bidx[k::4]].mean() for k in range(4)])) if len(bidx) >= 4 else 0

    # Câu nhạc: mỗi 16 beat tính từ downbeat
    phrases = []
    for b in range(offset, len(beat_times), PHRASE_BEATS):
        seg = beat_energy[b:b + PHRASE_BEATS]
        phrases.append({
            "time": float(beat_times[b]),
            "beat_index": int(b),
            "energy_after": float(seg.mean()) if len(seg) else 0.0,
        })

    key, camelot = detect_key(y, sr)
    lufs = float(pyln.Meter(sr).integrated_loudness(y))

    return {
        "file": Path(path).name,
        "duration": duration,
        "bpm": round(bpm, 1),
        "beats": [round(float(t), 3) for t in beat_times],
        "downbeat_offset": offset,
        "phrases": phrases,
        "key": key,
        "camelot": camelot,
        "lufs": round(lufs, 1),
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Cách dùng: python scripts/analyze.py <file_nhac_1.mp3> [file_nhac_2.mp3 ...]")
        sys.exit(1)
    for p in sys.argv[1:]:
        data = analyze(p)
        out = Path(p).with_suffix(".analysis.json")
        out.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"{data['file']}: {data['bpm']:.1f} BPM, {data['key']} ({data['camelot']}), {data['lufs']:.1f} LUFS")
