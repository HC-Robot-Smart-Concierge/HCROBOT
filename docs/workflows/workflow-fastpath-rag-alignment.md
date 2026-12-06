# Đồng Bộ Workflow, Fast-Path và RAG/DB (Zero-Conflict Architecture)

Ngày cập nhật: 2026-12-05
Nhánh triển khai: `main`

## 1. Bối cảnh và Các Mâu Thuẫn Đã Phát Hiện

Trước khi đồng bộ, 3 tầng xử lý trên HC-Robot (Admin Workflow, 2 tầng Fast-Path Frontend/Backend, và RAG/DB) tồn tại nhiều điểm xung đột làm sai lệch trải nghiệm thực tế:

### 1.1. Workflow vs Fast-Path (Frontend)
1. **Bước `FEEDBACK` và `SHOW(UI_RATING)` bị bỏ qua hoặc không hiển thị khi khách nói từ khóa đánh giá:**
   - `canRunFeedback` và `showWorkflowFeedback` trong `RobotScreenPage.jsx` chỉ cho phép bước `FEEDBACK` hiển thị khi `workflowTalkRef.current?.approvedFeedbackStepId === step.step_id` (tức là buộc phải đi qua `COMMUNICATE` và có giao dịch dịch vụ phòng đã xác thực PIN).
   - Hệ quả:
     - Mọi bước `FEEDBACK` nối trực tiếp từ `GREET` / `CHOICE` / `SHOW` / `SPEAK` trong Admin Workflow đều bị `useWorkflowRunner.js` tự động skip ngay lập tức.
     - Trong bước `COMMUNICATE`, `guestTalkEndIntent` không có intent cho từ khóa yêu cầu đánh giá tường minh (*"mở bảng đánh giá"*, *"đánh giá dịch vụ"*, *"chấm điểm"*, *"feedback"*), nên câu thoại bị rơi xuống backend Fast-Path.
     - Các câu từ chối hỗ trợ mở rộng (*"không cần hỗ trợ nữa ạ"*, *"hết rồi ạ"*, *"cảm ơn Rora nhiều lắm"*) không nằm trong tập `DONE`/`THANKS` hẹp của `workflowParallelRun.js`, bị rò sang backend `_BARE_NO_MORE_HELP_RE` vốn trả `action: "none"` -> robot đọc lời mời đánh giá nhưng không mở bảng đánh giá.
2. **Các bước Workflow không phải chat bị mic chat & Fast-Path cướp quyền điều khiển:**
   - `handleStartTalk`, auto-listen timer, `resumeMicAfterRouteSpeech`, Semantic Silence Debounce (`RobotScreenPage.jsx`), và `handleStopTalkAndProcess` không chặn khi workflow đang ở các bước `FEEDBACK`, `CHOICE`, `LISTEN`, `SHOW`, `SPEAK`, `GREET`, `RECOMMEND`, `WAIT`, `CREATE_REQUEST`, `MOVE`.
   - Đặc biệt, Semantic Silence Debounce có thể gọi `resetTranscript()` sớm khi `currentState === 'RT-03'` lúc `CHOICE` hoặc `LISTEN` đang nghe, làm mất từ khóa lựa chọn trước khi `useWorkflowRunner` kịp xử lý.
   - `useWorkflowRunner.js` chứa một danh sách `farewellKeywords` hardcode riêng, trùng lặp và lệch với `workflowParallelRun.js`.
   - Khi `QuickFeedbackModal` đang mở trong phiên `COMMUNICATE`, timer đếm im lặng của workflow chưa tính `isFeedbackModalOpen` là trạng thái bận nên có thể đóng phiên giữa chừng.

### 1.2. Fast-Path vs Fast-Path (Backend)
3. **Backend Fast-Path mời đánh giá nhưng trả `action: "none"`:**
   - `_BARE_NO_MORE_HELP_RE` trong `concierge_router_nodes.py` không khớp cụm *"không cần hỗ trợ"*, đồng thời trả `action: "none"`, `trigger_menu: None`, khiến Frontend không thể đồng bộ mở bước `FEEDBACK` hoặc `QuickFeedbackModal`.
   - Chưa có nhánh Fast-Path cho yêu cầu đánh giá tường minh (*"tôi muốn đánh giá"*, *"mở bảng đánh giá"*, *"rate service"*).
4. **Kịch bản `scn-thanks` / `scn-farewell` (priority 95) cướp câu hỏi ghép nhiều ý:**
   - Vì dùng `match_type: "keyword"` với độ ưu tiên cao nhất (95), câu ghép như *"Cảm ơn, cho hỏi hồ bơi ở đâu?"* hoặc *"Cảm ơn, cho tôi đánh giá"* bị `scn-thanks` chặn trước khi tới `scn-pool` (priority 85), service router hoặc feedback handler.
