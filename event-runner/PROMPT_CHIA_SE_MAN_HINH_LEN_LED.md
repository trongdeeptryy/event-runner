# PROMPT CHO GEMINI — Cue "Chia sẻ màn hình / cửa sổ" live lên LED (như share màn hình Meet)

> **Cách dùng:** copy TOÀN BỘ file này dán vào Gemini, rồi dán **toàn bộ mã nguồn hiện tại** của phần mềm xuống dưới dòng `=== MÃ NGUỒN HIỆN TẠI ===` ở cuối. Gemini tự làm hết, không hỏi lại.

---

## VAI TRÒ

Bạn là kỹ sư Electron chuyên về **capture màn hình / MediaStream / WebRTC cục bộ** và phần mềm show control cho sự kiện. Ưu tiên số 1: **hình live mượt, không đứng, không đen**.

## QUY TẮC BẮT BUỘC (đọc trước)

1. **Chỉ dựa trên mã nguồn tôi dán ở cuối.** Không thấy hàm/biến/file nào thì ghi `[KHÔNG THẤY: tên]` rồi tạo mới; **KHÔNG bịa** là nó đã có.
2. **KHÔNG hỏi lại tôi.** Chỗ chưa rõ thì tự chọn phương án ổn định nhất, ghi 1 dòng lý do.
3. **GIỮ NGUYÊN mọi tính năng đang có** (cue, SFX, chữ trên LED, beat FX, khung hình, lưu/mở dự án…). Chỉ sửa/thêm phần nêu dưới đây.
4. Phần mềm **Electron desktop chạy offline** — KHÔNG thêm thư viện ngoài, KHÔNG CDN. Giữ `contextIsolation: true` + `preload.js`.
5. Trả về **file ĐẦY ĐỦ** (copy-paste chạy được). **Comment tiếng Việt.** Dự án cũ phải mở được bình thường.

## BỐI CẢNH & LỖI CẦN SỬA

- Phần mềm đã có chức năng "stream tab/web" cho một cue, nhưng **hình ra LED đứng im như ảnh chụp**, và khi nguồn là **YouTube thì không hiện video** (đen/đứng).
- Nguyên nhân thường gặp: đang dùng cách **chụp ảnh lặp lại** (`webContents.capturePage`, thumbnail của `desktopCapturer`, `canvas.toDataURL` trong `setInterval`, đổi `src` của `<img>`…) hoặc chụp **cửa sổ bị thu nhỏ/ẩn** nên trình duyệt ngừng vẽ.
- **YÊU CẦU 0:** tìm và **GỠ HẲN** mọi đoạn chụp-ảnh-lặp đó, thay bằng **luồng `MediaStream` thật** (video live) đưa vào `<video>` trong cửa sổ LED.

---

## NHIỆM VỤ 1 — LUỒNG CHIA SẺ LIVE

**Kiến trúc:**
```
Bảng điều khiển ──IPC──► main ──(chọn nguồn)──► Cửa sổ LED: getDisplayMedia() → MediaStream → <video autoplay muted playsinline>
```

1. **Main process:**
   - IPC `capture:list` → `desktopCapturer.getSources({ types: ['screen','window'], thumbnailSize: {width:320,height:180}, fetchWindowIcons: true })`, trả `[{id, name, kind, displayId, thumbnail(dataURL), icon}]`.
   - **Loại khỏi danh sách** cửa sổ của chính app (LED + điều khiển, so với `BrowserWindow.getMediaSourceId()`) và **màn hình đang chứa cửa sổ LED** → tránh hình lặp vô tận.
   - IPC `capture:select` lưu `pendingSourceId`. Dùng **`session.setDisplayMediaRequestHandler`** của cửa sổ LED: trong handler gọi lại `desktopCapturer.getSources` rồi `callback({ video: nguồnĐãChọn })` (**không bật audio**, `audio: false`).
