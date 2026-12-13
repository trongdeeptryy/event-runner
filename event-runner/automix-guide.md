# Hướng dẫn làm Automix mượt như Spotify

## 0. Ý tưởng cốt lõi

Automix "cứng" chuyển bài theo **giây** (ví dụ còn 10 giây thì fade). Automix "mượt" chuyển bài theo **cấu trúc nhạc**:

| Automix cứng | Automix mượt |
|---|---|
| Chuyển lúc còn N giây | Chuyển ở **đầu câu nhạc** (phrase) trong vùng outro |
| Fade theo giây | Fade theo **số beat** (16 / 32 beat) |
| Không quan tâm tempo | **Khớp tempo** (beatmatch) bài sau theo bài trước |
| Fade tuyến tính | **Equal-power crossfade** + **bass swap** + filter |
| Âm lượng mỗi bài khác nhau | **Chuẩn hóa loudness** (LUFS) |
| Không quan tâm tông | Ưu tiên cặp bài **hợp tông** (Camelot) |

Kiến trúc gồm 2 phần:

```
[File nhạc] --(Python, chạy trước 1 lần)--> [analysis.json]
                                                  |
[Player: Web Audio API / Electron] <---------------+
   - planTransition(): chọn điểm chuyển
   - scheduleTransition(): crossfade + bass swap
```

---

## 1. Phân tích bài hát (Python)

### Cài đặt

```bash
pip install librosa numpy pyloudnorm soundfile
```

### `analyze.py`

```python
import json
import sys
from pathlib import Path

import librosa
import numpy as np
import pyloudnorm as pyln

# Profile Krumhansl để đoán tông
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
CAMELOT_MAJOR = {'B': '1B', 'F#': '2B', 'C#': '3B', 'G#': '4B', 'D#': '5B', 'A#': '6B',
                 'F': '7B', 'C': '8B', 'G': '9B', 'D': '10B', 'A': '11B', 'E': '12B'}
CAMELOT_MINOR = {'G#': '1A', 'D#': '2A', 'A#': '3A', 'F': '4A', 'C': '5A', 'G': '6A',
                 'D': '7A', 'A': '8A', 'E': '9A', 'B': '10A', 'F#': '11A', 'C#': '12A'}

PHRASE_BEATS = 16  # 1 câu nhạc = 4 ô nhịp x 4 beat


def detect_key(y, sr):
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr).mean(axis=1)
    best = (-2, None, None)
    for i in range(12):
        for profile, mode in ((MAJOR, 'major'), (MINOR, 'minor')):
            corr = np.corrcoef(chroma, np.roll(profile, i))[0, 1]
            if corr > best[0]:
                best = (corr, NOTES[i], mode)
    _, note, mode = best
    camelot = CAMELOT_MAJOR[note] if mode == 'major' else CAMELOT_MINOR[note]
    return f"{note} {mode}", camelot


def analyze(path):
    y, sr = librosa.load(path, sr=22050, mono=True)
    duration = librosa.get_duration(y=y, sr=sr)

    # Beat grid
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr)
    bpm = float(np.atleast_1d(tempo)[0])
    beat_times = librosa.frames_to_time(beat_frames, sr=sr)

    # Năng lượng mỗi beat (chuẩn hóa 0..1)
    rms = librosa.feature.rms(y=y)[0]
    idx = np.clip(beat_frames, 0, len(rms) - 1)
    beat_energy = rms[idx] / (rms.max() + 1e-9)

    # Đoán downbeat: beat nào (0..3) có tiếng bass/kick mạnh nhất cứ mỗi 4 beat
    bass_env = librosa.onset.onset_strength(y=y, sr=sr, fmax=150)
    bidx = np.clip(beat_frames, 0, len(bass_env) - 1)
    offset = int(np.argmax([bass_env[bidx[k::4]].mean() for k in range(4)]))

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
        "duration": float(duration),
        "bpm": bpm,
        "beats": [float(t) for t in beat_times],
        "downbeat_offset": offset,
        "phrases": phrases,
        "key": key,
        "camelot": camelot,
        "lufs": lufs,
    }


if __name__ == "__main__":
    for p in sys.argv[1:]:
        data = analyze(p)
        out = Path(p).with_suffix(".analysis.json")
        out.write_text(json.dumps(data, indent=1), encoding="utf-8")
        print(f"{data['file']}: {data['bpm']:.1f} BPM, {data['key']} ({data['camelot']}), {data['lufs']:.1f} LUFS")
```

Chạy:

```bash
python analyze.py songs/*.mp3
```

Mỗi bài sẽ có thêm file `ten_bai.analysis.json`.

> **Nâng cấp độ chính xác:** `librosa` đoán downbeat chưa thật chuẩn. Khi đã chạy ổn, thay phần downbeat bằng `madmom` (`DBNDownBeatTrackingProcessor`) để bắt đầu ô nhịp chính xác hơn nhiều.

