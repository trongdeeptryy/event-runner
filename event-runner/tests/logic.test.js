/**
 * Bộ kiểm thử tự động cho logic thuần & DSP của EVENT RUNNER (dùng node:test)
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const logic = require('../src/shared/logic');
const pathUtils = require('../src/shared/path-utils');

/**
 * Sinh tín hiệu bass giả lập gồm các cú kick 60 Hz tắt dần + nhiễu nền
 */
function generateKickSignal({
  sampleRate = 48000,
  durationSec = 1.6,
  kickTimesSec = [],
  kickGain = 0.65,
  noiseGain = 0.02,
  gainFn = null
}) {
  const totalSamples = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(totalSamples);
  // Bộ sinh nhiễu giả ngẫu nhiên tất định (LCG)
  let seed = 1337;
  for (let i = 0; i < totalSamples; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    const t = i / sampleRate;
    const mult = typeof gainFn === 'function' ? gainFn(t) : 1.0;

    // Nhiễu nền trầm nhẹ + tiếng ù bass liên tục nhỏ
    let val = noiseGain * (0.5 * white + 0.5 * Math.sin(2 * Math.PI * 45 * t));

    for (let k = 0; k < kickTimesSec.length; k++) {
      const dt = t - kickTimesSec[k];
      if (dt >= 0 && dt < 0.085) {
        const attack = Math.min(1, dt / 0.0025);
        const env = attack * Math.exp(-dt / 0.032);
        val += kickGain * env * Math.sin(2 * Math.PI * 60 * dt);
      }
    }
    out[i] = val * mult;
  }
  return out;
}

/** Đưa mảng mẫu qua createOnsetDetector theo từng block 128 mẫu */
function runDetectorOnSignal(signal, detector, sampleRate = 48000, blockSize = 128) {
  const beats = [];
  for (let offset = 0; offset + blockSize <= signal.length; offset += blockSize) {
    const block = signal.subarray(offset, offset + blockSize);
    const timeSec = (offset + blockSize) / sampleRate;
    const res = detector.processBlock(block, timeSec);
    if (res) beats.push(res);
  }
  return beats;
}

test('createOnsetDetector (Tiêu chí 1): 8 cú kick 60 Hz cách nhau 120 ms + nhiễu nền -> bắt >= 7/8 và <= 1 beat sai', () => {
  const kickTimes = Array.from({ length: 8 }, (_, i) => 0.25 + i * 0.12);
  const signal = generateKickSignal({ durationSec: 1.5, kickTimesSec: kickTimes });
  const detector = logic.createOnsetDetector({
    sampleRate: 48000,
    blockSize: 128,
    sens: 6,
    minIntervalMs: 100
  });

  const beats = runDetectorOnSignal(signal, detector);
  let matched = 0;
  let falseBeats = 0;
  const usedKicks = new Set();

  for (const b of beats) {
    assert.ok(b.k >= 0.35 && b.k <= 1, 'Cường độ k_beat phải nằm trong [0.35, 1]');
    const idx = kickTimes.findIndex((kt, j) => !usedKicks.has(j) && Math.abs(b.t - kt) <= 0.03);
    if (idx >= 0) {
      usedKicks.add(idx);
      matched++;
    } else {
      falseBeats++;
    }
  }

  assert.ok(matched >= 7, `Kỳ vọng bắt >= 7/8 kick, thực tế bắt được ${matched}/8`);
  assert.ok(falseBeats <= 1, `Kỳ vọng <= 1 beat sai, thực tế có ${falseBeats}`);
});

test('createOnsetDetector (Tiêu chí 2): 8 cú kick 60 Hz cách nhau 90 ms (preset Remix bass nhanh) -> bắt >= 6/8', () => {
  const kickTimes = Array.from({ length: 8 }, (_, i) => 0.25 + i * 0.09);
  const signal = generateKickSignal({ durationSec: 1.2, kickTimesSec: kickTimes });
  const preset = logic.BASS_PRESETS['Remix bass nhanh'];
  const detector = logic.createOnsetDetector({
    sampleRate: 48000,
    blockSize: 128,
    sens: preset.sens,
    minIntervalMs: preset.minInterval
  });

  const beats = runDetectorOnSignal(signal, detector);
  let matched = 0;
  const usedKicks = new Set();
  for (const b of beats) {
    const idx = kickTimes.findIndex((kt, j) => !usedKicks.has(j) && Math.abs(b.t - kt) <= 0.03);
    if (idx >= 0) {
      usedKicks.add(idx);
      matched++;
    }
  }

  assert.ok(matched >= 6, `Kỳ vọng bắt >= 6/8 kick 90 ms, thực tế bắt được ${matched}/8`);
});

