---
title: HC-Robot Defense Presentation Notes
tags:
  - defense
  - presentation
  - hc-robot
  - checklist
---

# HC-ROBOT — Ghi Chú & Lưu Ý Quan Trọng Khi Thuyết Trình Hội Đồng

> [!danger] Nguyên tắc sống còn trước hội đồng
> - **Không phóng đại ngoài phạm vi prototype:** Nói rõ hệ thống là **functional prototype** (điều hướng tự hành Nav2 đã xác minh trong mô phỏng và thử nghiệm lab, **chưa triển khai pilot tại khách sạn thật**, **chưa tích hợp PMS thương mại**).
> - **Không nhắc tới các thư viện không dùng trong code:** Tuyệt đối không nhận có dùng **YOLO, InsightFace, aiortc, SSE**. Thực tế dự án dùng **MediaPipe (WASM) + OpenCV**, **WebRTC P2P trình duyệt**, và **HTTPS / WebSocket / MJPEG / MQTT**.
> - **Gặp sự cố lúc demo:** Không đứng loay hoay debug quá 5 giây. Chuyển ngay sang **nhập text / Quick Action** (nếu mic ồn) hoặc **video demo dự phòng** (nếu rớt mạng).

---

## 1. Checklist 15 Phút Trước Khi Vào Phòng Chấm

> [!danger] Bắt buộc kiểm tra trước khi demo
> 1. **Mạng riêng:** Bật **Hotspot 4G/5G riêng** cho Laptop + Điện thoại + Pi 5 (không phụ thuộc Wi-Fi trường).
> 2. **Backend & Tunnel:** Kiểm tra `uvicorn` đang chạy trên `127.0.0.1:8000` và `tailscale funnel status` hiện `Funnel on`. Mở thử `https://hcrobot.dinhhoangkha107.workers.dev/health` phải trả `status: online`.
> 3. **Mở khóa loa trên điện thoại Robot PWA:** **Chạm tay (tap) ít nhất 1 lần vào màn hình điện thoại** và vặn âm lượng lên trước khi demo (trình duyệt di động chặn autoplay TTS nếu chưa có thao tác chạm).
> 4. **Test nóng trước 1 câu thoại:** Nói thử 1 câu hỏi tiện ích để làm nóng kết nối Groq + Redis Cache + Edge-TTS.
> 5. **Pin & Tab mở sẵn:** Sạc đầy Laptop, Điện thoại, Pin Robot. Mở sẵn tab **Admin Portal**, **Staff Portal**, và **Robot PWA** (không để sát giờ mới đăng nhập).

---

## 2. Những Điều Nguy Hiểm Khi Demo Nói Chuyện & AI

> [!danger] 4 bẫy dễ hỏng nhất trong phòng chấm
> 1. **Tiếng ồn phòng chấm làm hỏng STT (Web Speech API):** Micro điện thoại dễ bắt nhầm tiếng giám khảo trao đổi. **Cách xử lý:** Đưa điện thoại gần miệng, nói câu ngắn gọn rõ ý (5-10 từ); nếu ồn quá lập tức chuyển sang **gõ text hoặc bấm Quick Menu**.
> 2. **Vọng tiếng loa vào mic (Echo Loop):** Đợi **1-2 giây sau khi robot nói xong** rồi mới bấm nói tiếp để mic không tự thu lại giọng của chính robot.
> 3. **Độ trễ mạng / Groq Rate Limit:** Nếu câu trả lời bị khựng > 5 giây, chủ động giải thích cho hội đồng trong lúc chờ (về luồng RAG / LangGraph) thay vì im lặng.
> 4. **Giám khảo cố tình hỏi câu ngoài dữ liệu để thử Hallucination:** Nếu AI không có dữ liệu, chủ động nhấn mạnh cơ chế **Human-in-the-loop** — chuyển sang gọi video trực tiếp lễ tân qua WebRTC P2P.

---

## 3. Bộ Câu Trả Lời Chuẩn Về AI (LangGraph, RAG, ChromaDB, FSM, Session)

