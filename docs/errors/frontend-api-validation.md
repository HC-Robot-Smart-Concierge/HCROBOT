# Lỗi từ lớp gọi API và kiểm tra dữ liệu (dùng chung nhiều màn hình)

Danh sách tự trích từ mã nguồn frontend. `{...}` là phần thay bằng giá trị thật lúc chạy; `[backend detail / err.message]` nghĩa là màn hình hiện câu lỗi backend trả về (xem `backend.md`), câu phía sau là câu dự phòng khi backend không gửi lý do.

## Gọi API (services) (65)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Lỗi tải danh sách quảng cáo: {res.statusText} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:12` |
| 2 | Lỗi tải quảng cáo active: {res.statusText} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:28` |
| 3 | Unable to save advertisement settings | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:58` |
| 4 | [backend detail / err.message] Lỗi khi upload quảng cáo | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:75` |
| 5 | [backend detail / err.message] Lỗi khi tạo quảng cáo | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:96` |
| 6 | [backend detail / err.message] Lỗi khi cập nhật quảng cáo | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:117` |
| 7 | [backend detail / err.message] Lỗi khi xóa quảng cáo | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:137` |
| 8 | [backend detail / err.message] Lỗi khi đẩy quảng cáo xuống robot | Lỗi khi gọi/xử lý (hiện qua catch) | `services/advertisementApi.js:157` |
| 9 | Could not check the guest command | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:84` |
| 10 | Could not load service recommendations ({response.status}) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:99` |
| 11 | HTTP error! status: {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:160`, `services/conciergeApi.js:22`, `services/departmentApi.js:24` (+4) |
| 12 | Server returned status {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:260` |
| 13 | HTTP error {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:524` |
| 14 | [backend detail / err.message] HTTP error {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:569`, `services/operationsApi.js:1041` |
| 15 | Missing feedback ID from server | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:572` |
| 16 | HTTP {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/aiApi.js:670`, `services/robotRunApi.js:9` |
| 17 | [backend detail / err.message] Đồng bộ thất bại (mã lỗi: {response.status}) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/conciergeApi.js:123` |
| 18 | Upload recording failed! status: {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/conciergeApi.js:153` |
| 19 | (thông điệp động: errorDetail) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/departmentApi.js:56`, `services/staffApi.js:56` |
| 20 | Không thể tải cấu hình bản đồ tầng ({res.status}) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/guestMapApi.js:131` |
| 21 | Lưu cấu hình bản đồ thất bại ({res.status}) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/guestMapApi.js:151` |
| 22 | Tải ảnh bản đồ thất bại ({res.status}) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/guestMapApi.js:175` |
| 23 | Khôi phục bản đồ mặc định thất bại ({res.status}) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/guestMapApi.js:191` |
| 24 | Invalid coordinate at point index {i}: ({p.x}, {p.y}) | Kiểm tra dữ liệu | `services/indoorNavigation/routeValidator.js:167` |
| 25 | [backend detail / err.message] Upload thất bại với status: {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/knowledgeApi.js:164` |
| 26 | [backend detail / err.message] Xóa file thất bại với status: {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/knowledgeApi.js:200` |
| 27 | Failed to fetch facilities from Knowledge Base ({response.status}) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/knowledgeApi.js:232` |
| 28 | [backend detail / err.message] HTTP error! status: {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:120` |
| 29 | Unable to create maintenance request | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:354` |
| 30 | Could not update repair priority | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:377` |
| 31 | Room verification was not confirmed | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:953` |
| 32 | Could not check the verified room session | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:962` |
| 33 | [backend detail / err.message] Lỗi khi thực hiện Check-in. | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:985` |
| 34 | [backend detail / err.message] Lỗi khi thực hiện Check-out. | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:1002` |
| 35 | [backend detail / err.message] Lỗi khi đồng bộ phòng từ file RAG. | Lỗi khi gọi/xử lý (hiện qua catch) | `services/operationsApi.js:1019` |
| 36 | HTTP error! status: {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:23` |
| 37 | [backend detail / err.message] Lỗi khi tải danh sách kịch bản: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:27` |
| 38 | [backend detail / err.message] Lỗi khi lấy chi tiết kịch bản: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:42` |
| 39 | [backend detail / err.message] HTTP error! status: {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:60` |
| 40 | [backend detail / err.message] Lỗi khi tạo kịch bản: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:64` |
| 41 | [backend detail / err.message] Lỗi khi cập nhật kịch bản: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:86` |
| 42 | [backend detail / err.message] Lỗi khi xóa kịch bản: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:105` |
| 43 | [backend detail / err.message] Lỗi khi tải lại cache kịch bản: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:123` |
| 44 | [backend detail / err.message] Lỗi khi sinh giọng nói: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:142` |
| 45 | [backend detail / err.message] Lỗi khi đồng bộ tất cả giọng nói: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:161` |
| 46 | [backend detail / err.message] Lỗi khi kiểm tra audio: {error.message} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/scenariosApi.js:176` |
| 47 | (thông điệp động: detail) | Lỗi khi gọi/xử lý (hiện qua catch) | `services/taxiApi.js:30` |
| 48 | Không thể tải danh sách Waypoints | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:19` |
| 49 | Could not load saved guest scenario edits. | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:79` |
| 50 | Không thể tải chi tiết Workflow | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:98` |
| 51 | Lỗi khi lưu Workflow | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:115` |
| 52 | Không xem được lịch dự kiến | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:147` |
| 53 | Không thể tải danh sách Vùng Chức Năng | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:314` |
| 54 | Phiên đăng nhập không có quyền xem bản đồ. Đăng nhập lại bằng tài khoản quản trị. | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:324` |
| 55 | Backend trả lỗi {res.status} khi tải danh sách bản đồ. | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:326` |
| 56 | File PGM không hợp lệ | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:356` |
| 57 | Không tải được ảnh bản đồ "{mapId}" | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:380` |
| 58 | Lỗi khi cập nhật Vùng Chức Năng | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:406` |
| 59 | Không thể tải bản đồ | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:444` |
| 60 | Không thể thay đổi trạng thái khóa bản đồ | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:457` |
| 61 | Không thể tải dữ liệu bản đồ hiện tại | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:466` |
| 62 | Không thể lấy danh sách bản đồ đã lưu | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:492` |
| 63 | Backend chưa xác nhận xóa trên Supabase. Kiểm tra phiên bản backend. | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:505` |
| 64 | [backend detail / err.message] | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowApi.js:517` |
| 65 | HTTP {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `services/workflowSimulationApi.js:16` |

## Kiểm tra dữ liệu (utils) (27)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | (thông điệp động: structureError) | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/adminCatalogDocument.js:102` |
| 2 | Enter Yes or No for {label}. / Nhập Có hoặc Không cho trường {label}. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/adminCatalogDocument.js:115` |
| 3 | Enter a number for {label}. / Nhập số cho trường {label}. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/adminCatalogDocument.js:119` |
| 4 | Map {mapId} còn bước Đi theo tuyến chưa được gán. Gán đủ tuyến trước khi chạy. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:39` |
| 5 | (thông điệp động: error) | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:43` |
| 6 | Workflow cần ít nhất một bước di chuyển. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:46` |
| 7 | Các bước di chuyển phải dùng cùng bản đồ đang mở. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:47` |
| 8 | Chọn bước Đi theo tuyến cần cấu hình. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:53` |
| 9 | Tuyến tối đa 200 điểm, cần chừa một điểm để quay về điểm đầu. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:85` |
| 10 | Tuyến tối đa 200 điểm. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:92` |
| 11 | Chặng cần chèn điểm đã thay đổi. Chọn lại chặng trên bản đồ. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:94` |
| 12 | Nhập tên tuyến đường. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:141` |
| 13 | Tuyến cần gắn với bản đồ hợp lệ. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:142` |
| 14 | Chọn từ 2 đến 200 điểm cho tuyến. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:143` |
| 15 | Tọa độ tuyến không hợp lệ. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:144` |
| 16 | Mở Khu vực của robot và chọn bản đồ có đủ tuyến trước khi mô phỏng. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:177` |
| 17 | Tuyến chưa được gán hoặc không còn khả dụng. Cấu hình tuyến trong Khu vực của robot. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:183` |
| 18 | Tuyến phải thuộc bản đồ đang mở. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:184` |
| 19 | Số vòng của tuyến phải từ 1 đến 100. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:186` |
| 20 | Workflow sau khi mở tuyến vượt 2000 bước. Giảm số vòng. | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/physicalMapRoute.js:195` |
| 21 | [backend detail / err.message] HTTP error! status: {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/robotVoiceServiceDispatch.js:52` |
| 22 | Invalid feedback rating | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/workflowFeedback.js:26` |
| 23 | [backend detail / err.message] Request failed: | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/workflowGuestRequest.js:155` |
| 24 | Missing request ID | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/workflowGuestRequest.js:157` |
| 25 | Unknown service | Lỗi khi gọi/xử lý (hiện qua catch) | `utils/workflowGuestRequest.js:269` |
| 26 | Thời gian chờ phải lớn hơn 0 và không quá 3600 giây. | Kiểm tra dữ liệu | `utils/workflowStepSetup.js:10` |
| 27 | Nhập nội dung cần phát. | Kiểm tra dữ liệu | `utils/workflowStepSetup.js:35` |