test('createOnsetDetector (Tiêu chí 3): sóng sin 80 Hz biên độ không đổi -> 0 beat', () => {
  const sampleRate = 48000;
  const totalSamples = sampleRate * 2;
  const signal = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    signal[i] = 0.5 * Math.sin(2 * Math.PI * 80 * (i / sampleRate));
  }

  const detector = logic.createOnsetDetector({ sampleRate, blockSize: 128, sens: 6, minIntervalMs: 100 });
  const beats = runDetectorOnSignal(signal, detector, sampleRate, 128);
  assert.equal(beats.length, 0, `Sóng sin 80 Hz đều phải cho 0 beat, thực tế: ${beats.length}`);
});

test('createOnsetDetector (Tiêu chí 4): đổi âm lượng +/- 12 dB giữa chừng -> số beat lệch <= 15%', () => {
  // 20 cú kick đoạn chuẩn (0.2s..3.0s) và 20 cú kick đoạn giảm -12 dB (3.4s..6.2s)
  const kicksA = Array.from({ length: 20 }, (_, i) => 0.25 + i * 0.14);
  const kicksB = Array.from({ length: 20 }, (_, i) => 3.5 + i * 0.14);
  const allKicks = [...kicksA, ...kicksB];

  // Đoạn sau đổi âm lượng -12 dB (hệ số biên độ = 10^(-12/20) ≈ 0.251)
  const signalDrop = generateKickSignal({
    durationSec: 6.6,
    kickTimesSec: allKicks,
    kickGain: 0.8,
    noiseGain: 0.02,
    gainFn: (t) => (t >= 3.3 ? 0.251 : 1.0)
  });

  const detDrop = logic.createOnsetDetector({ sampleRate: 48000, blockSize: 128, sens: 6, minIntervalMs: 100 });
  const beatsDrop = runDetectorOnSignal(signalDrop, detDrop);
  const countA = beatsDrop.filter((b) => b.t < 3.2).length;
  const countB = beatsDrop.filter((b) => b.t >= 3.4).length;

  assert.ok(countA >= 18, `Đoạn gốc phải bắt >= 18/20 beat, thực tế: ${countA}`);
  const diffRatio = Math.abs(countA - countB) / countA;
  assert.ok(diffRatio <= 0.15, `Chênh lệch sau -12 dB là ${(diffRatio * 100).toFixed(1)}% (> 15%)`);
});

test('BpmBeatTracker: bù trễ 0.04s và phát nhịp đúng theo BPM', () => {
  const tracker = new logic.BpmBeatTracker(0.04);
  const times = [0.0, 0.2, 0.45, 0.47, 0.7, 0.95, 0.97];
  const hits = [];
  for (const t of times) {
    const r = tracker.step(t, 120, 0);
    if (r.isBeat) hits.push(t);
  }
  assert.deepEqual(hits, [0.0, 0.47, 0.97]);
});

test('calculateTapBpm: tính BPM chuẩn và bỏ qua khoảng nghỉ > 2 giây', () => {
  const taps = [100, 600, 4100, 4600, 5100, 5600];
  assert.equal(logic.calculateTapBpm(taps), 120);
  assert.equal(logic.calculateTapBpm([1000]), null);
});

test('calculateOverscanScale: tính đủ cả beat shake lẫn rung nền liên tục chống lộ viền', () => {
  const baseOnly = logic.calculateOverscanScale(20, 2, 1920, 1080);
  const expectedBase = 1 + (20 * 2.4) / 1080 + 2 * 0.03;
  assert.ok(Math.abs(baseOnly - expectedBase) < 1e-9);

  const withIdle = logic.calculateOverscanScale(14, 1.2, 1920, 1080, {
    idleOn: true,
    idleAmp: 4,
    idleCouple: 0.9,
    idleRot: 0.35,
    idleBreath: 0.45
  });
  const expectedIdle =
    1 +
    (2.4 * (14 + 4 * (1 + 0.9 + 0.8))) / 1080 +
    0.03 * (1.2 + 0.35) +
    0.45 / 100;
  assert.ok(Math.abs(withIdle - expectedIdle) < 1e-9);
  assert.ok(withIdle > baseOnly);
});