### 3.1. Luồng tổng thể AI (trả lời trong 30 giây)
```text
Khách nói -> [1. fast_path] --(khớp kịch bản mẫu)--> Trả lời ngay (END)
                  |
           (không khớp)
                  v
           [2. intent_router] (Phân loại ý định khách)
             /            \
  (Hỏi thông tin)       (Yêu cầu dịch vụ: đồ ăn, khăn, taxi, bảo trì...)
        v                        v
  [3. retrieval]          [4. service_fsm]
  (Tra ChromaDB)          (Hỏi số phòng + Room PIN -> Tạo Ticket -> END)
        v
  [5. generator]
  (LLM trả lời theo tài liệu -> END)
```

- **LangGraph:** Bộ điều phối 5 bước (StateGraph) thay vì cho LLM chat tự do -> nhanh nhờ `fast_path`, an toàn nghiệp vụ nhờ `service_fsm`.
- **RAG:** Mở tài liệu nội bộ khách sạn tra cứu trước rồi mới cho LLM trả lời -> chống bịa (hallucination), cập nhật giá/menu/giờ mở cửa trong vài giây mà không cần fine-tune lại model.
- **ChromaDB:** Vector database chạy local (`./chroma_db`), tìm theo **ngữ nghĩa** (không cần trùng từ khóa), có lọc **metadata ngôn ngữ (`vi`/`en`)** trước khi lấy top 4 đoạn liên quan nhất.

### 3.2. `service_fsm` là gì?
- **Finite State Machine** (máy trạng thái hữu hạn) kiểm soát quy trình tạo đơn dịch vụ nhiều bước (`Nhận yêu cầu -> Thu thập số phòng & xác thực PIN -> Xác nhận -> Tạo Ticket`).
- Giúp AI không bao giờ quên hỏi số phòng, sai số lượng hay tạo đơn bừa bãi.

### 3.3. Nếu khách không nói số phòng thì hệ thống biết kiểu gì?
> [!danger] Không bao giờ nói "Robot tự đoán số phòng"
> - Robot đứng ở sảnh công cộng nên **tuyệt đối không tự đoán số phòng**.
> - **Tác vụ tại sảnh** (hỏi thông tin, xem bản đồ, gọi lễ tân, gọi taxi sảnh, báo mất đồ sảnh): xử lý ngay, gắn mặc định `"Main Lobby Robot"`.
> - **Tác vụ gắn phòng** (đồ ăn, khăn, dọn phòng, hành lý, sửa chữa): `service_fsm` giữ `pending_intent`, bắt buộc hỏi số phòng và xác thực **Room PIN** qua màn hình (`RoomPickerModal` + `RoomPinModal`), đối chiếu PostgreSQL (chặn ngay nếu phòng không tồn tại hoặc sai PIN).

### 3.4. Session cuộc hội thoại lưu ở đâu? (3 tầng rõ ràng)
1. **In-memory (`session_manager` trên RAM Backend):** Ngữ cảnh ngắn hạn của phiên đang nói chuyện (`history`, ngôn ngữ, `pending_intent`, `authenticated_room`), có TTL tự xóa khi khách rời đi -> đảm bảo riêng tư, khách sau không dùng nhầm phòng khách trước.
2. **Redis Cloud:** Cache câu trả lời thông tin chung lặp lại (< 5ms); tự bỏ qua cache khi khách đang ở luồng tạo dịch vụ riêng tư.
3. **PostgreSQL (Supabase):** Lưu lịch sử dài hạn (`chat_sessions`, `chat_messages`) cho Admin tra cứu trong mục Logs.

### 3.5. Tại sao dùng Cloud LLM (Groq/Gemini) mà không chạy LLM local trên Pi 5?
- Pi 5 không có GPU đủ mạnh để chạy LLM đa ngôn ngữ tốc độ hội thoại thực (< 2 giây) song song với ROS 2/Nav2.
- Kiến trúc **Hybrid Edge-Cloud**: Pi 5 tập trung 100% điều hướng và an toàn phần cứng; LLM gọi Groq/Gemini cho độ trễ thấp, có sẵn **Ollama local fallback** trên Edge Host khi cần offline.

---

## 4. Bộ Câu Trả Lời Chuẩn Về Kiến Trúc, Mạng & Phần Cứng