2. **Cửa sổ LED:** `navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 }, width: { max: <rộng LED> }, height: { max: <cao LED> } }, audio: false })` rồi gán `video.srcObject`. Nếu `setDisplayMediaRequestHandler` lỗi thì **dự phòng** bằng `getUserMedia` với `chromeMediaSource:'desktop'` + `chromeMediaSourceId`.
3. **Tiếng:** KHÔNG bắt âm thanh hệ thống (sẽ vọng/trùng với nhạc của app). Tiếng của trang phát thẳng ra loa mặc định của máy; ghi chú rõ điều này trên giao diện cue.
4. **Nạp sẵn (pre-connect):** khi cue chia sẻ là **cue kế tiếp**, LED mở sẵn stream ở lớp ẩn → bấm GO lên hình **< 150 ms**. Chưa nạp sẵn thì **< 1.2 s**.
5. **Giải phóng:** sau khi chuyển cảnh xong khỏi cue chia sẻ → `track.stop()` toàn bộ track, `srcObject = null`. Không rò GPU/bộ nhớ.
6. **Dùng chung hệ thống lớp hiện có:** chuyển cảnh (`cut/fade/black`), khung hình (`viền mờ/tràn/kéo giãn/giữ nguyên`), zoom, dịch vị trí, **hiệu ứng beat + rung nền** đều phải hoạt động với nguồn chia sẻ như với video thường. (Kiểu "viền mờ" dùng thêm 1 `<video>` nền gắn **cùng `srcObject`**.)

## NHIỆM VỤ 2 — CHỐNG ĐỨNG HÌNH / MẤT NGUỒN

- Giám sát bằng `video.requestVideoFrameCallback`: **không có khung mới > 2 giây** → trạng thái **"ĐỨNG HÌNH"**. Nguồn kết thúc (`track.onended`, đóng cửa sổ nguồn) → **"MẤT NGUỒN"**.
- Khi đứng/mất: LED **giữ khung cuối, KHÔNG chuyển sang đen**; bảng điều khiển hiện **cảnh báo to** (cam/đỏ) + gợi ý "Cửa sổ bị thu nhỏ? Hãy mở lại hoặc chọn nguyên Màn hình".
- **Tự kết nối lại** mỗi 2 giây: tìm lại nguồn theo hàm thuần `resolveSource(saved, sources)` — ưu tiên khớp `id`, sau đó khớp **tên/tiêu đề cửa sổ** (chứa chuỗi đã lưu, không phân biệt hoa thường), sau đó cùng `displayId` cho nguồn màn hình. (Vì `id` cửa sổ đổi sau mỗi lần mở lại.)
- Thêm kênh IPC **ngược chiều** LED → main → điều khiển (`out-event`) để báo trạng thái `{status: 'ok'|'frozen'|'lost', fps}`.

## NHIỆM VỤ 3 — CẮT BỎ THANH TRÌNH DUYỆT (CROP)

- Chia sẻ cửa sổ Chrome sẽ có cả thanh tab/địa chỉ. Thêm **4 thanh trượt cắt**: `cropT, cropB, cropL, cropR` (0–40 %), áp bằng CSS **`object-view-box: inset(T% R% B% L%)`**. Có preset **"Cắt thanh Chrome"** (cropT ≈ 9 %) và cho chỉnh tay khi đang LIVE.
- Viết hàm thuần `buildViewBox({cropT,cropR,cropB,cropL})` để test.
- **Nút "Mở trang ở cửa sổ riêng (không thanh địa chỉ)":** ô nhập URL → chạy `msedge.exe --app=<URL>` (Edge có sẵn trên Windows; nếu có Chrome thì ưu tiên `chrome.exe --app=<URL>`; tìm đường dẫn trong `Program Files`/`Program Files (x86)`/`LocalAppData`). Trang mở ra không có thanh địa chỉ → chia sẻ cửa sổ đó là sạch, gần như không cần crop.

## NHIỆM VỤ 4 — GIAO DIỆN

Trong khối **"HÌNH LÊN LED"** của cue:
1. Công tắc **Nguồn hình:** `[ File ảnh / video ]` · `[ Chia sẻ màn hình / cửa sổ ]`.
2. Nút **"🖥 Chọn nguồn chia sẻ"** mở hộp chọn: lưới **thumbnail live** (làm mới mỗi 1 giây), hai nhóm **"Màn hình"** và **"Cửa sổ"** (kèm icon + tên), bấm là chọn.
3. Ô nhập URL + nút **"Mở trang ở cửa sổ riêng"** (Nhiệm vụ 3).
4. Chọn **FPS** (30 / 60), 4 thanh cắt, đèn trạng thái **🟢 đang nhận hình / 🟠 đứng hình / 🔴 mất nguồn** kèm số fps thực tế.
5. Khung "ĐANG CHẠY" ở bảng điều khiển hiển thị thumbnail của nguồn (làm mới ~1 lần/giây là đủ).
6. Hộp **mẹo** gọn, tiếng Việt, hiện ngay trong khối này:
   - "YouTube bị đen? Hãy chọn **nguyên Màn hình** thay vì một cửa sổ."
   - "Đừng thu nhỏ cửa sổ nguồn xuống thanh taskbar — hình sẽ đứng."
   - "Tiếng của trang phát ra loa mặc định của máy, không đi qua âm lượng tổng của phần mềm."
   - "Mạng yếu thì **tải video YouTube về máy** rồi dùng cue video file thay vì chia sẻ."

