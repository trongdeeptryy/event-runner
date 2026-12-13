/**
 * Engine âm thanh Web Audio API cho EVENT RUNNER
 * Đồ thị âm thanh:
 *   nguồn nhạc -> gain từng bài -> musicBus -> masterGain
 *     ├─► DelayNode (bù trễ 0-200ms) -> AnalyserNode (spectrum 48 cột) -> destination (loa)
 *     └─► [NHÁNH PHÂN TÍCH TRƯỚC DELAY] HP1 -> HP2 -> LP1 -> LP2 -> AudioWorkletNode "bass-onset" -> silentGain -> destination
 * Lớp SFX độc lập đi qua sfxMasterGain -> destination.
 */
'use strict';

(function (root) {
  const logic = root.EventRunnerLogic;

  /** Fallback tính năng lượng 3 dải tần (bass 20-160Hz, mid 160-2000Hz, high 2000-12000Hz) nếu chạy độc lập */
  function computeThreeBandEnergyFallback(freqBuffer, sampleRate = 48000, fftSize = 2048) {
    if (!freqBuffer || freqBuffer.length === 0) {
      return { bass: 0, mid: 0, high: 0 };
    }
    const sr = Number(sampleRate) > 0 ? Number(sampleRate) : 48000;
    const nFft = Number(fftSize) > 0 ? Number(fftSize) : freqBuffer.length * 2;
    const binHz = sr / nFft;
    const bandAvg = (lowHz, highHz) => {
      const startBin = Math.max(0, Math.floor(lowHz / binHz));
      const endBin = Math.min(freqBuffer.length - 1, Math.ceil(highHz / binHz));
      if (endBin < startBin) return 0;
      let sum = 0;
      let count = 0;
      for (let i = startBin; i <= endBin; i++) {
        sum += freqBuffer[i];
        count++;
      }
      if (count <= 0) return 0;
      const avg = (sum / count) / 255;
      return avg < 0 ? 0 : (avg > 1 ? 1 : avg);
    };
    return {
      bass: bandAvg(20, 160),
      mid: bandAvg(160, 2000),
      high: bandAvg(2000, 12000)
    };
  }

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.musicBus = null;
      this.masterGain = null;
      this.delayNode = null;
      this.sfxMasterGain = null;
      this.analyser = null;

      // Nhánh phân tích bass
      this.internalAnalysisGate = null;
      this.externalAnalysisGate = null;
      this.videoAnalysisGate = null;
      this.videoBus = null;
      this.videoOutGain = null;
      this.liveVideoMap = new Map();
      this.analysisMode = 'internal'; // 'internal' | 'external' | 'video'
      this.hp1 = null;
      this.hp2 = null;
      this.lp1 = null;
      this.lp2 = null;
      this.workletNode = null;
      this.silentGain = null;
      this.workletReady = false;
      this.workletInitPromise = null;

      // Ngõ vào âm thanh trực tiếp từ Mixer / DJ (Line-In / USB Soundcard)
      this.extStream = null;
      this.extSourceNode = null;
      this.extGainNode = null;
      this.extAnalyser = null;
      this.extFreqBuffer = null;
      this.extGainPct = 100; // 20% - 400%
      this.extDeviceId = '';
      this.extActive = false;

      // Dự phòng nếu AudioWorklet không nạp được
      this.fallbackAnalyser = null;
      this.fallbackBuffer = null;
      this.fallbackTimer = null;
      this.fallbackDetector = null;
      this.fallbackBlockAcc = 0;
      this.fallbackLastCtxTime = 0;

      // Tham số phân tích bass hiện hành
      this.bassConfig = {
        bassLow: 35,
        bassHigh: 150,
        sens: 6,
        minInterval: 100,
        delayMs: 50
      };

      this.masterVol = 100;
      this.sfxVol = 90;
      this.rehearsalMode = false;

      // Trạng thái điều khiển nhạc nhanh (VirtualDJ-style)
      this.playbackRate = 1.0;
      this.pitchBendDelta = 0;
      this.keyLock = true;
      this.cuePointSec = null;
      this.hotCues = [null, null, null, null];
      this.loopEnabled = false;
      this.loopStartSec = 0;
      this.loopEndSec = 0;
      this.loopTimer = null;
      this.eqLowNode = null;
      this.eqMidNode = null;
      this.eqHighNode = null;
      this.eqGains = { low: 0, mid: 0, high: 0 };
      this.eqKills = { low: false, mid: false, high: false };
      this.djFilterNode = null;
      this.djFilterValue = 0; // -100 (LPF) .. 0 (Bypass) .. +100 (HPF)
      this.echoDelayNode = null;
      this.echoFeedbackNode = null;
      this.echoWetGain = null;
      this.djEchoValue = 0; // 0 .. 100
      this.crossFader = 0.5; // 0 = Music only, 0.5 = Balanced, 1 = SFX only

      this.activeDeck = null;
      this.activeMix = null;
      this.fadingDecks = new Set();
      this.backgroundDecks = new Set();
      this.activeSfxSet = new Set();
      this.preloadedAudio = null;
      this.preloadedTrackListAudio = null;
      this.preloadedAutomixAudio = null;

      this.waveformCache = new Map();
      this.mixPointsCache = new Map();
      this.trackAnalysisCache = new Map();
      this._pendingAnalysisMap = new Map();
      this.MAX_WAVEFORM_CACHE = 10;

      // Callbacks
      this.onAudioError = null;
      this.onAudioEnded = null;
      this.onTrackListEnded = null;
      this.onTrackListStateChange = null;
      this.onBassBeat = null;
      this.onBassTelemetry = null;
      this.onWorkletFallback = null;
      this.onSfxStateChange = null;

      this.freqBuffer = null;
    }

    /** Tạo mã nguồn AudioWorkletProcessor nhúng hàm thuần createOnsetDetector */
    _buildWorkletCode() {
      const detectorSource = logic.createOnsetDetector.toString();
      return `
${detectorSource}

class BassOnsetProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.detector = createOnsetDetector({
      sampleRate: sampleRate,
      blockSize: 128,
      sens: opts.sens !== undefined ? opts.sens : 6,
      minIntervalMs: opts.minIntervalMs !== undefined ? opts.minIntervalMs : 100,
      floor: 0.015,
      lookbackBlocks: 4,
      windowSec: 1.0
    });
    this.telemetryCounter = 0;
    this.monoBuf = new Float32Array(128);
    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'config') {
        this.detector.setParams({
          sens: msg.sens,
          minIntervalMs: msg.minIntervalMs
        });
      } else if (msg.type === 'reset') {
        this.detector.reset();
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;

    let samples = ch0;
    if (input.length > 1 && input[1] && input[1].length === ch0.length) {
      if (this.monoBuf.length !== ch0.length) {
        this.monoBuf = new Float32Array(ch0.length);
      }
      const ch1 = input[1];
      for (let i = 0; i < ch0.length; i++) {
        this.monoBuf[i] = 0.5 * (ch0[i] + ch1[i]);
      }
      samples = this.monoBuf;
    }

    const beat = this.detector.processBlock(samples, currentTime);
    if (beat) {
      this.port.postMessage({
        type: 'beat',
        k: beat.k,
        o: beat.o,
        threshold: beat.threshold,
        env: beat.env,
        t: currentTime
      });
    }

    // Gửi telemetry ~30 lần/giây (~mỗi 12 block) để vẽ biểu đồ + rung nền theo độ căng bass
    this.telemetryCounter++;
    if (this.telemetryCounter >= 12) {
      this.telemetryCounter = 0;
      const m = this.detector.getLastMetrics();
      this.port.postMessage({
        type: 'telemetry',
        o: m.o,
        threshold: m.threshold,
        env: m.env,
        t: currentTime
      });
    }
    return true;
  }
}

registerProcessor('bass-onset', BassOnsetProcessor);
`;
    }

    /** Khởi tạo đồ thị AudioContext + DelayNode + Bộ lọc bass 24 dB/oct + Worklet */
    ensureContext() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        return this.ctx;
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();

      this.musicBus = this.ctx.createGain();
      this.eqLowNode = this.ctx.createBiquadFilter();
      this.eqLowNode.type = 'lowshelf';
      this.eqLowNode.frequency.value = 250;
      this.eqLowNode.gain.value = 0;

      this.eqMidNode = this.ctx.createBiquadFilter();
      this.eqMidNode.type = 'peaking';
      this.eqMidNode.frequency.value = 1000;
      this.eqMidNode.Q.value = 1.0;
      this.eqMidNode.gain.value = 0;

      this.eqHighNode = this.ctx.createBiquadFilter();
      this.eqHighNode.type = 'highshelf';
      this.eqHighNode.frequency.value = 3500;
      this.eqHighNode.gain.value = 0;

      this.djFilterNode = this.ctx.createBiquadFilter();
      this.djFilterNode.type = 'allpass';
      this.djFilterNode.frequency.value = 1000;
      this.djFilterNode.Q.value = 0.7;

      // Nhánh Echo FX đồng bộ BPM (song song dry + wet)
      this.echoDelayNode = this.ctx.createDelay(2.0);
      this.echoDelayNode.delayTime.value = 0.375;
      this.echoFeedbackNode = this.ctx.createGain();
      this.echoFeedbackNode.gain.value = 0;
      this.echoWetGain = this.ctx.createGain();
      this.echoWetGain.gain.value = 0;

      this.masterGain = this.ctx.createGain();
      this.sfxMasterGain = this.ctx.createGain();

      // DelayNode chỉ làm trễ đường ra loa (tối đa 0.3s, mặc định 50 ms)
      this.delayNode = this.ctx.createDelay(0.3);
      this.delayNode.delayTime.value = logic.clamp(this.bassConfig.delayMs / 1000, 0, 0.2);

      // Analyser cho spectrum 48 cột (sau DelayNode để khớp tiếng nghe)
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.3;

      this.musicBus.connect(this.eqLowNode);
      this.eqLowNode.connect(this.eqMidNode);
      this.eqMidNode.connect(this.eqHighNode);
      this.eqHighNode.connect(this.djFilterNode);
      this.djFilterNode.connect(this.masterGain);

      this.djFilterNode.connect(this.echoDelayNode);
      this.echoDelayNode.connect(this.echoFeedbackNode);
      this.echoFeedbackNode.connect(this.echoDelayNode);
      this.echoDelayNode.connect(this.echoWetGain);
      this.echoWetGain.connect(this.masterGain);

      this.masterGain.connect(this.delayNode);
      this.delayNode.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.sfxMasterGain.connect(this.ctx.destination);
      this.freqBuffer = new Uint8Array(this.analyser.frequencyBinCount);

      // Nhánh phân tích bass lấy TRƯỚC DelayNode (chuyển mạch sạch giữa nhạc phần mềm, Line-In Mixer/DJ & tiếng video)
      this.internalAnalysisGate = this.ctx.createGain();
      this.externalAnalysisGate = this.ctx.createGain();
      this.videoAnalysisGate = this.ctx.createGain();
      this.internalAnalysisGate.gain.value = this.analysisMode === 'internal' ? 1 : 0;
      this.externalAnalysisGate.gain.value = this.analysisMode === 'external' ? 1 : 0;
      this.videoAnalysisGate.gain.value = this.analysisMode === 'video' ? 1 : 0;

      // Nhánh video xem trước cục bộ (chỉ hoạt động khi Tập dượt / tắt LED)
      this.videoBus = this.ctx.createGain();
      this.videoOutGain = this.ctx.createGain();
      this.videoOutGain.gain.value = 1;
      this.videoBus.connect(this.videoAnalysisGate);
      this.videoBus.connect(this.videoOutGain);
      this.videoOutGain.connect(this.delayNode);

      // Nhánh thu ngoài từ Mixer / Soundcard (KHÔNG nối ra destination để chống hú/vọng loa)
      this.extGainNode = this.ctx.createGain();
      this.extGainNode.gain.value = logic.clamp(this.extGainPct / 100, 0.1, 4.0);
      this.extAnalyser = this.ctx.createAnalyser();
      this.extAnalyser.fftSize = 2048;
      this.extAnalyser.smoothingTimeConstant = 0.3;
      this.extFreqBuffer = new Uint8Array(this.extAnalyser.frequencyBinCount);
      this.extGainNode.connect(this.extAnalyser);
      this.extGainNode.connect(this.externalAnalysisGate);

      this.hp1 = this.ctx.createBiquadFilter();
      this.hp2 = this.ctx.createBiquadFilter();
      this.lp1 = this.ctx.createBiquadFilter();
      this.lp2 = this.ctx.createBiquadFilter();

      [this.hp1, this.hp2].forEach((f) => {
        f.type = 'highpass';
        f.Q.value = 0.707;
        f.frequency.value = this.bassConfig.bassLow;
      });
      [this.lp1, this.lp2].forEach((f) => {
        f.type = 'lowpass';
        f.Q.value = 0.707;
        f.frequency.value = this.bassConfig.bassHigh;
      });

      this.silentGain = this.ctx.createGain();
      this.silentGain.gain.value = 0;

      this.masterGain.connect(this.internalAnalysisGate);
      this.internalAnalysisGate.connect(this.hp1);
      this.externalAnalysisGate.connect(this.hp1);
      this.videoAnalysisGate.connect(this.hp1);
      this.hp1.connect(this.hp2);
      this.hp2.connect(this.lp1);
      this.lp1.connect(this.lp2);
      this.extAnalyser.connect(this.silentGain);
      this.silentGain.connect(this.ctx.destination);

      this._initBassWorklet();
      this._applyMasterGains();
      return this.ctx;
    }

    /** Nạp AudioWorklet qua module tĩnh (hoặc Blob URL fallback), tự chuyển sang AnalyserNode nếu lỗi */
    _initBassWorklet() {
      if (this.workletInitPromise) return this.workletInitPromise;

      this.workletInitPromise = (async () => {
        if (!this.ctx || !this.ctx.audioWorklet || typeof AudioWorkletNode !== 'function') {
          this._activateFallbackAnalyser('Trình duyệt không hỗ trợ AudioWorklet, đang dùng bộ dò dự phòng AnalyserNode.');
          return;
        }

        try {
          try {
            await this.ctx.audioWorklet.addModule('src/control/bass-onset-worklet.js');
          } catch (staticErr) {
            let blobUrl = null;
            try {
              const code = this._buildWorkletCode();
              const blob = new Blob([code], { type: 'application/javascript' });
              blobUrl = URL.createObjectURL(blob);
              await this.ctx.audioWorklet.addModule(blobUrl);
            } finally {
              if (blobUrl) {
                try { URL.revokeObjectURL(blobUrl); } catch (_) {}
              }
            }
          }

          if (!this.ctx || !this.lp2 || !this.silentGain) return;
          this.workletNode = new AudioWorkletNode(this.ctx, 'bass-onset', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 2,
            processorOptions: {
              sens: this.bassConfig.sens,
              minIntervalMs: this.bassConfig.minInterval
            }
          });

          this.workletNode.port.onmessage = (ev) => {
            const msg = ev.data;
            if (!msg) return;
            if (msg.type === 'beat') {
              if (typeof this.onBassBeat === 'function') {
                this.onBassBeat(msg);
              }
            } else if (msg.type === 'telemetry') {
              if (typeof this.onBassTelemetry === 'function') {
                this.onBassTelemetry(msg);
              }
            }
          };

          this.lp2.connect(this.workletNode);
          this.workletNode.connect(this.silentGain);
          this.workletReady = true;
        } catch (err) {
          const reason = err && err.message ? err.message : String(err);
          console.warn('[AudioEngine] AudioWorklet fallback active:', reason);
          this._activateFallbackAnalyser('');
        }
      })();

      return this.workletInitPromise;
    }

    /** Phương án dự phòng dùng AnalyserNode (fftSize 2048) đồng bộ ctx.currentTime chạy cùng thuật toán onset */
    _activateFallbackAnalyser(message) {
      if (this.fallbackAnalyser) return;
      if (message && typeof this.onWorkletFallback === 'function') {
        this.onWorkletFallback(message);
      }
      if (!this.ctx || !this.lp2 || !this.silentGain) return;

      this.fallbackAnalyser = this.ctx.createAnalyser();
      this.fallbackAnalyser.fftSize = 2048;
      this.lp2.connect(this.fallbackAnalyser);
      this.fallbackAnalyser.connect(this.silentGain);
      this.fallbackBuffer = new Float32Array(this.fallbackAnalyser.fftSize);
      this.fallbackLastCtxTime = 0;
      this.fallbackDetector = logic.createOnsetDetector({
        sampleRate: this.ctx.sampleRate || 48000,
        blockSize: 128,
        sens: this.bassConfig.sens,
        minIntervalMs: this.bassConfig.minInterval,
        floor: 0.015
      });

      this.fallbackTimer = setInterval(() => {
        if (!this.ctx || !this.fallbackAnalyser || (!this.activeDeck && !this.extActive && !this.isLiveVideoPlaying())) {
          this.fallbackLastCtxTime = 0;
          return;
        }
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        const sr = this.ctx.sampleRate || 48000;
        const buf = this.fallbackBuffer;
        const bufLen = buf.length;
        const nowCtx = this.ctx.currentTime;
        let nBlocks = 0;
        if (this.fallbackLastCtxTime <= 0 || nowCtx < this.fallbackLastCtxTime || (nowCtx - this.fallbackLastCtxTime) > 0.25) {
          nBlocks = 4;
          this.fallbackLastCtxTime = nowCtx - (nBlocks * 128) / sr;
        } else {
          nBlocks = Math.min(
            Math.floor(bufLen / 128),
            Math.floor(((nowCtx - this.fallbackLastCtxTime) * sr) / 128)
          );
        }

        let emittedBeat = null;
        if (nBlocks > 0) {
          this.fallbackAnalyser.getFloatTimeDomainData(buf);
          const startSample = bufLen - nBlocks * 128;
          for (let i = 0; i < nBlocks; i++) {
            const off = startSample + i * 128;
            const slice = buf.subarray(off, off + 128);
            const blockTime = this.fallbackLastCtxTime + ((i + 1) * 128) / sr;
            const beat = this.fallbackDetector.processBlock(slice, blockTime);
            if (beat) emittedBeat = beat;
          }
          this.fallbackLastCtxTime += (nBlocks * 128) / sr;
        }
        if (emittedBeat && typeof this.onBassBeat === 'function') {
          this.onBassBeat(emittedBeat);
        }
        this.fallbackBlockAcc++;
        if (this.fallbackBlockAcc >= 2 && typeof this.onBassTelemetry === 'function') {
          this.fallbackBlockAcc = 0;
          const m = this.fallbackDetector.getLastMetrics();
          this.onBassTelemetry({ o: m.o, threshold: m.threshold, env: m.env, t: nowCtx });
        }
      }, 16);
    }

    /** Cập nhật thông số lọc dải bass, độ nhạy, khoảng tối thiểu và bù trễ DelayNode */
    configureBassAnalysis(fx) {
      if (!fx || typeof fx !== 'object') return;
      const bassLow = logic.clamp(fx.bassLow ?? 35, 20, 80);
      let bassHigh = logic.clamp(fx.bassHigh ?? 150, 80, 250);
      if (bassHigh <= bassLow + 15) bassHigh = logic.clamp(bassLow + 30, 80, 250);
      const sens = logic.clamp(fx.sens ?? 6, 1, 10);
      const minInterval = logic.clamp(fx.minInterval ?? 100, 60, 300);
      const delayMs = logic.clamp(fx.delayMs ?? 50, 0, 200);

      this.bassConfig = { bassLow, bassHigh, sens, minInterval, delayMs };

      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      if (this.hp1 && this.hp2) {
        this.hp1.frequency.setTargetAtTime(bassLow, now, 0.015);
        this.hp2.frequency.setTargetAtTime(bassLow, now, 0.015);
      }
      if (this.lp1 && this.lp2) {
        this.lp1.frequency.setTargetAtTime(bassHigh, now, 0.015);
        this.lp2.frequency.setTargetAtTime(bassHigh, now, 0.015);
      }
      if (this.delayNode) {
        this.delayNode.delayTime.setTargetAtTime(delayMs / 1000, now, 0.015);
      }
      if (this.workletNode && this.workletReady) {
        this.workletNode.port.postMessage({
          type: 'config',
          sens,
          minIntervalMs: minInterval
        });
      }
      if (this.fallbackDetector) {
        this.fallbackDetector.setParams({ sens, minIntervalMs: minInterval });
      }
    }

    /** Xóa bộ đệm bộ dò khi đổi/dừng nhạc */
    resetBassDetector() {
      this.fallbackLastCtxTime = 0;
      if (this.workletNode && this.workletReady) {
        try {
          this.workletNode.port.postMessage({ type: 'reset' });
        } catch (_) {}
      }
      if (this.fallbackDetector) {
        this.fallbackDetector.reset();
      }
    }

    /** Giải phóng nhánh phân tích và đóng port worklet khi thoát */
    disposeBassBranch() {
      this.stopExternalInput();
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
      if (this.workletNode) {
        try {
          this.workletNode.port.onmessage = null;
          this.workletNode.port.close();
          this.workletNode.disconnect();
        } catch (_) {}
        this.workletNode = null;
        this.workletReady = false;
      }
      [
        this.internalAnalysisGate,
        this.externalAnalysisGate,
        this.videoAnalysisGate,
        this.videoBus,
        this.videoOutGain,
        this.extGainNode,
        this.extAnalyser,
        this.hp1,
        this.hp2,
        this.lp1,
        this.lp2,
        this.silentGain,
        this.fallbackAnalyser
      ].forEach((n) => {
        if (n) {
          try { n.disconnect(); } catch (_) {}
        }
      });
    }

    /** Chuyển nguồn đưa vào bộ phân tích DSP: 'internal' (nhạc phần mềm), 'external' (Mixer/DJ), hoặc 'video' (tiếng video cục bộ) */
    setAnalysisSourceMode(mode) {
      const nextMode = (mode === 'external' || mode === 'video') ? mode : 'internal';
      if (this.analysisMode !== nextMode) {
        this.analysisMode = nextMode;
        this.resetBassDetector();
      }
      if (!this.ctx || !this.internalAnalysisGate || !this.externalAnalysisGate) return;
      const now = this.ctx.currentTime;
      this.internalAnalysisGate.gain.setTargetAtTime(nextMode === 'internal' ? 1 : 0, now, 0.01);
      this.externalAnalysisGate.gain.setTargetAtTime(nextMode === 'external' ? 1 : 0, now, 0.01);
      if (this.videoAnalysisGate) {
        this.videoAnalysisGate.gain.setTargetAtTime(nextMode === 'video' ? 1 : 0, now, 0.01);
      }
    }

    /** Gắn / đồng bộ phần tử <video> đang phát cục bộ vào Web Audio để dò beat khi Tập dượt hoặc tắt cửa sổ LED */
    syncLiveVideoElement(videoEl, shouldPlayOutput, cueVol0to1, attachIfNeeded, outVol0to1) {
      if (!videoEl) return false;
      let entry = this.liveVideoMap.get(videoEl) || null;
      if (!entry && !attachIfNeeded) return false;

      this.ensureContext();
      if (!this.ctx) return false;
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }

      if (!entry) {
        try {
          const source = this.ctx.createMediaElementSource(videoEl);
          const gain = this.ctx.createGain();
          source.connect(gain);
          gain.connect(this.videoBus);
          entry = { source, gain, targetVol: 0 };
          this.liveVideoMap.set(videoEl, entry);
        } catch (_) {
          return false;
        }
      }

      const rawCueVol = logic.clamp(cueVol0to1 ?? (shouldPlayOutput ? 1 : 0), 0, 1);
      const nextCueVol = (shouldPlayOutput || attachIfNeeded) ? rawCueVol : 0;
      const resolvedOutVol = outVol0to1 !== undefined
        ? (shouldPlayOutput ? logic.clamp(outVol0to1, 0, 1) : 0)
        : (shouldPlayOutput ? 1 : 0);

      entry.targetVol = nextCueVol;
      entry.gain.gain.setTargetAtTime(nextCueVol, this.ctx.currentTime, 0.012);
      if (this.videoOutGain) {
        this.videoOutGain.gain.setTargetAtTime(resolvedOutVol, this.ctx.currentTime, 0.012);
      }
      videoEl.muted = false;
      videoEl.volume = 1;
      return true;
    }

    disconnectLiveVideoElement(videoEl) {
      if (!videoEl) return;
      const entry = this.liveVideoMap.get(videoEl);
      if (!entry) return;
      this.liveVideoMap.delete(videoEl);
      try { entry.source.disconnect(); } catch (_) {}
      try { entry.gain.disconnect(); } catch (_) {}
    }

    isLiveVideoPlaying() {
      for (const [videoEl, entry] of this.liveVideoMap.entries()) {
        if (!videoEl || !videoEl.isConnected) {
          this.disconnectLiveVideoElement(videoEl);
          continue;
        }
        if (!videoEl.paused && !videoEl.ended && entry && entry.targetVol > 0.001) {
          return true;
        }
      }
      return false;
    }

    /** Lấy danh sách thiết bị thu âm (Line-In / USB Soundcard / Mixer / Mic) */
    async listInputDevices() {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter((d) => d.kind === 'audioinput');
      } catch (_) {
        return [];
      }
    }

    /** Lấy danh sách thiết bị Camera / Video Capture */
    async listVideoInputDevices() {
      try {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
          return [];
        }
        const devices = await navigator.mediaDevices.enumerateDevices();
        return Array.isArray(devices) ? devices.filter((d) => d && d.kind === 'videoinput') : [];
      } catch (_) {
        return [];
      }
    }

    /** Bật thu tín hiệu trực tiếp từ Mixer / DJ (tắt toàn bộ lọc thoại để giữ nguyên dải sub-bass) */
    async startExternalInput(deviceId) {
      this.ensureContext();
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        return { ok: false, error: 'Hệ thống không hỗ trợ thu tín hiệu âm thanh đầu vào.' };
      }

      this.stopExternalInput();
      const targetId = deviceId || '';

      try {
        const audioConstraints = {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 2 }
        };
        if (targetId) {
          audioConstraints.deviceId = { exact: targetId };
        }

        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
        } catch (exactErr) {
          // Nếu thiết bị cũ đã rút ra, tự fallback về thiết bị Line-In mặc định để không gãy show
          if (targetId) {
            delete audioConstraints.deviceId;
            stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
          } else {
            throw exactErr;
          }
        }

        this.extStream = stream;
        this.extSourceNode = this.ctx.createMediaStreamSource(stream);
        this.extSourceNode.connect(this.extGainNode);
        this.extDeviceId = targetId;
        this.extActive = true;
        this.resetBassDetector();

        const track = stream.getAudioTracks()[0];
        const label = track && track.label ? track.label : 'Line-In / Mixer';
        return { ok: true, label };
      } catch (err) {
        this.extActive = false;
        return {
          ok: false,
          error: err && err.message ? err.message : String(err)
        };
      }
    }

    /** Ngắt thu tín hiệu ngoài và giải phóng thiết bị âm thanh */
    stopExternalInput() {
      if (this.extSourceNode) {
        try { this.extSourceNode.disconnect(); } catch (_) {}
        this.extSourceNode = null;
      }
      if (this.extStream) {
        try {
          this.extStream.getTracks().forEach((t) => t.stop());
        } catch (_) {}
        this.extStream = null;
      }
      this.extActive = false;
    }

    isExternalInputActive() {
      return Boolean(this.extActive && this.extStream);
    }

    /** Chỉnh độ khuếch đại tín hiệu từ Mixer (20% - 400%) */
    setExternalGain(pct) {
      this.extGainPct = logic.clamp(pct, 20, 400);
      if (this.ctx && this.extGainNode) {
        this.extGainNode.gain.setTargetAtTime(this.extGainPct / 100, this.ctx.currentTime, 0.015);
      }
    }

    /** Đọc phổ 48 cột & mức tín hiệu đầu vào từ Mixer / DJ */
    sampleExternalSpectrum() {
      if (!this.ctx || !this.extAnalyser || !this.extFreqBuffer || !this.extActive) {
        return { bars: new Array(48).fill(0), level: 0 };
      }
      this.extAnalyser.getByteFrequencyData(this.extFreqBuffer);
      const bars = new Array(48);
      const usableBins = Math.floor(this.extFreqBuffer.length * 0.55);
      let sumLowMid = 0;
      for (let i = 0; i < 48; i++) {
        const startRatio = Math.pow(i / 48, 1.5);
        const endRatio = Math.pow((i + 1) / 48, 1.5);
        const b0 = Math.floor(startRatio * usableBins);
        const b1 = Math.max(b0 + 1, Math.floor(endRatio * usableBins));
        let maxVal = 0;
        for (let b = b0; b < b1 && b < this.extFreqBuffer.length; b++) {
          if (this.extFreqBuffer[b] > maxVal) maxVal = this.extFreqBuffer[b];
        }
        bars[i] = maxVal / 255;
        if (i < 24) sumLowMid += bars[i];
      }
      return {
        bars,
        level: logic.clamp((sumLowMid / 24) * 1.45, 0, 1)
      };
    }

    /** Cập nhật mức gain tổng */
    _applyMasterGains() {
      if (!this.ctx) return;
      const rehearsalFactor = this.rehearsalMode ? 0.35 : 1.0;
      const crossMusic = this.crossFader <= 0.5 ? 1 : logic.clamp((1 - this.crossFader) * 2, 0, 1);
      const crossSfx = this.crossFader >= 0.5 ? 1 : logic.clamp(this.crossFader * 2, 0, 1);
      const now = this.ctx.currentTime;
      const mVal = logic.clamp(this.masterVol / 100, 0, 1) * rehearsalFactor * crossMusic;
      const sVal = logic.clamp(this.sfxVol / 100, 0, 1) * rehearsalFactor * crossSfx;

      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(mVal, now);

      this.sfxMasterGain.gain.cancelScheduledValues(now);
      this.sfxMasterGain.gain.setValueAtTime(sVal, now);
    }

    setMasterVolume(vol0to100) {
      this.masterVol = logic.clamp(vol0to100, 0, 100);
      this._applyMasterGains();
    }

    setSfxVolume(vol0to100) {
      this.sfxVol = logic.clamp(vol0to100, 0, 100);
      this._applyMasterGains();
    }

    setRehearsalMode(enabled) {
      this.rehearsalMode = Boolean(enabled);
      this._applyMasterGains();
    }

    /** Chọn thiết bị phát âm thanh */
    async setOutputDevice(deviceId) {
      this.ensureContext();
      if (typeof this.ctx.setSinkId !== 'function') {
        return { ok: false, error: 'Phiên bản trình duyệt hiện tại không hỗ trợ đổi thiết bị phát.' };
      }
      try {
        await this.ctx.setSinkId(deviceId || '');
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    }

    async listOutputDevices() {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
          return [];
        }
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter((d) => d.kind === 'audiooutput');
      } catch (_) {
        return [];
      }
    }

    /** Nạp sẵn bài nhạc kế tiếp */
    /** Nạp sẵn bài nhạc kế tiếp cho Cue */
    preloadTrack(url) {
      if (!url) return;
      if (this.preloadedAudio && this.preloadedAudio.url === url) return;
      if (this.preloadedAudio && this.preloadedAudio.element) {
        try {
          this.preloadedAudio.element.pause();
          this.preloadedAudio.element.removeAttribute('src');
          this.preloadedAudio.element.load();
        } catch (_) {}
      }
      const el = new Audio();
      el.preload = 'auto';
      el.src = url;
      el.load();
      this.preloadedAudio = { url, element: el };
    }

    /** Nạp sẵn duy nhất bài nhạc đang được chọn (armed) trong Track List để phát < 100ms */
    preloadTrackList(url) {
      if (!url) {
        if (this.preloadedTrackListAudio && this.preloadedTrackListAudio.element) {
          try {
            this.preloadedTrackListAudio.element.pause();
            this.preloadedTrackListAudio.element.removeAttribute('src');
            this.preloadedTrackListAudio.element.load();
          } catch (_) {}
        }
        this.preloadedTrackListAudio = null;
        return;
      }
      if (this.preloadedTrackListAudio && this.preloadedTrackListAudio.url === url) return;
      if (this.preloadedTrackListAudio && this.preloadedTrackListAudio.element) {
        try {
          this.preloadedTrackListAudio.element.pause();
          this.preloadedTrackListAudio.element.removeAttribute('src');
          this.preloadedTrackListAudio.element.load();
        } catch (_) {}
      }
      const el = new Audio();
      el.preload = 'auto';
      el.src = url;
      el.load();
      this.preloadedTrackListAudio = { url, element: el };
    }

    /** Nạp sẵn bài nhạc kế tiếp trong hàng đợi Automix để trộn tức thì (< 20ms, không hụt nhịp) */
    preloadAutomixTrack(url) {
      if (!url) {
        if (this.preloadedAutomixAudio && this.preloadedAutomixAudio.element) {
          try {
            this.preloadedAutomixAudio.element.pause();
            this.preloadedAutomixAudio.element.removeAttribute('src');
            this.preloadedAutomixAudio.element.load();
          } catch (_) {}
        }
        this.preloadedAutomixAudio = null;
        return;
      }
      if (this.preloadedAutomixAudio && this.preloadedAutomixAudio.url === url) return;
      if (this.preloadedAutomixAudio && this.preloadedAutomixAudio.element) {
        try {
          this.preloadedAutomixAudio.element.pause();
          this.preloadedAutomixAudio.element.removeAttribute('src');
          this.preloadedAutomixAudio.element.load();
        } catch (_) {}
      }
      const el = new Audio();
      el.preload = 'auto';
      el.src = url;
      el.load();
      this.preloadedAutomixAudio = { url, element: el };
    }

    /** Lấy kết quả phân tích cấu trúc nhạc đầy đủ (cached: BPM, Beats, Phrases, Key/Camelot, LUFS) */
    getCachedTrackAnalysis(filePath, projectFilePath) {
      if (!filePath) return null;
      const key = `${filePath}|${projectFilePath || ''}`;
      return this.trackAnalysisCache.get(key) || null;
    }

    /**
     * Phân tích cấu trúc bài nhạc theo automix-guide.md:
     * 1) Ưu tiên đọc file sidecar `<ten_bai>.analysis.json` (nếu đã chạy scripts/analyze.py)
     * 2) Nếu chưa có sidecar, tự động giải mã & phân tích offline bằng JS (BPM, Beat Grid, Downbeat, Phrases, Key/Camelot, LUFS)
     */
    async analyzeTrackFull(filePath, projectFilePath) {
      if (!filePath) return null;
      const key = `${filePath}|${projectFilePath || ''}`;
      if (this.trackAnalysisCache.has(key)) {
        return this.trackAnalysisCache.get(key);
      }
      if (this._pendingAnalysisMap.has(key)) {
        return this._pendingAnalysisMap.get(key);
      }

      const promise = (async () => {
        try {
          // 1. Thử đọc file sidecar .analysis.json nếu có
          if (typeof window !== 'undefined' && window.api && typeof window.api.readTrackAnalysis === 'function') {
            try {
              const sc = await window.api.readTrackAnalysis(filePath, projectFilePath);
              if (sc && sc.ok && sc.data && Number(sc.data.bpm) > 0) {
                const an = {
                  ...sc.data,
                  introSec: Number(sc.data.introSec) || (Array.isArray(sc.data.phrases) && sc.data.phrases[0] ? sc.data.phrases[0].time : 0),
                  outroSec: Number(sc.data.outroSec) || Number(sc.data.duration) || 0,
                  source: 'python-json'
                };
                this.trackAnalysisCache.set(key, an);
                this.mixPointsCache.set(key, {
                  duration: an.duration || 0,
                  introSec: an.introSec || 0,
                  outroSec: an.outroSec || an.duration || 0
                });
                return an;
              }
            } catch (_) {}
          }

          // 2. Phân tích trực tiếp bằng JS DSP hoàn toàn offline
          if (typeof window === 'undefined' || !window.api || typeof window.api.readMediaBuffer !== 'function') {
            return null;
          }
          const res = await window.api.readMediaBuffer(filePath, projectFilePath);
          if (!res || !res.ok || !res.buffer) return null;
          this.ensureContext();
          const audioBuffer = await this.ctx.decodeAudioData(res.buffer.slice(0));
          const channel = audioBuffer.getChannelData(0);
          const sr = audioBuffer.sampleRate || 44100;
          const an = typeof logic.analyzeTrackAudioBuffer === 'function'
            ? logic.analyzeTrackAudioBuffer(channel, sr)
            : { ...logic.detectAudioTrimPoints(channel, sr), bpm: 120, beats: [], phrases: [], key: 'C major', camelot: '8B', lufs: -14 };
          an.source = 'js-dsp';

          this.trackAnalysisCache.set(key, an);
          this.mixPointsCache.set(key, {
            duration: an.duration || 0,
            introSec: an.introSec || 0,
            outroSec: an.outroSec || an.duration || 0
          });
          if (this.trackAnalysisCache.size > 50) {
            const oldest = this.trackAnalysisCache.keys().next().value;
            this.trackAnalysisCache.delete(oldest);
          }
          return an;
        } catch (_) {
          return null;
        } finally {
          this._pendingAnalysisMap.delete(key);
        }
      })();

      this._pendingAnalysisMap.set(key, promise);
      return promise;
    }

    /** Lấy điểm bỏ khoảng lặng đầu/cuối (cached) để Automix trộn đúng đoạn nhạc thật giống Spotify */
    getCachedMixPoints(filePath, projectFilePath) {
      if (!filePath) return null;
      const key = `${filePath}|${projectFilePath || ''}`;
      return this.mixPointsCache.get(key) || null;
    }

    async analyzeTrackMixPoints(filePath, projectFilePath) {
      const full = await this.analyzeTrackFull(filePath, projectFilePath);
      if (!full) return null;
      return {
        duration: full.duration || 0,
        introSec: full.introSec || 0,
        outroSec: full.outroSec || full.duration || 0
      };
    }

    _notifyTrackListChange(reason, meta) {
      if (typeof this.onTrackListStateChange === 'function') {
        try {
          this.onTrackListStateChange(reason, meta || null);
        } catch (_) {}
      }
    }

    /** Giải phóng deck sau khi tắt dần xong */
    _disposeDeck(deck) {
      if (!deck) return;
      clearTimeout(deck.disposeTimer);
      clearTimeout(deck._pauseTimer);
      clearInterval(deck.endCheckTimer);
      clearInterval(deck.tempoRampTimer);
      clearTimeout(deck.tempoRampStartTimer);
      this.fadingDecks.delete(deck);
      this.backgroundDecks.delete(deck);
      if (this.activeMix && (this.activeMix.outDeck === deck || this.activeMix.inDeck === deck)) {
        this.activeMix = null;
      }
      try {
        deck.audio.onended = null;
        deck.audio.onerror = null;
        deck.audio.loop = false;
        deck.audio.pause();
        deck.audio.removeAttribute('src');
        deck.audio.load();
      } catch (_) {}
      try {
        deck.source.disconnect();
        if (deck.trimGain) deck.trimGain.disconnect();
        if (deck.bassEq) deck.bassEq.disconnect();
        if (deck.sweepFilter) deck.sweepFilter.disconnect();
        deck.gain.disconnect();
      } catch (_) {}
    }

    /**
     * Trộn đồng thời 2 deck theo kiến trúc automix-guide.md:
     * - 128-point Equal-Power Crossfade (cos / sin)
     * - Downbeat Center Bass Swap (-30 dB @ 200Hz ngay tại điểm giữa Tmid)
     * - High-Pass Filter Sweep cho bài A ở nửa sau (10Hz -> 800Hz) để mở không gian cho bài B
     * - Beatmatch tốc độ (preservesPitch = true / Key Lock) + Tempo Ramp dịu về 1.0x sau khi trộn xong
     */
    _startSpotifyCrossfade(oldDeck, newDeck, crossfadeSec, style = 'auto', transitionPlan = null) {
      if (!this.ctx || !oldDeck || !newDeck) return;
      const dur = Math.max(0.2, Number(crossfadeSec) || 6.0);
      const curves = typeof logic.computeSpotifyCrossfadeCurves === 'function'
        ? logic.computeSpotifyCrossfadeCurves(style, 128)
        : null;
      const t0 = this.ctx.currentTime + 0.015;
      const tMid = t0 + dur * 0.5;
      const t1 = t0 + dur;

      // Ngắt onended cũ để deck đang fade out không phát nhầm sự kiện kết thúc của bài đã bàn giao
      oldDeck.endedHandled = true;
      try {
        oldDeck.audio.loop = false;
        oldDeck.audio.onended = () => {
          this._disposeDeck(oldDeck);
        };
      } catch (_) {}
      clearInterval(oldDeck.endCheckTimer);
      clearTimeout(oldDeck.disposeTimer);
      clearInterval(oldDeck.tempoRampTimer);
      clearTimeout(oldDeck.tempoRampStartTimer);
      this.backgroundDecks.delete(oldDeck);
      this.fadingDecks.add(oldDeck);

      const outStartVol = Math.max(0.001, Number(oldDeck.gain.gain.value) || oldDeck.targetVol || 1);
      const inTargetVol = logic.clamp(newDeck.targetVol ?? 1, 0.05, 1);
      const isBeatmatched = Boolean(transitionPlan && transitionPlan.beatmatch);

      const applyCurve = (param, arr, scale = 1, fallbackStart = 0, fallbackEnd = 0) => {
        if (!param) return;
        try {
          param.cancelScheduledValues(t0);
          if (arr && arr.length >= 2 && typeof param.setValueCurveAtTime === 'function') {
            const scaled = new Float32Array(arr.length);
            for (let i = 0; i < arr.length; i++) scaled[i] = arr[i] * scale;
            param.setValueAtTime(scaled[0], t0);
            param.setValueCurveAtTime(scaled, t0, dur);
          } else {
            param.setValueAtTime(fallbackStart * scale, t0);
            param.linearRampToValueAtTime(fallbackEnd * scale, t1);
          }
        } catch (_) {
          try {
            param.setValueAtTime(fallbackStart * scale, t0);
            param.linearRampToValueAtTime(fallbackEnd * scale, t1);
          } catch (__) {}
        }
      };

      // 1. Equal-Power Crossfade 128 điểm
      applyCurve(oldDeck.gain.gain, curves && curves.outGain, outStartVol, 1, 0);
      applyCurve(newDeck.gain.gain, curves && curves.inGain, inTargetVol, 0, 1);

      // 2. Bass Swap & High-Pass Sweep theo automix-guide.md
      if (style === 'auto' || style === 'blend' || isBeatmatched) {
        if (isBeatmatched && style === 'auto' && oldDeck.bassEq && newDeck.bassEq) {
          // Đảo bass sắc nét đúng downbeat giữa transition (Tmid - 0.06s -> Tmid + 0.06s)
          const swapHalf = Math.min(0.18, dur * 0.04);
          try {
            oldDeck.bassEq.gain.cancelScheduledValues(t0);
            oldDeck.bassEq.gain.setValueAtTime(0, t0);
            oldDeck.bassEq.gain.setValueAtTime(0, Math.max(t0, tMid - swapHalf));
            oldDeck.bassEq.gain.linearRampToValueAtTime(-30, Math.min(t1, tMid + swapHalf));

            newDeck.bassEq.gain.cancelScheduledValues(t0);
            newDeck.bassEq.gain.setValueAtTime(-30, t0);
            newDeck.bassEq.gain.setValueAtTime(-30, Math.max(t0, tMid - swapHalf));
            newDeck.bassEq.gain.linearRampToValueAtTime(0, Math.min(t1, tMid + swapHalf));
          } catch (_) {}
        } else {
          if (oldDeck.bassEq && curves) applyCurve(oldDeck.bassEq.gain, curves.outBassDb, 1, 0, -24);
          if (newDeck.bassEq && curves) applyCurve(newDeck.bassEq.gain, curves.inBassDb, 1, -24, 0);
        }

        // High-pass sweep cho bài A ở nửa sau (10Hz -> 800Hz) đúng automix-guide.md
        if (oldDeck.sweepFilter) {
          try {
            oldDeck.sweepFilter.frequency.cancelScheduledValues(t0);
            oldDeck.sweepFilter.frequency.setValueAtTime(10, t0);
            oldDeck.sweepFilter.frequency.setValueAtTime(10, tMid);
            oldDeck.sweepFilter.frequency.exponentialRampToValueAtTime(800, t1);
          } catch (_) {}
        }
      } else if (style === 'rise') {
        if (oldDeck.bassEq && curves) applyCurve(oldDeck.bassEq.gain, curves.outBassDb, 1, 0, -24);
        if (newDeck.bassEq && curves) applyCurve(newDeck.bassEq.gain, curves.inBassDb, 1, -24, 0);
        if (newDeck.sweepFilter && curves) applyCurve(newDeck.sweepFilter.frequency, curves.inHpfHz, 1, 1400, 10);
      } else {
        // 'fade': EQ phẳng trong suốt
        if (oldDeck.bassEq) oldDeck.bassEq.gain.setTargetAtTime(0, t0, 0.02);
        if (newDeck.bassEq) newDeck.bassEq.gain.setTargetAtTime(0, t0, 0.02);
      }

      // 3. Nếu đang beatmatch lệch tempo: sau khi trộn xong (T1), kéo dần rateB về 1.0x trong 10 giây (Tempo Ramp)
      if (newDeck.beatmatchRate && Math.abs(newDeck.beatmatchRate - 1.0) > 0.004) {
        newDeck.tempoRampStartTimer = setTimeout(() => {
          if (this.activeDeck !== newDeck || !newDeck.audio || newDeck.endedHandled) return;
          const rampSteps = 40; // 40 x 250ms = 10 giây
          const startRate = newDeck.beatmatchRate;
          let step = 0;
          newDeck.tempoRampTimer = setInterval(() => {
            if (this.activeDeck !== newDeck || !newDeck.audio || newDeck.endedHandled) {
              clearInterval(newDeck.tempoRampTimer);
              newDeck.tempoRampTimer = null;
              return;
            }
            step++;
            const p = Math.min(1, step / rampSteps);
            const smoothP = p * p * (3 - 2 * p);
            const curRate = startRate + (1.0 - startRate) * smoothP;
            newDeck.beatmatchRate = curRate;
            try {
              newDeck.audio.playbackRate = logic.clamp(curRate * this.playbackRate + this.pitchBendDelta, 0.5, 1.5);
            } catch (_) {}
            if (p >= 1) {
              newDeck.beatmatchRate = 1.0;
              clearInterval(newDeck.tempoRampTimer);
              newDeck.tempoRampTimer = null;
            }
          }, 250);
        }, dur * 1000 + 300);
      }

      this.activeMix = {
        outDeck: oldDeck,
        inDeck: newDeck,
        startCtxTime: t0,
        durSec: dur,
        style: style || 'auto',
        beatmatch: isBeatmatched,
        beatsLen: transitionPlan ? transitionPlan.L : null,
        outBaseVol: outStartVol,
        inBaseVol: inTargetVol,
        manualOverride: false
      };

      oldDeck.disposeTimer = setTimeout(() => {
        if (this.activeMix && this.activeMix.outDeck === oldDeck && this.activeMix.manualOverride) {
          return;
        }
        this._disposeDeck(oldDeck);
      }, dur * 1000 + 250);
    }

    /** Chỉnh tay thanh Crossfader A↔B theo thời gian thực khi đang trộn 2 bài */
    setLiveCrossfadePosition(norm0to1, activeIsB) {
      if (!this.ctx || !this.activeMix) return false;
      const mix = this.activeMix;
      if (!mix.outDeck || !mix.inDeck) return false;
      // p = 0 nghĩa là nghe 100% bài cũ (outDeck), p = 1 là nghe 100% bài mới (inDeck)
      const sliderNorm = logic.clamp(Number(norm0to1) || 0, 0, 1);
      const p = activeIsB ? sliderNorm : (1 - sliderNorm);
      mix.manualOverride = true;
      clearTimeout(mix.outDeck.disposeTimer);

      const now = this.ctx.currentTime;
      const outGainVal = Math.cos(p * Math.PI * 0.5) * mix.outBaseVol;
      const inGainVal = Math.sin(p * Math.PI * 0.5) * mix.inBaseVol;
      const swap = logic.clamp((p - 0.36) / 0.28, 0, 1);
      const smoothSwap = swap * swap * (3 - 2 * swap);

      try {
        mix.outDeck.gain.gain.cancelScheduledValues(now);
        mix.outDeck.gain.gain.setTargetAtTime(outGainVal, now, 0.015);
        mix.inDeck.gain.gain.cancelScheduledValues(now);
        mix.inDeck.gain.gain.setTargetAtTime(inGainVal, now, 0.015);
        if (mix.outDeck.bassEq) {
          mix.outDeck.bassEq.gain.cancelScheduledValues(now);
          mix.outDeck.bassEq.gain.setTargetAtTime(-22 * smoothSwap, now, 0.02);
        }
        if (mix.inDeck.bassEq) {
          mix.inDeck.bassEq.gain.cancelScheduledValues(now);
          mix.inDeck.bassEq.gain.setTargetAtTime(-22 * (1 - smoothSwap), now, 0.02);
        }
      } catch (_) {}
      return true;
    }

    /** Trả về trạng thái 2 deck đang trộn song song (cho hiển thị Deck A / B realtime) */
    getActiveMixInfo() {
      if (!this.ctx || !this.activeMix) return null;
      const m = this.activeMix;
      const outA = m.outDeck && m.outDeck.audio;
      const inA = m.inDeck && m.inDeck.audio;
      if (!outA || !inA) return null;
      const progress = logic.clamp((this.ctx.currentTime - m.startCtxTime) / Math.max(0.1, m.durSec), 0, 1);
      return {
        active: progress < 1 || m.manualOverride,
        progress,
        style: m.style,
        beatmatch: Boolean(m.beatmatch),
        beatsLen: m.beatsLen || null,
        outTrackId: m.outDeck.trackId,
        outCurrentTime: outA.currentTime || 0,
        outDuration: Number.isFinite(outA.duration) ? outA.duration : 0,
        inTrackId: m.inDeck.trackId,
        inCurrentTime: inA.currentTime || 0,
        inDuration: Number.isFinite(inA.duration) ? inA.duration : 0
      };
    }

    /** Bật/tắt lặp lại bài hiện tại (Loop cả bài nhạc — mượt không ngắt quãng) */
    setTrackLoop(enabled) {
      const flag = Boolean(enabled);
      if (!this.activeDeck || this.activeDeck.origin !== 'tracklist') return flag;
      const deck = this.activeDeck;
      deck.loopTrack = flag;
      if (deck.audio) {
        const hasCustomTrim = (deck.startAt > 0.05) || (deck.endAt > deck.startAt);
        deck.audio.loop = Boolean(flag && !hasCustomTrim);
      }
      return flag;
    }

    /** Tắt dần một deck rồi giải phóng */
    _buildEqualPowerCurve(fromVal, toVal, isFadeIn, steps = 64) {
      const curve = new Float32Array(steps);
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1);
        const shaped = isFadeIn
          ? Math.sin(t * Math.PI * 0.5)
          : Math.cos(t * Math.PI * 0.5);
        curve[i] = isFadeIn
          ? fromVal + (toVal - fromVal) * shaped
          : toVal + (fromVal - toVal) * shaped;
      }
      return curve;
    }

    _fadeOutDeck(deck, fadeSec) {
      if (!deck || !this.ctx) return;
      const wasTrackList = deck.origin === 'tracklist';
      const oldTrackId = deck.trackId;
      if (this.activeDeck === deck) {
        this.activeDeck = null;
      }
      this.backgroundDecks.delete(deck);
      this.fadingDecks.add(deck);
      clearTimeout(deck.disposeTimer);

      const dur = Math.max(0.02, Number(fadeSec) || 0.02);
      const now = this.ctx.currentTime;
      const g = deck.gain.gain;
      const currentVal = Math.max(0, g.value);
      g.cancelScheduledValues(now);
      g.setValueAtTime(currentVal, now);
      if (dur >= 0.15 && typeof g.setValueCurveAtTime === 'function') {
        try {
          g.setValueCurveAtTime(this._buildEqualPowerCurve(currentVal, 0, false, 64), now, dur);
        } catch (_) {
          g.linearRampToValueAtTime(0, now + dur);
        }
      } else {
        g.linearRampToValueAtTime(0, now + dur);
      }

      if (wasTrackList) {
        this._notifyTrackListChange('fadeout', { trackId: oldTrackId, fadeSec: dur });
      }

      deck.disposeTimer = setTimeout(() => {
        this._disposeDeck(deck);
      }, dur * 1000 + 80);
    }

    /** Tắt dần bài đang phát (Nút F - 2s hoặc Shift+F - 3s), bao gồm cả Cue, Track List & 2 deck đang Automix */
    fadeOutCurrent(fadeSec = 2.0) {
      this.activeMix = null;
      if (this.activeDeck) {
        this._fadeOutDeck(this.activeDeck, fadeSec);
      }
      for (const bg of Array.from(this.backgroundDecks)) {
        this._fadeOutDeck(bg, fadeSec);
      }
      for (const fd of Array.from(this.fadingDecks)) {
        this._fadeOutDeck(fd, Math.min(fadeSec, 0.8));
      }
    }

    /** Dừng khẩn cấp toàn bộ nhạc (Nút Esc - 0.3s), bao gồm cả Cue, Track List & SFX */
    stopAll(fadeSec = 0.3) {
      this.setLoopEnabled(false);
      this.cuePointSec = null;
      this.hotCues = [null, null, null, null];
      if (this.activeDeck) {
        this._fadeOutDeck(this.activeDeck, fadeSec);
      }
      for (const bg of Array.from(this.backgroundDecks)) {
        this._fadeOutDeck(bg, fadeSec);
      }
      for (const d of Array.from(this.fadingDecks)) {
        this._fadeOutDeck(d, Math.min(fadeSec, 0.25));
      }
      this.stopAllSfx(0.2);
      this.resetBassDetector();
      this._notifyTrackListChange('stop-all', null);
    }

    /** Tạm dừng / phát tiếp bài đang phát trên deck chính (có fade mượt) */
    togglePauseActive(fadeSec = 1.2) {
      if (!this.activeDeck || !this.activeDeck.audio) return { ok: false, paused: false };
      this.ensureContext();
      const deck = this.activeDeck;
      const a = deck.audio;
      const dur = Math.max(0.15, Number(fadeSec) || 1.2);
      const now = this.ctx.currentTime;
      const g = deck.gain && deck.gain.gain;

      if (a.paused || deck._isPausing) {
        clearTimeout(deck._pauseTimer);
        deck._pauseTimer = null;
        deck._isPausing = false;
        const targetGain = deck._resumeGain !== undefined ? deck._resumeGain : 1;
        if (g) {
          const cur = Math.max(0, g.value);
          g.cancelScheduledValues(now);
          g.setValueAtTime(cur, now);
          g.linearRampToValueAtTime(targetGain, now + Math.min(dur, 0.8));
        }
        a.play().catch(() => {});
        this._notifyTrackListChange('resume', { trackId: deck.trackId });
        return { ok: true, paused: false };
      }

      clearTimeout(deck._pauseTimer);
      deck._isPausing = true;
      if (g) {
        const cur = g.value;
        if (cur > 0.01) deck._resumeGain = cur;
        g.cancelScheduledValues(now);
        g.setValueAtTime(cur, now);
        g.linearRampToValueAtTime(0, now + dur);
      }
      deck._pauseTimer = setTimeout(() => {
        deck._pauseTimer = null;
        if (deck._isPausing && deck.audio) {
          deck.audio.pause();
        }
      }, dur * 1000 + 30);
      this._notifyTrackListChange('pause', { trackId: deck.trackId });
      return { ok: true, paused: true };
    }

    /** Tua về đầu bài đang phát (hoặc startAt) */
    restartActive() {
      if (!this.activeDeck || !this.activeDeck.audio) return false;
      this.ensureContext();
      const a = this.activeDeck.audio;
      try {
        a.currentTime = Math.max(0, this.activeDeck.startAt || 0);
        if (a.paused) {
          a.play().catch(() => {});
        }
        this._notifyTrackListChange('restart', { trackId: this.activeDeck.trackId });
        return true;
      } catch (_) {
        return false;
      }
    }

    /** Phát nhạc cho một cue (bảo toàn nhạc Track List khi Cue chỉ có ảnh/video không kèm nhạc) */
    playCue(cue, resolvedUrl, opts) {
      this.ensureContext();
      if (cue && cue.fx) {
        this.configureBassAnalysis(cue.fx);
      }

      const options = opts && typeof opts === 'object' ? opts : {};
      const fadeTrackOnCueAudio = options.fadeTrackOnCueAudio !== undefined
        ? Boolean(options.fadeTrackOnCueAudio)
        : true;
      const trackCrossfadeSec = options.crossfadeSec !== undefined
        ? Math.max(0, Number(options.crossfadeSec))
        : null;

      if (!resolvedUrl) {
        // Nếu nhạc đang phát đến từ Track List thủ công và Cue mới KHÔNG có nhạc -> giữ nguyên nhạc Track List!
        if (this.activeDeck && this.activeDeck.origin === 'tracklist') {
          return;
        }
        // Mặc định khi chuyển sang Cue khác không có nhạc: tắt dần nhạc của Cue trước cùng lúc chuyển slide,
        // trừ khi người dùng chủ động bật keepAudio ("Giữ nhạc của Cue trước tiếp tục phát").
        if (!cue || !cue.keepAudio) {
          if (this.activeDeck) {
            this._fadeOutDeck(this.activeDeck, cue ? (cue.fadeOut ?? cue.dur ?? 0.8) : 0.8);
          }
          this.resetBassDetector();
        }
        return;
      }

      const oldDeck = this.activeDeck;
      if (oldDeck) {
        if (oldDeck.origin === 'tracklist') {
          if (fadeTrackOnCueAudio) {
            this._fadeOutDeck(oldDeck, trackCrossfadeSec !== null ? trackCrossfadeSec : (cue.fadeOut ?? 1.5));
          } else {
            this.backgroundDecks.add(oldDeck);
            this.activeDeck = null;
          }
        } else {
          this._fadeOutDeck(oldDeck, cue.fadeOut ?? 1.0);
        }
      }
      this.resetBassDetector();

      let audioEl;
      if (this.preloadedAudio && this.preloadedAudio.url === resolvedUrl) {
        audioEl = this.preloadedAudio.element;
        this.preloadedAudio = null;
      } else {
        audioEl = new Audio();
        audioEl.preload = 'auto';
        audioEl.src = resolvedUrl;
      }

      const source = this.ctx.createMediaElementSource(audioEl);
      const gain = this.ctx.createGain();
      source.connect(gain);
      gain.connect(this.musicBus);

      const targetVol = logic.clamp((cue.vol ?? 100) / 100, 0, 1);
      const fadeInSec = Math.max(0, Number(cue.fadeIn ?? 0.5));
      const now = this.ctx.currentTime;

      gain.gain.cancelScheduledValues(now);
      if (fadeInSec > 0.02) {
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(targetVol, now + fadeInSec);
      } else {
        gain.gain.setValueAtTime(targetVol, now);
      }

      const deck = {
        origin: 'cue',
        cueId: cue.id,
        trackId: null,
        playlistId: null,
        title: cue.name,
        fileName: window.api.baseName(cue.aud || ''),
        url: resolvedUrl,
        audio: audioEl,
        source,
        gain,
        startAt: Math.max(0, Number(cue.startAt) || 0),
        endAt: Math.max(0, Number(cue.endAt) || 0),
        disposeTimer: null,
        endCheckTimer: null,
        endedHandled: false
      };

      this.setLoopEnabled(false);
      this.cuePointSec = null;
      this.hotCues = [null, null, null, null];
      this._applyPlaybackRateToDeck(audioEl);

      this.activeDeck = deck;

      const triggerEnd = () => {
        if (deck.endedHandled) return;
        deck.endedHandled = true;
        const wasActive = this.activeDeck === deck;
        this._disposeDeck(deck);
        if (wasActive) {
          this.activeDeck = null;
          if (typeof this.onAudioEnded === 'function') {
            this.onAudioEnded(deck.cueId);
          }
        }
      };

      audioEl.onended = triggerEnd;
      audioEl.onerror = () => {
        const msg = 'Không phát được file nhạc này (hãy kiểm tra định dạng MP3/WAV/AAC).';
        if (typeof this.onAudioError === 'function') {
          this.onAudioError({ origin: 'cue', cueId: cue.id, path: cue.aud, message: msg });
        }
        this._disposeDeck(deck);
        if (this.activeDeck === deck) this.activeDeck = null;
      };

      if (deck.startAt > 0) {
        const applyStart = () => {
          try {
            if (deck.startAt < (audioEl.duration || Infinity)) {
              audioEl.currentTime = deck.startAt;
            }
          } catch (_) {}
        };
        if (audioEl.readyState >= 1) {
          applyStart();
        } else {
          audioEl.addEventListener('loadedmetadata', applyStart, { once: true });
        }
      }

      if (deck.endAt > deck.startAt) {
        deck.endCheckTimer = setInterval(() => {
          if (audioEl.currentTime >= deck.endAt) {
            triggerEnd();
          }
        }, 80);
      }

      audioEl.play().catch((err) => {
        if (typeof this.onAudioError === 'function') {
          this.onAudioError({
            origin: 'cue',
            cueId: cue.id,
            path: cue.aud,
            message: 'Không khởi phát được nhạc: ' + (err && err.message ? err.message : String(err))
          });
        }
      });
    }

    /**
     * Phát một bài nhạc từ Track List / Automix qua CÙNG musicBus -> masterGain -> analyser -> bass-onset
     * Hỗ trợ Spotify-style Equal-Power Crossfade + Center Bass Swap EQ + Smart Intro Trim + Seamless Loop.
     */
    playTrackListItem(track, resolvedUrl, opts) {
      if (!track || !resolvedUrl) return false;
      this.ensureContext();

      const options = opts && typeof opts === 'object' ? opts : {};
      const fadeInSec = Math.max(0, Number(options.fadeInSec ?? 0.35));
      const crossfadeSec = Math.max(0, Number(options.crossfadeSec ?? 1.5));
      const fadeCurrentOnPlay = options.fadeCurrentOnPlay !== undefined ? Boolean(options.fadeCurrentOnPlay) : true;
      const playlistId = options.playlistId || null;
      const isAutomix = Boolean(options.isAutomix);
      const automixStyle = options.automixStyle || 'auto';
      const loopTrack = Boolean(options.loopTrack);
      const introTrimSec = Math.max(0, Number(options.introTrimSec) || 0);
      const transitionPlan = options.transitionPlan || null;
      const lufsTrimGain = isAutomix
        ? logic.clamp(Number(options.trimGain ?? (transitionPlan && transitionPlan.trimGainB) ?? 1.0), 0.35, 2.0)
        : 1.0;
      const beatmatchRate = (isAutomix && transitionPlan && transitionPlan.beatmatch && Number(transitionPlan.rateB) > 0)
        ? logic.clamp(Number(transitionPlan.rateB), 0.9, 1.1)
        : 1.0;

      const oldDeck = this.activeDeck;
      const hadActivePlayingDeck = Boolean(oldDeck && oldDeck.audio && !oldDeck.audio.paused && !oldDeck.audio.ended);
      const useSpotifyMix = Boolean(hadActivePlayingDeck && fadeCurrentOnPlay && crossfadeSec > 0.15);

      // Dọn các deck đang fade dở từ lần chuyển trước (không chạm vào oldDeck nếu chuẩn bị mix trực tiếp)
      if (fadeCurrentOnPlay) {
        for (const bg of Array.from(this.backgroundDecks)) {
          if (bg !== oldDeck) this._fadeOutDeck(bg, Math.min(crossfadeSec, 1.0));
        }
        for (const fd of Array.from(this.fadingDecks)) {
          if (fd !== oldDeck) this._fadeOutDeck(fd, 0.35);
        }
      }

      if (oldDeck && !useSpotifyMix) {
        if (fadeCurrentOnPlay) {
          this._fadeOutDeck(oldDeck, crossfadeSec);
        } else if (oldDeck.origin === 'tracklist' && oldDeck.trackId === track.id) {
          this._fadeOutDeck(oldDeck, 0.03);
        } else {
          this.backgroundDecks.add(oldDeck);
          this.activeDeck = null;
        }
      }
      if (!useSpotifyMix) {
        this.resetBassDetector();
      }

      let audioEl;
      if (this.preloadedAutomixAudio && this.preloadedAutomixAudio.url === resolvedUrl) {
        audioEl = this.preloadedAutomixAudio.element;
        this.preloadedAutomixAudio = null;
      } else if (this.preloadedTrackListAudio && this.preloadedTrackListAudio.url === resolvedUrl) {
        audioEl = this.preloadedTrackListAudio.element;
        this.preloadedTrackListAudio = null;
      } else {
        audioEl = new Audio();
        audioEl.preload = 'auto';
        audioEl.src = resolvedUrl;
      }

      const source = this.ctx.createMediaElementSource(audioEl);
      // Chuỗi DSP chuẩn automix-guide.md: source -> trim (LUFS -14dB) -> lowshelf (200Hz) -> highpass (10Hz) -> fader -> musicBus
      const trimGain = this.ctx.createGain();
      trimGain.gain.value = lufsTrimGain;

      const bassEq = this.ctx.createBiquadFilter();
      bassEq.type = 'lowshelf';
      bassEq.frequency.value = 200;
      bassEq.gain.value = 0;

      const sweepFilter = this.ctx.createBiquadFilter();
      sweepFilter.type = 'highpass';
      sweepFilter.frequency.value = 10;
      sweepFilter.Q.value = 0.707;

      const gain = this.ctx.createGain();
      source.connect(trimGain);
      trimGain.connect(bassEq);
      bassEq.connect(sweepFilter);
      sweepFilter.connect(gain);
      gain.connect(this.musicBus);

      const targetVol = logic.clamp((track.vol ?? 100) / 100, 0, 1);
      const effectiveFadeIn = useSpotifyMix ? crossfadeSec : fadeInSec;
      const now = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      if (effectiveFadeIn > 0.02) {
        gain.gain.setValueAtTime(0, now);
      } else {
        gain.gain.setValueAtTime(targetVol, now);
      }

      const effectiveStartAt = Math.max(
        Math.max(0, Number(track.startAt) || 0),
        isAutomix && !(Number(track.startAt) > 0) ? introTrimSec : 0
      );
      const effectiveEndAt = Math.max(0, Number(track.endAt) || 0);

      const deck = {
        origin: 'tracklist',
        cueId: null,
        trackId: track.id,
        playlistId,
        isAutomix,
        title: track.title || window.api.baseName(track.file || ''),
        fileName: window.api.baseName(track.file || ''),
        url: resolvedUrl,
        audio: audioEl,
        source,
        trimGain,
        bassEq,
        sweepFilter,
        gain,
        targetVol,
        beatmatchRate,
        loopTrack,
        startAt: effectiveStartAt,
        endAt: effectiveEndAt,
        disposeTimer: null,
        endCheckTimer: null,
        tempoRampTimer: null,
        tempoRampStartTimer: null,
        endedHandled: false
      };

      // Nếu không có mốc cắt đầu/cuối tùy chỉnh thì bật luôn HTML5 audio.loop cho Loop mượt 0ms!
      const hasCustomTrim = (deck.startAt > 0.05) || (deck.endAt > deck.startAt);
      audioEl.loop = Boolean(deck.loopTrack && !hasCustomTrim);

      let fadeInTriggered = false;
      const triggerFadeInNow = () => {
        if (fadeInTriggered || !this.ctx || deck.endedHandled) return;
        fadeInTriggered = true;
        if (useSpotifyMix && oldDeck && !oldDeck.endedHandled) {
          this._startSpotifyCrossfade(oldDeck, deck, crossfadeSec, automixStyle, transitionPlan);
          return;
        }
        if (effectiveFadeIn <= 0.02) return;
        const t = this.ctx.currentTime;
        gain.gain.cancelScheduledValues(t);
        gain.gain.setValueAtTime(0, t);
        // Smooth S-curve fade-in cho lần bấm phát đầu tiên
        const steps = 24;
        const arr = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
          const p = i / (steps - 1);
          arr[i] = Math.sin(p * Math.PI * 0.5) * targetVol;
        }
        if (typeof gain.gain.setValueCurveAtTime === 'function') {
          try {
            gain.gain.setValueCurveAtTime(arr, t, effectiveFadeIn);
            return;
          } catch (_) {}
        }
        gain.gain.linearRampToValueAtTime(targetVol, t + effectiveFadeIn);
      };

      // Dự phòng nếu file giải mã chậm hơn 400ms thì vẫn bắt đầu trộn bài cũ tránh treo
      if (useSpotifyMix) {
        setTimeout(() => {
          if (!fadeInTriggered && !deck.endedHandled) triggerFadeInNow();
        }, 400);
      }

      this.activeDeck = deck;
      try {
        const effRate = logic.clamp(this.playbackRate * beatmatchRate + this.pitchBendDelta, 0.5, 1.5);
        audioEl.playbackRate = effRate;
        if ('preservesPitch' in audioEl) {
          audioEl.preservesPitch = true; // Key Lock tự động giữ đúng tông khi beatmatch!
        }
      } catch (_) {}

      const loopRestartDeck = () => {
        if (!deck.audio || deck.endedHandled) return false;
        try {
          deck.audio.currentTime = Math.max(0, deck.startAt || 0);
          if (deck.audio.paused) {
            deck.audio.play().catch(() => {});
          }
          this._notifyTrackListChange('loop-restart', { trackId: deck.trackId, playlistId: deck.playlistId });
          return true;
        } catch (_) {
          return false;
        }
      };

      const triggerEnd = () => {
        if (deck.endedHandled) return;
        // Nếu đang bật Loop cho bài này thì tự quay lại đầu bài mượt mà (KHÔNG kết thúc!)
        if (deck.loopTrack && this.activeDeck === deck) {
          if (loopRestartDeck()) return;
        }
        deck.endedHandled = true;
        const wasActive = this.activeDeck === deck;
        this._disposeDeck(deck);
        if (wasActive) {
          this.activeDeck = null;
        }
        if (typeof this.onTrackListEnded === 'function') {
          this.onTrackListEnded({
            trackId: deck.trackId,
            playlistId: deck.playlistId,
            wasActive
          });
        }
        this._notifyTrackListChange('ended', { trackId: deck.trackId, playlistId: deck.playlistId });
      };

      audioEl.onended = triggerEnd;
      audioEl.onerror = () => {
        // Nếu bài mới lỗi khi đang định mix thì vẫn giữ bài cũ hoặc hạ mượt an toàn
        if (useSpotifyMix && oldDeck && !oldDeck.endedHandled) {
          this._fadeOutDeck(oldDeck, 0.5);
        }
        const msg = `Không phát được bài "${deck.title}" (thiếu file hoặc định dạng không hỗ trợ).`;
        if (typeof this.onAudioError === 'function') {
          this.onAudioError({ origin: 'tracklist', trackId: track.id, path: track.file, message: msg });
        }
        this._disposeDeck(deck);
        if (this.activeDeck === deck) this.activeDeck = null;
        this._notifyTrackListChange('error', { trackId: track.id, message: msg });
      };

      if (deck.startAt > 0) {
        const applyStart = () => {
          try {
            if (deck.startAt < (audioEl.duration || Infinity) - 1) {
              audioEl.currentTime = deck.startAt;
            }
          } catch (_) {}
        };
        if (audioEl.readyState >= 1) {
          applyStart();
        } else {
          audioEl.addEventListener('loadedmetadata', applyStart, { once: true });
        }
      }

      if (deck.endAt > deck.startAt) {
        deck.endCheckTimer = setInterval(() => {
          if (audioEl.currentTime >= deck.endAt) {
            if (deck.loopTrack && this.activeDeck === deck) {
              loopRestartDeck();
            } else {
              triggerEnd();
            }
          }
        }, 60);
      }

      audioEl.addEventListener('playing', triggerFadeInNow, { once: true });
      audioEl.play().then(triggerFadeInNow).catch((err) => {
        if (useSpotifyMix && oldDeck && !oldDeck.endedHandled) {
          this._fadeOutDeck(oldDeck, 0.5);
        }
        const msg = `Không phát được "${deck.title}": ` + (err && err.message ? err.message : String(err));
        if (typeof this.onAudioError === 'function') {
          this.onAudioError({ origin: 'tracklist', trackId: track.id, path: track.file, message: msg });
        }
        this._disposeDeck(deck);
        if (this.activeDeck === deck) this.activeDeck = null;
        this._notifyTrackListChange('error', { trackId: track.id, message: msg });
      });

      this._notifyTrackListChange('play', { trackId: deck.trackId, playlistId: deck.playlistId });
      return true;
    }

    seekActive(seconds) {
      if (!this.activeDeck) return;
      const a = this.activeDeck.audio;
      if (!a || !Number.isFinite(a.duration)) return;
      a.currentTime = logic.clamp(seconds, 0, Math.max(0, a.duration - 0.05));
    }

    /** Áp dụng tốc độ phát (Pitch + Pitch Bend + Key Lock) lên deck */
    _applyPlaybackRateToDeck(audioEl) {
      if (!audioEl) return;
      const eff = logic.clamp(this.playbackRate + this.pitchBendDelta, 0.5, 1.5);
      try {
        audioEl.playbackRate = eff;
        if ('preservesPitch' in audioEl) {
          audioEl.preservesPitch = Boolean(this.keyLock);
        }
      } catch (_) {}
    }

    /** Chỉnh tốc độ phát nhạc (Pitch / Tempo VirtualDJ-style: 0.5x – 1.5x) */
    setPlaybackRate(rate) {
      const next = logic.clamp(Number(rate) || 1.0, 0.5, 1.5);
      this.playbackRate = next;
      if (this.activeDeck && this.activeDeck.audio) {
        this._applyPlaybackRateToDeck(this.activeDeck.audio);
      }
      return next;
    }

    getPlaybackRate() {
      return this.playbackRate;
    }

    /** Đẩy nhẹ tốc độ tạm thời giống chạm mâm xoay Jog Wheel (- / +) */
    setPitchBend(delta) {
      this.pitchBendDelta = logic.clamp(Number(delta) || 0, -0.15, 0.15);
      if (this.activeDeck && this.activeDeck.audio) {
        this._applyPlaybackRateToDeck(this.activeDeck.audio);
      }
    }

    /** Bật/tắt Key Lock (Master Tempo — giữ tông khi đổi tốc độ) */
    setKeyLock(enabled) {
      this.keyLock = Boolean(enabled);
      if (this.activeDeck && this.activeDeck.audio) {
        this._applyPlaybackRateToDeck(this.activeDeck.audio);
      }
      return this.keyLock;
    }

    getKeyLock() {
      return this.keyLock;
    }

    /** Tạm dừng / Phát tiếp bài nhạc đang chạy như nút Play/Pause VirtualDJ */
    togglePlayPause() {
      if (!this.activeDeck || !this.activeDeck.audio) return false;
      const a = this.activeDeck.audio;
      if (a.paused) {
        a.play().catch(() => {});
        return true;
      }
      a.pause();
      return false;
    }

    /** Cập nhật 3-Band EQ (Low / Mid / High, -24dB..+12dB) và Kill switch */
    _applyEqBand(band) {
      if (!this.ctx) return;
      const node = band === 'low' ? this.eqLowNode : (band === 'mid' ? this.eqMidNode : this.eqHighNode);
      if (!node) return;
      const db = this.eqKills[band] ? -36 : logic.clamp(this.eqGains[band] || 0, -24, 12);
      node.gain.setTargetAtTime(db, this.ctx.currentTime, 0.015);
    }

    setEqBand(band, db) {
      if (!['low', 'mid', 'high'].includes(band)) return 0;
      this.eqGains[band] = logic.clamp(Number(db) || 0, -24, 12);
      this._applyEqBand(band);
      return this.eqGains[band];
    }

    toggleEqKill(band) {
      if (!['low', 'mid', 'high'].includes(band)) return false;
      this.eqKills[band] = !this.eqKills[band];
      this._applyEqBand(band);
      return this.eqKills[band];
    }

    getEqState() {
      return {
        gains: { ...this.eqGains },
        kills: { ...this.eqKills }
      };
    }

    /** Echo FX đồng bộ BPM (0 = tắt, 1..100 = độ dày Echo theo 3/4 nhịp) */
    setDjEcho(amount0to100, bpm = 120) {
      const v = logic.clamp(Number(amount0to100) || 0, 0, 100);
      this.djEchoValue = v;
      if (!this.ctx || !this.echoDelayNode || !this.echoFeedbackNode || !this.echoWetGain) return v;
      const now = this.ctx.currentTime;
      const safeBpm = logic.clamp(Number(bpm) || 120, 40, 240);
      const delaySec = logic.clamp((60 / safeBpm) * 0.75, 0.08, 1.9);
      const norm = v / 100;
      this.echoDelayNode.delayTime.setTargetAtTime(delaySec, now, 0.02);
      this.echoFeedbackNode.gain.setTargetAtTime(norm > 0.02 ? 0.15 + norm * 0.55 : 0, now, 0.02);
      this.echoWetGain.gain.setTargetAtTime(norm > 0.02 ? norm * 0.75 : 0, now, 0.02);
      return v;
    }

    getDjEcho() {
      return this.djEchoValue;
    }

    /** 4 Hot Cues (HC1..HC4): bấm lần đầu để ghi mốc, bấm tiếp để nhảy tức thì */
    triggerHotCue(slotIndex, forceMark = false) {
      const idx = Math.floor(Number(slotIndex));
      if (idx < 0 || idx >= this.hotCues.length) return null;
      if (!this.activeDeck || !this.activeDeck.audio) return null;
      const a = this.activeDeck.audio;
      if (forceMark || this.hotCues[idx] === null) {
        this.hotCues[idx] = Math.max(0, a.currentTime || 0);
        return { action: 'marked', index: idx, timeSec: this.hotCues[idx] };
      }
      this.seekActive(this.hotCues[idx]);
      if (a.paused) a.play().catch(() => {});
      return { action: 'jumped', index: idx, timeSec: this.hotCues[idx] };
    }

    clearHotCue(slotIndex) {
      const idx = Math.floor(Number(slotIndex));
      if (idx < 0 || idx >= this.hotCues.length) return;
      this.hotCues[idx] = null;
    }

    getHotCues() {
      return this.hotCues.slice();
    }

    /** Bộ lọc DJ Color Filter (-100 = Low-Pass, 0 = Bypass, +100 = High-Pass) */
    setDjFilter(valNeg100ToPos100) {
      const v = logic.clamp(Number(valNeg100ToPos100) || 0, -100, 100);
      this.djFilterValue = v;
      if (!this.ctx || !this.djFilterNode) return v;
      const now = this.ctx.currentTime;
      if (Math.abs(v) <= 2) {
        this.djFilterNode.type = 'allpass';
        this.djFilterNode.frequency.setTargetAtTime(1000, now, 0.02);
        this.djFilterNode.Q.setTargetAtTime(0.7, now, 0.02);
      } else if (v < 0) {
        // Low-pass sweep từ 18000Hz xuống 200Hz theo thang log
        const norm = Math.abs(v) / 100;
        const freq = 18000 * Math.pow(200 / 18000, norm);
        this.djFilterNode.type = 'lowpass';
        this.djFilterNode.frequency.setTargetAtTime(freq, now, 0.02);
        this.djFilterNode.Q.setTargetAtTime(1.2 + norm * 3.0, now, 0.02);
      } else {
        // High-pass sweep từ 40Hz lên 5500Hz theo thang log
        const norm = v / 100;
        const freq = 40 * Math.pow(5500 / 40, norm);
        this.djFilterNode.type = 'highpass';
        this.djFilterNode.frequency.setTargetAtTime(freq, now, 0.02);
        this.djFilterNode.Q.setTargetAtTime(1.2 + norm * 3.0, now, 0.02);
      }
      return v;
    }

    getDjFilter() {
      return this.djFilterValue;
    }

    /** Cross-fader giữa Nhạc nền (0) và SFX (1), giữ cân bằng 100% ở giữa (0.5) */
    setCrossFader(norm0to1) {
      this.crossFader = logic.clamp(Number(norm0to1), 0, 1);
      this._applyMasterGains();
      return this.crossFader;
    }

    getCrossFader() {
      return this.crossFader;
    }

    /** Đánh dấu hoặc nhảy về điểm Cue trên track đang phát */
    setCuePoint(forceMark = false) {
      if (!this.activeDeck || !this.activeDeck.audio) return null;
      const a = this.activeDeck.audio;
      if (forceMark || this.cuePointSec === null) {
        this.cuePointSec = Math.max(0, a.currentTime || 0);
        return { action: 'marked', timeSec: this.cuePointSec };
      }
      this.seekActive(this.cuePointSec);
      return { action: 'jumped', timeSec: this.cuePointSec };
    }

    clearCuePoint() {
      this.cuePointSec = null;
    }

    getCuePoint() {
      return this.cuePointSec;
    }

    /** Bật/tắt vòng lặp DJ tại vị trí hiện tại (mặc định 4 beat hoặc 2 giây) */
    setLoopEnabled(enabled, lengthSec = 2.0) {
      if (this.loopTimer) {
        clearInterval(this.loopTimer);
        this.loopTimer = null;
      }
      if (!enabled || !this.activeDeck || !this.activeDeck.audio) {
        this.loopEnabled = false;
        this.loopStartSec = 0;
        this.loopEndSec = 0;
        return false;
      }
      const a = this.activeDeck.audio;
      const len = logic.clamp(Number(lengthSec) || 2.0, 0.25, 32);
      const start = Math.max(0, a.currentTime || 0);
      const maxEnd = Number.isFinite(a.duration) && a.duration > 0 ? Math.max(start + 0.25, a.duration - 0.05) : start + len;
      this.loopStartSec = start;
      this.loopEndSec = Math.min(start + len, maxEnd);
      this.loopEnabled = true;

      const deckRef = this.activeDeck;
      this.loopTimer = setInterval(() => {
        if (!this.loopEnabled || this.activeDeck !== deckRef || !deckRef.audio || deckRef.audio.paused) {
          if (this.activeDeck !== deckRef) this.setLoopEnabled(false);
          return;
        }
        if (deckRef.audio.currentTime >= this.loopEndSec) {
          try {
            deckRef.audio.currentTime = this.loopStartSec;
          } catch (_) {}
        }
      }, 35);
      return true;
    }

    toggleLoop(lengthSec = 2.0) {
      return this.setLoopEnabled(!this.loopEnabled, lengthSec);
    }

    getLoopState() {
      return {
        enabled: this.loopEnabled,
        startSec: this.loopStartSec,
        endSec: this.loopEndSec
      };
    }

    /** Cắt nhạc tức thì (micro-fade 50ms tránh tiếng bụp) */
    cutMusic() {
      this.setLoopEnabled(false);
      if (!this.activeDeck) return;
      this._fadeOutDeck(this.activeDeck, 0.05);
    }

    /** Alias tắt dần theo ms cho bộ điều khiển nhanh */
    fadeOut(durationMs = 2000) {
      const sec = Math.max(0.05, (Number(durationMs) || 2000) / 1000);
      this.fadeOutCurrent(sec);
    }

    getCurrentTrackInfo() {
      if (!this.activeDeck) {
        return {
          playing: false,
          paused: false,
          hasActiveDeck: false,
          origin: null,
          cueId: null,
          trackId: null,
          playlistId: null,
          cueTitle: '',
          title: '',
          fileName: 'Chưa phát nhạc',
          currentTime: 0,
          duration: 0,
          rawDuration: 0,
          startAt: 0,
          endAt: 0,
          remaining: 0
        };
      }
      const a = this.activeDeck.audio;
      const duration = Number.isFinite(a.duration) ? a.duration : 0;
      const effectiveEnd = this.activeDeck.endAt > this.activeDeck.startAt && duration > 0
        ? Math.min(duration, this.activeDeck.endAt)
        : duration;
      const effDur = effectiveEnd || duration;
      const cur = a.currentTime || 0;
      const isPaused = Boolean((a.paused || this.activeDeck._isPausing) && !a.ended);
      return {
        playing: !isPaused && !a.ended,
        paused: isPaused,
        hasActiveDeck: true,
        origin: this.activeDeck.origin || 'cue',
        cueId: this.activeDeck.cueId || null,
        trackId: this.activeDeck.trackId || null,
        playlistId: this.activeDeck.playlistId || null,
        cueTitle: this.activeDeck.title || '',
        title: this.activeDeck.title || this.activeDeck.fileName || '',
        fileName: this.activeDeck.fileName || this.activeDeck.title || '',
        currentTime: cur,
        duration: effDur,
        rawDuration: duration,
        startAt: this.activeDeck.startAt || 0,
        endAt: this.activeDeck.endAt || 0,
        remaining: effDur > 0 ? Math.max(0, effDur - cur) : 0
      };
    }

    playSfx(pad, resolvedUrl) {
      if (!resolvedUrl) return;
      this.ensureContext();

      const el = new Audio();
      el.src = resolvedUrl;
      const srcNode = this.ctx.createMediaElementSource(el);
      const padGain = this.ctx.createGain();
      padGain.gain.value = logic.clamp((pad.vol ?? 90) / 100, 0, 1);

      srcNode.connect(padGain);
      padGain.connect(this.sfxMasterGain);

      const entry = { padId: pad.id, el, srcNode, padGain, disposed: false };
      this.activeSfxSet.add(entry);
      if (typeof this.onSfxStateChange === 'function') {
        this.onSfxStateChange(this.getPlayingSfxPadIds());
      }

      const cleanup = () => {
        if (entry.disposed) return;
        entry.disposed = true;
        this.activeSfxSet.delete(entry);
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
          srcNode.disconnect();
          padGain.disconnect();
        } catch (_) {}
        if (typeof this.onSfxStateChange === 'function') {
          this.onSfxStateChange(this.getPlayingSfxPadIds());
        }
      };
      el.onended = cleanup;
      el.onerror = cleanup;
      el.play().catch(cleanup);
    }

    /** Ngắt mượt toàn bộ hiệu ứng SFX đang phát (ví dụ ngắt trống hồi khi công bố giải) */
    stopAllSfx(fadeSec = 0.25) {
      if (!this.ctx || this.activeSfxSet.size === 0) return;
      const dur = Math.max(0.03, Number(fadeSec) || 0.25);
      const now = this.ctx.currentTime;
      for (const entry of Array.from(this.activeSfxSet)) {
        try {
          const g = entry.padGain.gain;
          g.cancelScheduledValues(now);
          g.setValueAtTime(g.value, now);
          g.linearRampToValueAtTime(0, now + dur);
          setTimeout(() => {
            if (!entry.disposed) {
              entry.disposed = true;
              this.activeSfxSet.delete(entry);
              try {
                entry.el.pause();
                entry.el.removeAttribute('src');
                entry.el.load();
                entry.srcNode.disconnect();
                entry.padGain.disconnect();
              } catch (_) {}
              if (typeof this.onSfxStateChange === 'function') {
                this.onSfxStateChange(this.getPlayingSfxPadIds());
              }
            }
          }, dur * 1000 + 40);
        } catch (_) {}
      }
    }

    getPlayingSfxPadIds() {
      const ids = new Set();
      for (const e of this.activeSfxSet) {
        if (!e.disposed && e.padId) ids.add(e.padId);
      }
      return ids;
    }

    /** Lấy dữ liệu phổ tần số 48 cột */
    sampleSpectrum() {
      if (!this.ctx || !this.analyser || !this.freqBuffer) {
        return new Array(48).fill(0);
      }
      this.analyser.getByteFrequencyData(this.freqBuffer);
      const bars = new Array(48);
      const usableBins = Math.floor(this.freqBuffer.length * 0.55);
      for (let i = 0; i < 48; i++) {
        const startRatio = Math.pow(i / 48, 1.5);
        const endRatio = Math.pow((i + 1) / 48, 1.5);
        const b0 = Math.floor(startRatio * usableBins);
        const b1 = Math.max(b0 + 1, Math.floor(endRatio * usableBins));
        let maxVal = 0;
        for (let b = b0; b < b1 && b < this.freqBuffer.length; b++) {
          if (this.freqBuffer[b] > maxVal) maxVal = this.freqBuffer[b];
        }
        bars[i] = maxVal / 255;
      }
      return bars;
    }

    /** Đọc năng lượng 3 dải (bass, mid, high trong [0, 1]) và phổ 48 cột từ nguồn đang phát */
    sampleAudioBands() {
      if (!this.ctx) {
        return { bass: 0, mid: 0, high: 0, spectrum: new Array(48).fill(0) };
      }

      const hasPlayingDeck = Boolean(
        this.activeDeck &&
        this.activeDeck.audio &&
        !this.activeDeck.audio.paused &&
        !this.activeDeck.audio.ended
      );
      const hasFadingDeck = Boolean(
        (this.fadingDecks &&
          Array.from(this.fadingDecks).some((d) => d && d.audio && !d.audio.paused && !d.audio.ended)) ||
        (this.backgroundDecks &&
          Array.from(this.backgroundDecks).some((d) => d && d.audio && !d.audio.paused && !d.audio.ended))
      );
      const hasLiveVideo = this.isLiveVideoPlaying();
      const internalActive = (hasPlayingDeck || hasFadingDeck || hasLiveVideo) && this.analyser && this.freqBuffer;
      const externalActive = !internalActive && Boolean(this.extActive && this.extAnalyser && this.extFreqBuffer);

      let freqBuffer = null;
      let fftSize = 2048;
      let spectrum = null;

      if (internalActive) {
        spectrum = this.sampleSpectrum();
        freqBuffer = this.freqBuffer;
        fftSize = this.analyser.fftSize || 2048;
      } else if (externalActive) {
        const ext = this.sampleExternalSpectrum();
        spectrum = ext && Array.isArray(ext.bars) ? ext.bars : new Array(48).fill(0);
        freqBuffer = this.extFreqBuffer;
        fftSize = this.extAnalyser.fftSize || 2048;
      } else {
        return { bass: 0, mid: 0, high: 0, spectrum: new Array(48).fill(0) };
      }

      const sampleRate = this.ctx.sampleRate || 48000;
      const activeLogic = root.EventRunnerLogic || logic;
      const rawBands = (activeLogic && typeof activeLogic.computeThreeBandEnergy === 'function')
        ? activeLogic.computeThreeBandEnergy(freqBuffer, sampleRate, fftSize)
        : computeThreeBandEnergyFallback(freqBuffer, sampleRate, fftSize);

      const clamp01 = (v) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return 0;
        return n < 0 ? 0 : (n > 1 ? 1 : n);
      };

      return {
        bass: clamp01(rawBands && rawBands.bass),
        mid: clamp01(rawBands && rawBands.mid),
        high: clamp01(rawBands && rawBands.high),
        spectrum
      };
    }

    /** Giải mã waveform (cache tối đa 20 file) */
    async getWaveformPeaks(filePath, projectFilePath, numBins = 260) {
      if (!filePath) return null;
      const cacheKey = `${filePath}|${projectFilePath || ''}|${numBins}`;
      if (this.waveformCache.has(cacheKey)) {
        return this.waveformCache.get(cacheKey);
      }

      const res = await window.api.readMediaBuffer(filePath, projectFilePath);
      if (!res || !res.ok || !res.buffer) return null;

      this.ensureContext();
      try {
        const audioBuffer = await this.ctx.decodeAudioData(res.buffer.slice(0));
        const channel = audioBuffer.getChannelData(0);
        const sr = audioBuffer.sampleRate || 44100;
        const step = Math.max(1, Math.floor(channel.length / numBins));
        const stride = Math.max(1, Math.floor(step / 96));
        const effSr = sr / stride;

        // Bộ lọc 1-pole tách nhanh 3 dải tần (Low ~260Hz, High ~2600Hz) cho màu sóng kiểu VirtualDJ
        const alphaLow = 1 - Math.exp((-2 * Math.PI * 260) / effSr);
        const alphaHigh = 1 - Math.exp((-2 * Math.PI * 2600) / effSr);

        const peaks = new Array(numBins);
        const colors = new Array(numBins);
        let lp = 0;
        let hpLp = 0;
        let maxPeak = 0.001;

        for (let i = 0; i < numBins; i++) {
          let peak = 0;
          let sumLow = 0;
          let sumMid = 0;
          let sumHigh = 0;
          let count = 0;
          const start = i * step;
          const end = Math.min(channel.length, start + step);

          for (let j = start; j < end; j += stride) {
            const s = channel[j];
            const abs = s < 0 ? -s : s;
            if (abs > peak) peak = abs;

            lp += alphaLow * (s - lp);
            hpLp += alphaHigh * (s - hpLp);
            const low = lp;
            const high = s - hpLp;
            const mid = hpLp - lp;

            sumLow += low * low;
            sumMid += mid * mid;
            sumHigh += high * high;
            count++;
          }

          if (peak > maxPeak) maxPeak = peak;
          peaks[i] = peak;

          const inv = count > 0 ? 1 / count : 1;
          const eLow = Math.sqrt(sumLow * inv) * 1.15;
          const eMid = Math.sqrt(sumMid * inv) * 1.45;
          const eHigh = Math.sqrt(sumHigh * inv) * 1.95;
          const total = eLow + eMid + eHigh + 1e-6;

          const wLow = eLow / total;
          const wMid = eMid / total;
          const wHigh = eHigh / total;

          // Bảng màu VirtualDJ: Bass -> Đỏ/Cam/Vàng, Mid -> Xanh lá tươi, High -> Xanh Cyan sáng
          const r = Math.min(255, Math.round(wLow * 255 + wMid * 65 + wHigh * 55));
          const g = Math.min(255, Math.round(wLow * 95 + wMid * 245 + wHigh * 225));
          const b = Math.min(255, Math.round(wLow * 25 + wMid * 115 + wHigh * 255));
          colors[i] = `rgb(${r},${g},${b})`;
        }

        // Chuẩn hóa biên độ để sóng đầy đặn đẹp mắt
        const norm = maxPeak > 0.05 ? 1 / maxPeak : 1;
        for (let i = 0; i < numBins; i++) {
          peaks[i] = Math.min(1, Math.pow(peaks[i] * norm, 0.82));
        }

        const entry = { duration: audioBuffer.duration, peaks, colors };
        // Tận dụng luôn AudioBuffer vừa giải mã để phân tích cấu trúc nhạc cho Automix (không giải mã 2 lần)
        const mixKey = `${filePath}|${projectFilePath || ''}`;
        if (!this.trackAnalysisCache.has(mixKey) && typeof logic.analyzeTrackAudioBuffer === 'function') {
          const an = logic.analyzeTrackAudioBuffer(channel, sr);
          an.source = 'js-dsp';
          this.trackAnalysisCache.set(mixKey, an);
          this.mixPointsCache.set(mixKey, {
            duration: an.duration || audioBuffer.duration,
            introSec: an.introSec || 0,
            outroSec: an.outroSec || audioBuffer.duration
          });
        } else if (!this.mixPointsCache.has(mixKey) && typeof logic.detectAudioTrimPoints === 'function') {
          this.mixPointsCache.set(mixKey, logic.detectAudioTrimPoints(channel, sr));
        }
        while (this.waveformCache.size >= this.MAX_WAVEFORM_CACHE) {
          const oldest = this.waveformCache.keys().next().value;
          this.waveformCache.delete(oldest);
        }
        this.waveformCache.set(cacheKey, entry);
        return entry;
      } catch (_) {
        return null;
      }
    }
  }

  root.EventRunnerAudioEngine = AudioEngine;
})(typeof window !== 'undefined' ? window : globalThis);
