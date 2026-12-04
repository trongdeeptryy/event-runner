# PROMPT CHO GEMINI — Thêm TRACK LIST nhạc bấm tay + đồng hồ theo dõi chương trình

> **Cách dùng:** copy TOÀN BỘ file này dán vào Gemini, rồi dán **toàn bộ mã nguồn hiện tại** xuống dưới dòng `=== MÃ NGUỒN HIỆN TẠI ===` ở cuối. Gemini tự làm hết, không hỏi lại.

---

## VAI TRÒ

Bạn là kỹ sư Electron + giao diện show control cho sự kiện (kiểu QLab / VJ deck), ưu tiên **dễ nhìn, dễ bấm khi đang chạy show** và **không bao giờ bấm nhầm**.

## QUY TẮC BẮT BUỘC (đọc trước)

1. **Chỉ dựa trên mã nguồn tôi dán ở cuối.** Không thấy hàm/biến/file nào thì ghi `[KHÔNG THẤY: tên]` rồi tạo mới; **KHÔNG bịa** là nó đã có.
2. **KHÔNG hỏi lại tôi.** Chỗ chưa rõ thì tự chọn phương án ổn định nhất, ghi 1 dòng lý do.
3. **GIỮ NGUYÊN mọi tính năng đang có** (cue, T-BAR, CUT/FADE/WIPE/FTB, OV1–OV4, SFX, Live FX Rack, VJ Deck 3 tầng, Overlays & Stage, beat FX, chia sẻ màn hình, lưu/mở dự án…). Chỉ thêm phần nêu dưới đây.
4. Phần mềm **Electron desktop chạy offline** — KHÔNG thêm thư viện ngoài, KHÔNG CDN. Giữ `contextIsolation: true` + `preload.js`.
5. **Không để trùng phím tắt.** Hiện đã dùng: `Space` GO, `B` đen màn, `F` tắt nhạc, `T` màn thử, `Esc` dừng tất cả, `F1–F6` (chuyển tab/khối). Đọc mã nguồn để liệt kê đầy đủ phím đã dùng trước khi gán phím mới.
6. Trả về **file ĐẦY ĐỦ** (copy-paste chạy được). **Comment tiếng Việt.** Dự án cũ phải mở được bình thường.

## BỐI CẢNH & MỤC TIÊU

- Giao diện hiện tại có **vùng trống lớn** ngay dưới thanh phát nhạc (dòng "Chưa phát nhạc / B M H / BEAT / Master / SFX") và phía trên dải tab "Live FX Rack · VJ Deck · Overlays & Stage". **Hãy lấp đầy vùng này bằng bảng TRACK LIST + đồng hồ chương trình**, dùng đúng bảng màu và phong cách giao diện hiện có (nền tối, nhấn hồng).
- **Tình huống thực tế:** timeline ghi *chiếu LED trước → ca sĩ giao lưu một lúc → mới mở nhạc karaoke*. Nên nhạc **không phụ thuộc cue**: kỹ thuật viên **bấm tay** chọn và phát từng bài đúng lúc, đồng thời **tự theo dõi thời gian** của chương trình.

---

## NHIỆM VỤ 1 — TRACK LIST (danh sách nhạc độc lập với cue)

**Dữ liệu:** `playlists: [{ id, name, afterEnd: 'stop'|'next'|'loop', tracks: [Track] }]`
`Track = { id, title, file, duration, vol(0–100), startAt, endAt, color, note, plannedTime("HH:mm"|null), status('idle'|'playing'|'played'), playedAt }`
Lưu trong file dự án + autosave. Dự án cũ không có `playlists` → tạo danh sách rỗng.

**Chức năng:**
1. **Nhiều danh sách** dạng chip/tab ("Chương trình", "Karaoke", "Dự phòng"…): thêm, đổi tên, xóa (có xác nhận).
2. **Thêm nhạc:** nút "＋ Thêm nhạc" (chọn nhiều file) + **kéo thả** file từ Windows. Tự đọc **thời lượng** (metadata); tên bài mặc định lấy từ tên file, sửa được ngay trên bảng.
3. **Sắp xếp theo ý muốn:** **kéo thả đổi thứ tự** + nút ↑ ↓; nhân đôi; xóa (có xác nhận); sắp theo tên / thời lượng (tùy chọn). Có ô **tìm nhanh** lọc theo tên.
4. **Cột hiển thị:** số thứ tự · màu nhãn · tên bài · **thời lượng** · ghi chú (vd "Ca sĩ A — karaoke") · giờ dự kiến · giờ phát thực · trạng thái (⚪ chưa phát / 🔴 đang phát / ✔ đã phát) · nút ▶.
5. **Bấm tay phát:** nhấp đúp hoặc bấm ▶ trên dòng → phát **ngay**. Mặc định hết bài thì **DỪNG** (không tự sang bài sau). `afterEnd` của danh sách cho đổi sang "tự phát bài kế" hoặc "lặp bài".
6. **Bài "đã chuẩn bị" (armed):** dòng được chọn có viền cam = bài sẽ phát khi bấm phím tắt phát. **Nạp sẵn** file của bài armed (`preload`) → bấm phát lên tiếng **< 100 ms**. Chỉ tạo phần tử audio cho bài armed/đang phát, giải phóng khi xong (danh sách 200 bài không được tốn bộ nhớ).
7. **Điều khiển:** ▶/⏸ Tạm dừng–Tiếp tục, ⏹ Dừng, **Tắt dần (fade out) 3 giây**, tua bằng thanh tiến trình (**chỉ tua khi giữ `Alt` + bấm** hoặc khi bật công tắc "Cho phép tua" — chống lỡ tay).
8. **Cảnh báo ⚠ mất file / định dạng không phát được** ngay trên dòng.
9. **Chế độ SHOW (khóa soạn):** khi đang bật thì không cho kéo thả/xóa/sửa; vẫn cho chọn và phát.