### 4.1. Tại sao dùng kiến trúc Hybrid (Cloudflare Workers + Tailscale Funnel + Tailscale VPN) thay vì thuê VPS?
- Backend gắn trực tiếp với **ROS 2 Control Station và Robot vật lý** trong mạng nội bộ (không có IP tĩnh, không mở port router được ở môi trường trường học/khách sạn).
- **Cloudflare Workers:** Phục vụ Frontend PWA qua **HTTPS** (bắt buộc để trình duyệt điện thoại mở Mic, Camera, WebRTC, Web Speech API) và proxy API/WebSocket.
- **Tailscale Funnel:** Mở đường hầm HTTPS có sẵn chứng chỉ TLS từ internet về thẳng Backend local (`127.0.0.1:8000`) không cần mở port router.
- **Tailscale Mesh VPN:** Tạo mạng riêng mã hóa nối Backend với Raspberry Pi 5 (truyền lệnh điều khiển MQTT, camera MJPEG, ROS 2 và SSH quản trị).

### 4.2. Màn hình Robot dùng gì? PWA làm bằng công nghệ gì?
- Màn hình robot là **điện thoại gắn trên thân robot** chạy **React PWA** (không dùng dây HDMI nối Pi 5).
- PWA dùng **chuẩn Web API thuần** (Web App Manifest + Custom Service Worker với Cache API theo chiến lược Network-First), cài Add to Home Screen chạy toàn màn hình như app native mà không cần publish lên App Store/Play Store.
- **MediaPipe (WASM)** chạy trực tiếp trên trình duyệt điện thoại (on-device) để phát hiện có khách đứng trước màn hình mà không gửi ảnh khuôn mặt lên server -> nhẹ CPU Pi 5 và bảo vệ quyền riêng tư.

### 4.3. Tại sao gọi khách dùng WebRTC P2P mà camera lái robot trên Pi 5 lại dùng MJPEG?
- **Gọi khách - nhân viên (WebRTC P2P):** Cần cả hình và tiếng 2 chiều, nén H.264/VP8, đi thẳng giữa 2 trình duyệt (Backend chỉ làm signaling, có STUN/TURN hỗ trợ khi khác mạng Wi-Fi/4G).
- **Camera FPV trên Pi 5 (MJPEG over HTTP):** Chỉ cần hình 1 chiều không cần âm thanh, cực nhẹ CPU cho Pi 5, không bị buffer trễ khung hình khi lái, Backend proxy sang HTTPS để trình duyệt Admin hiển thị thẳng qua thẻ `<img>`. Lệnh lái tách luồng riêng gửi qua **MQTT** kèm **watchdog và cảm biến siêu âm tự dừng khi gặp vật cản**.

### 4.4. Kết nối giữa Backend Server và các module AI bên trong là gì?
- Backend xây theo kiến trúc **Modular Monolith (FastAPI)** nên các module AI Agent (LangGraph), WebRTC Signaling, và Robot Bridge chạy cùng 1 tiến trình Python, gọi nhau trực tiếp qua **In-process Python Async Calls** (`async/await`) để giảm độ trễ mạng nội bộ và dễ triển khai.

---

## 5. Giải Thích Từng Công Nghệ Trên Slide (1 Câu Dễ Nhớ / Công Nghệ)

> [!danger] Cảnh báo riêng về 3 logo trên slide cần gỡ bỏ (hoặc chuẩn bị câu trả lời)
> - Trên slide ảnh hiện vẫn còn **Ultralytics YOLO**, **InsightFace**, và **aiortc** — cả 3 **không còn nằm trong code vận hành hiện tại**.
> - **Tốt nhất:** Xóa 3 logo này khỏi slide trước ngày mai (và sửa typo `HardWare` -> `Hardware`).
> - **Nếu lỡ chưa kịp sửa slide mà hội đồng hỏi:** Trả lời trung thực: *"Ở giai đoạn R&D ban đầu nhóm có thử nghiệm YOLO/InsightFace và aiortc trên backend, nhưng thấy nặng CPU/băng thông và không cần lưu định danh khuôn mặt khách nên phiên bản cuối đã tối ưu bằng **MediaPipe (WASM)** chạy trực tiếp trên điện thoại và **WebRTC P2P** trực tiếp giữa 2 trình duyệt."*

