# CSG event-runner — Hệ thống Điều khiển Show Sự kiện (Nhạc + LED + VJ + Overlays + Stage + DMX/OSC)

**CSG event-runner** là phần mềm desktop chạy trên Windows (Electron 33), giúp **1 kỹ thuật viên duy nhất** điều hành trọn vẹn **âm thanh, màn hình LED, đồ họa VJ 3 tầng, Overlays truyền hình, Stage Display cho MC và đèn sân khấu DMX Art-Net / sACN** hoàn toàn **offline**.

---

## 1. Tính năng nổi bật trên v3.0 PRO

- **Kịch bản Cue đồng bộ (Show Control v2.4+):**
  - 3 chế độ vận hành: **BIÊN TẬP**, **TẬP DƯỢT** (giảm âm 35%, không xuất LED), và **CHẾ ĐỘ SHOW** (khóa sửa/xóa cấu trúc kịch bản nhưng vẫn mở toàn bộ công cụ biểu diễn live).
  - Hỗ trợ nguồn hình cho từng Cue: **File Media (Ảnh/Video)**, **Camera trực tiếp / HDMI Capture**, hoặc **VJ Generator** (6 hiệu ứng 60 FPS).
  - **12 kiểu chuyển cảnh mượt:** `Cut`, `Fade`, `Black`, `Slide Left/Right`, `Zoom`, `Wipe Left/Right/Up`, `Circle Iris`, `Blur Dissolve`, `Flash Cut`.
  - Bảng **6 nút SFX Pad (F1–F6)**, cắt đoạn sóng âm, phân tích bass **AudioWorklet DSP** + nhận **Line-In Mixer / DJ**, rung nền Cinema Float, và kiểm tra **Pre-flight** trước giờ G.
- **vMix Switcher Strip & 4 Lớp Overlay:**
  - **Thanh gạt T-Bar thủ công (0–100%)** xem trước và chuyển cảnh trực tiếp lên LED, kèm nút `CUT`, `FADE`, `WIPE`, `FTB`.
  - **4 lớp Overlay độc lập:** `OV1` Lower Third (4 giao diện *Modern, Neon, Corporate, Breaking* + tự ẩn), `OV2` Logo góc màn hình, `OV3` Đồng hồ / Đếm ngược (cảnh báo đỏ), `OV4` Chữ chạy Marquee Ticker mượt 60 FPS.
- **Resolume 3-Layer VJ Deck, Live FX Rack & Output Mapping:**
  - **3 Deck (A/B/C) × 3 Layer × 4 Clip Slots**, bắn từng ô hoặc bắn nguyên cột (`Cột 1..4`), chỉnh Opacity, 9 Blend Modes, Speed, Audio-React, Bypass (`B`), Solo (`S`), Eject (`⏏`). Hỗ trợ kéo thả file hoặc cấu hình Generator / Camera.
  - **Live FX Rack:** Dimmer tổng, Contrast, Saturate, Hue, RGB Split (+Beat Link), Glitch (+Beat Link), Mirror/Kaleidoscope, Vignette, Invert, Pixelate.
  - **Output Mapping:** Cắt mép (Crop Top/Bottom/Left/Right), Offset X/Y, Scale X/Y, Flip H/V, Keystone 3D Rotate X/Y & Perspective.
- **Stage Display kiểu FreeShow & Web Stage LAN:**
  - Cửa sổ riêng (`stage.html`) hiển thị đồng hồ lớn, Timer đếm ngược, Cue LIVE / NEXT, ghi chú MC, nhịp Beat/BPM và tin nhắn khẩn từ kỹ thuật viên.
  - Máy chủ LAN (PIN 4 số) phục vụ giao diện điều khiển mobile 4 tab (`Show | Overlays | LED Beat | SFX`) và trang `/stage` cho tablet trên sân khấu.
- **Chớp LED theo Beat & Mạng DMX Art-Net / sACN + OSC + MIDI Clock:**
  - **8 chế độ chớp LED đồng bộ nhạc** (`Flash`, `Wash`, `Edge Chase`, `Quadrant`, `Matrix Bars`, `Invert Hit`, `Blinder`, `Off`), **7 Preset 1 chạm** (*Club Drop, EDM Strobe, Viền Sân Khấu...*), bộ chia nhịp `¼x..4x`, nút giữ biểu diễn tức thời (`⚡ FLASH [G]`, `💥 STROBE HOLD [S]`, `🔄 INVERT`, `🔥 DROP BURST`), **Auto-BPM** & mô phỏng **8 đèn Par LED DMX** theo thời gian thực.
  - Xuất **DMX512 qua UDP Art-Net (6454) & sACN E1.31 (5568)** với bảng Patch đèn 2–6 kênh.
  - Lắng nghe **OSC UDP** (`/er/go`, `/er/back`, `/er/blackout`, `/er/stop`, `/er/tbar`, `/er/ov1..4`, `/er/flash`, `/er/strobe`, `/er/bpm`, `/er/vj/col`, `/er/cue`) và đồng bộ nhịp **MIDI Clock (0xF8)** + học Fader CC liên tục (`T-Bar`, `Dimmer`, `Strobe`).