test('pickNextBeatAngle & calculateEffectiveDecay: góc cách >= 60 độ và decay không chồng animation', () => {
  let prev = 0.5;
  for (let i = 0; i < 50; i++) {
    const next = logic.pickNextBeatAngle(prev);
    let diff = Math.abs(next - prev) % (Math.PI * 2);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    assert.ok(diff >= Math.PI / 3 - 1e-9, `Khoảng cách góc phải >= 60 độ, thực tế: ${(diff * 180 / Math.PI).toFixed(1)}°`);
    prev = next;
  }

  assert.equal(logic.calculateEffectiveDecay(220, 100), 90);
  assert.equal(logic.calculateEffectiveDecay(220, 50), 60);
  assert.equal(logic.calculateEffectiveDecay(140, 400), 140);
});

test('path-utils: chuyển đường dẫn tiếng Việt, dấu cách, ký tự đặc biệt sang file:// URL', () => {
  const winPath = 'C:\\Show Sự Kiện\\Nhạc & Hình\\01 Khai Mạc #1 (100%).mp4';
  const url = pathUtils.toSafeFileUrl(winPath);
  assert.ok(url.startsWith('file:///'));
  assert.ok(url.includes('%20'));
  assert.ok(url.includes('%23'));
  assert.ok(url.includes('%25'));

  const projFile = path.join('D:', 'Event2026', 'show.json');
  const relUrl = pathUtils.toSafeFileUrl('./show_media/nen.mp4', projFile);
  assert.ok(relUrl.endsWith('/Event2026/show_media/nen.mp4'));
});

test('validateAndMigrateProject (Tiêu chí 8): mở dự án cũ không có trường idle*, bassLow, motion vẫn bình thường', () => {
  const legacyProject = {
    version: 1,
    cues: [
      {
        id: 'legacy-1',
        name: 'Khai mạc cũ',
        aud: 'nhac.mp3',
        fx: { on: true, src: 'auto', scale: 8, shake: 15, step: true }
      },
      {
        id: 'legacy-1',
        vis: 'hinh.png'
      }
    ]
  };
  const res = logic.validateAndMigrateProject(legacyProject);
  assert.equal(res.ok, true);
  assert.equal(res.project.cues.length, 2);
  assert.notEqual(res.project.cues[0].id, res.project.cues[1].id);

  const fx0 = res.project.cues[0].fx;
  assert.equal(fx0.motion, 'step');
  assert.equal(fx0.idleOn, true);
  assert.equal(fx0.bassLow, 35);
  assert.equal(fx0.bassHigh, 150);
  assert.equal(fx0.delayMs, 50);
  assert.equal(fx0.minInterval, 100);
  assert.equal(fx0.idleStyle, 'smooth');
  // Mặc định mọi cue (kể cả dự án cũ) tự động tắt nhạc khi chuyển sang cue không có nhạc (keepAudio = false)
  assert.equal(res.project.cues[1].keepAudio, false);
  assert.equal(res.project.cues[1].stop, true);
  // Mặc định video cũ chưa có vvol sẽ tự bật tiếng gốc video (vsound = true, vvol = 100)
  const videoCue = logic.normalizeCue({ name: 'Clip intro', vis: 'C:/show/intro.mp4', vsound: false });
  assert.equal(videoCue.vsound, true);
  assert.equal(videoCue.vvol, 100);
  // Nhưng nếu đã có vvol (người dùng chủ động gạt OFF tiếng gốc video) thì giữ đúng vsound = false
  const mutedVideoCue = logic.normalizeCue({ name: 'Clip tắt tiếng', vis: 'C:/show/bg.mp4', vsound: false, vvol: 80 });
  assert.equal(mutedVideoCue.vsound, false);
  assert.equal(mutedVideoCue.vvol, 80);
  // Hỗ trợ nguồn beat trực tiếp từ Mixer / DJ ('ext') và tiếng video đang phát ('video'), nâng cấp dự án cũ lên đủ 6 nút SFX vuông kèm phím mặc định F1..F6
  const djCue = logic.normalizeCue({ name: 'DJ Set', vis: 'C:/show/dj-bg.mp4', fx: { on: true, src: 'ext' } });
  assert.equal(djCue.fx.src, 'ext');
  const videoFxCue = logic.normalizeCue({ name: 'MV Nhạc', vis: 'C:/show/mv.mp4', fx: { on: true, src: 'video' } });
  assert.equal(videoFxCue.fx.src, 'video');
  assert.equal(res.project.sfxPads.length, 6);
  assert.equal(res.project.sfxPads[0].hotkey, 'F1');
  assert.equal(res.project.sfxPads[0].hotkeyLabel, 'F1');
  assert.equal(res.project.sfxPads[5].hotkey, 'F6');
  assert.equal(res.project.sfxPads[5].hotkeyLabel, 'F6');

  // Giữ nguyên phím tắt tùy chỉnh do người dùng đã cài đặt (ví dụ F2 = Thổi kèn, hoặc gỡ phím = '')
  const customPads = logic.createDefaultSfxPads([
    { id: 'sfx-1', name: 'Vỗ tay', hotkey: '', hotkeyLabel: '---' },
    { id: 'sfx-2', name: 'Thổi kèn', hotkey: 'F1', hotkeyLabel: 'F1' }
  ]);
  assert.equal(customPads[0].hotkey, '');
  assert.equal(customPads[0].hotkeyLabel, '---');
  assert.equal(customPads[1].name, 'Thổi kèn');
  assert.equal(customPads[1].hotkey, 'F1');
  assert.equal(customPads[1].hotkeyLabel, 'F1');
});