### 5.1. Tunneling & Deployment
- **Tailscale:** Tạo mạng riêng mã hóa (Mesh VPN) nối Backend với Raspberry Pi 5 và dùng **Tailscale Funnel** mở đường hầm HTTPS vào Backend local không cần mở port router.
- **Cloudflare (Workers):** Host Frontend PWA qua HTTPS (bắt buộc để mở Mic/Camera/WebRTC trên điện thoại) và làm reverse proxy đẩy API/WebSocket về Backend.

### 5.2. Simulation & Hardware
- **ROS 2:** Framework chuẩn công nghiệp cho robot, quản lý giao tiếp giữa các node cảm biến (LiDAR, IMU, encoder) và điều khiển chuyển động.
- **Nav2:** Bộ thư viện điều hướng tự hành trên ROS 2 (lập đường đi, né vật cản động, di chuyển tới waypoint).
- **Gazebo:** Môi trường mô phỏng vật lý 3D để kiểm thử bản đồ, SLAM và thuật toán điều hướng Nav2 an toàn trước khi chạy trên robot thật.
- **Foxglove:** Công cụ trực quan hóa dữ liệu ROS 2 (quét LiDAR, bản đồ 2D, vị trí robot, camera) ngay trên giao diện web cho Admin giám sát.

### 5.3. LLM, RAG & Pipeline
- **Groq:** Nền tảng chạy LLM tốc độ cực cao (độ trễ sinh token rất thấp) làm bộ não hội thoại chính cho robot.
- **Gemini:** LLM đa phương thức dự phòng / hỗ trợ suy luận phức tạp khi cần.
- **LangGraph:** Framework xây dựng luồng AI dạng đồ thị trạng thái (State Machine 5 bước: `fast_path -> intent_router -> retrieval/service_fsm -> generator`), kiểm soát chặt nghiệp vụ thay vì để LLM trả lời tự do.
- **ChromaDB:** Vector database chạy local lưu tri thức nội bộ khách sạn để tìm kiếm theo ngữ nghĩa cho RAG.

### 5.4. Voice Speech
- **Edge-TTS (TTS):** Dịch vụ chuyển văn bản thành giọng nói đa ngôn ngữ (Việt, Anh, Nhật, Hàn...) tự nhiên, miễn phí, độ trễ thấp (kết hợp Web Speech API / Whisper để nhận diện giọng nói đầu vào).

### 5.5. Computer Vision
- **MediaPipe:** Thư viện thị giác nhẹ của Google chạy bằng WebAssembly (WASM) ngay trên điện thoại PWA để phát hiện khuôn mặt khách đứng trước robot (on-device, không gửi ảnh về server).
- **OpenCV:** Xử lý ảnh và khung hình camera (đọc/nén khung hình MJPEG từ camera USB trên Pi 5 và xử lý ảnh bản đồ 2D).

### 5.6. Database, Cache & Media
- **PostgreSQL (Supabase):** Cơ sở dữ liệu quan hệ chính lưu tài khoản, phòng, đơn dịch vụ, workflow, bản đồ và lịch sử hội thoại.
- **Redis (Redis Cloud):** Bộ nhớ đệm tốc độ cao lưu cache câu trả lời AI lặp lại (< 5ms) và trạng thái truy cập nhanh.
- **Cloudinary:** Lưu trữ đám mây cho file media (video ghi hình cuộc gọi hỗ trợ khách hàng, hình ảnh/video quảng cáo trên màn hình robot).

---

## 6. Nhắc Nhở Phong Thái Khi Trả Lời Vấn Đáp

> [!danger] Tránh 3 lỗi phản xạ dễ mất điểm
> - **Không tranh cãi gay gắt với hội đồng:** Khi thầy cô góp ý thiếu sót (ví dụ chưa tích hợp PMS thật, chưa test sảnh đông người), ghi nhận thẳng thắn: *"Dạ em cảm ơn góp ý của thầy/cô, đây đúng là giới hạn ở mức prototype hiện tại và là hướng phát triển tiếp theo của nhóm ạ."*
> - **Không bịa khi không chắc chi tiết:** Nếu bị hỏi chi tiết sâu ngoài phần mình làm, trả lời thẳng phạm vi mình phụ trách hoặc mời bạn cùng nhóm bổ sung.
> - **Trả lời theo công thức 3 câu:** **(1) Chốt thẳng câu trả lời -> (2) Nêu 1-2 lý do kỹ thuật -> (3) Nêu lợi ích thực tế cho khách sạn/người dùng.**
