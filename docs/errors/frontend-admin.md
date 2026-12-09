# Lỗi hiển thị ở trang Admin

Danh sách tự trích từ mã nguồn frontend. `{...}` là phần thay bằng giá trị thật lúc chạy; `[backend detail / err.message]` nghĩa là màn hình hiện câu lỗi backend trả về (xem `backend.md`), câu phía sau là câu dự phòng khi backend không gửi lý do.

## Admin · Khu vực robot làm việc (28)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | [backend detail / err.message] | Ô báo lỗi trên form | `pages/admin/tabs/AdminPhysicalMapTab.jsx:644` |
| 2 | (thông điệp động: errors.join(' · ')) | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:1330` |
| 3 | Nhập tên cho phòng trước khi lưu. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:1433` |
| 4 | Chưa kết nối Nav2. Bật Nav2 với map này trước. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3006` |
| 5 | Bật Navigation với đúng map đang chọn trước khi đặt vị trí. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3008` |
| 6 | Không gửi được vị trí tới AMCL. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3019` |
| 7 | Bản đồ hoặc kết nối đã thay đổi. Hãy chọn lại endpoint. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3062` |
| 8 | (thông điệp động: current.endpointNavigationLock) | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3064` |
| 9 | (thông điệp động: zoneReason) | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3068` |
| 10 | (thông điệp động: blocking) | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3083` |
| 11 | Đã huỷ: endpoint quá sát vật cản ({cm} cm). Dời endpoint ra cách tường ≥ 25 cm (vòng tròn vàng trên map). | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3095` |
| 12 | Workflow xe thật đang điều khiển robot. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhysicalMapTab.jsx:3099` |
| 13 | Workflow không còn tồn tại. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:85` |
| 14 | Bật workflow trước khi bắt đầu. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:94` |
| 15 | Lưu gán tuyến đang chỉnh trước khi bật workflow. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:104` |
| 16 | Kích hoạt workflow trên xe thật trước khi bắt đầu. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:113` |
| 17 | Tuyến đang sửa thuộc map khác. Tạo hoặc chọn tuyến trên map hiện tại. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:203` |
| 18 | Chọn lại workflow và bước cần cấu hình. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:204` |
| 19 | Số vòng của tuyến phải từ 1 đến 100. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:206` |
| 20 | Chưa lưu được tuyến. {invalid} | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:210` |
| 21 | Chặng quay về điểm đầu khi lặp · {error} | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:213` |
| 22 | [backend detail / err.message] Đã lưu tuyến nhưng chưa gán vào workflow: {err.message} | Dòng trạng thái | `pages/admin/tabs/PhysicalMapRoutePlanner.jsx:235` |
| 23 | (thông điệp động: reason) | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/physicalMapNavigation.js:221` |
| 24 | Tọa độ endpoint không hợp lệ. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/physicalMapNavigation.js:222` |
| 25 | Endpoint nằm ngoài bản đồ đang chọn. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/physicalMapNavigation.js:225` |
| 26 | Costmap chưa ở hệ tọa độ map. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/physicalMapNavigation.js:228` |
| 27 | Endpoint nằm trong vật cản, vùng cấm hoặc vùng chưa đi được. Chọn điểm trống khác. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/physicalMapNavigation.js:238` |
| 28 | Mất kết nối khi gửi endpoint tới Nav2. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/physicalMapNavigation.js:242` |