test('pickBestDisplay: ưu tiên màn phụ theo ID, theo kích thước và fallback cửa sổ thử', () => {
  const single = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];
  const s1 = logic.pickBestDisplay(single, 1, {});
  assert.equal(s1.mode, 'preview-window');
  assert.equal(s1.display.id, 1);

  const dual = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 720 } },
    { id: 3, bounds: { x: 3200, y: 0, width: 3840, height: 2160 } }
  ];
  const byId = logic.pickBestDisplay(dual, 1, { lastDisplayId: 3 });
  assert.equal(byId.display.id, 3);

  const bySize = logic.pickBestDisplay(dual, 1, {
    lastDisplayId: 999,
    lastDisplaySize: { width: 3840, height: 2160 }
  });
  assert.equal(bySize.display.id, 3);
});

test('runPreflightAnalysis: phát hiện file mất, đuôi rủi ro codec, LED đóng, âm lượng 0', () => {
  const project = {
    version: 1,
    cues: [
      logic.createDefaultCue({
        name: 'Clip lỗi',
        vis: 'C:/show/video.mov',
        aud: 'C:/show/missing.mp3',
        vol: 0
      })
    ]
  };
  const report = logic.runPreflightAnalysis(project, {
    ledOpen: false,
    masterVol: 0,
    fileExistsMap: { 'C:/show/video.mov': true, 'C:/show/missing.mp3': false }
  });

  assert.equal(report.ok, false);
  assert.ok(report.errorCount >= 2);
  assert.ok(report.warningCount >= 3);
});

test('buildCuesFromMediaPaths: tự phân loại Ảnh, Video, Nhạc khi kéo thả hàng loạt vào Danh sách Cue', () => {
  const { cues, ignoredPaths } = logic.buildCuesFromMediaPaths([
    'D:\\Media\\01_Backdrop_Chinh.png',
    'D:\\Media\\02_Intro_KhaiMac.mp4',
    'D:\\Media\\03_Nhac_Nen_Remix.mp3',
    'D:\\Media\\tai_lieu_kich_ban.docx'
  ]);

  assert.equal(cues.length, 3);
  assert.equal(ignoredPaths.length, 1);

  assert.equal(cues[0].name, '01_Backdrop_Chinh');
  assert.equal(cues[0].vis, 'D:\\Media\\01_Backdrop_Chinh.png');
  assert.equal(cues[0].aud, null);

  assert.equal(cues[1].name, '02_Intro_KhaiMac');
  assert.equal(cues[1].vis, 'D:\\Media\\02_Intro_KhaiMac.mp4');
  assert.equal(cues[1].vsound, true);
  assert.equal(cues[1].vvol, 100);

  assert.equal(cues[2].name, '03_Nhac_Nen_Remix');
  assert.equal(cues[2].aud, 'D:\\Media\\03_Nhac_Nen_Remix.mp3');
  assert.equal(cues[2].vis, null);
});

