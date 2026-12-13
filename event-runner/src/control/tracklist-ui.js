/**
 * Module giao diện & điều phối Track List nhạc thủ công (độc lập với Cue)
 * + Cụm Đồng hồ chương trình, Hẹn giờ MC, Nhật ký phát nhạc cho EVENT RUNNER v3.0 PRO.
 * Toàn bộ hoạt động offline, không dùng thư viện ngoài, tự giải phóng phần tử Audio để tránh rò RAM.
 */
'use strict';

(function (root) {
  const TRACK_COLOR_META = {
    none: { label: 'Không màu', hex: 'transparent' },
    pink: { label: 'Hồng Cyber', hex: '#f0008c' },
    cyan: { label: 'Xanh Cyan', hex: '#00d2ff' },
    emerald: { label: 'Xanh Ngọc', hex: '#10b981' },
    amber: { label: 'Cam Vàng', hex: '#f59e0b' },
    violet: { label: 'Tím Neon', hex: '#a855f7' },
    rose: { label: 'Đỏ San Hô', hex: '#fb7185' }
  };

  function pad2(n) {
    return String(Math.floor(Math.max(0, Number(n) || 0))).padStart(2, '0');
  }

  function formatClockTime(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function formatClockHm(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  class TrackListUiController {
    constructor(deps) {
      this.logic = deps.logic;
      this.audioEngine = deps.audioEngine;
      this.getProject = deps.getProject;
      this.getProjectFilePath = deps.getProjectFilePath;
      this.getFileExistsMap = deps.getFileExistsMap;
      this.getCodecErrorMap = deps.getCodecErrorMap;
      this.isShowMode = deps.isShowMode;
      this.pushUndo = deps.pushUndo;
      this.scheduleAutosave = deps.scheduleAutosave;
      this.showBanner = deps.showBanner;
      this.verifyAllMediaFiles = deps.verifyAllMediaFiles;
      this.extractDroppedPaths = deps.extractDroppedPaths;
      this.isExternalFileDrag = deps.isExternalFileDrag;
      this.onPlaybackChanged = deps.onPlaybackChanged || (() => {});

      this.activePlaylistId = null;
      this.armedTrackId = null;
      this.viewTab = 'list'; // 'list' | 'automix'
      this.activeDeckSlot = 'A'; // 'A' | 'B'
      this.deckSlots = { A: null, B: null };
      this.xfadeAnim = { active: false, from: 0, to: 0, startMs: 0, durMs: 1500 };
      this.searchQuery = '';
      this.sortMode = 'manual'; // 'manual' | 'title-asc' | 'dur-asc' | 'dur-desc'
      this.draggedTrackId = null;

      // Trạng thái thanh tua trong cụm Now Playing
      this.isSeekingBar = false;
      this.seekHintTimer = null;

      // Hàng đợi đọc metadata thời lượng (chỉ tạo 1 Audio tạm mỗi lần và hủy ngay lập tức)
      this.probeQueue = [];
      this.probingActive = false;
      this.probedTrackIds = new Set();

      // Đồng hồ chương trình (Show Timer) — giữ nguyên khi đổi playlist
      this.showTimerRunning = false;
      this.showTimerElapsedMs = 0;
      this.showTimerLastTickMs = 0;

      // Hẹn giờ nhanh cho MC / phần nói (chỉ nháy viền bảng điều khiển, KHÔNG phát loa)
      this.mcTimerTotalSec = 180;
      this.mcTimerRemainSec = 180;
      this.mcTimerRunning = false;
      this.mcTimerLastTickMs = 0;
      this.mcTimerExpired = false;

      // Nhật ký phát nhạc phiên hiện tại
      this.playbackLog = [];
      this.lastClockRenderMs = 0;
      this.lastSummaryRenderMs = 0;
    }

    $(id) {
      return document.getElementById(id);
    }

    ensureDataShape() {
      const proj = this.getProject();
      if (!proj) return null;
      if (!Array.isArray(proj.playlists) || proj.playlists.length === 0) {
        proj.playlists = this.logic.normalizePlaylists(proj.playlists);
      }
      if (!proj.trackListConfig || typeof proj.trackListConfig !== 'object') {
        proj.trackListConfig = this.logic.createDefaultTrackListConfig(proj.trackListConfig);
      }
      if (!Array.isArray(proj.automixQueue)) {
        proj.automixQueue = [];
      }
      if (!this.activePlaylistId || !proj.playlists.some((p) => p.id === this.activePlaylistId)) {
        this.activePlaylistId = proj.playlists[0].id;
      }
      return proj;
    }

    getAutomixQueue() {
      const proj = this.ensureDataShape();
      return proj ? proj.automixQueue : [];
    }

    getConfig() {
      const proj = this.ensureDataShape();
      return proj ? proj.trackListConfig : this.logic.createDefaultTrackListConfig();
    }

    getPlaylists() {
      const proj = this.ensureDataShape();
      return proj ? proj.playlists : [];
    }

    getActivePlaylist() {
      const lists = this.getPlaylists();
      return lists.find((p) => p.id === this.activePlaylistId) || lists[0] || null;
    }

    findTrackById(trackId) {
      if (!trackId) return null;
      const lists = this.getPlaylists();
      for (const pl of lists) {
        const idx = pl.tracks.findIndex((t) => t.id === trackId);
        if (idx >= 0) return { playlist: pl, track: pl.tracks[idx], index: idx, isAutomix: false };
      }
      const amx = this.getAutomixQueue();
      const amxIdx = amx.findIndex((t) => t.id === trackId);
      if (amxIdx >= 0) {
        return {
          playlist: { id: '__automix__', name: 'Automix', afterEnd: 'stop', tracks: amx },
          track: amx[amxIdx],
          index: amxIdx,
          isAutomix: true
        };
      }
      return null;
    }

    getArmedTrack() {
      const pl = this.getActivePlaylist();
      if (!pl || pl.tracks.length === 0) return null;
      const found = pl.tracks.find((t) => t.id === this.armedTrackId);
      if (found) return found;
      this.armedTrackId = pl.tracks[0].id;
      return pl.tracks[0];
    }

    /** Đặt lại trạng thái 'playing' còn sót từ autosave cũ về 'idle' khi mới nạp dự án */
    resetStalePlayingStatuses() {
      const lists = this.getPlaylists();
      const activeInfo = this.audioEngine.getCurrentTrackInfo();
      const activeTrackId = activeInfo.origin === 'tracklist' && activeInfo.hasActiveDeck
        ? activeInfo.trackId
        : null;
      for (const pl of lists) {
        for (const tr of pl.tracks) {
          if (tr.status === 'playing' && tr.id !== activeTrackId) {
            tr.status = 'idle';
          }
        }
      }
    }

    /** Xác định quyền tua: luôn cho phép bấm thẳng để tua (chỉ khóa khi đang Chạy show và tắt "Cho phép tua") */
    canSeekNow(ev) {
      if (!this.isShowMode()) return true;
      const cfg = this.getConfig();
      if (cfg.allowSeek) return true;
      if (ev && ev.altKey) return true;
      return false;
    }

    showSeekLockHint() {
      const hint = this.$('tl-seek-hint');
      if (!hint) return;
      hint.textContent = 'Giữ Alt khi bấm hoặc bật "Cho phép tua" để tua (chống bấm nhầm)';
      hint.classList.add('is-highlight');
      clearTimeout(this.seekHintTimer);
      this.seekHintTimer = setTimeout(() => {
        hint.textContent = this.getConfig().allowSeek
          ? 'Đang bật chế độ cho phép tua trực tiếp'
          : 'Khóa tua an toàn (giữ Alt để tua)';
        hint.classList.remove('is-highlight');
      }, 2400);
    }

    // =========================================================================
    // ĐĂNG KÝ SỰ KIỆN TĨNH
    // =========================================================================

    bindEvents() {
      // Thanh Playlist
      const btnAddPl = this.$('tl-btn-add-playlist');
      if (btnAddPl) {
        btnAddPl.addEventListener('click', () => this.addPlaylist());
      }
      const btnRenPl = this.$('tl-btn-rename-playlist');
      if (btnRenPl) {
        btnRenPl.addEventListener('click', () => this.renameActivePlaylist());
      }
      const btnDelPl = this.$('tl-btn-del-playlist');
      if (btnDelPl) {
        btnDelPl.addEventListener('click', () => this.deleteActivePlaylist());
      }

      const afterEndSel = this.$('tl-after-end');
      if (afterEndSel) {
        afterEndSel.addEventListener('change', (e) => {
          const pl = this.getActivePlaylist();
          if (!pl) return;
          pl.afterEnd = ['stop', 'next', 'loop'].includes(e.target.value) ? e.target.value : 'stop';
          this.scheduleAutosave();
          this.renderPlaylistBar();
        });
      }

      const searchInput = this.$('tl-search');
      if (searchInput) {
        searchInput.addEventListener('input', (e) => {
          this.searchQuery = (e.target.value || '').trim().toLowerCase();
          this.renderTable();
        });
      }

      const sortSel = this.$('tl-sort');
      if (sortSel) {
        sortSel.addEventListener('change', (e) => {
          this.sortMode = e.target.value || 'manual';
          this.renderTable();
        });
      }

      // Chuyển tab Track List <-> Automix
      const tabListBtn = this.$('tl-view-tab-list');
      const tabAmxBtn = this.$('tl-view-tab-automix');
      if (tabListBtn) tabListBtn.addEventListener('click', () => this.setViewTab('list'));
      if (tabAmxBtn) tabAmxBtn.addEventListener('click', () => this.setViewTab('automix'));

      const btnSendAmx = this.$('tl-btn-send-automix');
      if (btnSendAmx) {
        btnSendAmx.addEventListener('click', () => {
          const armed = this.getArmedTrack();
          if (!armed) {
            this.showBanner('Hãy chọn 1 bài nhạc trong Track List rồi bấm "＋ Automix".');
            return;
          }
          this.addTrackToAutomix(armed);
        });
      }

      const btnAmxToggle = this.$('tl-amx-toggle');
      if (btnAmxToggle) btnAmxToggle.addEventListener('click', () => this.toggleAutomixPlayback());
      const btnAmxNext = this.$('tl-amx-next');
      if (btnAmxNext) btnAmxNext.addEventListener('click', () => this.playNextAutomixTrack('Automix (chuyển tay)'));
      const btnAmxMixNow = this.$('tl-amx-mix-now');
      if (btnAmxMixNow) btnAmxMixNow.addEventListener('click', () => this.playNextAutomixTrack('Mix A↔B'));
      const btnAmxAdd = this.$('tl-amx-add');
      if (btnAmxAdd) btnAmxAdd.addEventListener('click', () => this.pickAndAddAutomixFiles());
      const btnAmxSort = this.$('tl-amx-smart-sort');
      if (btnAmxSort) btnAmxSort.addEventListener('click', () => this.smartSortAutomixQueue());
      const btnAmxClear = this.$('tl-amx-clear');
      if (btnAmxClear) btnAmxClear.addEventListener('click', () => this.clearAutomixQueue());
      const chkAmxLoop = this.$('tl-amx-loop');
      if (chkAmxLoop) {
        chkAmxLoop.addEventListener('change', (e) => {
          this.getConfig().automixLoop = Boolean(e.target.checked);
          this.scheduleAutosave();
          this.renderNowPlayingStatic();
        });
      }
      const selAmxStyle = this.$('tl-amx-style');
      if (selAmxStyle) {
        selAmxStyle.addEventListener('change', (e) => {
          const val = e.target.value || 'auto';
          this.getConfig().automixStyle = ['auto', 'fade', 'rise', 'blend'].includes(val) ? val : 'auto';
          this.scheduleAutosave();
          this.updateAutomixMixStatusBadge(null);
        });
      }
      const inpAmxDur = this.$('tl-amx-dur');
      if (inpAmxDur) {
        inpAmxDur.addEventListener('input', (e) => {
          const cfg = this.getConfig();
          cfg.automixCrossfadeSec = this.logic.clamp(Number(e.target.value), 1.5, 12);
          const vEl = this.$('tl-amx-dur-v');
          if (vEl) vEl.textContent = `${cfg.automixCrossfadeSec.toFixed(1)}s`;
          this.scheduleAutosave();
        });
      }
      const xfSlider = this.$('tl-amx-xfader');
      if (xfSlider) {
        xfSlider.addEventListener('input', (e) => {
          const val01 = this.logic.clamp(Number(e.target.value) / 100, 0, 1);
          this.xfadeAnim.active = false;
          this.audioEngine.setLiveCrossfadePosition(val01, this.activeDeckSlot === 'B');
        });
      }

      // Nút thao tác bài nhạc
      const btnAddTracks = this.$('tl-btn-add-tracks');
      if (btnAddTracks) {
        btnAddTracks.addEventListener('click', () => this.pickAndAddAudioFiles());
      }
      const btnUp = this.$('tl-btn-move-up');
      if (btnUp) btnUp.addEventListener('click', () => this.moveArmedTrack(-1));
      const btnDown = this.$('tl-btn-move-down');
      if (btnDown) btnDown.addEventListener('click', () => this.moveArmedTrack(1));
      const btnDup = this.$('tl-btn-dup-track');
      if (btnDup) btnDup.addEventListener('click', () => this.duplicateArmedTrack());
      const btnDel = this.$('tl-btn-del-track');
      if (btnDel) btnDel.addEventListener('click', () => this.deleteArmedTrack());
      const btnResetStatus = this.$('tl-btn-reset-status');
      if (btnResetStatus) btnResetStatus.addEventListener('click', () => this.resetPlaylistStatuses());

      // Tùy chọn chuyển bài & trộn âm
      const crossfadeInput = this.$('tl-crossfade');
      if (crossfadeInput) {
        crossfadeInput.addEventListener('input', (e) => {
          const cfg = this.getConfig();
          cfg.crossfadeSec = this.logic.clamp(Number(e.target.value), 0, 12);
          const vEl = this.$('tl-crossfade-v');
          if (vEl) vEl.textContent = `${cfg.crossfadeSec.toFixed(1)}s`;
          this.scheduleAutosave();
        });
      }

      const chkFadeCurrent = this.$('tl-opt-fade-current');
      if (chkFadeCurrent) {
        chkFadeCurrent.addEventListener('change', (e) => {
          this.getConfig().fadeCurrentOnPlay = Boolean(e.target.checked);
          this.scheduleAutosave();
        });
      }

      const chkFadeOnCue = this.$('tl-opt-fade-on-cue');
      if (chkFadeOnCue) {
        chkFadeOnCue.addEventListener('change', (e) => {
          this.getConfig().fadeTrackOnCueAudio = Boolean(e.target.checked);
          this.scheduleAutosave();
        });
      }

      const chkAllowSeek = this.$('tl-opt-allow-seek');
      if (chkAllowSeek) {
        chkAllowSeek.addEventListener('change', (e) => {
          this.getConfig().allowSeek = Boolean(e.target.checked);
          this.scheduleAutosave();
          this.syncSeekLockVisuals();
        });
      }

      // Kéo thả file nhạc từ Windows vào vùng Track List
      const dropContainer = this.$('tl-left-pane');
      if (dropContainer) {
        dropContainer.addEventListener('dragenter', (e) => {
          if (!this.isExternalFileDrag(e)) return;
          e.preventDefault();
          if (!this.isShowMode()) dropContainer.classList.add('is-file-dragover');
        });
        dropContainer.addEventListener('dragover', (e) => {
          if (!this.isExternalFileDrag(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = this.isShowMode() ? 'none' : 'copy';
          if (!this.isShowMode()) dropContainer.classList.add('is-file-dragover');
        });
        dropContainer.addEventListener('dragleave', (e) => {
          if (e.relatedTarget && dropContainer.contains(e.relatedTarget)) return;
          dropContainer.classList.remove('is-file-dragover');
        });
        dropContainer.addEventListener('drop', (e) => {
          dropContainer.classList.remove('is-file-dragover');
          if (!this.isExternalFileDrag(e)) return;
          e.preventDefault();
          e.stopPropagation();
          if (this.isShowMode()) {
            this.showBanner('Đang khóa kịch bản ở CHẾ ĐỘ SHOW — chuyển sang BIÊN TẬP để thêm nhạc vào Track List.');
            return;
          }
          const paths = this.extractDroppedPaths(e);
          if (paths.length > 0) {
            if (this.viewTab === 'automix') {
              this.addAudioFilesToAutomix(paths);
            } else {
              this.addAudioFilesByPaths(paths);
            }
          }
        });
      }

      // Điều khiển phát ở cụm bên phải
      const btnPrev = this.$('tl-ctrl-prev');
      if (btnPrev) btnPrev.addEventListener('click', () => this.playPrevTrack());

      const btnPlayPause = this.$('tl-ctrl-playpause');
      if (btnPlayPause) btnPlayPause.addEventListener('click', () => this.togglePlayOrPause());

      const btnNext = this.$('tl-ctrl-next');
      if (btnNext) btnNext.addEventListener('click', () => this.playNextTrack());

      const btnFade3s = this.$('tl-ctrl-fade3s');
      if (btnFade3s) btnFade3s.addEventListener('click', () => this.fadeOut3s());

      const btnLoop = this.$('tl-ctrl-loop');
      if (btnLoop) {
        btnLoop.addEventListener('click', () => {
          const cfg = this.getConfig();
          cfg.loopTrack = !cfg.loopTrack;
          this.audioEngine.setTrackLoop(cfg.loopTrack);
          this.scheduleAutosave();
          this.renderConfigControls();
          this.renderNowPlayingStatic();
          this.showBanner(cfg.loopTrack
            ? 'Loop nhạc: ĐANG BẬT — tự động lặp lại bài hiện tại liên tục.'
            : 'Loop nhạc: Đã tắt.');
        });
      }

      const nextBanner = this.$('tl-next-armed');
      if (nextBanner) {
        const triggerUpcoming = () => {
          const up = this.getUpcomingTrackInfo();
          if (up && up.track && !up.isLooping) {
            this.playTrackById(up.track.id, up.isAutomix ? 'Automix' : 'chuyển bài');
          }
        };
        nextBanner.addEventListener('click', triggerUpcoming);
        nextBanner.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            triggerUpcoming();
          }
        });
      }

      // Thanh tiến độ (chỉ cho tua khi giữ Alt hoặc bật "Cho phép tua")
      const seekRange = this.$('tl-now-seek');
      if (seekRange) {
        const guardPointer = (e) => {
          if (!this.canSeekNow(e)) {
            e.preventDefault();
            e.stopPropagation();
            this.showSeekLockHint();
            return false;
          }
          this.isSeekingBar = true;
          return true;
        };
        seekRange.addEventListener('mousedown', guardPointer);
        seekRange.addEventListener('touchstart', guardPointer, { passive: false });
        seekRange.addEventListener('input', (e) => {
          if (!this.canSeekNow(e)) return;
          const ratio = Math.max(0, Math.min(1, Number(seekRange.value) / 1000));
          const fillEl = this.$('tl-now-progress-fill');
          if (fillEl) fillEl.style.width = `${(ratio * 100).toFixed(1)}%`;
          const info = this.audioEngine.getCurrentTrackInfo();
          if (info.duration > 0) {
            const targetSec = ratio * info.duration;
            const elapsedEl = this.$('tl-now-elapsed');
            if (elapsedEl) elapsedEl.textContent = this.logic.formatTime(targetSec);
            this.audioEngine.seekActive(targetSec);
          }
        });
        seekRange.addEventListener('mouseup', (e) => {
          if (!this.isSeekingBar) return;
          this.isSeekingBar = false;
          if (!this.canSeekNow(e)) return;
          const info = this.audioEngine.getCurrentTrackInfo();
          if (info.duration > 0) {
            this.audioEngine.seekActive((Number(seekRange.value) / 1000) * info.duration);
          }
        });
        seekRange.addEventListener('change', (e) => {
          if (!this.isSeekingBar && !this.getConfig().allowSeek) {
            const info = this.audioEngine.getCurrentTrackInfo();
            const ratio = info.duration > 0 ? this.logic.clamp(info.currentTime / info.duration, 0, 1) : 0;
            seekRange.value = String(Math.round(ratio * 1000));
            return;
          }
          this.isSeekingBar = false;
          const info = this.audioEngine.getCurrentTrackInfo();
          if (info.duration > 0) {
            this.audioEngine.seekActive((Number(seekRange.value) / 1000) * info.duration);
          }
        });
      }

      // Đồng hồ chương trình (Show Timer)
      const btnShowToggle = this.$('tl-show-timer-toggle');
      if (btnShowToggle) {
        btnShowToggle.addEventListener('click', () => this.toggleShowTimer());
      }
      const btnShowReset = this.$('tl-show-timer-reset');
      if (btnShowReset) {
        btnShowReset.addEventListener('click', () => this.resetShowTimer());
      }

      // Hẹn giờ nhanh cho MC / phần nói
      document.querySelectorAll('[data-mc-min]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const mins = Number(btn.dataset.mcMin) || 1;
          this.startMcCountdown(mins * 60);
        });
      });
      const btnMcStart = this.$('tl-mc-start');
      if (btnMcStart) {
        btnMcStart.addEventListener('click', () => {
          if (this.mcTimerRunning) {
            this.pauseMcCountdown();
          } else if (this.mcTimerRemainSec > 0 && !this.mcTimerExpired) {
            this.resumeMcCountdown();
          } else {
            const customInput = this.$('tl-mc-custom-min');
            const mins = Math.max(0.1, Number(customInput && customInput.value) || 3);
            this.startMcCountdown(Math.round(mins * 60));
          }
        });
      }
      const btnMcReset = this.$('tl-mc-reset');
      if (btnMcReset) {
        btnMcReset.addEventListener('click', () => this.resetMcCountdown());
      }
      const mcCustomInput = this.$('tl-mc-custom-min');
      if (mcCustomInput) {
        mcCustomInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const mins = Math.max(0.1, Number(mcCustomInput.value) || 3);
            this.startMcCountdown(Math.round(mins * 60));
          }
        });
      }

      // Nhật ký phát nhạc
      const btnExportLog = this.$('tl-btn-export-log');
      if (btnExportLog) {
        btnExportLog.addEventListener('click', () => this.exportPlaybackLog());
      }
      const btnClearLog = this.$('tl-btn-clear-log');
      if (btnClearLog) {
        btnClearLog.addEventListener('click', () => {
          this.playbackLog = [];
          this.renderLog();
        });
      }

      // Lắng nghe callback từ AudioEngine
      this.audioEngine.onTrackListEnded = (ev) => this.handleTrackEnded(ev);
      this.audioEngine.onTrackListStateChange = (reason, meta) => {
        this.handleEngineStateChange(reason, meta);
      };
    }

    // =========================================================================
    // QUẢN LÝ PLAYLIST (THÊM / ĐỔI TÊN / XÓA)
    // =========================================================================

    addPlaylist() {
      if (this.isShowMode()) return;
      const lists = this.getPlaylists();
      const suggested = `Danh sách ${lists.length + 1}`;
      const name = window.prompt('Nhập tên Playlist mới (ví dụ: Karaoke, Trao giải, Dự phòng):', suggested);
      if (name === null) return;
      const clean = name.trim() || suggested;
      this.pushUndo();
      const pl = this.logic.createDefaultPlaylist({ name: clean, afterEnd: 'stop', tracks: [] });
      lists.push(pl);
      this.activePlaylistId = pl.id;
      this.armedTrackId = null;
      this.scheduleAutosave();
      this.render();
    }

    renameActivePlaylist() {
      if (this.isShowMode()) return;
      const pl = this.getActivePlaylist();
      if (!pl) return;
      const next = window.prompt('Đổi tên Playlist:', pl.name);
      if (next === null) return;
      const clean = next.trim();
      if (!clean || clean === pl.name) return;
      this.pushUndo();
      pl.name = clean;
      this.scheduleAutosave();
      this.renderPlaylistBar();
    }

    deleteActivePlaylist() {
      if (this.isShowMode()) return;
      const lists = this.getPlaylists();
      const pl = this.getActivePlaylist();
      if (!pl) return;
      this.pushUndo();
      if (lists.length <= 1) {
        if (pl.tracks.length === 0) {
          this.showBanner(`Playlist "${pl.name}" đang trống.`);
          return;
        }
        pl.tracks.length = 0;
        this.armedTrackId = null;
        this.scheduleAutosave();
        this.render();
        this.showBanner(`Đã xóa sạch nhạc trong Playlist "${pl.name}" — bấm Ctrl+Z để hoàn tác.`);
        return;
      }
      const deletedName = pl.name;
      const idx = lists.findIndex((p) => p.id === pl.id);
      if (idx >= 0) lists.splice(idx, 1);
      this.activePlaylistId = lists[Math.max(0, idx - 1)].id;
      this.armedTrackId = null;
      this.scheduleAutosave();
      this.render();
      this.showBanner(`Đã xóa Playlist "${deletedName}" — bấm Ctrl+Z để hoàn tác.`);
    }

    // =========================================================================
    // THÊM / SẮP XẾP / NHÂN ĐÔI / XÓA BÀI NHẠC
    // =========================================================================

    async pickAndAddAudioFiles() {
      if (this.isShowMode()) return;
      if (typeof window.api.pickAudios !== 'function') return;
      const files = await window.api.pickAudios();
      if (!files || files.length === 0) return;
      await this.addAudioFilesByPaths(files);
    }

    async addAudioFilesByPaths(filePaths) {
      if (this.isShowMode()) return;
      const pl = this.getActivePlaylist();
      if (!pl || !Array.isArray(filePaths) || filePaths.length === 0) return;

      const audioPaths = filePaths.filter((p) => this.logic.detectMediaKind(p) === 'audio');
      const skipped = filePaths.length - audioPaths.length;
      if (audioPaths.length === 0) {
        this.showBanner('Track List chỉ nhận tệp âm thanh (MP3, WAV, M4A, AAC, OGG, FLAC, OPUS).');
        return;
      }

      this.pushUndo();
      const added = [];
      for (const filePath of audioPaths) {
        const stem = window.api.fileStem(filePath) || window.api.baseName(filePath) || 'Bài nhạc mới';
        const tr = this.logic.normalizeTrack({
          title: stem,
          file: filePath,
          duration: 0,
          vol: 100,
          status: 'idle'
        });
        pl.tracks.push(tr);
        added.push(tr);
      }

      if (!this.armedTrackId && added.length > 0) {
        this.armedTrackId = added[0].id;
      }

      this.scheduleAutosave();
      await this.verifyAllMediaFiles();
      this.render();
      this.enqueueDurationProbe(added);
      this.preloadArmedTrack();

      const skipNote = skipped > 0 ? ` (đã bỏ qua ${skipped} tệp không phải nhạc)` : '';
      this.showBanner(`Đã thêm ${added.length} bài nhạc vào Playlist "${pl.name}".${skipNote}`);
    }

    moveArmedTrack(delta) {
      if (this.isShowMode()) return;
      const pl = this.getActivePlaylist();
      if (!pl || pl.tracks.length <= 1 || !this.armedTrackId) return;
      if (this.sortMode !== 'manual') {
        this.sortMode = 'manual';
        const sortSel = this.$('tl-sort');
        if (sortSel) sortSel.value = 'manual';
      }
      const from = pl.tracks.findIndex((t) => t.id === this.armedTrackId);
      if (from < 0) return;
      const to = this.logic.clamp(from + delta, 0, pl.tracks.length - 1);
      if (from === to) return;
      this.pushUndo();
      pl.tracks = this.logic.moveItem(pl.tracks, from, to);
      this.scheduleAutosave();
      this.renderTable();
      this.scrollArmedIntoView();
    }

    duplicateArmedTrack() {
      if (this.isShowMode()) return;
      const pl = this.getActivePlaylist();
      if (!pl || !this.armedTrackId) return;
      const idx = pl.tracks.findIndex((t) => t.id === this.armedTrackId);
      if (idx < 0) return;
      this.pushUndo();
      const orig = pl.tracks[idx];
      const copy = this.logic.normalizeTrack({
        ...orig,
        id: this.logic.generateId(),
        title: `${orig.title} (bản sao)`,
        status: 'idle',
        playedAt: null
      });
      pl.tracks.splice(idx + 1, 0, copy);
      this.armedTrackId = copy.id;
      this.scheduleAutosave();
      this.render();
      this.preloadArmedTrack();
    }

    deleteArmedTrack() {
      if (this.isShowMode()) return;
      const pl = this.getActivePlaylist();
      if (!pl || !this.armedTrackId) return;
      const idx = pl.tracks.findIndex((t) => t.id === this.armedTrackId);
      if (idx < 0) return;
      const target = pl.tracks[idx];
      const ok = window.confirm(`Xóa bài "${target.title}" khỏi Playlist "${pl.name}"?`);
      if (!ok) return;
      this.pushUndo();
      pl.tracks.splice(idx, 1);
      const nextIdx = Math.min(idx, pl.tracks.length - 1);
      this.armedTrackId = nextIdx >= 0 ? pl.tracks[nextIdx].id : null;
      this.scheduleAutosave();
      this.render();
      this.preloadArmedTrack();
    }

    resetPlaylistStatuses() {
      const pl = this.getActivePlaylist();
      if (!pl || pl.tracks.length === 0) return;
      const activeInfo = this.audioEngine.getCurrentTrackInfo();
      const playingId = activeInfo.origin === 'tracklist' && activeInfo.hasActiveDeck ? activeInfo.trackId : null;
      pl.tracks.forEach((tr) => {
        if (tr.id !== playingId) {
          tr.status = 'idle';
          tr.playedAt = null;
        }
      });
      this.scheduleAutosave();
      this.render();
    }

    /** Đọc thời lượng metadata tuần tự và giải phóng Audio tạm ngay sau khi đọc */
    enqueueDurationProbe(tracks) {
      if (!Array.isArray(tracks)) return;
      for (const tr of tracks) {
        if (!tr || !tr.file || tr.duration > 0 || this.probedTrackIds.has(tr.id)) continue;
        this.probedTrackIds.add(tr.id);
        this.probeQueue.push(tr.id);
      }
      if (!this.probingActive) {
        this._drainProbeQueue();
      }
    }

    async _drainProbeQueue() {
      this.probingActive = true;
      while (this.probeQueue.length > 0) {
        const trackId = this.probeQueue.shift();
        const found = this.findTrackById(trackId);
        if (!found || !found.track.file || found.track.duration > 0) continue;

        const fileMap = this.getFileExistsMap();
        if (fileMap[found.track.file] === false) continue;

        const url = window.api.toFileUrl(found.track.file, this.getProjectFilePath());
        if (!url) continue;

        const dur = await new Promise((resolve) => {
          const probe = new Audio();
          probe.preload = 'metadata';
          let settled = false;
          const finish = (val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
              probe.onloadedmetadata = null;
              probe.onerror = null;
              probe.pause();
              probe.removeAttribute('src');
              probe.load();
            } catch (_) {}
            resolve(val);
          };
          const timer = setTimeout(() => finish(0), 3500);
          probe.onloadedmetadata = () => finish(Number.isFinite(probe.duration) ? probe.duration : 0);
          probe.onerror = () => finish(0);
          probe.src = url;
        });

        if (dur > 0) {
          found.track.duration = dur;
          this.scheduleAutosave();
          this.updateTrackDurationCell(found.track.id, dur);
          this.renderSummary();
        }
      }
      this.probingActive = false;
    }

    updateTrackDurationCell(trackId, durSec) {
      const row = document.querySelector(`tr.tl-row[data-track-id="${trackId}"]`);
      if (!row) return;
      const cell = row.querySelector('.tl-col-dur');
      if (cell) cell.textContent = durSec > 0 ? this.logic.formatTime(durSec) : '--:--';
    }

    // =========================================================================
    // CHỌN BÀI (ARM), NẠP TRƯỚC & PHÁT NHẠC THỦ CÔNG
    // =========================================================================

    selectTrack(trackId, opts) {
      const pl = this.getActivePlaylist();
      if (!pl) return;
      const exists = pl.tracks.some((t) => t.id === trackId);
      if (!exists) return;
      this.armedTrackId = trackId;
      this.updateArmedVisuals();
      this.preloadArmedTrack();
      this.renderNowPlayingStatic();
      if (opts && opts.scroll) {
        this.scrollArmedIntoView();
      }
    }

    selectDelta(delta) {
      const visible = this.getVisibleTracks();
      if (visible.length === 0) return;
      const curIdx = visible.findIndex((t) => t.id === this.armedTrackId);
      const nextIdx = curIdx < 0
        ? (delta > 0 ? 0 : visible.length - 1)
        : this.logic.clamp(curIdx + delta, 0, visible.length - 1);
      this.selectTrack(visible[nextIdx].id, { scroll: true });
    }

    preloadArmedTrack() {
      const armed = this.getArmedTrack();
      if (!armed || !armed.file) {
        this.audioEngine.preloadTrackList(null);
        return;
      }
      const fileMap = this.getFileExistsMap();
      if (fileMap[armed.file] === false) {
        this.audioEngine.preloadTrackList(null);
        return;
      }
      const url = window.api.toFileUrl(armed.file, this.getProjectFilePath());
      this.audioEngine.preloadTrackList(url);
    }

    playArmedTrack() {
      const armed = this.getArmedTrack();
      if (!armed) return;
      this.playTrackById(armed.id, 'bấm tay');
    }

    playTrackById(trackId, triggerSource = 'bấm tay') {
      const found = this.findTrackById(trackId);
      if (!found) return;
      const { playlist, track } = found;
      const fileMap = this.getFileExistsMap();
      if (!track.file || fileMap[track.file] === false) {
        this.showBanner(`⚠ Thiếu file nhạc "${track.title}" — không thể phát (nhạc khác vẫn an toàn).`);
        return;
      }

      const url = window.api.toFileUrl(track.file, this.getProjectFilePath());
      if (!url) return;

      // Chuyển các bài đang 'playing' khác trong cùng danh sách về 'played' (vì đã phát rồi)
      const prevInfo = this.audioEngine.getCurrentTrackInfo();
      if (prevInfo.origin === 'tracklist' && prevInfo.trackId && prevInfo.trackId !== track.id) {
        const prevFound = this.findTrackById(prevInfo.trackId);
        if (prevFound && prevFound.track.status === 'playing') {
          prevFound.track.status = 'played';
        }
      }

      const cfg = this.getConfig();
      const useAmxMix = Boolean(found.isAutomix);
      const projPath = this.getProjectFilePath();
      const mixStyle = useAmxMix ? (cfg.automixStyle || 'auto') : 'fade';
      const anNew = useAmxMix ? this.audioEngine.getCachedTrackAnalysis(track.file, projPath) : null;
      const prevFound = (prevInfo.origin === 'tracklist' && prevInfo.trackId && prevInfo.trackId !== track.id)
        ? this.findTrackById(prevInfo.trackId)
        : null;
      const anPrev = (useAmxMix && prevFound && prevFound.track)
        ? this.audioEngine.getCachedTrackAnalysis(prevFound.track.file, projPath)
        : null;

      let transitionPlan = null;
      let effectiveCrossfade = useAmxMix
        ? this.logic.clamp(cfg.automixCrossfadeSec ?? 6.0, 1.5, 12)
        : this.logic.clamp(cfg.crossfadeSec ?? 1.5, 0, 12);
      let introTrimSec = 0;
      let trimGain = 1.0;

      if (useAmxMix) {
        if (anNew && typeof this.logic.computeLufsTrimGain === 'function') {
          trimGain = this.logic.computeLufsTrimGain(anNew.lufs);
        }
        const isImmediateManual = triggerSource !== 'Automix';
        if (anPrev && anNew && prevInfo.playing && typeof this.logic.planAutomixTransition === 'function') {
          const curRate = (this.audioEngine.activeDeck && this.audioEngine.activeDeck.beatmatchRate) || 1.0;
          transitionPlan = this.logic.planAutomixTransition(
            anPrev,
            anNew,
            { currentPosSec: prevInfo.currentTime || 0, rate: curRate, duration: prevInfo.duration || anPrev.duration || 0 },
            { immediate: isImmediateManual, userMixSec: effectiveCrossfade, fallbackDurSec: effectiveCrossfade, keyLock: true }
          );
          // Ở chế độ Auto (Spotify), dùng đúng độ dài transition theo số beat (8/16/32 beat) từ kế hoạch
          if (mixStyle === 'auto' && !isImmediateManual && transitionPlan.durSec > 0) {
            effectiveCrossfade = transitionPlan.durSec;
          }
          introTrimSec = transitionPlan.mixInPos || 0;
          trimGain = transitionPlan.trimGainB || trimGain;
        } else {
          const cachedPts = this.audioEngine.getCachedMixPoints(track.file, projPath);
          introTrimSec = (anNew && anNew.phrases && anNew.phrases[0] && anNew.phrases[0].time <= 12)
            ? anNew.phrases[0].time
            : ((cachedPts && cachedPts.introSec > 0.15) ? cachedPts.introSec : 0);
        }
      }

      const started = this.audioEngine.playTrackListItem(track, url, {
        fadeInSec: useAmxMix ? Math.min(effectiveCrossfade, 0.8) : Math.min(cfg.fadeInSec ?? 0.4, 1.5),
        crossfadeSec: effectiveCrossfade,
        fadeCurrentOnPlay: useAmxMix ? true : (cfg.fadeCurrentOnPlay !== false),
        playlistId: playlist.id,
        isAutomix: useAmxMix,
        automixStyle: mixStyle,
        loopTrack: Boolean(cfg.loopTrack),
        introTrimSec,
        trimGain,
        transitionPlan
      });
      if (!started) return;

      const now = new Date();
      track.status = 'playing';
      track.playedAt = formatClockTime(now);
      if (!found.isAutomix) {
        this.armedTrackId = track.id;
      }
      this._automixFiredTrackId = null;
      this._currentAutomixPlan = null;
      this._automixCooldownUntilMs = performance.now() + 1800;

      // Luân phiên Deck A ↔ Deck B và trượt Crossfader mượt khi phát bài Automix
      if (found.isAutomix) {
        const prevSlot = this.activeDeckSlot;
        const prevTrack = this.deckSlots[prevSlot];
        const shouldFlip = Boolean(prevTrack && prevTrack.id !== track.id);
        const nextSlot = shouldFlip ? (prevSlot === 'A' ? 'B' : 'A') : prevSlot;
        this.activeDeckSlot = nextSlot;
        this.deckSlots[nextSlot] = track;

        const otherSlot = nextSlot === 'A' ? 'B' : 'A';
        const nextQueued = this.getNextAutomixTrack(found.index);
        if (!shouldFlip) {
          this.deckSlots[otherSlot] = (nextQueued && nextQueued.id !== track.id) ? nextQueued : null;
        } else {
          // Giữ bài cũ hiển thị trên deck đang fade out cho đến khi trộn xong rồi nạp sẵn bài kế tiếp
          this._pendingNextSlotTrack = { slot: otherSlot, track: (nextQueued && nextQueued.id !== track.id) ? nextQueued : null };
        }

        const targetPos = nextSlot === 'A' ? 0 : 100;
        const xfEl = this.$('tl-amx-xfader');
        const curPos = xfEl ? Number(xfEl.value) : (prevSlot === 'A' ? 0 : 100);
        const cfMs = Math.max(250, effectiveCrossfade * 1000);
        if (shouldFlip) {
          this.xfadeAnim = { active: true, from: curPos, to: targetPos, startMs: performance.now(), durMs: cfMs };
        } else if (xfEl) {
          this.xfadeAnim.active = false;
          xfEl.value = String(targetPos);
        }

        // Nạp trước & phân tích cấu trúc (BPM/Phrase/Key/LUFS) của bài hiện tại + bài kế tiếp trong Automix
        this.preloadNextAutomixTrack(found.index);
        this.enqueueAutomixAnalysis([track, nextQueued].filter(Boolean));
        this.renderAutomixQueue();
      }

      this.appendPlaybackLog(track.title, triggerSource, now);
      window.api.appendShowLog(`TRACK LIST (${triggerSource}): ${track.title} [${playlist.name}]`);

      this.scheduleAutosave();
      this.renderTable();
      this.renderSummary();
      this.renderNowPlayingStatic();
      this.onPlaybackChanged('play', track);
    }

    /** Nạp trước bài kế tiếp trong Automix (< 20ms latency) + phân tích sẵn điểm bỏ khoảng lặng */
    preloadNextAutomixTrack(currentIndex) {
      const next = this.getNextAutomixTrack(currentIndex);
      if (!next || !next.file) {
        this.audioEngine.preloadAutomixTrack(null);
        return;
      }
      const fileMap = this.getFileExistsMap();
      if (fileMap[next.file] === false) {
        this.audioEngine.preloadAutomixTrack(null);
        return;
      }
      const url = window.api.toFileUrl(next.file, this.getProjectFilePath());
      this.audioEngine.preloadAutomixTrack(url);
      this.audioEngine.analyzeTrackMixPoints(next.file, this.getProjectFilePath()).catch(() => {});
    }

    /** Chuyển sang bài trước (Lùi bài thật sự — không chỉ tua về đầu bài) */
    playPrevTrack() {
      const info = this.audioEngine.getCurrentTrackInfo();
      const activeFound = (info && info.origin === 'tracklist' && info.trackId)
        ? this.findTrackById(info.trackId)
        : null;
      const inAutomix = activeFound
        ? activeFound.isAutomix
        : (this.viewTab === 'automix' && this.getAutomixQueue().length > 0);

      if (inAutomix) {
        const queue = this.getAutomixQueue();
        if (queue.length === 0) {
          this.showBanner('Danh sách Automix đang trống.');
          return;
        }
        const curIdx = activeFound ? activeFound.index : 0;
        const prevIdx = curIdx > 0 ? curIdx - 1 : queue.length - 1;
        this.playTrackById(queue[prevIdx].id, 'Automix (lùi bài)');
        return;
      }

      const visible = this.getVisibleTracks();
      if (visible.length === 0) {
        this.showBanner('Playlist hiện tại chưa có bài nhạc nào.');
        return;
      }
      const refId = activeFound ? activeFound.track.id : this.armedTrackId;
      const curIdx = visible.findIndex((t) => t.id === refId);
      const prevIdx = curIdx > 0 ? curIdx - 1 : visible.length - 1;
      const target = visible[prevIdx];
      this.armedTrackId = target.id;
      this.playTrackById(target.id, 'lùi bài');
      this.scrollArmedIntoView();
    }

    /** Chuyển sang bài tiếp theo (Đổi bài kế tiếp trong Track List hoặc Automix) */
    playNextTrack() {
      const info = this.audioEngine.getCurrentTrackInfo();
      const activeFound = (info && info.origin === 'tracklist' && info.trackId)
        ? this.findTrackById(info.trackId)
        : null;
      const inAutomix = activeFound
        ? activeFound.isAutomix
        : (this.viewTab === 'automix' && this.getAutomixQueue().length > 0);

      if (inAutomix) {
        const queue = this.getAutomixQueue();
        if (queue.length === 0) {
          this.showBanner('Danh sách Automix đang trống.');
          return;
        }
        const curIdx = activeFound ? activeFound.index : -1;
        const nextIdx = (curIdx + 1) % queue.length;
        this.playTrackById(queue[nextIdx].id, 'Automix (bài kế)');
        return;
      }

      const visible = this.getVisibleTracks();
      if (visible.length === 0) {
        this.showBanner('Playlist hiện tại chưa có bài nhạc nào.');
        return;
      }
      const refId = activeFound ? activeFound.track.id : this.armedTrackId;
      const curIdx = visible.findIndex((t) => t.id === refId);
      const nextIdx = curIdx >= 0 ? ((curIdx + 1) % visible.length) : 0;
      const target = visible[nextIdx];
      this.armedTrackId = target.id;
      this.playTrackById(target.id, 'bài kế');
      this.scrollArmedIntoView();
    }

    /** Tính chính xác bài nhạc kế tiếp sẽ phát (đồng bộ theo Track List, Automix & Loop) */
    getUpcomingTrackInfo() {
      const cfg = this.getConfig();
      const info = this.audioEngine.getCurrentTrackInfo();
      const hasPlaying = Boolean(info && info.hasActiveDeck && info.origin === 'tracklist' && info.trackId);
      const activeFound = hasPlaying ? this.findTrackById(info.trackId) : null;

      if (activeFound) {
        if (cfg.loopTrack) {
          return {
            track: activeFound.track,
            isAutomix: activeFound.isAutomix,
            isLooping: true,
            text: `Đang lặp lại (Loop): ${activeFound.track.title}`
          };
        }
        if (activeFound.isAutomix) {
          const next = this.getNextAutomixTrack(activeFound.index);
          if (next) {
            return {
              track: next,
              isAutomix: true,
              isLooping: false,
              text: `Kế tiếp: ${next.title}`
            };
          }
          return { track: null, isAutomix: true, isLooping: false, text: 'Kế tiếp: Hết danh sách Automix' };
        }
        const visible = this.getVisibleTracks();
        const curVisIdx = visible.findIndex((t) => t.id === activeFound.track.id);
        if (curVisIdx >= 0 && curVisIdx + 1 < visible.length) {
          const next = visible[curVisIdx + 1];
          return { track: next, isAutomix: false, isLooping: false, text: `Kế tiếp: ${next.title}` };
        }
        if (activeFound.playlist && activeFound.playlist.afterEnd === 'loop' && visible.length > 0) {
          return { track: visible[0], isAutomix: false, isLooping: false, text: `Kế tiếp (Lặp): ${visible[0].title}` };
        }
        return { track: null, isAutomix: false, isLooping: false, text: 'Kế tiếp: Hết danh sách' };
      }

      if (this.viewTab === 'automix') {
        const queue = this.getAutomixQueue();
        if (queue.length > 0) {
          return { track: queue[0], isAutomix: true, isLooping: false, text: `Kế tiếp (Automix): ${queue[0].title}` };
        }
        return { track: null, isAutomix: true, isLooping: false, text: 'Kế tiếp: Chưa có bài trong Automix' };
      }

      const armed = this.getArmedTrack();
      if (armed) {
        return { track: armed, isAutomix: false, isLooping: false, text: `Kế tiếp: ${armed.title}` };
      }
      return { track: null, isAutomix: false, isLooping: false, text: 'Kế tiếp: —' };
    }

    togglePlayOrPause() {
      const info = this.audioEngine.getCurrentTrackInfo();
      if (info.hasActiveDeck) {
        const fadeSec = Math.max(0.4, Number(this.getConfig().crossfadeSec) || 1.5);
        this.audioEngine.togglePauseActive(fadeSec);
        this.renderNowPlayingStatic();
        this.renderTable();
        this.renderAutomixQueue();
        return;
      }
      if (this.viewTab === 'automix') {
        const queue = this.getAutomixQueue();
        if (queue.length > 0) {
          this.playTrackById(queue[0].id, 'Automix');
          return;
        }
      }
      this.playArmedTrack();
    }

    stopPlaybackNow() {
      const info = this.audioEngine.getCurrentTrackInfo();
      if (info.origin === 'tracklist' && info.trackId) {
        const found = this.findTrackById(info.trackId);
        if (found && found.track.status === 'playing') {
          found.track.status = 'played';
        }
      }
      const fadeSec = Math.max(0.4, Number(this.getConfig().crossfadeSec) || 1.5);
      this.audioEngine.fadeOutCurrent(fadeSec);
      this.scheduleAutosave();
      this.renderTable();
      this.renderSummary();
      this.renderNowPlayingStatic();
      this.onPlaybackChanged('stop', null);
    }

    fadeOut3s() {
      const info = this.audioEngine.getCurrentTrackInfo();
      if (!info.hasActiveDeck) return;
      if (info.origin === 'tracklist' && info.trackId) {
        const found = this.findTrackById(info.trackId);
        if (found && found.track.status === 'playing') {
          found.track.status = 'played';
        }
      }
      this.audioEngine.fadeOutCurrent(3.0);
      window.api.appendShowLog('TRACK LIST: Tắt dần 3s (Shift+F)');
      this.scheduleAutosave();
      this.renderTable();
      this.renderSummary();
      this.renderNowPlayingStatic();
      this.onPlaybackChanged('fade3s', null);
    }

    setViewTab(tab) {
      this.viewTab = tab === 'automix' ? 'automix' : 'list';
      const tabList = this.$('tl-view-tab-list');
      const tabAmx = this.$('tl-view-tab-automix');
      const paneList = this.$('tl-main-list-view');
      const paneAmx = this.$('tl-automix-view');
      if (tabList) tabList.classList.toggle('active', this.viewTab === 'list');
      if (tabAmx) tabAmx.classList.toggle('active', this.viewTab === 'automix');
      if (paneList) paneList.classList.toggle('hidden', this.viewTab !== 'list');
      if (paneAmx) paneAmx.classList.toggle('hidden', this.viewTab !== 'automix');
      if (this.viewTab === 'automix') {
        this.renderAutomixQueue();
        this.enqueueAutomixAnalysis(this.getAutomixQueue());
      }
      this.renderNowPlayingStatic();
    }

    /** Hàng đợi phân tích nền (BPM, Beat Grid, Phrases 16 beat, Key/Camelot, LUFS) cho danh sách Automix */
    enqueueAutomixAnalysis(tracks) {
      if (!Array.isArray(tracks) || tracks.length === 0) return;
      if (!this._amxAnalysisQueue) this._amxAnalysisQueue = [];
      const projPath = this.getProjectFilePath();
      for (const tr of tracks) {
        if (!tr || !tr.file) continue;
        if (this.audioEngine.getCachedTrackAnalysis(tr.file, projPath)) continue;
        if (!this._amxAnalysisQueue.some((x) => x && x.file === tr.file)) {
          this._amxAnalysisQueue.push(tr);
        }
      }
      if (!this._amxAnalyzing) {
        this._drainAutomixAnalysisQueue();
      }
    }

    async _drainAutomixAnalysisQueue() {
      this._amxAnalyzing = true;
      const projPath = this.getProjectFilePath();
      while (this._amxAnalysisQueue && this._amxAnalysisQueue.length > 0) {
        const tr = this._amxAnalysisQueue.shift();
        if (!tr || !tr.file) continue;
        const an = await this.audioEngine.analyzeTrackFull(tr.file, projPath);
        if (an) {
          if (an.duration > 0 && !(tr.duration > 0)) tr.duration = an.duration;
          this._currentAutomixPlan = null; // Tính lại kế hoạch phrase mới ngay khi có dữ liệu phân tích
          if (this.viewTab === 'automix') {
            this.renderAutomixQueue();
          }
        }
      }
      this._amxAnalyzing = false;
    }

    /** Sắp xếp lại danh sách Automix mượt nhất theo BPM + vòng tông Camelot (phần 3 automix-guide.md) */
    async smartSortAutomixQueue() {
      const queue = this.getAutomixQueue();
      if (queue.length < 2) {
        this.showBanner('Cần ít nhất 2 bài trong Automix để sắp thứ tự mượt theo BPM & tông.');
        return;
      }
      const btn = this.$('tl-amx-smart-sort');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Đang quét...';
      }
      this.showBanner(`Đang phân tích BPM & tông nhạc Camelot cho ${queue.length} bài...`);
      const projPath = this.getProjectFilePath();
      const analysisById = {};
      try {
        for (const tr of queue) {
          if (!tr || !tr.file) continue;
          const an = await this.audioEngine.analyzeTrackFull(tr.file, projPath);
          if (an) {
            analysisById[tr.id] = an;
            if (an.duration > 0 && !(tr.duration > 0)) tr.duration = an.duration;
          }
        }
        const info = this.audioEngine.getCurrentTrackInfo();
        const activeId = (info && info.origin === 'tracklist' && queue.some((t) => t.id === info.trackId))
          ? info.trackId
          : null;
        const sorted = this.logic.sortTracksForAutomix(queue, analysisById, activeId);
        this.pushUndo();
        queue.length = 0;
        sorted.forEach((t) => queue.push(t));
        this._currentAutomixPlan = null;
        if (!activeId) {
          this.deckSlots = { A: queue[0] || null, B: queue[1] || null };
        } else {
          const curIdx = queue.findIndex((t) => t.id === activeId);
          this.preloadNextAutomixTrack(curIdx);
        }
        this.scheduleAutosave();
        this.renderAutomixQueue();
        this.renderNowPlayingStatic();
        this.showBanner('Đã sắp xếp lại Automix mượt theo BPM & vòng tông Camelot (Ctrl+Z để hoàn tác).');
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Sắp mượt';
        }
      }
    }

    addTrackToAutomix(sourceTrack) {
      if (!sourceTrack || !sourceTrack.file) return;
      const queue = this.getAutomixQueue();
      const copy = this.logic.normalizeTrack({
        title: sourceTrack.title,
        file: sourceTrack.file,
        duration: sourceTrack.duration || 0,
        vol: sourceTrack.vol ?? 100,
        startAt: sourceTrack.startAt || 0,
        endAt: sourceTrack.endAt || 0,
        status: 'idle'
      });
      queue.push(copy);
      this.scheduleAutosave();
      this.renderAutomixQueue();
      this.renderNowPlayingStatic();
      this.enqueueDurationProbe([copy]);
      this.enqueueAutomixAnalysis([copy]);
      this.showBanner(`Đã thêm "${copy.title}" vào hàng đợi Automix (${queue.length} bài).`);
    }

    async pickAndAddAutomixFiles() {
      if (typeof window.api.pickAudios !== 'function') return;
      const files = await window.api.pickAudios();
      if (!files || files.length === 0) return;
      await this.addAudioFilesToAutomix(files);
    }

    async addAudioFilesToAutomix(filePaths) {
      if (!Array.isArray(filePaths) || filePaths.length === 0) return;
      const audioPaths = filePaths.filter((p) => this.logic.detectMediaKind(p) === 'audio');
      if (audioPaths.length === 0) {
        this.showBanner('Automix chỉ nhận tệp âm thanh (MP3, WAV, M4A, AAC, OGG, FLAC, OPUS).');
        return;
      }
      const queue = this.getAutomixQueue();
      const added = [];
      for (const filePath of audioPaths) {
        const stem = window.api.fileStem(filePath) || window.api.baseName(filePath) || 'Bài nhạc mới';
        const tr = this.logic.normalizeTrack({
          title: stem,
          file: filePath,
          duration: 0,
          vol: 100,
          status: 'idle'
        });
        queue.push(tr);
        added.push(tr);
      }
      this.scheduleAutosave();
      await this.verifyAllMediaFiles();
      this.renderAutomixQueue();
      this.renderNowPlayingStatic();
      this.enqueueDurationProbe(added);
      this.enqueueAutomixAnalysis(added);
      this.showBanner(`Đã thêm ${added.length} bài nhạc vào hàng đợi Automix.`);
    }

    moveAutomixTrack(idx, delta) {
      const queue = this.getAutomixQueue();
      const target = idx + delta;
      if (idx < 0 || target < 0 || idx >= queue.length || target >= queue.length) return;
      const [item] = queue.splice(idx, 1);
      queue.splice(target, 0, item);
      this.scheduleAutosave();
      this.renderAutomixQueue();
      this.renderNowPlayingStatic();
    }

    removeAutomixTrack(trackIdOrIdx) {
      const queue = this.getAutomixQueue();
      let idx = -1;
      if (typeof trackIdOrIdx === 'string') {
        idx = queue.findIndex((t) => t.id === trackIdOrIdx);
      } else if (typeof trackIdOrIdx === 'number') {
        idx = trackIdOrIdx;
      }
      if (idx < 0 || idx >= queue.length) return;

      this.pushUndo();
      const [removed] = queue.splice(idx, 1);
      const info = this.audioEngine.getCurrentTrackInfo();
      const wasPlayingRemoved = Boolean(removed && info.origin === 'tracklist' && info.trackId === removed.id);

      if (removed) {
        if (this.deckSlots.A && this.deckSlots.A.id === removed.id) this.deckSlots.A = null;
        if (this.deckSlots.B && this.deckSlots.B.id === removed.id) this.deckSlots.B = null;
      }

      if (wasPlayingRemoved) {
        this.audioEngine.fadeOutCurrent(0.45);
      }

      if (queue.length === 0) {
        this.getConfig().automix = false;
        this._automixFiredTrackId = null;
        this.deckSlots = { A: null, B: null };
        this._pendingNextSlotTrack = null;
        this.xfadeAnim.active = false;
        const xfEl = this.$('tl-amx-xfader');
        if (xfEl) xfEl.value = '0';
        this.audioEngine.preloadAutomixTrack(null);
      } else {
        // Cập nhật lại bài nạp sẵn cho deck còn trống
        const curActiveId = info && info.origin === 'tracklist' && !wasPlayingRemoved ? info.trackId : null;
        const curIdx = curActiveId ? queue.findIndex((t) => t.id === curActiveId) : -1;
        this.preloadNextAutomixTrack(curIdx);
      }

      this.scheduleAutosave();
      this.renderConfigControls();
      this.renderNowPlayingStatic();
      if (removed) {
        this.showBanner(`Đã xóa "${removed.title}" khỏi danh sách Automix.`);
      }
    }

    clearAutomixQueue() {
      const queue = this.getAutomixQueue();
      if (queue.length === 0) {
        this.showBanner('Danh sách Automix đang trống.');
        return;
      }
      this.pushUndo();
      const info = this.audioEngine.getCurrentTrackInfo();
      const playingFromAmx = Boolean(info.origin === 'tracklist' && queue.some((t) => t.id === info.trackId));
      queue.length = 0;
      this.getConfig().automix = false;
      this._automixFiredTrackId = null;
      this.deckSlots = { A: null, B: null };
      this._pendingNextSlotTrack = null;
      this.xfadeAnim.active = false;
      this.audioEngine.preloadAutomixTrack(null);
      if (playingFromAmx) {
        this.audioEngine.fadeOutCurrent(0.5);
      }
      const xfEl = this.$('tl-amx-xfader');
      if (xfEl) xfEl.value = '0';
      this.scheduleAutosave();
      this.renderConfigControls();
      this.renderNowPlayingStatic();
      this.showBanner('Đã xóa toàn bộ danh sách Automix (bấm Ctrl+Z để hoàn tác).');
    }

    toggleAutomixPlayback() {
      const cfg = this.getConfig();
      const queue = this.getAutomixQueue();
      if (!cfg.automix) {
        if (queue.length === 0) {
          this.setViewTab('automix');
          this.showBanner('Hàng đợi Automix đang trống — hãy thêm nhạc vào tab Automix trước.');
          return;
        }
        cfg.automix = true;
        this._automixFiredTrackId = null;
        this.scheduleAutosave();
        const info = this.audioEngine.getCurrentTrackInfo();
        const playingInAmx = info.playing && queue.some((t) => t.id === info.trackId);
        if (!playingInAmx) {
          this.playTrackById(queue[0].id, 'Automix');
        } else {
          const curIdx = queue.findIndex((t) => t.id === info.trackId);
          this.preloadNextAutomixTrack(curIdx);
        }
        this.renderConfigControls();
        this.renderNowPlayingStatic();
        const cf = this.logic.clamp(cfg.automixCrossfadeSec ?? 6.0, 1.5, 12).toFixed(1);
        this.showBanner(`Automix Spotify: ĐANG CHẠY (${queue.length} bài · Trộn ${cf}s · Bass Swap).`);
      } else {
        cfg.automix = false;
        this._automixFiredTrackId = null;
        this.scheduleAutosave();
        this.renderConfigControls();
        this.renderNowPlayingStatic();
        this.showBanner('Automix: Đã dừng tự động trộn bài.');
      }
    }

    playNextAutomixTrack(triggerSource = 'Automix') {
      const queue = this.getAutomixQueue();
      if (queue.length === 0) {
        this.showBanner('Hàng đợi Automix đang trống.');
        return;
      }
      const info = this.audioEngine.getCurrentTrackInfo();
      const curIdx = queue.findIndex((t) => t.id === info.trackId);
      const next = this.getNextAutomixTrack(curIdx);
      if (!next) {
        this.getConfig().automix = false;
        this.renderConfigControls();
        this.renderNowPlayingStatic();
        this.showBanner('Automix: Đã phát hết danh sách Automix.');
        return;
      }
      this.playTrackById(next.id, triggerSource);
    }

    getNextAutomixTrack(currentIndex) {
      const queue = this.getAutomixQueue();
      if (!queue || queue.length === 0) return null;
      if (currentIndex < 0) return queue[0];
      if (currentIndex + 1 < queue.length) return queue[currentIndex + 1];
      const cfg = this.getConfig();
      const loopAmx = cfg.automixLoop !== false;
      return loopAmx ? queue[0] : null;
    }

    updateAutomixMixStatusBadge(mixInfo) {
      const badge = this.$('tl-amx-mix-status');
      if (!badge) return;
      const cfg = this.getConfig();
      const styleMap = {
        auto: 'BASS SWAP',
        blend: 'LONG BLEND',
        rise: 'FILTER RISE',
        fade: 'SMOOTH FADE'
      };
      const label = styleMap[cfg.automixStyle] || 'BASS SWAP';
      if (mixInfo && mixInfo.active) {
        const pct = Math.round(this.logic.clamp(mixInfo.progress, 0, 1) * 100);
        const bmTag = mixInfo.beatmatch ? `BEATMATCH ${mixInfo.beatsLen || 16}B · ` : '';
        badge.textContent = `ĐANG MIX · ${bmTag}${label} ${pct}%`;
        badge.classList.add('is-mixing');
        return;
      }
      badge.classList.remove('is-mixing');
      const plan = this._currentAutomixPlan;
      if (plan && cfg.automix) {
        const info = this.audioEngine.getCurrentTrackInfo();
        const toOut = Math.max(0, Math.round((plan.outTimeSec || 0) - (info.currentTime || 0)));
        const keyStr = (plan.camelotA && plan.camelotB) ? ` · ${plan.camelotA}→${plan.camelotB}` : '';
        const bmStr = plan.beatmatch ? `BEATMATCH ${plan.L}B` : `${plan.L}B FADE`;
        badge.textContent = plan.phraseAligned
          ? `PHRASE -${toOut}s · ${bmStr}${keyStr}`
          : `${bmStr}${keyStr}`;
        return;
      }
      badge.textContent = `${label} · LUFS -14dB`;
    }

    renderAutomixQueue() {
      const queue = this.getAutomixQueue();
      const cfg = this.getConfig();
      const projPath = this.getProjectFilePath();
      const countEl = this.$('tl-automix-count');
      if (countEl) countEl.textContent = String(queue.length);
      const tabAmx = this.$('tl-view-tab-automix');
      if (tabAmx) tabAmx.classList.toggle('is-running-amx', Boolean(cfg.automix));
      const btnToggle = this.$('tl-amx-toggle');
      if (btnToggle) {
        btnToggle.textContent = cfg.automix ? '■ Dừng Automix' : '▶ Bắt đầu Automix';
        btnToggle.classList.toggle('is-running', Boolean(cfg.automix));
      }
      const chkLoop = this.$('tl-amx-loop');
      if (chkLoop) chkLoop.checked = cfg.automixLoop !== false;

      const listEl = this.$('tl-automix-list');
      const emptyEl = this.$('tl-automix-empty');
      this.renderDualDecks();
      if (!listEl) return;
      listEl.innerHTML = '';
      if (emptyEl) emptyEl.classList.toggle('hidden', queue.length > 0);
      if (queue.length === 0) return;

      const info = this.audioEngine.getCurrentTrackInfo();
      const activeId = info.origin === 'tracklist' && info.hasActiveDeck ? info.trackId : null;

      queue.forEach((tr, idx) => {
        const row = document.createElement('div');
        const isCur = activeId === tr.id;
        row.className = 'tl-amx-row' + (isCur ? ' is-playing' : '');

        const idxEl = document.createElement('span');
        idxEl.className = 'tl-amx-idx mono';
        idxEl.textContent = String(idx + 1);

        const titleCol = document.createElement('div');
        titleCol.className = 'tl-amx-title-col';

        const titleEl = document.createElement('span');
        titleEl.className = 'tl-amx-title';
        titleEl.textContent = tr.title || 'Bài nhạc';
        titleEl.title = tr.file || tr.title || '';
        titleCol.appendChild(titleEl);

        const an = tr.file ? this.audioEngine.getCachedTrackAnalysis(tr.file, projPath) : null;
        if (an) {
          const metaRow = document.createElement('div');
          metaRow.className = 'tl-amx-meta-row mono';
          if (an.bpm > 0) {
            const pBpm = document.createElement('span');
            pBpm.className = 'tl-amx-pill is-bpm';
            pBpm.textContent = `${Math.round(an.bpm)} BPM`;
            metaRow.appendChild(pBpm);
          }
          if (an.camelot) {
            const pKey = document.createElement('span');
            pKey.className = 'tl-amx-pill is-key';
            pKey.textContent = an.camelot;
            pKey.title = `Tông nhạc: ${an.key || an.camelot}`;
            metaRow.appendChild(pKey);
          }
          if (Number.isFinite(an.lufs)) {
            const pLufs = document.createElement('span');
            pLufs.className = 'tl-amx-pill is-lufs';
            pLufs.textContent = `${an.lufs.toFixed(1)} LUFS`;
            pLufs.title = 'Tự động chuẩn hóa về -14 LUFS khi phát Automix';
            metaRow.appendChild(pLufs);
          }
          titleCol.appendChild(metaRow);
        }

        const durEl = document.createElement('span');
        durEl.className = 'tl-amx-dur mono';
        durEl.textContent = tr.duration > 0 ? this.logic.formatTime(tr.duration) : '--:--';

        const acts = document.createElement('div');
        acts.className = 'tl-amx-actions';

        const mkBtn = (txt, title, cls, fn) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn btn-xs' + (cls ? ' ' + cls : '');
          b.textContent = txt;
          b.title = title;
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            fn();
          });
          return b;
        };

        acts.appendChild(mkBtn(isCur && info.playing ? '❚❚' : '▶', 'Phát ngay bài này trong Automix', isCur ? 'btn-cyber' : '', () => {
          if (isCur) {
            const fadeSec = Math.max(0.4, Number(this.getConfig().crossfadeSec) || 1.5);
            this.audioEngine.togglePauseActive(fadeSec);
            this.renderNowPlayingStatic();
            this.renderAutomixQueue();
          } else {
            this.playTrackById(tr.id, 'Automix');
          }
        }));
        acts.appendChild(mkBtn('↑', 'Đẩy lên', '', () => this.moveAutomixTrack(idx, -1)));
        acts.appendChild(mkBtn('↓', 'Đẩy xuống', '', () => this.moveAutomixTrack(idx, 1)));
        acts.appendChild(mkBtn('✕', 'Xóa bài này khỏi Automix', 'btn-danger-ghost tl-amx-del-btn', () => this.removeAutomixTrack(tr.id)));

        row.appendChild(idxEl);
        row.appendChild(titleCol);
        row.appendChild(durEl);
        row.appendChild(acts);
        row.addEventListener('dblclick', () => this.playTrackById(tr.id, 'Automix'));
        listEl.appendChild(row);
      });
    }

    renderDualDecks(liveInfo) {
      const queue = this.getAutomixQueue();
      const info = liveInfo || this.audioEngine.getCurrentTrackInfo();
      const mixInfo = this.audioEngine.getActiveMixInfo();
      const activeTrackId = info && info.origin === 'tracklist' && info.hasActiveDeck ? info.trackId : null;

      // Khi trộn xong, nạp sẵn bài kế tiếp vào deck vừa fade out
      if (this._pendingNextSlotTrack && (!mixInfo || !mixInfo.active)) {
        const pending = this._pendingNextSlotTrack;
        this._pendingNextSlotTrack = null;
        this.deckSlots[pending.slot] = pending.track;
      }

      // Tự nạp sẵn Deck A & B nếu đang trống mà hàng đợi Automix đã có bài
      if (!this.deckSlots.A && queue.length > 0) {
        this.deckSlots.A = queue[0];
      }
      if (!this.deckSlots.B && queue.length > 1) {
        this.deckSlots.B = queue[1];
      }

      this.updateAutomixMixStatusBadge(mixInfo);

      ['A', 'B'].forEach((slot) => {
        const key = slot.toLowerCase();
        const cardEl = this.$(`tl-deck-${key}`);
        const stateEl = this.$(`tl-deck-${key}-state`);
        const metaEl = this.$(`tl-deck-${key}-meta`);
        const timeEl = this.$(`tl-deck-${key}-time`);
        const titleEl = this.$(`tl-deck-${key}-title`);
        const fillEl = this.$(`tl-deck-${key}-fill`);
        if (!cardEl) return;

        const tr = this.deckSlots[slot];
        if (metaEl) {
          const an = tr && tr.file ? this.audioEngine.getCachedTrackAnalysis(tr.file, this.getProjectFilePath()) : null;
          metaEl.textContent = an && an.bpm > 0
            ? `${Math.round(an.bpm)} BPM${an.camelot ? ' · ' + an.camelot : ''}`
            : '';
        }
        const isLive = Boolean(tr && activeTrackId === tr.id && info.playing);
        const isPaused = Boolean(tr && activeTrackId === tr.id && info.paused);
        const isMixingOut = Boolean(mixInfo && mixInfo.active && tr && mixInfo.outTrackId === tr.id);
        const isMixingIn = Boolean(mixInfo && mixInfo.active && tr && mixInfo.inTrackId === tr.id);
        const isFading = isMixingOut || Boolean(this.xfadeAnim.active && slot !== this.activeDeckSlot && tr);

        cardEl.classList.toggle('is-live', isLive);
        cardEl.classList.toggle('is-fading', isFading);

        if (titleEl) titleEl.textContent = tr ? (tr.title || 'Bài nhạc') : 'Chưa nạp bài';
        if (stateEl) {
          stateEl.textContent = isMixingIn
            ? 'MIX IN'
            : (isMixingOut ? 'MIX OUT' : (isLive ? 'LIVE' : (isPaused ? 'TẠM DỪNG' : (isFading ? 'FADE OUT' : (tr ? 'SẴN SÀNG' : 'CHỜ')))));
        }
        if (timeEl) {
          if (isLive || isPaused) {
            const rem = Math.max(0, (info.duration || 0) - (info.currentTime || 0));
            timeEl.textContent = this.logic.formatCountdown(rem);
          } else if (isMixingOut && mixInfo.outDuration > 0) {
            const rem = Math.max(0, mixInfo.outDuration - mixInfo.outCurrentTime);
            timeEl.textContent = this.logic.formatCountdown(rem);
          } else {
            timeEl.textContent = tr && tr.duration > 0 ? this.logic.formatTime(tr.duration) : '--:--';
          }
        }
        if (fillEl) {
          if ((isLive || isPaused) && info.duration > 0) {
            const pct = Math.max(0, Math.min(100, (info.currentTime / info.duration) * 100));
            fillEl.style.width = `${pct.toFixed(1)}%`;
          } else if (isMixingOut && mixInfo.outDuration > 0) {
            const pct = Math.max(0, Math.min(100, (mixInfo.outCurrentTime / mixInfo.outDuration) * 100));
            fillEl.style.width = `${pct.toFixed(1)}%`;
          } else if (!isFading) {
            fillEl.style.width = '0%';
          }
        }
      });
    }

    handleTrackEnded(ev) {
      if (!ev || !ev.trackId) return;
      const found = this.findTrackById(ev.trackId);
      if (!found) return;
      const { playlist, track, index, isAutomix } = found;
      track.status = 'played';
      this.scheduleAutosave();

      if (ev.wasActive) {
        const cfg = this.getConfig();
        // Nếu bật Loop đơn thì luôn lặp lại chính bài này (dù ở Track List hay Automix)
        if (cfg.loopTrack) {
          this.playTrackById(track.id, 'Loop');
          return;
        }
        if (isAutomix && cfg.automix) {
          const nextTrack = this.getNextAutomixTrack(index);
          if (nextTrack) {
            this.playTrackById(nextTrack.id, 'Automix');
            return;
          }
          cfg.automix = false;
          this.renderConfigControls();
        }
        if (!isAutomix && playlist.afterEnd === 'loop') {
          this.playTrackById(track.id, 'Loop');
          return;
        }
        if (!isAutomix && playlist.afterEnd === 'next' && index + 1 < playlist.tracks.length) {
          const nextTrack = playlist.tracks[index + 1];
          this.armedTrackId = nextTrack.id;
          this.playTrackById(nextTrack.id, 'tự động');
          return;
        }
      }

      // Mặc định afterEnd === 'stop': dừng hẳn, không tự nhảy bài!
      this.renderTable();
      this.renderSummary();
      this.renderNowPlayingStatic();
      this.onPlaybackChanged('ended', track);
    }

    handleEngineStateChange(reason, meta) {
      if (reason === 'fadeout' || reason === 'stop-all' || reason === 'error') {
        const lists = this.getPlaylists();
        let changed = false;
        for (const pl of lists) {
          for (const tr of pl.tracks) {
            if (tr.status === 'playing' && (!meta || !meta.trackId || tr.id === meta.trackId || reason === 'stop-all')) {
              tr.status = reason === 'error' ? 'idle' : 'played';
              changed = true;
            }
          }
        }
        if (changed) {
          this.scheduleAutosave();
          this.renderTable();
          this.renderSummary();
        }
      }
      this.renderNowPlayingStatic();
    }

    // =========================================================================
    // ĐỒNG HỒ CHƯƠNG TRÌNH, HẸN GIỜ MC & NHẬT KÝ PHÁT
    // =========================================================================

    toggleShowTimer() {
      const now = performance.now();
      if (this.showTimerRunning) {
        this.showTimerElapsedMs += Math.max(0, now - this.showTimerLastTickMs);
        this.showTimerRunning = false;
      } else {
        this.showTimerRunning = true;
        this.showTimerLastTickMs = now;
      }
      this.renderShowTimerControls();
    }

    resetShowTimer() {
      this.showTimerRunning = false;
      this.showTimerElapsedMs = 0;
      this.showTimerLastTickMs = 0;
      this.renderShowTimerControls();
      const valEl = this.$('tl-show-timer-val');
      if (valEl) valEl.textContent = '00:00:00';
    }

    renderShowTimerControls() {
      const btn = this.$('tl-show-timer-toggle');
      if (!btn) return;
      btn.textContent = this.showTimerRunning ? '⏸ Tạm dừng' : (this.showTimerElapsedMs > 0 ? '▶ Tiếp tục' : '▶ Bắt đầu show');
      btn.classList.toggle('is-running', this.showTimerRunning);
    }

    startMcCountdown(totalSeconds) {
      const sec = Math.max(5, Math.round(Number(totalSeconds) || 60));
      this.mcTimerTotalSec = sec;
      this.mcTimerRemainSec = sec;
      this.mcTimerRunning = true;
      this.mcTimerLastTickMs = performance.now();
      this.setMcExpiredAlert(false);
      this.renderMcTimerUi();
    }

    pauseMcCountdown() {
      this.mcTimerRunning = false;
      this.renderMcTimerUi();
    }

    resumeMcCountdown() {
      this.mcTimerRunning = true;
      this.mcTimerLastTickMs = performance.now();
      this.setMcExpiredAlert(false);
      this.renderMcTimerUi();
    }

    resetMcCountdown() {
      this.mcTimerRunning = false;
      this.mcTimerRemainSec = this.mcTimerTotalSec;
      this.setMcExpiredAlert(false);
      this.renderMcTimerUi();
    }

    setMcExpiredAlert(active) {
      this.mcTimerExpired = Boolean(active);
      // Nháy viền cam/đỏ trên bảng điều khiển (TUYỆT ĐỐI KHÔNG phát tiếng ra loa chính)
      document.body.classList.toggle('is-mc-timer-alert', this.mcTimerExpired);
      const card = this.$('tl-mc-card');
      if (card) card.classList.toggle('is-expired', this.mcTimerExpired);
    }

    renderMcTimerUi() {
      const valEl = this.$('tl-mc-val');
      const btnStart = this.$('tl-mc-start');
      if (valEl) {
        valEl.textContent = this.logic.formatTime(Math.ceil(Math.max(0, this.mcTimerRemainSec)));
        valEl.classList.toggle('is-warn-30', this.mcTimerRemainSec > 0 && this.mcTimerRemainSec <= 30 && this.mcTimerRemainSec > 10);
        valEl.classList.toggle('is-warn-10', this.mcTimerRemainSec > 0 && this.mcTimerRemainSec <= 10);
        valEl.classList.toggle('is-expired', this.mcTimerExpired);
      }
      if (btnStart) {
        btnStart.textContent = this.mcTimerRunning ? '⏸' : '▶';
      }
    }

    appendPlaybackLog(title, sourceLabel, dateObj) {
      const d = dateObj instanceof Date ? dateObj : new Date();
      this.playbackLog.unshift({
        time: formatClockTime(d),
        title: title || 'Bài nhạc',
        source: sourceLabel || 'bấm tay'
      });
      if (this.playbackLog.length > 300) {
        this.playbackLog.length = 300;
      }
      this.renderLog();
    }

    renderLog() {
      const box = this.$('tl-log-list');
      if (!box) return;
      box.innerHTML = '';
      if (this.playbackLog.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'tl-log-empty';
        empty.textContent = 'Chưa có lượt phát nào trong phiên này.';
        box.appendChild(empty);
        return;
      }
      const frag = document.createDocumentFragment();
      for (let i = 0; i < this.playbackLog.length; i++) {
        const entry = this.playbackLog[i];
        const row = document.createElement('div');
        row.className = 'tl-log-item';
        const timeSpan = document.createElement('span');
        timeSpan.className = 'tl-log-time mono';
        timeSpan.textContent = entry.time;
        const titleSpan = document.createElement('span');
        titleSpan.className = 'tl-log-title';
        titleSpan.textContent = entry.title;
        titleSpan.title = entry.title;
        const srcSpan = document.createElement('span');
        srcSpan.className = 'tl-log-src';
        srcSpan.textContent = entry.source;
        row.appendChild(timeSpan);
        row.appendChild(titleSpan);
        row.appendChild(srcSpan);
        frag.appendChild(row);
      }
      box.appendChild(frag);
    }

    async exportPlaybackLog() {
      if (this.playbackLog.length === 0) {
        this.showBanner('Nhật ký phát nhạc đang trống.');
        return;
      }
      const now = new Date();
      const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}`;
      const header = [
        'CSG event-runner — NHẬT KÝ PHÁT NHẠC THỦ CÔNG',
        `Ngày xuất: ${now.toLocaleString('vi-VN')}`,
        '------------------------------------------------------------'
      ];
      // Xuất theo thứ tự thời gian tăng dần
      const lines = this.playbackLog
        .slice()
        .reverse()
        .map((e) => `${e.time} · ${e.title} · ${e.source}`);
      const content = header.concat(lines).join('\r\n') + '\r\n';
      const res = await window.api.exportTextFile({
        defaultName: `nhat-ky-phat-nhac_${stamp}.txt`,
        content
      });
      if (res && !res.canceled) {
        if (res.ok) {
          this.showBanner(`Đã xuất nhật ký phát nhạc: ${res.filePath}`);
        } else if (res.error) {
          this.showBanner(res.error);
        }
      }
    }

    // =========================================================================
    // TICK ĐỒNG BỘ 60FPS / 250MS TỪ ANIMATION LOOP
    // =========================================================================

    tick(nowMs, trackInfo) {
      // 1. Cập nhật đồng hồ thực + Show Timer + Hẹn giờ MC
      if (this.showTimerRunning) {
        const dt = Math.max(0, nowMs - this.showTimerLastTickMs);
        this.showTimerElapsedMs += dt;
        this.showTimerLastTickMs = nowMs;
      }

      if (this.mcTimerRunning) {
        const dtSec = Math.max(0, (nowMs - this.mcTimerLastTickMs) / 1000);
        this.mcTimerLastTickMs = nowMs;
        this.mcTimerRemainSec = Math.max(0, this.mcTimerRemainSec - dtSec);
        if (this.mcTimerRemainSec <= 0) {
          this.mcTimerRunning = false;
          this.setMcExpiredAlert(true);
        }
        this.renderMcTimerUi();
      }

      // 2. Cập nhật Now Playing (đếm ngược -mm:ss, cảnh báo cam/đỏ/nhấp nháy, thanh tiến độ)
      const info = trackInfo || this.audioEngine.getCurrentTrackInfo();
      const cdEl = this.$('tl-now-countdown');
      const fillEl = this.$('tl-now-progress-fill');
      const seekEl = this.$('tl-now-seek');
      const elapsedEl = this.$('tl-now-elapsed');
      const durEl = this.$('tl-now-dur');

      if (info && info.hasActiveDeck && info.duration > 0) {
        const remain = Math.max(0, info.duration - info.currentTime);
        const ratio = this.logic.clamp(info.currentTime / info.duration, 0, 1);
        if (cdEl) {
          cdEl.textContent = this.logic.formatCountdown(remain);
          cdEl.classList.toggle('is-warn-30', remain < 30 && remain >= 10);
          cdEl.classList.toggle('is-warn-10', remain < 10 && remain >= 5);
          cdEl.classList.toggle('is-blink-5', remain < 5 && info.playing);
        }
        if (fillEl) fillEl.style.width = `${(ratio * 100).toFixed(2)}%`;
        if (seekEl && !this.isSeekingBar) {
          seekEl.value = String(Math.round(ratio * 1000));
        }
        if (elapsedEl) elapsedEl.textContent = this.logic.formatTime(info.currentTime);
        if (durEl) durEl.textContent = this.logic.formatTime(info.duration);

        // 2b. Spotify-style Automix: tự động trộn sớm đúng đoạn nhạc thật (bỏ khoảng lặng cuối)
        // Khi bật Loop đơn (cfg.loopTrack) thì giữ nguyên lặp lại bài hiện tại, KHÔNG nhảy sang bài khác.
        if (
          info.playing &&
          info.origin === 'tracklist' &&
          info.trackId &&
          info.duration > 3 &&
          nowMs >= (this._automixCooldownUntilMs || 0) &&
          this._automixFiredTrackId !== info.trackId
        ) {
          const cfg = this.getConfig();
          const found = this.findTrackById(info.trackId);
          if (found && !cfg.loopTrack) {
            const { playlist, track, index, isAutomix } = found;
            if (isAutomix && cfg.automix) {
              const nextTrack = this.getNextAutomixTrack(index);
              if (nextTrack) {
                const projPath = this.getProjectFilePath();
                const anA = this.audioEngine.getCachedTrackAnalysis(track.file, projPath);
                const anB = this.audioEngine.getCachedTrackAnalysis(nextTrack.file, projPath);
                const desiredMix = this.logic.clamp(cfg.automixCrossfadeSec ?? 6.0, 1.5, 12);

                let triggerAtSec = null;
                if (anA && anB && typeof this.logic.planAutomixTransition === 'function') {
                  if (
                    !this._currentAutomixPlan ||
                    this._currentAutomixPlan._pairKey !== `${track.id}|${nextTrack.id}`
                  ) {
                    const curRate = (this.audioEngine.activeDeck && this.audioEngine.activeDeck.beatmatchRate) || 1.0;
                    const plan = this.logic.planAutomixTransition(
                      anA,
                      anB,
                      { currentPosSec: info.currentTime, rate: curRate, duration: info.duration },
                      { immediate: false, fallbackDurSec: desiredMix, keyLock: true }
                    );
                    plan._pairKey = `${track.id}|${nextTrack.id}`;
                    this._currentAutomixPlan = plan;
                  }
                  if (this._currentAutomixPlan && this._currentAutomixPlan.outTimeSec > 0) {
                    triggerAtSec = this._currentAutomixPlan.outTimeSec;
                  }
                }

                if (triggerAtSec !== null) {
                  // Chuyển đúng đầu câu nhạc (phrase) theo automix-guide.md!
                  if (info.currentTime >= triggerAtSec && remain > 0.12) {
                    this._automixFiredTrackId = info.trackId;
                    track.status = 'played';
                    this.playTrackById(nextTrack.id, 'Automix');
                  }
                } else {
                  const pts = this.audioEngine.getCachedMixPoints(track.file, projPath);
                  const smartEnd = (pts && pts.outroSec > 5 && pts.outroSec <= info.duration) ? pts.outroSec : info.duration;
                  const remainToMix = Math.max(0, smartEnd - info.currentTime);
                  const mixLead = Math.min(desiredMix, Math.max(1.5, smartEnd * 0.42));
                  if (remainToMix <= mixLead && remainToMix > 0.12) {
                    this._automixFiredTrackId = info.trackId;
                    track.status = 'played';
                    this.playTrackById(nextTrack.id, 'Automix');
                  }
                }
              }
            } else if (!isAutomix && playlist.afterEnd === 'loop') {
              const loopLead = Math.min(Math.max(0.5, Math.min(Number(cfg.crossfadeSec) || 1.2, 2.0)), info.duration * 0.35);
              if (remain <= loopLead && remain > 0.1) {
                this._automixFiredTrackId = info.trackId;
                this.playTrackById(track.id, 'Loop');
              }
            }
          }
        }
      } else {
        if (cdEl) {
          cdEl.textContent = '-00:00';
          cdEl.classList.remove('is-warn-30', 'is-warn-10', 'is-blink-5');
        }
        if (fillEl) fillEl.style.width = '0%';
        if (seekEl && !this.isSeekingBar) seekEl.value = '0';
        if (elapsedEl) elapsedEl.textContent = '00:00';
        if (durEl) durEl.textContent = '00:00';
      }

      // 2c. Cập nhật 2 Deck A/B + trượt Crossfader mượt đồng bộ với tiến độ mix thực tế
      const liveMix = this.audioEngine.getActiveMixInfo();
      if (this.xfadeAnim.active) {
        const xfEl = this.$('tl-amx-xfader');
        const t = (liveMix && liveMix.active)
          ? liveMix.progress
          : Math.min(1, (nowMs - this.xfadeAnim.startMs) / Math.max(100, this.xfadeAnim.durMs));
        const val = this.xfadeAnim.from + (this.xfadeAnim.to - this.xfadeAnim.from) * t;
        if (xfEl) xfEl.value = String(Math.round(val));
        if (t >= 1) this.xfadeAnim.active = false;
      }
      if (this.viewTab === 'automix') {
        this.renderDualDecks(info);
      }

      // 3. Cập nhật đồng hồ thời gian thực mỗi 250ms
      if (nowMs - this.lastClockRenderMs >= 250) {
        this.lastClockRenderMs = nowMs;
        const clkEl = this.$('tl-realtime-clock');
        if (clkEl) clkEl.textContent = formatClockTime(new Date());
        const showEl = this.$('tl-show-timer-val');
        if (showEl) showEl.textContent = this.logic.formatDurationHms(this.showTimerElapsedMs / 1000);
      }

      // 4. Cập nhật giờ kết thúc dự kiến mỗi 5 giây
      if (nowMs - this.lastSummaryRenderMs >= 5000) {
        this.lastSummaryRenderMs = nowMs;
        this.renderSummary();
      }
    }

    // =========================================================================
    // RENDER TOÀN BỘ WORKSPACE
    // =========================================================================

    getVisibleTracks() {
      const pl = this.getActivePlaylist();
      if (!pl) return [];
      let list = pl.tracks.slice();
      if (this.searchQuery) {
        list = list.filter((t) => {
          const hay = `${t.title || ''} ${t.note || ''}`.toLowerCase();
          return hay.includes(this.searchQuery);
        });
      }
      if (this.sortMode === 'title-asc') {
        list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'vi'));
      } else if (this.sortMode === 'dur-asc') {
        list.sort((a, b) => (a.duration || 0) - (b.duration || 0));
      } else if (this.sortMode === 'dur-desc') {
        list.sort((a, b) => (b.duration || 0) - (a.duration || 0));
      }
      return list;
    }

    render() {
      this.ensureDataShape();
      this.resetStalePlayingStatuses();
      this.renderPlaylistBar();
      this.renderConfigControls();
      this.renderTable();
      this.renderNowPlayingStatic();
      this.renderSummary();
      this.renderShowTimerControls();
      this.renderMcTimerUi();
      this.renderLog();
      this.syncShowModeLocks();

      const pl = this.getActivePlaylist();
      if (pl) {
        this.enqueueDurationProbe(pl.tracks);
      }
      this.preloadArmedTrack();
    }

    syncShowModeLocks() {
      const locked = this.isShowMode();
      const ids = [
        'tl-btn-add-playlist',
        'tl-btn-rename-playlist',
        'tl-btn-del-playlist',
        'tl-btn-add-tracks',
        'tl-btn-move-up',
        'tl-btn-move-down',
        'tl-btn-dup-track',
        'tl-btn-del-track'
      ];
      ids.forEach((id) => {
        const el = this.$(id);
        if (el) el.disabled = locked;
      });
      const ws = this.$('tracklist-workspace');
      if (ws) ws.classList.toggle('is-show-locked', locked);
    }

    renderPlaylistBar() {
      const chipsWrap = this.$('tl-playlist-chips');
      const lists = this.getPlaylists();
      const activePl = this.getActivePlaylist();
      if (chipsWrap) {
        chipsWrap.innerHTML = '';
        lists.forEach((pl) => {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'tl-pl-chip' + (activePl && pl.id === activePl.id ? ' is-active' : '');
          chip.textContent = `${pl.name} (${pl.tracks.length})`;
          chip.title = `Playlist: ${pl.name} — ${pl.tracks.length} bài`;
          chip.addEventListener('click', () => {
            this.activePlaylistId = pl.id;
            this.armedTrackId = pl.tracks.length > 0 ? pl.tracks[0].id : null;
            this.render();
          });
          chip.addEventListener('dblclick', () => {
            if (!this.isShowMode()) this.renameActivePlaylist();
          });
          chipsWrap.appendChild(chip);
        });
      }

      const afterEndSel = this.$('tl-after-end');
      if (afterEndSel && activePl) {
        afterEndSel.value = activePl.afterEnd || 'stop';
      }
    }

    renderConfigControls() {
      const cfg = this.getConfig();
      const cfSlider = this.$('tl-crossfade');
      const cfVal = this.$('tl-crossfade-v');
      if (cfSlider) cfSlider.value = String(cfg.crossfadeSec);
      if (cfVal) cfVal.textContent = `${Number(cfg.crossfadeSec).toFixed(1)}s`;
      const chkCur = this.$('tl-opt-fade-current');
      if (chkCur) chkCur.checked = Boolean(cfg.fadeCurrentOnPlay);
      const chkCue = this.$('tl-opt-fade-on-cue');
      if (chkCue) chkCue.checked = Boolean(cfg.fadeTrackOnCueAudio);
      const chkSeek = this.$('tl-opt-allow-seek');
      if (chkSeek) chkSeek.checked = Boolean(cfg.allowSeek);
      const btnLoop = this.$('tl-ctrl-loop');
      if (btnLoop) {
        btnLoop.classList.toggle('is-active', Boolean(cfg.loopTrack));
        btnLoop.setAttribute('aria-pressed', cfg.loopTrack ? 'true' : 'false');
      }
      const selAmxStyle = this.$('tl-amx-style');
      if (selAmxStyle) selAmxStyle.value = cfg.automixStyle || 'auto';
      const inpAmxDur = this.$('tl-amx-dur');
      const valAmxDur = this.$('tl-amx-dur-v');
      const amxSec = this.logic.clamp(cfg.automixCrossfadeSec ?? 6.0, 1.5, 12);
      if (inpAmxDur) inpAmxDur.value = String(amxSec);
      if (valAmxDur) valAmxDur.textContent = `${amxSec.toFixed(1)}s`;
      this.renderAutomixQueue();
      this.syncSeekLockVisuals();
    }

    syncSeekLockVisuals() {
      const allow = Boolean(this.getConfig().allowSeek);
      const hint = this.$('tl-seek-hint');
      if (hint) {
        hint.textContent = allow
          ? 'Đang bật chế độ cho phép tua trực tiếp'
          : 'Khóa tua an toàn (giữ Alt để tua)';
      }
      const wrap = this.$('tl-now-progress-wrap');
      if (wrap) wrap.classList.toggle('is-seek-unlocked', allow);
    }

    renderNowPlayingStatic() {
      const info = this.audioEngine.getCurrentTrackInfo();
      const titleEl = this.$('tl-now-title');
      const originBadge = this.$('tl-now-origin');
      const btnPlayPause = this.$('tl-ctrl-playpause');
      const nextEl = this.$('tl-next-armed');

      const playSvg = '<svg class="tl-pp-svg" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.2 2.6L13.2 8L4.2 13.4V2.6Z"/></svg>';
      const pauseSvg = '<svg class="tl-pp-svg" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.8" width="3.3" height="10.4" rx="1"/><rect x="9.2" y="2.8" width="3.3" height="10.4" rx="1"/></svg>';

      if (info && info.hasActiveDeck) {
        const activeFound = info.origin === 'tracklist' && info.trackId ? this.findTrackById(info.trackId) : null;
        if (titleEl) {
          titleEl.textContent = info.title || info.fileName || 'Đang phát nhạc';
          titleEl.title = titleEl.textContent;
        }
        if (originBadge) {
          const isAmxPlaying = Boolean(activeFound && activeFound.isAutomix);
          originBadge.textContent = info.origin === 'tracklist'
            ? (info.paused ? 'TẠM DỪNG' : (isAmxPlaying ? 'AUTOMIX' : 'TRACK LIST'))
            : (info.paused ? 'CUE · DỪNG' : 'NHẠC CUE');
          originBadge.className = 'tl-origin-badge ' + (info.paused ? 'is-paused' : (info.origin === 'tracklist' ? 'is-tracklist' : 'is-cue'));
        }
        if (btnPlayPause) {
          btnPlayPause.innerHTML = info.paused ? playSvg : pauseSvg;
          btnPlayPause.title = info.paused ? 'Phát tiếp (Shift+P / K)' : 'Tạm dừng (Shift+P / K)';
        }
      } else {
        if (titleEl) {
          titleEl.textContent = 'Chưa phát bài nào';
          titleEl.title = '';
        }
        if (originBadge) {
          originBadge.textContent = 'SẴN SÀNG';
          originBadge.className = 'tl-origin-badge is-idle';
        }
        if (btnPlayPause) {
          btnPlayPause.innerHTML = playSvg;
          btnPlayPause.title = 'Phát bài đang chọn (Enter)';
        }
      }

      const up = this.getUpcomingTrackInfo();
      if (nextEl) {
        nextEl.textContent = up.text;
        nextEl.title = up.track
          ? (up.isLooping ? `Đang bật Loop cho bài: ${up.track.title}` : `Bấm để chuyển ngay sang: ${up.track.title}`)
          : '';
        nextEl.classList.toggle('is-clickable', Boolean(up.track && !up.isLooping));
        nextEl.classList.toggle('is-looping', Boolean(up.isLooping));
      }
    }

    renderSummary() {
      const pl = this.getActivePlaylist();
      const stats = this.logic.computeRemaining(pl);
      const totalEl = this.$('tl-sum-total');
      const remEl = this.$('tl-sum-remaining');
      const etaEl = this.$('tl-sum-eta');
      if (totalEl) {
        totalEl.textContent = stats.totalSec >= 3600
          ? this.logic.formatDurationHms(stats.totalSec)
          : this.logic.formatTime(stats.totalSec);
      }
      if (remEl) {
        const remTxt = stats.remainingSec >= 3600
          ? this.logic.formatDurationHms(stats.remainingSec)
          : this.logic.formatTime(stats.remainingSec);
        remEl.textContent = `${remTxt} (${stats.remainingCount}/${stats.totalCount})`;
      }
      if (etaEl) {
        if (stats.remainingSec > 0) {
          const etaDate = new Date(Date.now() + stats.remainingSec * 1000);
          etaEl.textContent = `~${formatClockHm(etaDate)}`;
        } else {
          etaEl.textContent = '--:--';
        }
      }
    }

    updateArmedVisuals() {
      document.querySelectorAll('#tl-table-body tr.tl-row').forEach((row) => {
        row.classList.toggle('is-armed', row.dataset.trackId === this.armedTrackId);
      });
    }

    scrollArmedIntoView() {
      const row = document.querySelector(`#tl-table-body tr.tl-row[data-track-id="${this.armedTrackId}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
    }

    renderTable() {
      const tbody = this.$('tl-table-body');
      const emptyBox = this.$('tl-empty-state');
      if (!tbody) return;
      tbody.innerHTML = '';

      const pl = this.getActivePlaylist();
      const visible = this.getVisibleTracks();
      const locked = this.isShowMode();
      const fileMap = this.getFileExistsMap();
      const codecMap = this.getCodecErrorMap();
      const activeInfo = this.audioEngine.getCurrentTrackInfo();
      const activeTrackId = activeInfo.origin === 'tracklist' && activeInfo.hasActiveDeck ? activeInfo.trackId : null;

      if (emptyBox) {
        emptyBox.classList.toggle('hidden', visible.length > 0);
        if (visible.length === 0) {
          emptyBox.textContent = (pl && pl.tracks.length > 0 && this.searchQuery)
            ? `Không tìm thấy bài nào khớp "${this.searchQuery}".`
            : 'Kéo thả file nhạc vào đây hoặc bấm "＋ Thêm nhạc" để tạo danh sách phát thủ công.';
        }
      }

      if (visible.length === 0) return;

      const frag = document.createDocumentFragment();
      visible.forEach((track, visIdx) => {
        const realIdx = pl ? pl.tracks.findIndex((t) => t.id === track.id) : visIdx;
        const isCurrentTrack = activeTrackId === track.id;
        const isPaused = isCurrentTrack && Boolean(activeInfo.paused);
        const isPlaying = (isCurrentTrack && !isPaused) || (!isCurrentTrack && track.status === 'playing');
        const isRowActive = isPlaying || isPaused;
        const isArmed = track.id === this.armedTrackId;
        const isMissing = !track.file || fileMap[track.file] === false;
        const hasCodecErr = Boolean(track.file && codecMap[track.file]);

        const tr = document.createElement('tr');
        tr.className = 'tl-row'
          + (isArmed ? ' is-armed' : '')
          + (isRowActive ? ' is-playing' : '')
          + (isPaused ? ' is-paused' : '')
          + (track.status === 'played' && !isRowActive ? ' is-played' : '')
          + ((isMissing || hasCodecErr) ? ' is-error' : '');
        tr.dataset.trackId = track.id;
        tr.draggable = !locked && this.sortMode === 'manual' && !this.searchQuery;

        tr.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          this.selectTrack(track.id);
        });
        tr.addEventListener('dblclick', (e) => {
          if (e.target.closest('input, button')) return;
          this.playTrackById(track.id, 'bấm tay');
        });

        // Kéo thả đổi thứ tự hàng trong bảng (khóa ở SHOW mode)
        tr.addEventListener('dragstart', (e) => {
          if (locked || this.sortMode !== 'manual' || this.searchQuery) {
            e.preventDefault();
            return;
          }
          this.draggedTrackId = track.id;
          tr.classList.add('is-dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', track.id);
        });
        tr.addEventListener('dragend', () => {
          this.draggedTrackId = null;
          tr.classList.remove('is-dragging');
          tbody.querySelectorAll('.is-drop-above, .is-drop-below').forEach((r) => {
            r.classList.remove('is-drop-above', 'is-drop-below');
          });
        });
        tr.addEventListener('dragover', (e) => {
          if (this.isExternalFileDrag(e)) return;
          if (!this.draggedTrackId || this.draggedTrackId === track.id || locked) return;
          e.preventDefault();
          const rect = tr.getBoundingClientRect();
          const above = (e.clientY - rect.top) < rect.height / 2;
          tr.classList.toggle('is-drop-above', above);
          tr.classList.toggle('is-drop-below', !above);
        });
        tr.addEventListener('dragleave', () => {
          tr.classList.remove('is-drop-above', 'is-drop-below');
        });
        tr.addEventListener('drop', (e) => {
          if (this.isExternalFileDrag(e)) return;
          if (!this.draggedTrackId || this.draggedTrackId === track.id || locked || !pl) return;
          e.preventDefault();
          e.stopPropagation();
          const fromIdx = pl.tracks.findIndex((t) => t.id === this.draggedTrackId);
          let toIdx = pl.tracks.findIndex((t) => t.id === track.id);
          const rect = tr.getBoundingClientRect();
          const below = (e.clientY - rect.top) >= rect.height / 2;
          if (fromIdx < 0 || toIdx < 0) return;
          if (below && fromIdx > toIdx) toIdx += 1;
          if (!below && fromIdx < toIdx) toIdx -= 1;
          this.pushUndo();
          pl.tracks = this.logic.moveItem(pl.tracks, fromIdx, toIdx);
          this.scheduleAutosave();
          this.renderTable();
        });

        // Cột 1: STT + chấm màu
        const tdNum = document.createElement('td');
        tdNum.className = 'tl-col-num mono';
        const colorBtn = document.createElement('button');
        colorBtn.type = 'button';
        colorBtn.className = `tl-color-dot color-${track.color || 'none'}`;
        colorBtn.title = locked ? 'Khóa đổi màu ở chế độ SHOW' : `Nhãn màu: ${(TRACK_COLOR_META[track.color] || TRACK_COLOR_META.none).label} (bấm để đổi)`;
        colorBtn.disabled = locked;
        colorBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.isShowMode()) return;
          const colors = this.logic.TRACK_COLORS;
          const nextIdx = (colors.indexOf(track.color || 'none') + 1) % colors.length;
          track.color = colors[nextIdx];
          this.scheduleAutosave();
          this.renderTable();
        });
        const numSpan = document.createElement('span');
        numSpan.textContent = String(realIdx + 1);
        tdNum.appendChild(colorBtn);
        tdNum.appendChild(numSpan);

        // Cột 2: Tên bài (sửa trực tiếp trên bảng khi ở chế độ Biên tập) + cảnh báo thiếu/lỗi file
        const tdTitle = document.createElement('td');
        tdTitle.className = 'tl-col-title';
        const titleWrap = document.createElement('div');
        titleWrap.className = 'tl-title-cell';
        if (locked) {
          const span = document.createElement('span');
          span.className = 'tl-title-text';
          span.textContent = track.title;
          span.title = track.file || track.title;
          titleWrap.appendChild(span);
        } else {
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'tl-inline-input tl-title-input';
          inp.value = track.title;
          inp.title = track.file || track.title;
          inp.addEventListener('change', () => {
            const val = inp.value.trim();
            track.title = val || window.api.fileStem(track.file) || 'Bài nhạc';
            inp.value = track.title;
            this.scheduleAutosave();
            this.renderNowPlayingStatic();
          });
          titleWrap.appendChild(inp);
        }
        if (isMissing || hasCodecErr) {
          const warn = document.createElement('span');
          warn.className = 'tl-warn-badge';
          warn.textContent = isMissing ? '⚠ Thiếu file' : '⚠ Lỗi định dạng';
          warn.title = isMissing
            ? `Không tìm thấy file: ${track.file}`
            : `File không đọc/phát được: ${track.file}`;
          titleWrap.appendChild(warn);
        }
        tdTitle.appendChild(titleWrap);

        // Cột 3: Thời lượng
        const tdDur = document.createElement('td');
        tdDur.className = 'tl-col-dur mono';
        tdDur.textContent = track.duration > 0 ? this.logic.formatTime(track.duration) : '--:--';

        // Cột 4: Ghi chú (ví dụ: Ca sĩ A — karaoke)
        const tdNote = document.createElement('td');
        tdNote.className = 'tl-col-note';
        if (locked) {
          const span = document.createElement('span');
          span.className = 'tl-note-text';
          span.textContent = track.note || '—';
          span.title = track.note || '';
          tdNote.appendChild(span);
        } else {
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'tl-inline-input tl-note-input';
          inp.value = track.note || '';
          inp.placeholder = 'Ghi chú...';
          inp.addEventListener('change', () => {
            track.note = inp.value.trim();
            this.scheduleAutosave();
          });
          tdNote.appendChild(inp);
        }

        // Cột 5: Giờ kế hoạch (HH:mm)
        const tdPlan = document.createElement('td');
        tdPlan.className = 'tl-col-plan mono';
        if (locked) {
          tdPlan.textContent = track.plannedTime || '—';
        } else {
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'tl-inline-input tl-plan-input mono';
          inp.value = track.plannedTime || '';
          inp.placeholder = 'HH:mm';
          inp.maxLength = 5;
          inp.addEventListener('change', () => {
            const norm = this.logic.normalizePlannedTime(inp.value);
            track.plannedTime = norm;
            inp.value = norm || '';
            this.scheduleAutosave();
            this.renderTable();
          });
          tdPlan.appendChild(inp);
        }

        // Cột 6: Giờ đã phát & độ lệch lịch (+02:10 đỏ = trễ, −00:30 xanh = sớm)
        const tdActual = document.createElement('td');
        tdActual.className = 'tl-col-actual mono';
        if (track.playedAt) {
          const actSpan = document.createElement('span');
          actSpan.textContent = track.playedAt.slice(0, 5);
          actSpan.title = `Đã phát lúc ${track.playedAt}`;
          tdActual.appendChild(actSpan);
          if (track.plannedTime) {
            const delta = this.logic.scheduleDelta(track.plannedTime, track.playedAt);
            if (delta !== null) {
              const badge = document.createElement('span');
              badge.className = 'tl-delta-badge ' + (delta > 0 ? 'is-late' : (delta < 0 ? 'is-early' : 'is-ontime'));
              badge.textContent = this.logic.formatDeltaSeconds(delta);
              badge.title = delta > 0 ? 'Trễ hơn giờ dự kiến' : (delta < 0 ? 'Sớm hơn giờ dự kiến' : 'Đúng giờ dự kiến');
              tdActual.appendChild(badge);
            }
          }
        } else {
          tdActual.textContent = '—';
        }

        // Cột 7: Trạng thái (⚪ chưa phát / 🔴 đang phát / ✔ đã phát)
        const tdStatus = document.createElement('td');
        tdStatus.className = 'tl-col-status';
        const stSpan = document.createElement('span');
        stSpan.className = 'tl-status-pill ' + (isPlaying ? 'is-playing' : (track.status === 'played' ? 'is-played' : 'is-idle'));
        stSpan.textContent = isPlaying ? '🔴' : (track.status === 'played' ? '✔' : '⚪');
        stSpan.title = isPlaying ? 'Đang phát' : (track.status === 'played' ? 'Đã phát' : 'Chưa phát');
        tdStatus.appendChild(stSpan);

        // Cột 8: Nút ▶ / ❚❚ phát & tạm dừng ngay
        const tdPlay = document.createElement('td');
        tdPlay.className = 'tl-col-play';
        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'tl-row-play-btn'
          + (isPlaying ? ' is-playing' : '')
          + (isPaused ? ' is-paused' : '');
        playBtn.textContent = isPlaying ? '❚❚' : '▶';
        playBtn.title = isPlaying
          ? 'Tạm dừng bài này'
          : (isPaused ? 'Phát tiếp bài đang tạm dừng' : 'Phát ngay bài này (hoặc nháy đúp hàng)');
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (isCurrentTrack) {
            const fadeSec = Math.max(0.4, Number(this.getConfig().crossfadeSec) || 1.5);
            this.audioEngine.togglePauseActive(fadeSec);
            this.renderNowPlayingStatic();
            this.renderTable();
          } else {
            this.playTrackById(track.id, 'bấm tay');
          }
        });
        tdPlay.appendChild(playBtn);

        tr.appendChild(tdNum);
        tr.appendChild(tdTitle);
        tr.appendChild(tdDur);
        tr.appendChild(tdNote);
        tr.appendChild(tdPlan);
        tr.appendChild(tdActual);
        tr.appendChild(tdStatus);
        tr.appendChild(tdPlay);
        frag.appendChild(tr);
      });

      tbody.appendChild(frag);
    }
  }

  root.EventRunnerTrackListUi = TrackListUiController;
})(typeof window !== 'undefined' ? window : globalThis);