## Admin · Khác (88)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | (thông điệp động: piRequestErrorMessage(err, piIp)) | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/lidarConnectionHelpers.js:33` |
| 2 | [backend detail / err.message] | Lỗi khi gọi/xử lý (hiện qua catch), Ô báo lỗi trên form | `pages/admin/lidarConnectionHelpers.js:38`, `pages/admin/tabs/AdminKnowledgePage.jsx:477` |
| 3 | Không thể tải danh sách quảng cáo | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminAdvertisementsTab.jsx:223` |
| 4 | adsPlaybackLoadError | Ô báo lỗi trên form | `pages/admin/tabs/AdminAdvertisementsTab.jsx:230` |
| 5 | adsPlaybackSaveError | Ô báo lỗi trên form | `pages/admin/tabs/AdminAdvertisementsTab.jsx:249` |
| 6 | Tải lên thất bại: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminAdvertisementsTab.jsx:337` |
| 7 | Lỗi khi cập nhật: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminAdvertisementsTab.jsx:396`, `pages/admin/tabs/AdminDepartmentTab.jsx:200`, `pages/admin/tabs/AdminStaffTab.jsx:186` |
| 8 | Xóa thất bại: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminAdvertisementsTab.jsx:410` |
| 9 | Lỗi khi đẩy quảng cáo: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminAdvertisementsTab.jsx:420` |
| 10 | Chưa có quảng cáo nào phù hợp | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminAdvertisementsTab.jsx:652` |
| 11 | Tải lên banner hình ảnh hoặc video khuyến mãi để màn hình Robot tự động trình chiếu khi không có khách tương tác. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminAdvertisementsTab.jsx:654` |
| 12 | WebRTC offer response status {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminCameraTab.jsx:153` |
| 13 | (thông điệp động: true) | Ô báo lỗi trên form | `pages/admin/tabs/AdminCameraTab.jsx:480`, `pages/admin/tabs/AdminKnowledgePage.jsx:322`, `pages/admin/tabs/AdminVideoCallsTab.jsx:257` |
| 14 | Không thể kết nối Camera | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminCameraTab.jsx:751` |
| 15 | Pi5 ngoại tuyến | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminCameraTab.jsx:781` |
| 16 | Không thể tải danh sách bộ phận | Thông báo nổi | `pages/admin/tabs/AdminDepartmentTab.jsx:149` |
| 17 | Vui lòng nhập tên bộ phận | Thông báo nổi | `pages/admin/tabs/AdminDepartmentTab.jsx:184` |
| 18 | [backend detail / err.message] Lỗi khi cập nhật: {msg} | Thông báo nổi | `pages/admin/tabs/AdminDepartmentTab.jsx:200`, `pages/admin/tabs/AdminStaffTab.jsx:186` |
| 19 | [backend detail / err.message] Lỗi khi tạo bộ phận: {msg} | Thông báo nổi | `pages/admin/tabs/AdminDepartmentTab.jsx:233` |
| 20 | Lỗi khi tạo bộ phận: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminDepartmentTab.jsx:233` |
| 21 | [backend detail / err.message] Lỗi khi vô hiệu hóa: {msg} | Thông báo nổi | `pages/admin/tabs/AdminDepartmentTab.jsx:249` |
| 22 | Lỗi khi vô hiệu hóa: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminDepartmentTab.jsx:249` |
| 23 | Không tìm thấy bộ phận phù hợp. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminDepartmentTab.jsx:371` |
| 24 | Không thể lưu cài đặt giọng nói. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:292` |
| 25 | (thông điệp động: 'sync_failed') | Dòng trạng thái | `pages/admin/tabs/AdminKnowledgePage.jsx:333` |
| 26 | Không thể đồng bộ tri thức. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:381` |
| 27 | Không thể tải tài liệu lên. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:430` |
| 28 | Could not save the catalog. / Không thể lưu danh mục. | Ô báo lỗi trên form | `pages/admin/tabs/AdminKnowledgePage.jsx:500` |
| 29 | Không thể lưu tài liệu. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:525` |
| 30 | Could not delete the selected item. / Không thể xóa mục đã chọn. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:559` |
| 31 | Không thể làm mới kịch bản. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:624` |
| 32 | Could not generate audio. / Không thể tạo âm thanh. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:639` |
| 33 | Could not sync audio. / Không thể đồng bộ âm thanh. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:652` |
| 34 | Không thể lưu kịch bản. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:783` |
| 35 | Request rejected. / Đã từ chối phiếu. | Thông báo nổi | `pages/admin/tabs/AdminKnowledgePage.jsx:878` |
| 36 | Chưa có file tài liệu nào trong Vault. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminKnowledgePage.jsx:1319` |
| 37 | Chưa có kịch bản nào phù hợp với bộ lọc. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminKnowledgePage.jsx:1497` |
| 38 | Chưa có phiên hội thoại AI nào | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminLogsAuditAndChatViews.jsx:79` |
| 39 | Chưa có tin nhắn nào trong phiên này | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminLogsAuditAndChatViews.jsx:260` |
| 40 | (thông điệp động: !succeeded) | Ô báo lỗi trên form | `pages/admin/tabs/AdminLogsTab.jsx:300` |
| 41 | HTTP {response.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminLogsTab.jsx:414` |
| 42 | LỖI HỆ THỐNG | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminLogsTab.jsx:594` |
| 43 | lỗi | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminLogsTab.jsx:597` |
| 44 | Không có nhật ký nào phù hợp với bộ lọc | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminLogsTab.jsx:747` |
| 45 | Không có bản ghi liên kết | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminLogsTab.jsx:981` |
| 46 | Lỗi cập nhật trạng thái phiếu. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminOperationsTab.jsx:171` |
| 47 | Lỗi khi cập nhật phiếu. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminOperationsTab.jsx:219` |
| 48 | Vui lòng nhập đầy đủ tiêu đề và số phòng/vị trí! | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminOperationsTab.jsx:226` |
| 49 | Lỗi khi phát lệnh điều phối. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminOperationsTab.jsx:248` |
| 50 | Không tìm thấy phiếu yêu cầu nào | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminOperationsTab.jsx:348` |
| 51 | Hãy thử đổi bộ lọc tìm kiếm hoặc bộ phận. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminOperationsTab.jsx:349` |
| 52 | Pi 5 WebRTC server returned status {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/AdminPhoneCameraTab.jsx:333` |
| 53 | (thông điệp động: { msg, isError }) | Thông báo nổi | `pages/admin/tabs/AdminRobotManagementTab.jsx:156` |
| 54 | Không thể tải danh sách nhân sự | Thông báo nổi | `pages/admin/tabs/AdminStaffTab.jsx:117` |
| 55 | Vui lòng nhập họ và tên nhân viên | Thông báo nổi | `pages/admin/tabs/AdminStaffTab.jsx:198` |
| 56 | Vui lòng nhập tên đăng nhập | Thông báo nổi | `pages/admin/tabs/AdminStaffTab.jsx:202` |
| 57 | [backend detail / err.message] Lỗi khi tạo nhân sự: {msg} | Thông báo nổi | `pages/admin/tabs/AdminStaffTab.jsx:239` |
| 58 | Lỗi khi tạo nhân sự: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminStaffTab.jsx:239` |
| 59 | Không thể xóa tài khoản quản trị hiện tại đang đăng nhập! | Thông báo nổi | `pages/admin/tabs/AdminStaffTab.jsx:253` |
| 60 | [backend detail / err.message] Lỗi khi xóa: {msg} | Thông báo nổi | `pages/admin/tabs/AdminStaffTab.jsx:265` |
| 61 | Lỗi khi xóa: {msg} | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminStaffTab.jsx:265` |
| 62 | Không tìm thấy nhân sự phù hợp. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/AdminStaffTab.jsx:425` |
| 63 | Không thể tải danh sách Workflows, Waypoints hoặc Vùng Chức Năng | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:282` |
| 64 | [backend detail / err.message] Lỗi khi xóa bản đồ: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:343` |
| 65 | [backend detail / err.message] Lỗi khi quét 360: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:361` |
| 66 | Vui lòng nhập tên Endpoint | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:462` |
| 67 | [backend detail / err.message] Lỗi khi lưu Endpoint: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:492` |
| 68 | [backend detail / err.message] Lỗi khi xóa Endpoint: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:515` |
| 69 | Vui lòng nhập tên Vùng Chức Năng | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:570` |
| 70 | [backend detail / err.message] Lỗi khi lưu Vùng Chức Năng: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:605` |
| 71 | [backend detail / err.message] Lỗi khi xóa Vùng: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:618` |
| 72 | [backend detail / err.message] Lỗi khi lưu kịch bản: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:697` |
| 73 | Vui lòng nhập tên kịch bản mới | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:710` |
| 74 | [backend detail / err.message] Lỗi khi đổi tên kịch bản: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:722` |
| 75 | [backend detail / err.message] Lỗi khi tạo kịch bản mới: | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:741` |
| 76 | Kịch bản chưa có bước hành động nào để chạy | Thông báo nổi | `pages/admin/tabs/AdminUnifiedStudioTab.jsx:748` |
| 77 | {vi ? 'Không tải được workflow'}: {workflowResult.reason.message} | Kiểm tra dữ liệu | `pages/admin/tabs/AdminWorkflowTab.jsx:103` |
| 78 | {vi ? 'Không tải được điểm mốc'}: {waypointResult.reason.message} | Kiểm tra dữ liệu | `pages/admin/tabs/AdminWorkflowTab.jsx:105` |
| 79 | (thông điệp động: errors.join(' · ')) | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:108` |
| 80 | [backend detail / err.message] {vi ? 'Lỗi tải dữ liệu' : 'Fail}: {err.message} | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:110` |
| 81 | (thông điệp động: message) | Ô báo lỗi trên form | `pages/admin/tabs/AdminWorkflowTab.jsx:126` |
| 82 | [backend detail / err.message] Lỗi khi xóa: / Delete error: | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:177` |
| 83 | [backend detail / err.message] Lỗi cập nhật: / Update error: | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:189` |
| 84 | (thông điệp động: error) | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:195` |
| 85 | Chưa tải được nội dung kịch bản đã chỉnh sửa. | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:230` |
| 86 | [backend detail / err.message] {vi ? 'Không gửi được workflow'}: {err.message} | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:253` |
| 87 | [backend detail / err.message] {vi ? 'Không mở được sơ đồ work}: {err.message} | Thông báo nổi | `pages/admin/tabs/AdminWorkflowTab.jsx:261` |
| 88 | Local description SDP hop le la bat buoc | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/adminCameraHelpers.js:51` |

## Admin · Workflow (16)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Khi hết giờ | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/GuestScenarioEditor.jsx:179` |
| 2 | PIN sai | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/GuestScenarioEditor.jsx:223` |
| 3 | Thời gian chờ chọn (giây, 0 là dùng câu trả lời tự động) | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/GuestScenarioEditor.jsx:260` |
| 4 | (thông điệp động: true) | Ô báo lỗi trên form | `pages/admin/tabs/workflow/KioskMediaPromo.jsx:97` |
| 5 | Không tải được trạng thái màn hình. / Could not load screen status. | Ô báo lỗi trên form | `pages/admin/tabs/workflow/WorkflowRunsPanel.jsx:186` |
| 6 | Không dừng được workflow màn hình. / Could not stop screen workflow. | Ô báo lỗi trên form | `pages/admin/tabs/workflow/WorkflowRunsPanel.jsx:212` |
| 7 | Vui lòng nhập tên điểm. / Enter a waypoint name. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/workflow/WorkflowSimulatorStudio.jsx:773` |
| 8 | (thông điệp động: placementError) | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/tabs/workflow/WorkflowSimulatorStudio.jsx:775` |
| 9 | (thông điệp động: { type: 'error', message }) | Dòng trạng thái | `pages/admin/tabs/workflow/WorkflowSimulatorStudio.jsx:1375` |
| 10 | (thông điệp động: { type: 'error', message: stepValidation.error }) | Dòng trạng thái | `pages/admin/tabs/workflow/WorkflowSimulatorStudio.jsx:1496` |
| 11 | (thông điệp động: { type: 'error', message: placementError }) | Dòng trạng thái | `pages/admin/tabs/workflow/WorkflowSimulatorStudio.jsx:1644` |
| 12 | Chưa gửi được kịch bản tới robot | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/WorkflowSimulatorStudio.jsx:1791` |
| 13 | Xóa đỉnh này. Đa giác cần ít nhất 3 đỉnh. | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/WorkflowSimulatorStudio.jsx:3641` |
| 14 | Chưa nối | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/WorkflowStepBlock.jsx:28` |
| 15 | Hết giờ | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/canvas/WorkflowCanvas.jsx:100`, `pages/admin/tabs/workflow/canvas/WorkflowCanvasNodes.jsx:148` |
| 16 | Lỗi | Chữ báo lỗi trên giao diện | `pages/admin/tabs/workflow/canvas/WorkflowCanvasNodes.jsx:148` |

## Admin · Điều khiển robot / LiDAR (29)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Không gọi được Pi 5 (port 8000). | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:216` |
| 2 | HTTP {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/AdminLidarPage.jsx:322` |
| 3 | Lỗi cập nhật pin Pi 5: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:372` |
| 4 | Lỗi nạp bản đồ: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:394` |
| 5 | ROS 2/Foxglove khởi động quá thời gian chờ. Hãy kiểm tra log backend. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/AdminLidarPage.jsx:599` |
| 6 | Không bật được chế độ quét map: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:628` |
| 7 | Không bật được Navigation: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:655` |
| 8 | Lỗi khi xóa bản đồ: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:704` |
| 9 | Chưa kết nối tới Rosbridge ({0})! | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:728` |
| 10 | Lỗi khi khóa/mở bản đồ: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:731` |
| 11 | Không thể lưu khi đang NAVIGATION: đây là map tĩnh cũ. Hãy bấm \"1. BẮT ĐẦU QUÉT MAP\" trước. | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:749` |
| 12 | Bản đồ đã lưu trên máy này. Bạn có thể thử tải lại lên Supabase. | Ô báo lỗi trên form | `pages/admin/AdminLidarPage.jsx:813` |
| 13 | [backend detail / err.message] Chưa hoàn tất thiết lập bản đồ. | Ô báo lỗi trên form | `pages/admin/AdminLidarPage.jsx:837` |
| 14 | Chưa hoàn tất thiết lập bản đồ. | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:837` |
| 15 | Không tải được bản đồ lên Supabase. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/AdminLidarPage.jsx:916` |
| 16 | Lỗi kết nối: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:950` |
| 17 | [backend detail / err.message] | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/AdminLidarPage.jsx:971` |
| 18 | Lỗi khi xóa: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:977` |
| 19 | Backend chưa phản hồi yêu cầu tự quét sau 15 giây. Kiểm tra trạng thái ROS 2 trước khi thử lại. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/AdminLidarPage.jsx:1217` |
| 20 | [backend detail / err.message] Không bật được chế độ tự quét: {0} | Ô báo lỗi trên form | `pages/admin/AdminLidarPage.jsx:1244` |
| 21 | Không bật được chế độ tự quét: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1244` |
| 22 | Lỗi dừng tự quét: {0}. Bấm E-STOP nếu robot còn chạy! | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1275` |
| 23 | [backend detail / err.message] Could not save workflow. | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/admin/AdminLidarPage.jsx:1310` |
| 24 | Could not save workflow. | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1310` |
| 25 | Lỗi lưu workflow: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1314` |
| 26 | Lỗi thực thi: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1327` |
| 27 | Lỗi: {0} | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1371` |
| 28 | LiDAR đang quét tĩnh. Muốn mở rộng bản đồ khi robot chạy, encoder phải phát tick chuyển động; nếu robot đã chạy mà cảnh báo này vẫn còn thì dừng quét và kiểm tra encoder/odometry trước khi lưu. | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1733` |
| 29 | Đo sau cổng USB-C của Pi. Pin dự phòng giữ 5V tới lúc cắt nên không suy ra được % pin từ số đo này. | Chữ báo lỗi trên giao diện | `pages/admin/AdminLidarPage.jsx:1882` |