test('v3.0 Pro schema & helpers: constants, factories, VJ Deck A pre-population, DMX fixtures & AudioWorklet purity', () => {
  assert.equal(logic.TRANSITION_TYPES.length, 12);
  assert.ok(logic.TRANSITION_TYPES.includes('flash-cut'));
  assert.equal(logic.BLEND_MODES.length, 9);
  assert.equal(logic.LED_STROBE_MODES.length, 8);
  assert.equal(logic.VJ_GENERATORS.length, 6);

  for (const key of ['white', 'cyber', 'fire', 'rainbow', 'gala', 'ice', 'custom']) {
    assert.ok(logic.LED_PALETTES[key]);
    assert.ok(typeof logic.LED_PALETTES[key].name === 'string');
    assert.ok(Array.isArray(logic.LED_PALETTES[key].colors) && logic.LED_PALETTES[key].colors.length > 0);
  }

  for (const presetName of ['Club Drop', 'EDM Strobe', 'Viền Sân Khấu', 'Chớp 4 Góc', 'Equalizer LED', 'Gala Nhẹ', 'Âm bản Kick']) {
    const p = logic.LED_STROBE_PRESETS[presetName];
    assert.ok(p, `Thiếu preset ${presetName}`);
    const normalized = logic.createDefaultLedSync(p);
    assert.equal(normalized.mode, p.mode);
  }

  // Color helpers
  assert.deepEqual(logic.hexToRgb('#00d2ff'), { r: 0, g: 210, b: 255 });
  assert.deepEqual(logic.hexToRgb('#f0a'), { r: 255, g: 0, b: 170 });
  assert.deepEqual(logic.hexToRgb('bad-hex'), { r: 0, g: 0, b: 0 });
  assert.deepEqual(logic.resolvePaletteColors({ palette: 'custom', colorA: '#112233', colorB: '#445566' }), ['#112233', '#445566']);

  // VJ Deck default structure (3 decks x 3 layers x 4 columns)
  const vj = logic.createDefaultVjDeck();
  assert.equal(vj.activeDeckIndex, 0);
  assert.equal(vj.layers.length, 3);
  assert.equal(vj.decks.length, 3);
  assert.equal(vj.decks[0][1][0].generator, 'cyber-grid');
  assert.equal(vj.decks[0][1][1].generator, 'plasma-wave');
  assert.equal(vj.decks[0][1][2].kind, 'empty');
  assert.deepEqual(vj.decks[0][2].map((c) => c.generator), ['laser-beams', 'strobe-matrix', 'pulse-rings', 'spectrum-bars']);

  // VJ Deck clip vsound default & override
  const vjWithVideo = logic.createDefaultVjDeck({
    decks: [
      [[{ id: 'c-v1', kind: 'video', path: 'C:/show/loop.mp4' }, { id: 'c-v2', kind: 'video', path: 'C:/show/mute.mp4', vsound: false }]]
    ]
  });
  assert.equal(vjWithVideo.decks[0][0][0].vsound, true);
  assert.equal(vjWithVideo.decks[0][0][1].vsound, false);

  // Default 8 DMX Par LEDs on channels 1,5,9,13,17,21,25,29
  const dmx = logic.createDefaultDmxConfig();
  assert.deepEqual(dmx.fixtures.map((f) => f.startChannel), [1, 5, 9, 13, 17, 21, 25, 29]);
  assert.ok(dmx.fixtures.every((f) => f.type === 'drgb'));

  // Đảm bảo createOnsetDetector hoàn toàn độc lập để nhúng vào AudioWorklet Blob
  const standaloneFactory = new Function('return (' + logic.createOnsetDetector.toString() + ')')();
  const det = standaloneFactory({ sampleRate: 48000, blockSize: 128 });
  assert.equal(typeof det.processBlock, 'function');
  assert.deepEqual(det.getLastMetrics().env, 0);
});

test('Tương thích dự án cũ từng lưu sourceType="capture"/"window": tự chuẩn hóa an toàn về "media"', () => {
  const legacyProject = logic.validateAndMigrateProject({
    version: 2,
    cues: [
      { id: 'old-1', name: 'Slide Cũ', vis: 'bg.jpg', fit: 'contain' },
      { id: 'old-2', name: 'Cue Chia Sẻ Cũ', sourceType: 'capture', fit: 'blur' },
      { id: 'old-3', name: 'Cue Cửa Sổ Cũ', sourceType: 'window' }
    ]
  });
  assert.equal(legacyProject.ok, true);
  assert.equal(legacyProject.project.cues[0].sourceType, 'media');
  assert.equal(legacyProject.project.cues[1].sourceType, 'media');
  assert.equal(legacyProject.project.cues[1].fit, 'blur');
  assert.equal(legacyProject.project.cues[2].sourceType, 'media');
});

