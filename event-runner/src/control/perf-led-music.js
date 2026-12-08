/**
 * perf-led-music.js — Bảng điều khiển nhanh LED + VirtualDJ Deck
 * Đồng bộ trực tiếp với LedDmxUi, AudioEngine và Master BPM Clock.
 */
'use strict';

(function (root) {
  const $ = (id) => document.getElementById(id);
  const COLLAPSE_KEY = 'er_perf_led_music_collapsed';

  function formatShortTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  class PerfLedMusic {
    constructor(deps) {
      const d = deps || {};
      this.ledCtrl = d.ledCtrl || null;
      this.audioEngine = d.audioEngine || null;
      this.toggleBlackout = d.toggleBlackout || null;
      this.fadeOutMusic = d.fadeOutMusic || null;
      this.getMasterBpm = d.getMasterBpm || (() => 120);
      this.setMasterBpm = d.setMasterBpm || null;
      this.resyncBeatClock = d.resyncBeatClock || null;
      this.showBanner = d.showBanner || null;

      this._strobeHeld = false;
      this._macro3Held = false;
      this._loopBeats = 4;

      this.bind();
      this.syncUiState({});
    }

    _setCollapsed(collapsed) {
      const panel = $('perf-led-music-panel');
      const btn = $('perf-toggle-btn');
      const topBtn = $('btn-toggle-virtualdj');
      if (!panel) return;
      panel.classList.toggle('is-collapsed', Boolean(collapsed));
      if (btn) btn.textContent = collapsed ? 'Mở rộng' : 'Thu gọn';
      if (topBtn) topBtn.classList.toggle('active', !collapsed);
      try {
        localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0');
      } catch (_) {}
    }

    _formatFilterText(v) {
      if (Math.abs(v) <= 2) return '0';
      return v < 0 ? `L${Math.abs(v)}` : `H${v}`;
    }

    _formatCrossText(v) {
      if (v >= 48 && v <= 52) return '50';
      if (v < 48) return `M${100 - v}`;
      return `S${v}`;
    }

    _setStrobeHold(active, btnEl) {
      const next = Boolean(active);
      if (this._strobeHeld === next) return;
      this._strobeHeld = next;
      if (btnEl) btnEl.classList.toggle('is-active', next);
      this.ledCtrl?.setMomentary?.('strobe', next);
    }

    _renderHotCues() {
      const hotCues = this.audioEngine?.getHotCues?.() || [null, null, null, null];
      document.querySelectorAll('.perf-hotcue-btn').forEach((btn) => {
        const idx = Number(btn.dataset.hc);
        const t = hotCues[idx];
        const marked = t !== null && t !== undefined;
        btn.classList.toggle('is-marked', marked);
        btn.textContent = marked ? `HC${idx + 1} ${formatShortTime(t)}` : `HC ${idx + 1}`;
      });
    }

    _renderEqUi() {
      const eq = this.audioEngine?.getEqState?.();
      if (!eq) return;
      ['high', 'mid', 'low'].forEach((band) => {
        const slider = $(`perf-eq-${band}`);
        const valEl = $(`perf-eq-${band}-val`);
        const killBtn = $(`perf-eq-kill-${band}`);
        const db = Math.round(eq.gains[band] || 0);
        if (slider) slider.value = String(db);
        if (valEl) valEl.textContent = eq.kills[band] ? 'KILL' : `${db > 0 ? '+' : ''}${db}dB`;
        if (killBtn) killBtn.classList.toggle('is-killed', Boolean(eq.kills[band]));
      });
    }

    triggerSync() {
      const curBpm = this.getMasterBpm ? this.getMasterBpm() : 120;
      const rounded = Math.round(curBpm);
      if (this.setMasterBpm) {
        this.setMasterBpm(rounded, true);
      } else if (this.resyncBeatClock) {
        this.resyncBeatClock();
      }
      // Cập nhật lại thời gian trễ Echo theo BPM mới nếu đang bật
      if (this.audioEngine?.getDjEcho && this.audioEngine.getDjEcho() > 0) {
        this.audioEngine.setDjEcho(this.audioEngine.getDjEcho(), rounded);
      }
      const btn = $('perf-btn-sync');
      if (btn) {
        btn.classList.add('is-active');
        setTimeout(() => btn.classList.remove('is-active'), 180);
      }
      this.syncUiState({ bpm: rounded });
    }

    triggerLoopToggle() {
      if (!this.audioEngine?.toggleLoop) return;
      const bpm = Math.max(40, Number(this.getMasterBpm?.()) || 120);
      const loopSec = (60 / bpm) * this._loopBeats;
      const active = this.audioEngine.toggleLoop(loopSec);
      const btn = $('perf-btn-loop');
      if (btn) btn.classList.toggle('is-active-emerald', Boolean(active));
    }

    triggerCue(forceMark = false) {
      if (!this.audioEngine?.setCuePoint) return;
      const res = this.audioEngine.setCuePoint(forceMark);
      const btn = $('perf-btn-cue');
      if (btn) {
        btn.classList.toggle('is-active', this.audioEngine.getCuePoint?.() !== null);
      }
      if (res && res.action === 'marked' && this.showBanner) {
        this.showBanner(`Đã đánh dấu điểm Cue tại ${formatShortTime(res.timeSec)} (bấm Cue để nhảy về, chuột phải để đặt lại).`);
      }
    }

    syncUiState({ blackout, bpm, intensity } = {}) {
      if (typeof blackout === 'boolean') {
        const bBtn = $('perf-btn-blackout');
        if (bBtn) bBtn.classList.toggle('is-active-danger', blackout);
      }

      const effBpm = typeof bpm === 'number' ? bpm : (this.getMasterBpm ? this.getMasterBpm() : 120);
      const bpmBadge = $('perf-bpm-readout');
      if (bpmBadge) bpmBadge.textContent = `${Math.round(effBpm)} BPM`;

      if (typeof bpm === 'number' && this.audioEngine?.getDjEcho && this.audioEngine.getDjEcho() > 0) {
        this.audioEngine.setDjEcho(this.audioEngine.getDjEcho(), effBpm);
      }

      if (typeof intensity === 'number') {
        const slider = $('perf-led-intensity');
        const valEl = $('perf-led-val');
        if (slider) slider.value = String(Math.round(intensity));
        if (valEl) valEl.textContent = `${Math.round(intensity)}%`;
      }

      const loopBtn = $('perf-btn-loop');
      if (loopBtn && this.audioEngine?.getLoopState) {
        loopBtn.classList.toggle('is-active-emerald', Boolean(this.audioEngine.getLoopState().enabled));
      }

      const cueBtn = $('perf-btn-cue');
      if (cueBtn && this.audioEngine?.getCuePoint) {
        cueBtn.classList.toggle('is-active', this.audioEngine.getCuePoint() !== null);
      }

      const keyLockBtn = $('perf-btn-keylock');
      if (keyLockBtn && this.audioEngine?.getKeyLock) {
        keyLockBtn.classList.toggle('is-active', Boolean(this.audioEngine.getKeyLock()));
      }

      this._renderHotCues();
      this._renderEqUi();
    }

    bind() {
      // Khôi phục trạng thái thu gọn
      try {
        const savedCollapsed = localStorage.getItem(COLLAPSE_KEY) === '1';
        this._setCollapsed(savedCollapsed);
      } catch (_) {}

      const toggleBtn = $('perf-toggle-btn');
      if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
          const panel = $('perf-led-music-panel');
          if (panel) this._setCollapsed(!panel.classList.contains('is-collapsed'));
        });
      }

      const topVdjBtn = $('btn-toggle-virtualdj');
      if (topVdjBtn) {
        topVdjBtn.addEventListener('click', () => {
          const panel = $('perf-led-music-panel');
          if (!panel) return;
          const willOpen = panel.classList.contains('is-collapsed');
          this._setCollapsed(!willOpen);
          if (willOpen) {
            panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        });
      }

      // ── HEADER TOOLS (Play/Pause, Pitch Bend, Key Lock) ──
      const btnPlayPause = $('perf-btn-playpause');
      if (btnPlayPause) {
        btnPlayPause.addEventListener('click', () => {
          const playing = this.audioEngine?.togglePlayPause?.();
          btnPlayPause.classList.toggle('is-active', Boolean(playing));
        });
      }

      const bindBendBtn = (btnId, delta) => {
        const btn = $(btnId);
        if (!btn) return;
        const release = () => {
          btn.classList.remove('is-active');
          this.audioEngine?.setPitchBend?.(0);
        };
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          btn.classList.add('is-active');
          this.audioEngine?.setPitchBend?.(delta);
        });
        btn.addEventListener('pointerup', release);
        btn.addEventListener('pointerleave', release);
        btn.addEventListener('pointercancel', release);
      };
      bindBendBtn('perf-btn-bend-down', -0.04);
      bindBendBtn('perf-btn-bend-up', 0.04);

      const btnKeyLock = $('perf-btn-keylock');
      if (btnKeyLock) {
        btnKeyLock.addEventListener('click', () => {
          const cur = this.audioEngine?.getKeyLock ? this.audioEngine.getKeyLock() : true;
          const next = this.audioEngine?.setKeyLock?.(!cur);
          btnKeyLock.classList.toggle('is-active', Boolean(next));
        });
      }

      // ── LED NHANH ──
      const btnBlackout = $('perf-btn-blackout');
      if (btnBlackout) {
        btnBlackout.addEventListener('click', () => {
          if (this.toggleBlackout) this.toggleBlackout();
        });
      }

      const btnFlash = $('perf-btn-flash');
      if (btnFlash) {
        btnFlash.addEventListener('click', () => {
          this.ledCtrl?.triggerFlashHit?.();
          btnFlash.classList.add('is-active');
          setTimeout(() => btnFlash.classList.remove('is-active'), 160);
        });
      }

      const btnStrobe = $('perf-btn-strobe');
      if (btnStrobe) {
        const releaseStrobe = () => this._setStrobeHold(false, btnStrobe);
        btnStrobe.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          this._setStrobeHold(true, btnStrobe);
        });
        btnStrobe.addEventListener('pointerup', releaseStrobe);
        btnStrobe.addEventListener('pointerleave', releaseStrobe);
        btnStrobe.addEventListener('pointercancel', releaseStrobe);
      }

      const ledIntensity = $('perf-led-intensity');
      if (ledIntensity) {
        ledIntensity.addEventListener('input', (e) => {
          const v = Number(e.target.value) || 0;
          const valEl = $('perf-led-val');
          if (valEl) valEl.textContent = `${v}%`;
          if (this.ledCtrl) {
            if (this.ledCtrl.globalConfig) this.ledCtrl.globalConfig.intensity = v;
            const editable = this.ledCtrl.getEditableLedSync?.();
            if (editable) editable.intensity = v;
            this.ledCtrl.renderInspectorTab?.();
            this.ledCtrl.sendLedSyncToOutput?.();
          }
        });
      }

      // ── VIRTUALDJ DECK (Sync, Cue, Loop, Hot Cues, Pitch, Filter, Echo, Cross) ──
      const btnSync = $('perf-btn-sync');
      if (btnSync) {
        btnSync.addEventListener('click', () => this.triggerSync());
      }

      const btnCue = $('perf-btn-cue');
      if (btnCue) {
        btnCue.addEventListener('click', (e) => this.triggerCue(Boolean(e.shiftKey)));
        btnCue.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          this.triggerCue(true);
        });
      }

      const btnLoop = $('perf-btn-loop');
      if (btnLoop) {
        btnLoop.addEventListener('click', () => this.triggerLoopToggle());
      }

      const loopSelect = $('perf-loop-beats');
      if (loopSelect) {
        loopSelect.addEventListener('change', (e) => {
          this._loopBeats = Math.max(0.5, Number(e.target.value) || 4);
          if (this.audioEngine?.getLoopState?.().enabled) {
            const bpm = Math.max(40, Number(this.getMasterBpm?.()) || 120);
            this.audioEngine.setLoopEnabled(true, (60 / bpm) * this._loopBeats);
          }
        });
      }

      document.querySelectorAll('.perf-hotcue-btn').forEach((btn) => {
        const idx = Number(btn.dataset.hc);
        btn.addEventListener('click', (e) => {
          this.audioEngine?.triggerHotCue?.(idx, Boolean(e.shiftKey));
          this._renderHotCues();
        });
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          this.audioEngine?.clearHotCue?.(idx);
          this._renderHotCues();
        });
      });

      const pitchSlider = $('perf-pitch');
      if (pitchSlider) {
        const applyPitch = (v) => {
          const valEl = $('perf-pitch-val');
          if (valEl) valEl.textContent = `${v > 0 ? '+' : ''}${v}%`;
          this.audioEngine?.setPlaybackRate?.(1 + v / 100);
        };
        pitchSlider.addEventListener('input', (e) => applyPitch(Number(e.target.value) || 0));
        pitchSlider.addEventListener('dblclick', () => {
          pitchSlider.value = '0';
          applyPitch(0);
        });
      }

      const filterSlider = $('perf-filter');
      if (filterSlider) {
        const applyFilter = (v) => {
          const valEl = $('perf-filter-val');
          if (valEl) valEl.textContent = this._formatFilterText(v);
          this.audioEngine?.setDjFilter?.(v);
        };
        filterSlider.addEventListener('input', (e) => applyFilter(Number(e.target.value) || 0));
        filterSlider.addEventListener('dblclick', () => {
          filterSlider.value = '0';
          applyFilter(0);
        });
      }

      const echoSlider = $('perf-echo');
      if (echoSlider) {
        const applyEcho = (v) => {
          const valEl = $('perf-echo-val');
          if (valEl) valEl.textContent = `${v}%`;
          const bpm = this.getMasterBpm ? this.getMasterBpm() : 120;
          this.audioEngine?.setDjEcho?.(v, bpm);
        };
        echoSlider.addEventListener('input', (e) => applyEcho(Number(e.target.value) || 0));
        echoSlider.addEventListener('dblclick', () => {
          echoSlider.value = '0';
          applyEcho(0);
        });
      }

      const crossSlider = $('perf-cross-fader');
      if (crossSlider) {
        const applyCross = (v) => {
          const valEl = $('perf-cross-val');
          if (valEl) valEl.textContent = this._formatCrossText(v);
          this.audioEngine?.setCrossFader?.(v / 100);
        };
        crossSlider.addEventListener('input', (e) => applyCross(Number(e.target.value) || 50));
        crossSlider.addEventListener('dblclick', () => {
          crossSlider.value = '50';
          applyCross(50);
        });
      }

      // ── 3-BAND EQ + KILL ──
      ['high', 'mid', 'low'].forEach((band) => {
        const slider = $(`perf-eq-${band}`);
        const killBtn = $(`perf-eq-kill-${band}`);
        if (slider) {
          slider.addEventListener('input', (e) => {
            this.audioEngine?.setEqBand?.(band, Number(e.target.value) || 0);
            this._renderEqUi();
          });
          slider.addEventListener('dblclick', () => {
            this.audioEngine?.setEqBand?.(band, 0);
            this._renderEqUi();
          });
        }
        if (killBtn) {
          killBtn.addEventListener('click', () => {
            this.audioEngine?.toggleEqKill?.(band);
            this._renderEqUi();
          });
        }
      });

      const eqResetBtn = $('perf-eq-reset');
      if (eqResetBtn) {
        eqResetBtn.addEventListener('click', () => {
          if (!this.audioEngine) return;
          ['high', 'mid', 'low'].forEach((band) => {
            this.audioEngine.setEqBand?.(band, 0);
            const st = this.audioEngine.getEqState?.();
            if (st && st.kills[band]) this.audioEngine.toggleEqKill?.(band);
          });
          this._renderEqUi();
        });
      }

      // ── MACRO 1 CHẠM ──
      const macro1 = $('perf-macro-1');
      if (macro1) {
        macro1.addEventListener('click', () => {
          this.ledCtrl?.triggerFlashHit?.();
          this.audioEngine?.cutMusic?.();
          this.syncUiState({});
          macro1.classList.add('is-active');
          setTimeout(() => macro1.classList.remove('is-active'), 200);
        });
      }

      const macro2 = $('perf-macro-2');
      if (macro2) {
        macro2.addEventListener('click', () => {
          if (this.toggleBlackout) this.toggleBlackout(true);
          if (this.fadeOutMusic) {
            this.fadeOutMusic();
          } else {
            this.audioEngine?.fadeOut?.(2000);
          }
          macro2.classList.add('is-active-danger');
          setTimeout(() => macro2.classList.remove('is-active-danger'), 250);
        });
      }

      const macro3 = $('perf-macro-3');
      if (macro3) {
        const releaseMacro3 = () => {
          if (!this._macro3Held) return;
          this._macro3Held = false;
          macro3.classList.remove('is-active');
          this.ledCtrl?.setMomentary?.('strobe', false);
        };
        macro3.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          this._macro3Held = true;
          macro3.classList.add('is-active');
          this.triggerSync();
          this.ledCtrl?.setMomentary?.('strobe', true);
        });
        macro3.addEventListener('pointerup', releaseMacro3);
        macro3.addEventListener('pointerleave', releaseMacro3);
        macro3.addEventListener('pointercancel', releaseMacro3);
      }
    }
  }

  root.PerfLedMusic = PerfLedMusic;
})(window);
