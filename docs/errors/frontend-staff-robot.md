# Lỗi hiển thị ở Dashboard, Nhân viên, Màn hình robot, Khách, Đăng nhập

Danh sách tự trích từ mã nguồn frontend. `{...}` là phần thay bằng giá trị thật lúc chạy; `[backend detail / err.message]` nghĩa là màn hình hiện câu lỗi backend trả về (xem `backend.md`), câu phía sau là câu dự phòng khi backend không gửi lý do.

## Context (3)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | useAuth must be used within an AuthProvider | Lỗi khi gọi/xử lý (hiện qua catch) | `context/AuthContext.jsx:362` |
| 2 | useLanguage must be used within a LanguageProvider | Lỗi khi gọi/xử lý (hiện qua catch) | `context/LanguageContext.jsx:1555` |
| 3 | useNotifications must be used within a NotificationProvider | Lỗi khi gọi/xử lý (hiện qua catch) | `context/NotificationContext.jsx:139` |

## Dashboard phòng ban (17)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Không tải được danh sách phiếu. / Could not load requests. | Ô báo lỗi trên form | `components/dashboard/CatalogRequestHistory.jsx:23` |
| 2 | Đã tiếp nhận báo cáo đồ thất lạc {0} và bắt đầu xác minh/tìm kiếm | Chữ báo lỗi trên giao diện | `pages/dashboard/BellServicesDashboard.jsx:206` |
| 3 | Đã hoàn tất tìm kiếm & trao trả đồ thất lạc ({0}) | Chữ báo lỗi trên giao diện | `pages/dashboard/BellServicesDashboard.jsx:221` |
| 4 | Không tải được dữ liệu mới. Đang hiển thị lần cập nhật gần nhất. | Chữ báo lỗi trên giao diện | `pages/dashboard/BellServicesDashboard.jsx:296` |
| 5 | Đang tìm kiếm và đối chiếu sổ đồ thất lạc | Chữ báo lỗi trên giao diện | `pages/dashboard/BellServicesDashboard.jsx:476` |
| 6 | Tiếp nhận báo cáo đồ thất lạc | Chữ báo lỗi trên giao diện | `pages/dashboard/BellServicesDashboard.jsx:557` |
| 7 | Không thể cập nhật yêu cầu. Vui lòng thử lại. | Chữ báo lỗi trên giao diện | `pages/dashboard/ConciergeDashboard.jsx:414`, `pages/dashboard/MaintenanceDashboard.jsx:73`, `pages/dashboard/StaffOverviewDashboard.jsx:144` |
| 8 | Không thể cập nhật đơn #{0}: {1} | Chữ báo lỗi trên giao diện | `pages/dashboard/KitchenDashboard.jsx:168` |
| 9 | Không thể hoàn tất đơn #{0}: {1} | Chữ báo lỗi trên giao diện | `pages/dashboard/KitchenDashboard.jsx:225` |
| 10 | Không thể từ chối đơn #{0}: {1} | Chữ báo lỗi trên giao diện | `pages/dashboard/KitchenDashboard.jsx:248` |
| 11 | Update failed | Lỗi khi gọi/xử lý (hiện qua catch) | `pages/dashboard/MaintenanceDashboard.jsx:64` |
| 12 | Không cập nhật được mức ưu tiên. Vui lòng làm mới và thử lại. | Chữ báo lỗi trên giao diện | `pages/dashboard/MaintenanceDashboard.jsx:88` |
| 13 | Không thể tải danh sách phòng | Chữ báo lỗi trên giao diện | `pages/dashboard/ReceptionDashboard.jsx:211` |
| 14 | Lỗi khi check-in. | Chữ báo lỗi trên giao diện | `pages/dashboard/ReceptionDashboard.jsx:385` |
| 15 | Lỗi khi check-out. | Chữ báo lỗi trên giao diện | `pages/dashboard/ReceptionDashboard.jsx:401` |
| 16 | Lỗi khi đồng bộ phòng từ RAG | Chữ báo lỗi trên giao diện | `pages/dashboard/ReceptionDashboard.jsx:450` |
| 17 | Không thể từ chối yêu cầu #{0}: {1} | Chữ báo lỗi trên giao diện | `pages/dashboard/RoomServiceDashboard.jsx:190` |

## Hook (giọng nói, camera, escort…) (7)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Could not load service options | Lỗi khi gọi/xử lý (hiện qua catch) | `hooks/useGuestServiceOptions.js:10` |
| 2 | Trinh duyet khong ho tro navigator.mediaDevices.getUserMedia | Lỗi khi gọi/xử lý (hiện qua catch) | `hooks/useKioskStreamBroadcaster.js:74` |
| 3 | Khong the khoi dong Camera | Ô báo lỗi trên form | `hooks/useKioskStreamBroadcaster.js:117` |
| 4 | No live Pi frame | Lỗi khi gọi/xử lý (hiện qua catch) | `hooks/usePiGuestFace.js:89` |
| 5 | HTTP {res.status} | Lỗi khi gọi/xử lý (hiện qua catch) | `hooks/useRobotBattery.js:23` |
| 6 | (thông điệp động: failureMessage(lang, error)) | Ô báo lỗi trên form | `hooks/useSpeechSynthesis.js:368` |
| 7 | (thông điệp động: failureMessage(stream.language, error)) | Ô báo lỗi trên form | `hooks/useSpeechSynthesis.js:408` |