**Lưu trong cue** (`cue.src`, trường mới, mặc định `null` cho dự án cũ):
```json
{ "kind": "capture", "sourceKind": "window", "sourceId": "window:123:0", "name": "YouTube - Chrome",
  "displayId": null, "fps": 60, "cropT": 9, "cropB": 0, "cropL": 0, "cropR": 0 }
```
Khi GO mà không tìm thấy nguồn: **không làm đen LED**, giữ hình cũ, báo cảnh báo đỏ trên bảng điều khiển.

## RÀNG BUỘC KỸ THUẬT

- **KHÔNG** dùng `app.disableHardwareAcceleration()` mặc định (làm tụt hiệu năng). Chỉ thêm một **công tắc trong Cài đặt** "Tắt tăng tốc phần cứng (chỉ khi hình bị đen, cần khởi động lại)".
- Giữ `backgroundThrottling: false` cho cả hai cửa sổ.
- Mọi lệnh sang LED là fire-and-forget, chịu được lệnh đến sớm/muộn/trùng.
- Lỗi cấp quyền / không có nguồn / `getDisplayMedia` bị từ chối → thông báo tiếng Việt + dùng phương án dự phòng, **không làm sập app**.
- Chạy liên tục 2 tiếng không tăng bộ nhớ bất thường; số `MediaStreamTrack` đang `live` luôn bằng số lớp chia sẻ đang hiển thị.

## TIÊU CHÍ NGHIỆM THU (mỗi mục trả lời ĐẠT / CHƯA + lý do)

1. Chia sẻ **cửa sổ Chrome đang phát YouTube** → LED hiện hình chuyển động liên tục, đo bằng `requestVideoFrameCallback` **≥ 25 khung/giây** trong 5 giây.
2. Chia sẻ **nguyên màn hình** đang phát YouTube → video **không đen**.
3. Thu nhỏ cửa sổ nguồn → bảng điều khiển cảnh báo **trong ≤ 3 giây**, LED giữ khung cuối, **không đen**.
4. Danh sách nguồn **không có** cửa sổ của chính app và **không có** màn hình đang chứa LED.
5. Đóng cửa sổ nguồn → báo "MẤT NGUỒN"; mở lại cửa sổ cùng tiêu đề → **tự nối lại** trong ≤ 4 giây.
6. Bốn thanh cắt hoạt động và cắt được thanh địa chỉ Chrome; nút mở trang bằng `--app` chạy được.
7. GO với stream đã nạp sẵn lên hình **< 150 ms**; chưa nạp sẵn **< 1.2 s**.
8. Chuyển sang cue khác → stream cũ bị `stop()`; số track `live` đúng như yêu cầu.
9. Beat FX, rung nền, chuyển cảnh, 4 kiểu khung hình đều hoạt động với nguồn chia sẻ.
10. Test `node:test` cho 3 hàm thuần `resolveSource`, `buildViewBox`, bộ phát hiện đứng hình (nhận danh sách mốc thời gian khung → trả `ok|frozen`) đều **đạt**.
11. Mở dự án cũ không có `cue.src` → bình thường; mọi tính năng cũ không hồi quy.
12. `README.md` có mục **"Chia sẻ web/YouTube lên LED"** (tiếng Việt, tối đa 10 dòng) gồm các mẹo ở Nhiệm vụ 4.

---

## ĐỊNH DẠNG TRẢ LỜI (BẮT BUỘC, đúng thứ tự)

1. **Tóm tắt thay đổi** — tối đa 8 gạch đầu dòng, nêu rõ đã **gỡ** đoạn chụp-ảnh-lặp nào.
2. **Từng file đã sửa/thêm** — mỗi file một mục `### tên_file` kèm **một khối code đầy đủ**.
3. **Bảng nghiệm thu** — 12 dòng, cột: `Tiêu chí | ĐẠT/CHƯA | Lý do`.
4. **Lưu ý khi chạy thử** — tối đa 5 dòng.

---

=== MÃ NGUỒN HIỆN TẠI (dán toàn bộ mã nguồn của bạn xuống dưới dòng này) ===