5. **Hai endpoint `/chat` và `/chat/stream` chạy 2 bộ Fast-Path khác nhau và `ollama_service` tự hồi sinh Fast-Path:**
   - Khi `concierge_router_nodes.py` chủ động bypass Fast-Path (do `pending_intent`, tra cứu tiến độ, đặt taxi, khám phá ngoại khu) và `retrieval_node` trả `rag_context = ""`, `ollama_service.generate_response` lại kiểm tra `if not rag_context` và chạy lại `check_fast_path`, vô hiệu hóa quyết định bypass trước đó.
   - `ai_chat_stream.py` tự viết một bản copy Fast-Path rút gọn (thiếu kiểm tra `pending_intent`, `invalid_room`, feedback, thiếu `trigger_menu`/`advertisement` ở `done_payload`), và gọi `retrieval_node({"prompt": ...})` mà quên truyền `lang_code`, khiến truy vấn tiếng Việt trên stream bị lọc nhầm vào tài liệu ChromaDB tiếng Anh (`language="en"`).

### 1.3. Fast-Path vs RAG / DB
6. **Quảng cáo tiện ích (`facility_ads_sync`) ghi đè câu hỏi vận hành và không re-index ChromaDB:**
   - `match_facility_ads_fast_path` từng chứa các từ khóa vận hành (*"mở cửa"*, *"mấy giờ"*, *"giá"*, *"miễn phí"*, *"menu"*) và chạy trước `scenario_service`, khiến quảng cáo tiện ích cướp câu hỏi giờ mở cửa/giá cả từ kịch bản Admin và RAG/DB.
   - `sync_facility_ads_to_rag` ghi đè file Markdown và xóa Redis cache nhưng không gọi `obsidian_service.sync_vault_to_chroma()`, làm lệch dữ liệu giữa RAM Fast-Path và ChromaDB RAG.
7. **Lệch RAM cache khi bật lại kịch bản và thiếu thứ tự ưu tiên nguồn trong LLM prompt:**
   - `scenario_service.update_scenario` chỉ cập nhật phần tử đã có trong `self._cache`; khi Admin bật lại một kịch bản từ `is_active: False -> True`, kịch bản không được thêm lại vào RAM cache cho đến khi khởi động lại server.
   - System prompt trong `llm_prompt_helpers.py` chưa có chỉ thị ưu tiên `[Hotel Knowledge Base (RAG)]` (Service Catalog DB, Floor Map mới nhất) khi khác với phần tóm tắt cũ.

---

## 2. Hợp Đồng Thứ Tự Ưu Tiên Thống Nhất (Unified Precedence Contract)

```text
1. Security / Prompt Guard (screen_guest_turn)
2. Active Workflow Step Ownership (Frontend)
   - Non-chat steps (FEEDBACK, CHOICE, LISTEN, SHOW, SPEAK, GREET, RECOMMEND, WAIT, CREATE_REQUEST, MOVE):
     Workflow toàn quyền quản lý mic và UI; chặn hoàn toàn chat mic, debounce và chat fast-path.
   - COMMUNICATE step:
     + Từ khóa đánh giá tường minh -> chuyển thẳng vào bước FEEDBACK nối kế tiếp (hoặc mở QuickFeedbackModal nếu không có bước FEEDBACK).
     + Từ khóa từ chối/tạm biệt -> gom trọn vào guestTalkEndIntent (không rò sang backend fast-path).
     + Bước FEEDBACK độc lập (không đi từ COMMUNICATE bị từ chối) -> luôn chạy và hiển thị.
3. Active Modal / Service Flow / Pending Intent (Frontend + Backend)
   - PIN Modal, Service Menus, Taxi Flow, Feedback Modal, pending_intent luôn bỏ qua Fast-Path tĩnh trên cả /chat và /chat/stream.
4. Unified Backend Fast-Path (Đánh giá đúng 1 lần duy nhất)
   - Explicit feedback và bare no-more-help trả action='show_feedback', trigger_menu='feedback'.
   - Admin-edited custom scenarios (is_custom_edited=True) > Facility Ads (chỉ cho câu hỏi ưu đãi/khuyến mãi) > System scenarios.
   - scn-thanks / scn-farewell tự động nhường khi câu chứa câu hỏi, chỉ đường, dịch vụ hoặc đánh giá.
   - LLM generator nhận allow_fast_path=False để không bao giờ cướp ngược truy vấn đã bypass.
5. Live RAG / DB / LLM
   - Quảng cáo tiện ích thay đổi -> tự động re-index ChromaDB.
   - Kịch bản bật/tắt -> đồng bộ tức thì vào RAM cache + invalidate knowledge cache.
   - Streaming RAG truyền đúng lang_code của lượt nói.
   - LLM ưu tiên dữ liệu sống từ [Hotel Knowledge Base (RAG)].
```