## Màn hình robot (10)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | (thông điệp động: true) | Ô báo lỗi trên form | `components/robot/CameraPreview.jsx:647`, `components/robot/RobotQuickFeedbackModal.jsx:125`, `pages/robot/WorkflowSimulationScreen.jsx:86` |
| 2 | Please select an issue / Vui lòng chọn sự cố | Dòng trạng thái | `components/robot/RobotMaintenanceMenuScreen.jsx:290` |
| 3 | Vui lòng xác thực phòng trước khi gửi yêu cầu. | Dòng trạng thái | `components/robot/RobotTaxiModal.jsx:254` |
| 4 | Missing request ID | Lỗi khi gọi/xử lý (hiện qua catch) | `components/robot/RobotTaxiModal.jsx:268` |
| 5 | Chưa gửi được yêu cầu. Quý khách vui lòng thử lại. | Dòng trạng thái | `components/robot/RobotTaxiModal.jsx:279` |
| 6 | Quý khách đã nhập sai mã PIN 5 lần. Hệ thống tạm khóa 1 phút. Quý khách vui lòng thử lại sau ({remainingSec}s). | Dòng trạng thái | `components/robot/RoomPinModal.jsx:105` |
| 7 | Quý khách đã nhập sai mã PIN 5 lần. Hệ thống tạm khóa 1 phút. Quý khách vui lòng thử lại sau ({next}s). | Dòng trạng thái | `components/robot/RoomPinModal.jsx:123` |
| 8 | Phòng chưa làm thủ tục nhận phòng. Đang chuyển tới quầy Lễ tân... | Dòng trạng thái | `components/robot/RoomPinModal.jsx:223` |
| 9 | Quý khách đã nhập sai mã PIN 5 lần. Hệ thống tạm khóa 1 phút. Quý khách vui lòng thử lại sau ({PIN_LOCKOUT_DURATION_SEC}s). | Dòng trạng thái | `components/robot/RoomPinModal.jsx:243` |
| 10 | Mật khẩu không chính xác! Vui lòng thử lại. | Ô báo lỗi trên form | `pages/robot/RobotScreenPage.jsx:4162` |

## Nhân viên (Staff) (3)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Đơn đã gửi sang Bếp. Chỉ nhân viên Bếp mới có quyền nhận nấu món! | Chữ báo lỗi trên giao diện | `pages/staff/MyTasksPage.jsx:1066`, `pages/staff/RequestsPage.jsx:1061` |
| 2 | Không thể cập nhật yêu cầu. Vui lòng thử lại. | Chữ báo lỗi trên giao diện | `pages/staff/RequestsPage.jsx:655` |
| 3 | Hãy thử đổi bộ lọc tìm kiếm hoặc bộ phận. | Chữ báo lỗi trên giao diện | `pages/staff/RequestsPage.jsx:813` |

## Thành phần dùng chung (2)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Vui lòng nhập tiêu đề yêu cầu. | Dòng trạng thái | `components/common/QuickRequestModal.jsx:28` |
| 2 | Không thể tạo yêu cầu. Vui lòng kiểm tra lại kết nối backend. | Dòng trạng thái | `components/common/QuickRequestModal.jsx:94` |

## Video call (3)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | Quyền Micro hoặc Camera chưa được cấp. Hãy kiểm tra cài đặt trình duyệt trên thiết bị (biểu tượng ổ khóa/Cài đặt Safari) để Cho phép Micro & Camera. | Dòng trạng thái | `components/video/MessengerVideoCallModal.jsx:324` |
| 2 | Camera hoặc Micro đang bị ứng dụng khác chiếm giữ. Hệ thống tự động chuyển sang luồng đàm thoại dự phòng. | Dòng trạng thái | `components/video/MessengerVideoCallModal.jsx:326` |
| 3 | [backend detail / err.message] Không thể thiết lập cuộc gọi | Dòng trạng thái | `components/video/MessengerVideoCallModal.jsx:1423` |

## Đăng nhập (2)

| # | Thông điệp | Loại | Vị trí |
|---|---|---|---|
| 1 | (thông điệp động: copy.missingFields) | Dòng trạng thái | `pages/auth/LoginPage.jsx:79` |
| 2 | (thông điệp động: resolveLoginError(result)) | Dòng trạng thái | `pages/auth/LoginPage.jsx:92` |