**Phím tắt mới (kiểm tra không trùng):** `Enter` phát bài armed · `P` tạm dừng/tiếp · `Shift+F` tắt dần bài đang phát · `Ctrl+↑/↓` chọn bài trước/sau.

---

## NHIỆM VỤ 2 — HÒA ÂM & LIÊN KẾT VỚI HỆ THỐNG HIỆN CÓ

1. Nhạc track list đi qua **cùng master bus** và **cùng bộ phân tích** (VU "B M H", spectrum, đèn BEAT) như nhạc của cue.
2. **Thanh phát nhạc hiện có** ("Chưa phát nhạc / thời gian") phải phản ánh bài đang phát **dù đến từ cue hay track list** — không được có hai thanh mâu thuẫn nhau.
3. **Hiệu ứng beat/rung nền theo nhạc track list:** khi track phát mà LED đang chiếu cue có bật FX → **hiệu ứng vẫn chạy theo nhịp**, dùng cấu hình FX của cue đang LIVE (nghĩa là FX không còn bị buộc vào nhạc của cue).
4. **Chuyển bài mượt:** bài mới vào dần `fadeIn` mặc định 0.5 s; nhạc đang phát tắt dần `crossfade` mặc định 1.5 s (chỉnh 0–5 s). Công tắc "Khi bấm phát bài mới thì tắt dần nhạc đang phát" (bật mặc định) và công tắc "Khi GO cue có nhạc thì tắt dần nhạc track list" (bật mặc định).
5. Các nút **TẮT NHẠC (F)** và **DỪNG TẤT CẢ (Esc)** áp dụng cho **cả** nhạc cue lẫn track list. **Master** và **SFX** hoạt động như cũ.
6. (Tùy chọn, làm sau cùng) Trong cue cho phép chọn "Nhạc từ track list" thay vì chọn file.

---

## NHIỆM VỤ 3 — ĐỒNG HỒ THEO DÕI THỜI GIAN CHƯƠNG TRÌNH

Một cụm bên phải của vùng mới (hoặc ngay dưới danh sách nếu hẹp), chữ lớn, số dùng font đơn cách:

1. **Bài đang phát:** tên to, **đếm ngược thời gian còn lại** `-mm:ss`; đổi màu **cam khi < 30 s**, **đỏ khi < 10 s**, **nhấp nháy khi < 5 s**; thanh tiến trình; dòng "**Kế tiếp:** tên bài armed".
2. **Giờ thực** (HH:mm:ss).
3. **Đồng hồ chương trình:** nút **▶ Bắt đầu show / ⏸ / ↺ Reset** đếm thời gian đã trôi `hh:mm:ss` từ lúc bấm (vẫn chạy khi đổi danh sách).
4. **Tổng quan danh sách:** tổng thời lượng, **còn lại** (các bài chưa phát), **giờ kết thúc dự kiến** = giờ hiện tại + còn lại.
5. **Lệch giờ so với kế hoạch:** nếu bài có `plannedTime`, khi phát ghi `playedAt` và hiện **lệch** `+02:10` (đỏ, trễ) / `−00:30` (xanh, sớm).
6. **Hẹn giờ nhanh** cho đoạn giao lưu/phát biểu: nút `1 · 3 · 5 · 10 phút` + nhập tay; đếm ngược cỡ chữ lớn; khi hết thì **nháy viền cam/đỏ trên bảng điều khiển** (KHÔNG phát âm thanh ra loa chính để khán giả không nghe).
7. **Nhật ký phát nhạc:** ghi `giờ · tên bài · bấm tay/tự động` vào danh sách xem được trong ô cuộn nhỏ; nút "Xuất .txt" (tùy chọn).

---

## BỐ CỤC GỢI Ý (lấp vùng trống)

