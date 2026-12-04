# Checklist test phần cứng: giọng nói và gọi video

Dùng cho vòng test thủ công trên thiết bị thật. Mỗi case: làm theo các bước, đối chiếu kết quả mong đợi, rồi ghi Passed/Failed, ngày, tên người test và đường dẫn ảnh/video vào bảng. Case nào chưa làm được thì để Pending và ghi lý do.

## Chuẩn bị chung

- Backend và frontend chạy trên laptop; điện thoại gắn xe và laptop cùng mạng (Wi-Fi LAN hoặc Tailscale).
- Điện thoại mở màn hình robot (đăng nhập tài khoản robot, trang `/robot`); cho phép quyền micro.
- Laptop đăng nhập Concierge ở một cửa sổ và Admin ở cửa sổ khác.
- Chụp ảnh/quay video từng case, đặt tên `ASK_05.png`, `VCR_09.mp4`... vào thư mục `docs/testing/evidence/`.

Mẹo: ASK_17 và VCR_10 không cần rút thiết bị, chỉ cần vào cài đặt site của Chrome và chặn quyền micro/camera rồi tải lại trang.

## Giọng nói trên màn hình robot (3.2.1)

| Case | Mô tả | Các bước | Kết quả mong đợi | Kết quả hiện tại | Passed/Failed | Ngày | Người test | Bằng chứng |
|---|---|---|---|---|---|---|---|---|
| ASK_01 | Start listening | Tap the microphone control of the robot | The robot enters the listening state and the dock shows "Đang lắng nghe... Mời quý khách nói" (EN: "Listening... Please speak") | Pending | | | | |
| ASK_02 | Live transcript while listening | Start listening<br>Say a question | The words heard are shown in quotation marks on the listening dock | Pending | | | | |
| ASK_03 | Processing state | Finish a question | The screen shows "Đang xử lý..." (EN: "Processing...") until the answer arrives | Pending | | | | |
| ASK_04 | Ask in English | Say "What time does breakfast start?" | Rora answers in English that the hotel has no breakfast buffet and offers 24/7 In-Room Dining, the answer is spoken and shown as a subtitle and ends with a polite further-assistance question | Passed | | | | |
| ASK_05 | Ask in Vietnamese | Say "Phòng gym ở tầng mấy?" | Rora answers in Vietnamese, the answer is spoken and shown as a subtitle and ends with a polite further-assistance question | Passed | | | | |
| ASK_06 | Switch language by voice | Ask in Vietnamese<br>Say "please speak english" | Rora switches to English and the next answer is spoken and shown in English | Passed | | | | |
| ASK_07 | Facility question with an image | Say "Where is the swimming pool?" | Rora answers, the map shows the destination and a photo of the facility is displayed with the answer | Pending | | | | |
| ASK_08 | Ask for directions | Say "Chỉ đường đến hồ bơi" | The map opens with the route to the pool and Rora gives the spoken answer | Passed | | | | |
| ASK_17 | Microphone missing or busy | Disconnect the microphone or use it in another app<br>Tap the microphone | The message "Không tìm thấy Microphone hoặc Micro đang bị ứng dụng khác chiếm dụng." is shown | Pending | | | | |
| ASK_18 | Spoken voice follows the language | Ask once in English and once in Vietnamese | The spoken answer uses the language of the question each time | Passed | | | | |

## Gọi video và ghi hình (3.8.2)

| Case | Mô tả | Các bước | Kết quả mong đợi | Kết quả hiện tại | Passed/Failed | Ngày | Người test | Bằng chứng |
|---|---|---|---|---|---|---|---|---|
| VCR_01 | Both sides see each other | Concierge answers the request | The guest sees "Nhân viên Concierge" (EN: "Concierge Staff") and Concierge sees "Màn hình khách" (EN: "Guest Kiosk") | Pending | | | | |
| VCR_02 | Mute the microphone | Click "Bật micro" / "Mute microphone" | The label changes between "Mic muted" and "Mic active" and the other side hears nothing while muted | Pending | | | | |
| VCR_03 | Mute the speaker | Click "Bật loa" / "Mute speaker" | The sound of the other side is muted | Pending | | | | |
| VCR_04 | Camera off and on | Click "Bật camera" | The video of that side stops and starts again | Pending | | | | |
| VCR_05 | Language choice | Open "Chọn ngôn ngữ giao tiếp" | The choices "Tiếng Việt (không dịch)" and "Tiếng Anh (tự động dịch Việt - Anh)" are shown | Pending | | | | |
| VCR_06 | Live subtitles | Speak in Vietnamese while English is chosen | The other side sees the translated subtitle and hears the spoken translation | Pending | | | | |
| VCR_07 | Joining in either order | Let the guest join first then Concierge, then repeat with the order reversed | Both sides connect in each order and the guest side starts the call | Pending | | | | |
| VCR_08 | Rejoin after a drop | Close the guest tab and open it again with the same link | The call room accepts the new connection in place of the old one | Pending | | | | |
| VCR_09 | Peer leaves | Concierge clicks "Rời khỏi cuộc gọi" | The guest sees "Cuộc gọi đã kết thúc" (EN: "Call ended") and the guest is told "Đối phương đã ngắt kết nối cuộc gọi." | Pending | | | | |
| VCR_10 | Call cannot be set up | Block the camera and microphone permission | The screen shows "Không thể thiết lập cuộc gọi" (EN: "No Device Available") | Pending | | | | |
| VCR_11 | Same call from the ticket code | Open the call with the ticket code, the request id and the session code | All three open the same call room | Pending | | | | |
| VCR_12 | LAN and Tailscale guests | Connect the guest from the hotel Wi-Fi and from Tailscale | The video connects in both cases | Pending | | | | |
| VCR_13 | Recording is accepted | End a call that was recorded | The recording is accepted at once and shows the status saving (HTTP 202) so the robot closes quickly | Pending | | | | |
| VCR_14 | Recording is saved first | End a recorded call | A temporary file appears in the recordings folder before the cloud upload starts | Pending | | | | |
| VCR_15 | Cloud upload in the background | Wait after the call | The session shows the recording as ready with a playable link and thumbnail | Pending | | | | |
| VCR_16 | Cloud storage not configured | Remove the cloud settings<br>End a recorded call | The video is saved locally and plays from the local link | Pending | | | | |
| VCR_17 | Cloud upload fails | Break the cloud connection<br>End a recorded call | The video is saved locally and the session stays playable | Pending | | | | |
| VCR_21 | Request completed after the call | End a call that is linked to a request | The linked request status becomes Completed | Pending | | | | |
| VCR_22 | Subtitles saved with the recording | End a call that had subtitles | The session keeps the bilingual subtitle list | Pending | | | | |
| VCR_23 | Call times stored | End a recorded call | The session shows the start time, the end time and the duration in seconds | Pending | | | | |