---

## 2. Tải & Cài đặt (Bản Setup vs Bản Portable)

Bạn có thể tải sẵn 2 phiên bản đóng gói `.exe` cho Windows (64-bit) tại mục **[GitHub Releases](https://github.com/trongdeeptryy/event-runner/releases)**:

| Phiên bản | Tên file | Đặc điểm & Khi nào nên dùng |
|---|---|---|
| **Bản Setup (Khuyên dùng)** | `CSG-EventRunner-Setup-3.0.0.exe` | Cài đặt 1 lần vào máy (có shortcut Desktop & Start Menu). **Mở app tức thì (< 1 giây)** vì không phải giải nén lại mỗi lần chạy. |
| **Bản Portable** | `CSG-EventRunner-Portable-3.0.0.exe` | 1 file `.exe` duy nhất chạy trực tiếp không cần cài đặt — tiện chép vào **USB** mang đi chạy show trên máy lạ. *(Lưu ý: mỗi lần mở sẽ mất thêm vài giây tự giải nén vào thư mục tạm `%TEMP%`.)* |

---

## 3. Yêu cầu hệ thống & Chạy từ mã nguồn

- **Hệ điều hành:** Windows 10 / Windows 11 (64-bit).
- **Node.js:** >= 20 LTS (không dùng thêm dependency ngoài cho v3.0 Pro).

```powershell
cd event-runner
npm install
npm start
```
> **Lưu ý:** Nếu chạy từ terminal tích hợp của VS Code / IDE Electron, hãy xóa biến môi trường `ELECTRON_RUN_AS_NODE` trước khi chạy:
> `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`

### Đóng gói thành file `.exe` (Setup & Portable)
```powershell
npm run build           # Đóng gói cả 2 bản: Setup + Portable
npm run build:setup     # Chỉ đóng gói bản cài đặt nhanh (NSIS Setup)
npm run build:portable  # Chỉ đóng gói bản Portable
```
Các file đầu ra sẽ được tạo trong thư mục `dist/`:
- `dist/CSG-EventRunner-Setup-3.0.0.exe` (Bản cài đặt mở nhanh)
- `dist/CSG-EventRunner-Portable-3.0.0.exe` (Bản chạy ngay không cần cài)
- `dist/win-unpacked/CSG event-runner.exe` (Thư mục giải nén sẵn)

> **Phát hành tự động qua GitHub Actions:** Mỗi khi đẩy tag mới dạng `v*` (ví dụ `git tag v3.0.1 && git push origin v3.0.1`), workflow `.github/workflows/release.yml` sẽ tự kiểm thử, build cả 2 bản `.exe` và đăng lên **GitHub Releases**.

### Kiểm tra cú pháp, Unit Test & Smoke Test
```powershell
npm run check   # Kiểm tra cú pháp tất cả file JS (main, preload, src/**, tests/**)
npm test        # Chạy unit tests logic & Art-Net/sACN/OSC protocol
```

---

## 4. Bảng phím tắt v3.0 PRO

| Phím | Chức năng |
|---|---|
| `Space` / `Numpad Enter` | **GO** — Chạy Cue kế tiếp |
| `↑` / `↓` | Di chuyển chọn Cue trước / sau |
| `C` | **CUT** — Chuyển thẳng tức thì sang Cue kế tiếp |
| `G` hoặc `Shift + Space` | **FLASH** — Đánh chớp sáng LED tức thì |
| Giữ `S` | **STROBE HOLD** — Giữ chớp Strobe 16Hz khi giữ phím |
| `P` | **TAP BPM** — Gõ nhịp Master Clock BPM |
| `Alt + 1..4` | Bật/tắt nhanh các lớp Overlay `OV1`..`OV4` |
| `B` / `Numpad 0` | **ĐEN MÀN (FTB / Blackout)** |
| `F` | **TẮT NHẠC** dần trong 2 giây |
| `T` | Bật/tắt **Màn thử LED (SMPTE)** |
| `Esc` / `Numpad .` | **DỪNG TẤT CẢ** |
| `F1` – `F6` | Phát nhanh 6 nút hiệu ứng **SFX Pad** |
| `Ctrl + S` / `Ctrl + Shift + S` | Lưu dự án / Lưu thành tệp mới |
| `Ctrl + O` | Mở tệp dự án `.json` |
| `Ctrl + Z` / `Ctrl + Y` | Hoàn tác / Làm lại |