---

## 3. Danh Sách Thay Đổi Theo File

### Frontend
- `frontend/src/utils/robotFeedbackFlow.js`: thêm `isExplicitFeedbackRequest`, bổ sung `'show_feedback'` vào `NON_COMPLETED_ACTIONS`.
- `frontend/src/utils/robotConversationGuards.js`: thêm `'show_feedback'` và `'feedback'` vào `blocksVoiceWayfinding`; thêm `shouldBlockChatForWorkflow` và `canDisplayWorkflowFeedback`.
- `frontend/src/utils/workflowParallelRun.js`: mở rộng `guestTalkEndIntent` (thêm intent `'feedback'` và phủ toàn bộ câu từ chối hợp lệ từ `isNoFurtherHelpOrThankYou`); cập nhật `guestTalkExit` hỗ trợ cả `FEEDBACK` lẫn `SHOW(UI_RATING)` và mở feedback ngay khi `intent === 'feedback'`.
- `frontend/src/hooks/useWorkflowRunner.js`: xóa danh sách `farewellKeywords` trùng lặp, dùng chung `guestTalkEndIntent`.
- `frontend/src/pages/robot/RobotScreenPage.jsx`:
  - Áp dụng `canDisplayWorkflowFeedback` cho `canRunFeedback` và `showWorkflowFeedback`.
  - Áp dụng `shouldBlockChatForWorkflow` để chặn chat mic, auto-listen, Semantic Silence Debounce, `resumeMicAfterRouteSpeech`, `handleStopTalkAndProcess`, và hủy request trễ khi bước non-chat hoạt động.
  - Bổ sung `isFeedbackModalOpen` vào trạng thái bận của workflow silence timer, `parallelRun`, mic guard và speech processing guard.
  - Xử lý nhất quán `intent === 'feedback'`, `isExplicitFeedbackRequest`, và `chatRes.action === 'show_feedback'` / `chatRes.trigger_menu === 'feedback'`.

### Backend
- `backend/app/services/ai/concierge_router_nodes.py`: thêm `is_explicit_feedback_request`, cập nhật `_BARE_NO_MORE_HELP_RE` (bổ sung *"không cần hỗ trợ"*), trả `action: "show_feedback"` + `trigger_menu: "feedback"`, thêm `"show_feedback"` vào `_FOLLOWUP_SKIP_ACTIONS`.
- `backend/app/services/ai/scenario_matcher.py`: bypass `scn-thanks` / `scn-farewell` khi câu chứa ý định hỏi thông tin, chỉ đường, dịch vụ hoặc đánh giá.
- `backend/app/services/ai/scenario_service.py`: thêm tham số `custom_only` cho `match_fast_path`; sửa `update_scenario` đồng bộ RAM cache khi bật/tắt `is_active`.
- `backend/app/services/rag/facility_ads_sync.py`: tách câu hỏi vận hành (giờ mở cửa, giá, miễn phí) khỏi `match_facility_ads_fast_path`; gọi `obsidian_service.sync_vault_to_chroma` khi đồng bộ quảng cáo làm thay đổi vault.
- `backend/app/services/ai/ollama_fast_path.py`: kiểm tra kịch bản custom của Admin (`custom_only=True`) trước Facility Ads Fast-Path.
- `backend/app/services/ai/ollama_service.py` & `backend/app/services/ai/concierge_graph.py`: thêm tham số `allow_fast_path=False` tại `generator_node`.
- `backend/app/services/ai/ai_chat_service.py`: không cache Redis và không bật map cho `show_feedback`; xóa `sightseeing_taxi_offer` cũ khi có `pending_intent`.
- `backend/app/services/ai/ai_chat_stream.py`: hợp nhất dùng `fast_path_node`, forward đầy đủ metadata (`trigger_menu`, `trigger_video_call`, `advertisement`, `target_room_number`), truyền `lang_code` cho `retrieval_node`, và truyền `allow_fast_path=False` cho LLM stream.
- `backend/app/services/ai/llm_prompt_helpers.py`: bổ sung quy tắc ưu tiên nguồn dữ liệu `[Hotel Knowledge Base (RAG)]` trong system prompt VI/EN.

### Unit Tests Đã Bổ Sung
- `frontend/src/utils/robotConversationGuards.test.js`
- `frontend/src/utils/__tests__/workflowExecution.test.js`
- `backend/tests/test_conversational_continuation.py`

---

## 4. Kiểm Chứng Hành Vi Khi Cùng 1 Workflow Chạy và Khách Nói Đúng Từ Khóa