---

## 2. Player + Transition engine (JavaScript / Web Audio API)

Chạy được trong trình duyệt hoặc Electron. Mỗi bài là một "deck":

```
source -> trim (chuẩn LUFS) -> lowshelf (bass) -> highpass (filter) -> fader -> master
```

### `automix.js`

```js
const ctx = new AudioContext();
const master = ctx.createGain();
master.connect(ctx.destination);
const TARGET_LUFS = -14;

// ---------- Tải bài ----------
async function loadTrack(audioUrl, analysisUrl) {
  const [buffer, an] = await Promise.all([
    fetch(audioUrl).then(r => r.arrayBuffer()).then(b => ctx.decodeAudioData(b)),
    fetch(analysisUrl).then(r => r.json()),
  ]);
  return { buffer, an };
}

// ---------- Tạo deck ----------
function createDeck(track) {
  const src = ctx.createBufferSource();
  src.buffer = track.buffer;

  const trim = ctx.createGain();
  trim.gain.value = Math.min(2, Math.pow(10, (TARGET_LUFS - track.an.lufs) / 20));

  const low = ctx.createBiquadFilter();
  low.type = 'lowshelf';
  low.frequency.value = 200;

  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 10;

  const fader = ctx.createGain();
  src.connect(trim).connect(low).connect(hp).connect(fader).connect(master);

  return { an: track.an, src, trim, low, hp, fader, startCtx: 0, offset: 0, rate: 1 };
}

// Vị trí p (giây trong bài) sẽ phát vào thời điểm nào của AudioContext
function realTime(deck, pos) {
  return deck.startCtx + (pos - deck.offset) / deck.rate;
}

// ---------- Độ hợp tông (Camelot) ----------
function camelotCompat(a, b) {
  const na = parseInt(a), nb = parseInt(b);
  const la = a.slice(-1), lb = b.slice(-1);
  if (a === b) return 1;
  if (na === nb) return 0.9;                       // 8A <-> 8B
  const diff = Math.min((na - nb + 12) % 12, (nb - na + 12) % 12);
  if (la === lb && diff === 1) return 0.9;         // 8A <-> 9A
  return 0.3;
}

// ---------- Lên kế hoạch chuyển bài ----------
function planTransition(deckA, trackB) {
  const a = deckA.an, b = trackB.an;

  // Khớp tempo nếu lệch <= 4% (playbackRate sẽ làm đổi cao độ nhẹ)
  let rateB = (a.bpm * deckA.rate) / b.bpm;
  const beatmatch = Math.abs(1 - rateB) <= 0.04;
  if (!beatmatch) rateB = 1;

  // Độ dài transition tính bằng beat
  const keyOk = camelotCompat(a.camelot, b.camelot) >= 0.9;
  const L = !beatmatch ? 8 : keyOk ? 32 : 16;

  // Chọn đầu câu nhạc trong 40% cuối bài, năng lượng thấp nhất (thường là outro)
  const cands = a.phrases.filter(
    p => p.time >= a.duration * 0.6 && p.beat_index + L < a.beats.length
  );
  let out;
  if (cands.length) {
    out = cands.reduce((m, p) => (p.energy_after < m.energy_after ? p : m));
  } else {
    const i = Math.max(0, a.beats.length - L - 1);
    out = { time: a.beats[i], beat_index: i };
  }

  // Bài B vào ở downbeat đầu tiên (đầu intro)
  const mixInPos = b.phrases.length ? b.phrases[0].time : 0;

  return {
    T0: realTime(deckA, out.time),
    Tmid: realTime(deckA, a.beats[out.beat_index + L / 2]),
    T1: realTime(deckA, a.beats[out.beat_index + L]),
    mixInPos, rateB, beatmatch, L,
  };
}

// ---------- Đường cong equal-power ----------
function equalPower(n, fadeIn) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    c[i] = fadeIn ? Math.sin(x * Math.PI / 2) : Math.cos(x * Math.PI / 2);
  }
  return c;
}

// ---------- Thực hiện chuyển bài ----------
function scheduleTransition(deckA, trackB, plan) {
  const B = createDeck(trackB);
  B.rate = plan.rateB;
  B.offset = plan.mixInPos;
  B.startCtx = plan.T0;
  B.src.playbackRate.value = plan.rateB;
  B.fader.gain.value = 0;

  const dur = plan.T1 - plan.T0;
  deckA.fader.gain.setValueCurveAtTime(equalPower(128, false), plan.T0, dur);
  B.fader.gain.setValueCurveAtTime(equalPower(128, true), plan.T0, dur);

  if (plan.beatmatch) {
    // Bass swap đúng downbeat giữa transition: A mất bass, B có bass
    B.low.gain.value = -30;
    deckA.low.gain.setValueAtTime(0, plan.Tmid - 0.03);
    deckA.low.gain.linearRampToValueAtTime(-30, plan.Tmid);
    B.low.gain.setValueAtTime(-30, plan.Tmid - 0.03);
    B.low.gain.linearRampToValueAtTime(0, plan.Tmid);

    // Filter sweep cho bài A ở nửa sau
    deckA.hp.frequency.setValueAtTime(10, plan.Tmid);
    deckA.hp.frequency.exponentialRampToValueAtTime(800, plan.T1);
  }

  B.src.start(plan.T0, plan.mixInPos);
  deckA.src.stop(plan.T1 + 0.05);
  return B;
}

// ---------- Phát cả hàng đợi ----------
const waitUntil = t => new Promise(r => {
  const tick = () => (ctx.currentTime >= t ? r() : setTimeout(tick, 500));
  tick();
});

async function playQueue(items) {
  // items: [{ audio: 'a.mp3', analysis: 'a.analysis.json' }, ...]
  await ctx.resume();
  let deck = createDeck(await loadTrack(items[0].audio, items[0].analysis));
  deck.startCtx = ctx.currentTime + 0.1;
  deck.src.start(deck.startCtx, 0);

  for (let i = 1; i < items.length; i++) {
    const next = await loadTrack(items[i].audio, items[i].analysis);
    const plan = planTransition(deck, next);
    deck = scheduleTransition(deck, next, plan);
    await waitUntil(plan.T1); // chuyển xong mới tải bài kế (đỡ tốn RAM)
  }
}
```