// ==================== TEST 26-30: TRACK LIST NHẠC THỦ CÔNG (5 HÀM THUẦN) ====================
test('26. moveItem(arr, from, to) di chuyển phần tử thuần và không làm đổi mảng gốc', () => {
  const orig = ['A', 'B', 'C', 'D'];
  const r1 = logic.moveItem(orig, 0, 2);
  assert.deepEqual(r1, ['B', 'C', 'A', 'D']);
  assert.deepEqual(orig, ['A', 'B', 'C', 'D']);

  const r2 = logic.moveItem(orig, 3, 0);
  assert.deepEqual(r2, ['D', 'A', 'B', 'C']);

  // Chỉ số ngoài biên được kẹp an toàn
  assert.deepEqual(logic.moveItem(orig, -5, 99), ['B', 'C', 'D', 'A']);
  assert.deepEqual(logic.moveItem([], 0, 1), []);
  assert.deepEqual(logic.moveItem(['X'], 0, 0), ['X']);
});

test('27. formatTime(sec) định dạng mm:ss chính xác và an toàn với biên/NaN', () => {
  assert.equal(logic.formatTime(0), '00:00');
  assert.equal(logic.formatTime(5), '00:05');
  assert.equal(logic.formatTime(65.9), '01:05');
  assert.equal(logic.formatTime(600), '10:00');
  assert.equal(logic.formatTime(3661), '61:01');
  assert.equal(logic.formatTime(-12), '00:00');
  assert.equal(logic.formatTime(NaN), '00:00');
  assert.equal(logic.formatCountdown(29.2), '-00:30');
  assert.equal(logic.formatDurationHms(3661), '01:01:01');
});

test('28. computeRemaining(list) tính tổng thời lượng & phần còn lại các bài chưa phát', () => {
  const tracks = [
    { id: 't1', duration: 180, status: 'played' },
    { id: 't2', duration: 240, status: 'playing' },
    { id: 't3', duration: 200, startAt: 20, endAt: 140, status: 'idle' }, // hiệu dụng 120s
    { id: 't4', duration: 90, status: 'idle' }
  ];
  const res = logic.computeRemaining(tracks);
  assert.equal(res.totalSec, 180 + 240 + 120 + 90);
  assert.equal(res.remainingSec, 240 + 120 + 90);
  assert.equal(res.totalCount, 4);
  assert.equal(res.remainingCount, 3);
  assert.equal(res.playedCount, 1);

  // Hỗ trợ truyền thẳng đối tượng playlist
  const fromPl = logic.computeRemaining({ id: 'pl-1', name: 'Karaoke', tracks });
  assert.equal(fromPl.remainingSec, res.remainingSec);
});

test('29. scheduleDelta(planned, actualDate) tính độ lệch trễ (+) / sớm (−) theo giây', () => {
  const lateDate = new Date(2026, 10, 29, 20, 2, 10); // 20:02:10 vs 20:00 -> +130s (+02:10)
  assert.equal(logic.scheduleDelta('20:00', lateDate), 130);
  assert.equal(logic.formatDeltaSeconds(130), '+02:10');

  const earlyDate = new Date(2026, 10, 29, 19, 59, 30); // 19:59:30 vs 20:00 -> -30s (−00:30)
  assert.equal(logic.scheduleDelta('20:00', earlyDate), -30);
  assert.equal(logic.formatDeltaSeconds(-30), '−00:30');

  // Truyền dạng chuỗi HH:mm:ss
  assert.equal(logic.scheduleDelta('08:30', '08:30:00'), 0);

  // Qua nửa đêm: dự kiến 23:59, phát thực tế 00:01 -> trễ +120s
  assert.equal(logic.scheduleDelta('23:59', '00:01:00'), 120);

  // Đầu vào không hợp lệ trả về null
  assert.equal(logic.scheduleDelta('', lateDate), null);
  assert.equal(logic.scheduleDelta('25:99', lateDate), null);
  assert.equal(logic.scheduleDelta('20:00', null), null);
});

