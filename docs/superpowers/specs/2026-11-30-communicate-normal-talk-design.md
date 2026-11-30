# Thiết kế: Step COMMUNICATE dùng hội thoại bình thường của robot

Ngày: 2026-11-30 · Trạng thái: chờ duyệt, chưa sửa code · Cỡ: nhỏ (chỉ frontend kiosk)
Viết cho: chủ dự án và người code phần này.

## 1. Mục đích

Robot nói chuyện bình thường (không qua workflow) đã tốt: AI trả lời, đặt dịch vụ, hỏi "còn cần gì nữa không", khách nói không thì mở đánh giá. Step COMMUNICATE chưa dùng trọn luồng này. Sau thay đổi, COMMUNICATE **mở đúng luồng đó**, chờ nó kết thúc rồi workflow đi bước kế. Đặt COMMUNICATE ở đâu cũng chạy như nhau.

## 2. Hành vi

```
vào COMMUNICATE
  → nói câu mở đầu (nếu có) → nói xong mới mở mic
  → HỘI THOẠI BÌNH THƯỜNG (AI, menu, taxi, PIN, bản đồ, video call)
       ├─ khách xong việc ("không ạ", "cảm ơn", hết 8 s sau khi hoàn tất dịch vụ)
       │     ├─ bước kế là FEEDBACK → chào, qua FEEDBACK (không mở bảng đánh giá sẵn có)
       │     └─ bước kế khác        → mở bảng đánh giá sẵn có → chấm xong/đóng/hết giờ → bước kế
       └─ khách im lặng quá hạn hoặc bấm thoát phiên
             → đóng phiên, bước kế (nếu bước kế là FEEDBACK thì bỏ qua FEEDBACK đó)
```

Luật chung:
- Mỗi COMMUNICATE qua bước đúng **một lần**. Kết quả đến muộn của lần nói chuyện cũ bị bỏ qua.
- Không đếm im lặng khi robot đang nói/xử lý, khách đang nói, hoặc đang mở menu, taxi, PIN, bản đồ, video call, bảng đánh giá.
- Hạn im lặng: kiosk thường lấy `silence_timeout_sec` của step (mặc định 30). Workflow song song giữ `no_interaction_sec`, vì backend và xe cũng dùng số này.
- Câu cảm ơn/lời chào có kèm câu hỏi ("cảm ơn em, cho hỏi hồ bơi ở đâu") là câu hỏi mới, không kết thúc.
- Lời cảm ơn sau khi chấm được nói hết rồi mới qua bước.

## 3. Phạm vi

**Làm:** COMMUNICATE ở workflow kiosk thường, sau quảng cáo chờ khách, và trong nhánh gặp khách song song.

**Không làm đợt này:** GREET/SPEAK cắt 5 s, giao diện step trên điện thoại (CHOICE, FEEDBACK, SHOW), MOVE xe thật, trigger, lặp, Simulator, kiểm tra workflow sai trước khi lưu.

**Thất bại nếu:** nói chuyện không qua workflow bị đổi; khách bị hỏi đánh giá hai lần; workflow kẹt ở COMMUNICATE; xe song song đứng chờ quá `max_hold_sec`.

**Ngoại lệ giữ nguyên:** bước COMMUNICATE của `wf-04-call-staff` là form gọi nhân viên (`guestRequestPhase`).

## 4. Các cách đã cân nhắc

- **A. Vá bộ đếm cũ.** Nhanh, nhưng vẫn hai luồng và tiếp tục lệch. Loại.
- **B. COMMUNICATE gọi lại hội thoại bình thường. Đã chọn.** Chủ dự án muốn nối đúng luồng đang tốt; lõi AI đã dùng chung sẵn, chỉ cần nối chỗ vào và chỗ ra.
- **C. Engine chung cho kiosk, xe, Simulator.** Lớn và đụng xe thật. Để sau.

## 5. Cách làm

`RobotScreenPage.jsx` (file lớn sẵn có, sửa tại chỗ)
- `isExternalTalkStep` nhận mọi COMMUNICATE, trừ bước có `guestRequestPhase`. Bộ đếm COMMUNICATE cũ trong `useWorkflowRunner.js` không còn được dùng và được xóa.
- Thay các chỗ chỉ dành cho `isAdGuestTalking` trong lúc nói chuyện bằng cờ chung `isKioskTalking`. Phần camera và gợi ý của quảng cáo giữ nguyên `isAdGuestTalking`.
- Bỏ nhánh `isGuestFarewell` riêng của workflow; dùng `isNoFurtherHelpOrThankYou` như hội thoại bình thường.
- Mọi đường mở đánh giá đều đi qua `handleOpenFeedback`, nên đây là điểm nối "khách xong việc". `handleFeedbackCompleted` và `handleCloseFeedback` là điểm nối "đánh giá xong".
- Thoát phiên, về nghỉ và hết hạn im lặng gọi "khách rời đi".

`frontend/src/utils/workflowTalk.js` (file mới, hàm thuần, dưới 500 dòng)
- `isTalkStep(workflow, step)`: step có dùng hội thoại bình thường không.
- `talkNextAction({ outcome, steps, index })`: trả `OPEN_FEEDBACK`, `NEXT` hoặc `SKIP_FEEDBACK`.
- `talkClockPaused(state)`: có đang tạm dừng đếm im lặng không.

## 6. Kiểm tra

- Unit test cho ba hàm trên: cả 5 cách nối đang chạy đúng, các cách nối đang sai, FEEDBACK liền sau, im lặng, nhánh song song.
- Chạy lại toàn bộ test frontend: 153 test đang đạt vẫn phải đạt.
- Thử tay trên kiosk: nói chuyện không workflow (không đổi), `wf-quang-cao-tiep-khach`, GREET → COMMUNICATE, COMMUNICATE → FEEDBACK, màn hình điện thoại.
- Nhánh song song cần thử thêm trên xe thật khi Pi bật.

## 7. Rủi ro

- `RobotScreenPage.jsx` đang nằm trong merge dở. Hoàn tất merge trước khi sửa.
- Bảng đánh giá mở lúc xe đang giữ khách: màn hình vẫn báo `ENGAGED`, và bảng tự đóng nên xe không chờ vô hạn.
- Bảng đánh giá sẵn có tự gửi **5 sao** sau 8 giây nếu khách không chạm (`RobotQuickFeedbackModal.jsx`, `onExpire`). Nối vào workflow thì số 5 sao không có thật sẽ tăng. Đợt này giữ nguyên trừ khi chủ dự án yêu cầu đổi thành "hết giờ thì đóng, không lưu điểm".