```
┌───────────────────────────────────────────────┬────────────────────────────────────┐
│ [Chương trình][Karaoke][Dự phòng][＋]  🔍 tìm │  ĐANG PHÁT: Tên bài hát            │
│ [＋ Thêm nhạc] [↑][↓] [Nhân đôi] [Xóa]        │         -02:41   ▓▓▓▓▓░░░░          │
│ ┌──┬───────────────┬─────┬───────┬─────┬───┐  │  [⏮] [▶/⏸] [⏹] [Tắt dần 3s]       │
│ │# │ Tên bài        │ T.lg│ Dự kiến│ Lệch│ ▶ │  │  Kế tiếp: Bài karaoke 2            │
│ │1 │ Intro khai mạc │03:12│ 19:30 │ —   │ ▶ │  ├────────────────────────────────────┤
│ │2 │ Karaoke – A    │04:05│ 19:45 │+0:40│ ▶ │  │  Giờ thực 19:46:02  Show 00:16:02  │
│ │3 │ Karaoke – B    │03:50│       │     │ ▶ │  │  Còn lại 23:10 → Kết thúc ~20:09   │
│ └──┴───────────────┴─────┴───────┴─────┴───┘  │  Hẹn giờ: [1][3][5][10] phút       │
└───────────────────────────────────────────────┴────────────────────────────────────┘
```
Chiều cao vùng tự co theo cửa sổ; danh sách cuộn riêng, cụm đồng hồ luôn nhìn thấy.

## RÀNG BUỘC KỸ THUẬT

- Tách các **hàm thuần** để test: `moveItem(arr, from, to)`, `formatTime(sec)`, `computeRemaining(list)`, `scheduleDelta(planned, actualDate)` (trả lệch giây, âm = sớm), `migrateProject(oldJson)`.
- Không đổi cấu trúc IPC hiện có; chỉ **thêm** lệnh mới nếu cần.
- Không rò bộ nhớ: bài xong/dừng thì `pause()`, `src=''`, `disconnect()` node âm thanh của bài đó.
- Chạy liên tục 4–6 tiếng không tăng bộ nhớ bất thường; danh sách 200 bài cuộn mượt.
- Lỗi file/codec → thông báo tiếng Việt trên dòng, **không làm sập app**, không dừng nhạc khác.

## TIÊU CHÍ NGHIỆM THU (mỗi mục trả lời ĐẠT / CHƯA + lý do)

1. Vùng trống dưới thanh phát nhạc được lấp bằng Track List + cụm đồng hồ, **không che** các tab Live FX Rack / VJ Deck / Overlays & Stage.
2. Thêm 5 file nhạc bằng nút và bằng kéo thả → hiện đủ tên + thời lượng.
3. Kéo thả đổi thứ tự bài → thứ tự **được lưu** sau khi đóng/mở lại app.
4. Bấm ▶ một bài → **lên tiếng < 100 ms** (bài armed đã nạp sẵn); hết bài thì **dừng**, không tự sang bài sau (khi `afterEnd = 'stop'`).
5. Phát bài B khi bài A đang chạy → A tắt dần, B vào dần, **không vỡ tiếng, không chồng gắt**.
6. GO một cue chỉ có hình (không nhạc) trong lúc track list đang phát → **nhạc không bị ngắt**.
7. Track phát + LED đang chiếu cue có bật FX → **hiệu ứng beat chạy theo nhạc track**.
8. **Một** thanh phát nhạc duy nhất, phản ánh đúng bài đang phát từ cue hoặc từ track list.
9. TẮT NHẠC (F) và DỪNG TẤT CẢ (Esc) dừng được cả nhạc track list.
10. Đếm ngược bài đổi màu cam/đỏ/nhấp nháy đúng ngưỡng 30/10/5 giây; hẹn giờ hết thì nháy viền **và không phát tiếng**.
11. Bài có `plannedTime` → hiển thị đúng **lệch giờ** (+ trễ đỏ / − sớm xanh) sau khi phát.
12. Chế độ SHOW khóa kéo thả/xóa/sửa nhưng vẫn phát được; tua chỉ khi giữ Alt hoặc bật "Cho phép tua".
13. Test `node:test` cho 5 hàm thuần ở mục Ràng buộc đều **đạt**; mở dự án cũ (không có `playlists`) bình thường; **không hồi quy** các tính năng cũ.

---

## ĐỊNH DẠNG TRẢ LỜI (BẮT BUỘC, đúng thứ tự)

1. **Tóm tắt thay đổi** — tối đa 8 gạch đầu dòng.
2. **Từng file đã sửa/thêm** — mỗi file một mục `### tên_file` kèm **một khối code đầy đủ**.
3. **Bảng nghiệm thu** — 13 dòng, cột: `Tiêu chí | ĐẠT/CHƯA | Lý do`.
4. **Lưu ý khi chạy thử** — tối đa 5 dòng.

---

=== MÃ NGUỒN HIỆN TẠI (dán toàn bộ mã nguồn của bạn xuống dưới dòng này) ===