test('30. migrateProject(oldJson) mở dự án cũ không có playlists không lỗi và chuẩn hóa đầy đủ', () => {
  const oldJson = {
    version: 2,
    cues: [{ id: 'c1', name: 'Khai mạc', vis: 'open.jpg' }]
  };
  const migrated = logic.migrateProject(oldJson);
  assert.equal(migrated.ok, true);
  assert.equal(migrated.warnings.length, 0);
  assert.equal(Array.isArray(migrated.project.playlists), true);
  assert.equal(migrated.project.playlists.length, 1);
  assert.equal(migrated.project.playlists[0].name, 'Chương trình');
  assert.equal(migrated.project.playlists[0].afterEnd, 'stop');
  assert.deepEqual(migrated.project.playlists[0].tracks, []);
  assert.equal(migrated.project.trackListConfig.crossfadeSec, 1.5);
  assert.equal(migrated.project.trackListConfig.fadeCurrentOnPlay, true);
  assert.equal(migrated.project.trackListConfig.fadeTrackOnCueAudio, true);

  // Chuẩn hóa playlist đã có dữ liệu bài nhạc
  const withPl = logic.migrateProject({
    version: 2,
    cues: [],
    playlists: [
      {
        id: 'pl-k',
        name: 'Karaoke',
        afterEnd: 'next',
        tracks: [
          { id: 'tr-1', title: 'Sóng gió', file: 'C:/music/song-gio.mp3', duration: 245, plannedTime: '20:15', note: 'Ca sĩ A' }
        ]
      }
    ]
  });
  assert.equal(withPl.ok, true);
  assert.equal(withPl.project.playlists[0].afterEnd, 'next');
  assert.equal(withPl.project.playlists[0].tracks[0].title, 'Sóng gió');
  assert.equal(withPl.project.playlists[0].tracks[0].plannedTime, '20:15');
  assert.equal(withPl.project.playlists[0].tracks[0].status, 'idle');
});

test('31. computeSpotifyCrossfadeCurves: Equal-Power không hụt âm lượng giữa và đảo bass Center Bass Swap chuẩn Spotify', () => {
  const auto = logic.computeSpotifyCrossfadeCurves('auto', 64);
  assert.equal(auto.outGain.length, 64);
  assert.equal(auto.inGain.length, 64);
  assert.equal(auto.outGain[0], 1);
  assert.equal(auto.outGain[63], 0);
  assert.equal(auto.inGain[0], 0);
  assert.equal(auto.inGain[63], 1);

  // Kiểm tra bảo toàn năng lượng (Equal-Power: out^2 + in^2 ≈ 1 tại mọi điểm)
  for (let i = 0; i < 64; i++) {
    const pwr = auto.outGain[i] * auto.outGain[i] + auto.inGain[i] * auto.inGain[i];
    assert.ok(Math.abs(pwr - 1) < 1e-4, `Điểm ${i} bị hụt/lệch năng lượng: ${pwr}`);
  }
  // Center Bass Swap: đầu mix bài mới cắt bass (-22dB), bài cũ giữ nguyên (0dB); cuối mix đảo ngược hoàn toàn
  assert.ok(auto.inBassDb[0] <= -20);
  assert.equal(auto.outBassDb[0], 0);
  assert.equal(auto.inBassDb[63], 0);
  assert.ok(auto.outBassDb[63] <= -20);

  // Chế độ Rise có quét High-Pass từ ~1400Hz xuống 20Hz
  const rise = logic.computeSpotifyCrossfadeCurves('rise', 64);
  assert.ok(rise.inHpfHz[0] >= 1200);
  assert.equal(rise.inHpfHz[63], 20);
});

test('32. detectAudioTrimPoints: bỏ chính xác khoảng lặng đầu/cuối khi Automix mà không cắt mất nhạc thật', () => {
  const sr = 10000;
  const totalSec = 20;
  const buf = new Float32Array(sr * totalSec);
  // 2s im lặng đầu, 14s nhạc thật (2s..16s), 4s im lặng cuối (16s..20s)
  for (let i = Math.floor(2 * sr); i < Math.floor(16 * sr); i++) {
    buf[i] = 0.25 * Math.sin(2 * Math.PI * 220 * (i / sr));
  }
  const pts = logic.detectAudioTrimPoints(buf, sr);
  assert.ok(pts.introSec >= 1.7 && pts.introSec <= 2.05, `introSec lệch: ${pts.introSec}`);
  assert.ok(pts.outroSec >= 15.9 && pts.outroSec <= 16.5, `outroSec lệch: ${pts.outroSec}`);
});