### Dùng thử

```html
<button id="play">Play</button>
<script src="automix.js"></script>
<script>
  document.getElementById('play').onclick = () => playQueue([
    { audio: 'songs/a.mp3', analysis: 'songs/a.analysis.json' },
    { audio: 'songs/b.mp3', analysis: 'songs/b.analysis.json' },
    { audio: 'songs/c.mp3', analysis: 'songs/c.analysis.json' },
  ]);
</script>
```

> Trình duyệt bắt buộc phải có thao tác người dùng (click) mới cho phát âm thanh, nên cần nút Play.

---

## 3. Sắp thứ tự bài (cho giống Spotify hơn)

Trước khi phát, sắp hàng đợi theo "điểm hợp nhau" giữa bài đang phát và các bài còn lại, chọn bài có điểm cao nhất (thuật toán tham lam):

```js
function score(a, b) {
  const bpmDiff = Math.abs(1 - a.bpm / b.bpm);
  const bpmScore = Math.max(0, 1 - bpmDiff / 0.08);
  return 0.6 * bpmScore + 0.4 * camelotCompat(a.camelot, b.camelot);
}
```

---

## 4. Thứ tự làm đề xuất

1. Chạy `analyze.py`, mở vài file JSON, kiểm tra BPM có đúng không (so với app DJ hoặc tự đếm).
2. Làm `playQueue` với **2 bài cùng BPM** trước, nghe xem transition có rơi đúng đầu câu nhạc không.
3. Thêm bass swap + filter, so sánh trước/sau.
4. Thử 2 bài lệch BPM vài %, kiểm tra beatmatch.
5. Thêm sắp thứ tự bài.

## 5. Lỗi thường gặp và cách chỉnh

| Hiện tượng | Nguyên nhân | Cách sửa |
|---|---|---|
| Hai bài nghe "đá" nhau, beat lệch | Downbeat đoán sai | Dùng `madmom` cho downbeat |
| BPM ra gấp đôi / một nửa | librosa nhầm half/double time | Nếu BPM < 80 thì x2, > 170 thì /2 (tùy thể loại) |
| Tiếng trầm bị đục, ù | Hai bass chồng nhau | Kiểm tra bass swap, tăng mức cắt lên -40 dB |
| Giọng hát hai bài đè nhau | Chọn điểm mix-in có vocal | Tách vocal bằng `demucs`, chọn đoạn ít vocal |
| Bài sau to/nhỏ đột ngột | Chưa chuẩn LUFS | Kiểm tra giá trị `lufs` và `trim` |
| Cao độ bài sau bị lệch | `playbackRate` đổi cả pitch | Dùng `soundtouchjs` hoặc Rubber Band (key lock) |
| Bài quá ngắn, T0 đã trôi qua | Bài < ~1 phút | Nếu `plan.T0 < ctx.currentTime + 1` thì fade ngắn ngay |

## 6. Nâng cấp sau này

- **Key lock**: dùng `soundtouchjs` (AudioWorklet) để đổi tempo không đổi cao độ, cho phép beatmatch lệch tới ~8%.
- **Phát hiện vocal**: chạy `demucs` tách stem, lưu thêm `vocal_energy` theo câu nhạc, tránh chồng vocal.
- **Nhiều kiểu transition**: echo-out, cắt ngang (cut) ở drop, loop 4 beat khi chờ.
- **Tempo ramp**: thay vì giữ `rateB` cả bài, kéo dần về tốc độ gốc sau transition (cần tính lại vị trí phát).