| Tình huống trong cùng 1 Workflow | Khách nói từ khóa | Kết quả sau khi đồng bộ |
| --- | --- | --- |
| Đang ở bước `COMMUNICATE` có nối bước `FEEDBACK` (hoặc `SHOW(UI_RATING)`), chưa đặt dịch vụ phòng | *"Mở bảng đánh giá"*, *"Tôi muốn đánh giá"*, *"Chấm điểm"*, *"Feedback"* | `guestTalkEndIntent` trả `'feedback'` -> `guestTalkExit` duyệt `approvedFeedbackStepId` -> chuyển thẳng sang bước `FEEDBACK` và **hiển thị bảng đánh giá** ngay trên màn hình (không bị backend Fast-Path cướp). |
| Đang ở bước `COMMUNICATE` không nối bước `FEEDBACK` ngay sau đó | *"Mở bảng đánh giá"*, *"Chấm điểm"* | Mở `RobotQuickFeedbackModal` trực tiếp; timer im lặng của workflow tạm dừng (`isFeedbackModalOpen` được tính là bận) nên không tự đóng modal. |
| Đang ở bước `COMMUNICATE` có nối `FEEDBACK` (kịch bản song song), chưa đặt dịch vụ phòng | *"Không cần hỗ trợ nữa ạ"*, *"Thôi ạ"*, *"Cảm ơn em"* | `guestTalkEndIntent` bắt trọn -> đi nhánh `SKIP_FEEDBACK` + chào tạm biệt gọn gàng, không rò xuống backend `_BARE_NO_MORE_HELP_RE` để đọc mời đánh giá suông. |
| Đang ở bước `COMMUNICATE` có nối `FEEDBACK`, đã hoàn tất dịch vụ phòng | *"Không cần hỗ trợ nữa ạ"*, *"Cảm ơn em"* | `guestTalkEndIntent` trả `'done'` + `completedRoomService=true` -> chuyển sang bước `FEEDBACK` và **hiển thị bảng đánh giá**. |
| Đã vào bước `FEEDBACK` (hoặc bước `FEEDBACK` nối trực tiếp sau `GREET`/`CHOICE`/`SPEAK`) | Nói bất kỳ từ khóa nào (*"hồ bơi ở đâu"*, *"gọi món"*, *"đánh giá"*) | `canDisplayWorkflowFeedback` trả `true` nên bảng đánh giá hiển thị đầy đủ; `shouldBlockChatForWorkflow` chặn hoàn toàn mic chat, debounce và Fast-Path nên không bị mở map/menu đè lên. |
| Đang ở bước `CHOICE` hoặc `LISTEN` | Nói đúng từ khóa lựa chọn trong bước `CHOICE` | Mic của `useWorkflowRunner` nhận trọn `transcript` (Semantic Silence Debounce bị khóa bởi `!isChatBlockedByWorkflow`, không còn gọi `resetTranscript()` làm mất câu nói) -> rẽ đúng nhánh `OUTCOME.CHOSEN`, không gọi chat Fast-Path. |
| Đang ở bước `COMMUNICATE` và nói câu ghép | *"Cảm ơn, cho hỏi hồ bơi ở đâu?"* hoặc *"Cảm ơn, cho tôi đánh giá"* | `scn-thanks` tự động bypass -> câu hỏi hồ bơi mở đúng chỉ đường tầng 5; câu đánh giá chuyển thẳng sang bước/bảng đánh giá. |
| Hỏi giờ mở cửa/giá của tiện ích đang có quảng cáo (Spa, Sky Bar, Gym) | *"Spa mở cửa mấy giờ?"*, *"Spa giá bao nhiêu?"* | Facility Ads Fast-Path bỏ qua -> trả lời đúng theo kịch bản Admin hoặc dữ liệu RAG/DB mới nhất. |
| Lặp lại vòng 2 trên cùng 1 Workflow | Khách mới vào `SHOW(AD) -> GREET -> COMMUNICATE -> FEEDBACK` | `closeWorkflowTalk` dọn sạch `workflowTalkRef` sau vòng 1; vòng 2 khởi tạo phiên sạch, mọi từ khóa hoạt động y hệt vòng 1. |

---

## 5. Kết Quả Kiểm Thử Tự Động

- **Frontend Vitest (`npm --prefix frontend run test -- --run`):** 26/26 files, **181/181 tests passed**.
- **Frontend Production Build (`npm --prefix frontend run build`):** 1738 modules built, exit code `0`.
- **Backend Tracked Pytest (`backend/tests/`):** **145 passed**.
- **Robot Pytest (`robot/tests/`):** **107 passed, 3 subtests passed**.