test('33. automix-guide.md: Camelot compatibility, LUFS trim & Smart Sort theo BPM + Tông', () => {
  assert.equal(logic.camelotCompat('8A', '8A'), 1.0);
  assert.equal(logic.camelotCompat('8A', '8B'), 0.9);
  assert.equal(logic.camelotCompat('12A', '1A'), 0.9);
  assert.equal(logic.camelotCompat('8A', '3B'), 0.3);

  assert.ok(Math.abs(logic.computeLufsTrimGain(-14) - 1.0) < 1e-6);
  assert.ok(logic.computeLufsTrimGain(-8) < 0.6); // bài quá to được giảm gain
  assert.ok(logic.computeLufsTrimGain(-20) > 1.5); // bài nhỏ được nâng gain (tối đa 2.0)

  const tracks = [
    { id: 't1', title: 'Track 1' },
    { id: 't2', title: 'Track 2' },
    { id: 't3', title: 'Track 3' },
    { id: 't4', title: 'Track 4' }
  ];
  const anMap = {
    t1: { bpm: 126, camelot: '8A' },
    t2: { bpm: 100, camelot: '2B' },
    t3: { bpm: 128, camelot: '9A' },
    t4: { bpm: 127, camelot: '8A' }
  };
  const sorted = logic.sortTracksForAutomix(tracks, anMap, 't1');
  // Từ t1 (126/8A), bài hợp nhất kế tiếp phải là t4 (127/8A), rồi t3 (128/9A), cuối cùng mới tới t2 (100/2B)
  assert.deepEqual(sorted.map((t) => t.id), ['t1', 't4', 't3', 't2']);
});

test('34. automix-guide.md: analyzeTrackAudioBuffer (120 BPM kick + hợp âm Am) & planAutomixTransition', () => {
  const sr = 22050;
  const totalSec = 36;
  const buf = new Float32Array(sr * totalSec);
  // Tạo tiếng kick đều đặn 120 BPM (mỗi 0.5s) + hợp âm A minor (A3 220Hz, C4 261.63Hz, E4 329.63Hz)
  // 40% cuối giảm năng lượng mô phỏng outro
  for (let i = 0; i < buf.length; i++) {
    const t = i / sr;
    const beatPos = t % 0.5;
    const kickEnv = Math.exp(-beatPos * 28);
    const kickFreq = 55 + 95 * Math.exp(-beatPos * 45);
    const kick = kickEnv * Math.sin(2 * Math.PI * kickFreq * beatPos) * 0.55;
    const isOutro = t >= 24;
    const chordGain = isOutro ? 0.06 : 0.14;
    const chord = chordGain * (
      Math.sin(2 * Math.PI * 220 * t) +
      Math.sin(2 * Math.PI * 261.63 * t) +
      Math.sin(2 * Math.PI * 329.63 * t)
    );
    buf[i] = (isOutro ? 0.45 : 1.0) * kick + chord;
  }

  const an = logic.analyzeTrackAudioBuffer(buf, sr);
  assert.ok(Math.abs(an.bpm - 120) <= 2.5, `BPM ước lượng lệch quá xa 120: ${an.bpm}`);
  assert.ok(an.beats.length >= 60, `Quá ít beat: ${an.beats.length}`);
  assert.ok(an.phrases.length >= 3, `Quá ít câu nhạc: ${an.phrases.length}`);
  assert.ok(typeof an.camelot === 'string' && /^(?:[1-9]|1[0-2])[AB]$/.test(an.camelot), `Camelot không hợp lệ: ${an.camelot}`);
  assert.ok(an.lufs < -5 && an.lufs > -35, `LUFS bất thường: ${an.lufs}`);

  // Lập kế hoạch chuyển sang bài B hợp BPM (122 BPM) và hợp tông Camelot -> beatmatch = true, L = 32 beat
  const anB = {
    duration: 180,
    bpm: 122,
    beats: [0.5, 1.0, 1.5],
    phrases: [{ time: 0.5, beat_index: 0, energy_after: 0.3 }],
    camelot: an.camelot,
    lufs: -10
  };
  const planMatch = logic.planAutomixTransition(an, anB, { currentPosSec: 5, rate: 1, duration: an.duration });
  assert.equal(planMatch.beatmatch, true);
  assert.equal(planMatch.L, 32);
  assert.ok(Math.abs(planMatch.rateB - (an.bpm / 122)) < 0.01);
  assert.equal(planMatch.mixInPos, 0.5);
  assert.ok(planMatch.trimGainB < 1.0); // -10 LUFS giảm nhẹ về -14 LUFS

  // Lập kế hoạch chuyển sang bài C lệch BPM lớn (95 BPM) -> beatmatch = false, L = 8 beat
  const anC = { ...anB, bpm: 95, camelot: '1B' };
  const planNoMatch = logic.planAutomixTransition(an, anC, { currentPosSec: 5, rate: 1, duration: an.duration });
  assert.equal(planNoMatch.beatmatch, false);
  assert.equal(planNoMatch.rateB, 1.0);
  assert.equal(planNoMatch.L, 8);
});
