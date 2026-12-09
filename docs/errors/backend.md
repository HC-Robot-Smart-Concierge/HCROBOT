# Lỗi backend có thể hiện lên frontend

Các câu `detail` trong `HTTPException` của backend. Frontend thường hiện nguyên câu này (qua `err.message` / `detail`). `{...}` là giá trị thật lúc chạy.

## 400 – Yêu cầu sai (35)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | Tệp tin tải lên rỗng | `api/v1/endpoints/advertisements.py:138` |
| 2 | File âm thanh rỗng | `api/v1/endpoints/ai.py:122` |
| 3 | Mật khẩu hiện tại không chính xác | `api/v1/endpoints/auth.py:349` |
| 4 | Định dạng ảnh không hợp lệ. Chỉ hỗ trợ PNG, JPG, WEBP. | `api/v1/endpoints/guest_maps.py:353` |
| 5 | Tệp tin tải lên rỗng. | `api/v1/endpoints/guest_maps.py:361` |
| 6 | Dung lượng ảnh vượt quá 15MB. | `api/v1/endpoints/guest_maps.py:363` |
| 7 | Tệp tải lên không phải ảnh hợp lệ. | `api/v1/endpoints/guest_maps.py:375` |
| 8 | Nội dung ảnh không khớp đuôi tệp. | `api/v1/endpoints/guest_maps.py:377` |
| 9 | Tên bản đồ không hợp lệ | `api/v1/endpoints/map_files.py:474` |
| 10 | (động: violation) | `api/v1/endpoints/map_waypoints.py:112` |
| 11 | (động: conflict) | `api/v1/endpoints/map_waypoints.py:163` |
| 12 | Không có thông tin cập nhật hợp lệ | `api/v1/endpoints/operations/admin_ops.py:329` |
| 13 | (động: str(exc)) | `api/v1/endpoints/operations/admin_ops.py:480`, `api/v1/endpoints/operations/robot_hardware.py:79` |
| 14 | (động: str(exc)) from exc await db.commit() | `api/v1/endpoints/operations/bell_services.py:172` |
| 15 | Cloudinary chưa được cấu hình (thiếu CLOUDINARY_CLOUD_NAME / API_KEY / API_SECRET trong .env). | `api/v1/endpoints/operations/concierge_recordings.py:224` |
| 16 | Định dạng file không hợp lệ, yêu cầu file video | `api/v1/endpoints/operations/concierge_recordings.py:311` |
| 17 | File video trống không có dữ liệu | `api/v1/endpoints/operations/concierge_recordings.py:315` |
| 18 | Tên món ăn không được để trống. | `api/v1/endpoints/operations/kitchen.py:72` |
| 19 | Tên thực đơn không được để trống. | `api/v1/endpoints/operations/kitchen_menus.py:127` |
| 20 | Vui lòng cung cấp food_item_id hoặc name của món ăn. | `api/v1/endpoints/operations/kitchen_menus.py:298` |
| 21 | duplicate | `api/v1/endpoints/operations/maintenance.py:155` |
| 22 | (động: str(exc)) from exc duplicate, bell_ticket, ticket_code = not created) | `api/v1/endpoints/operations/reception_rooms.py:141` |
| 23 | Mã PIN phòng không chính xác. Quý khách vui lòng thử lại sau. | `api/v1/endpoints/operations/reception_rooms.py:271` |
| 24 | Vui lòng nhập số CCCD / Hộ chiếu của khách để làm thủ tục nhận phòng. | `api/v1/endpoints/operations/reception_rooms.py:346` |
| 25 | Số CCCD / Hộ chiếu chỉ được chứa các chữ số (0-9). | `api/v1/endpoints/operations/reception_rooms.py:351` |
| 26 | Số CCCD / Hộ chiếu phải có ít nhất 4 chữ số để tạo mã PIN phòng. | `api/v1/endpoints/operations/reception_rooms.py:356` |
| 27 | Mã phòng ban (department_id) '{resolved_dept_id}' không tồn tại. Vui lòng chọn trong: DEP-ROOMSERVICE, DEP-BELL, DEP-TAXI, DEP-MAINTENANCE, DEP-RECEPTION, DEP-CONCIERGE, DEP-KITCHEN. | `api/v1/endpoints/operations/staff.py:46` |
| 28 | Tên đăng nhập '{username_clean}' đã tồn tại trong hệ thống. Vui lòng chọn tên khác. | `api/v1/endpoints/operations/staff.py:162` |
| 29 | Không thể tạo tài khoản nhân viên: {e} | `api/v1/endpoints/operations/staff.py:202` |
| 30 | Mã phòng ban '{new_dept_id}' không tồn tại trong hệ thống. | `api/v1/endpoints/operations/staff.py:292` |
| 31 | Mã code phòng ban '{code_clean}' đã tồn tại trong hệ thống. | `api/v1/endpoints/operations/staff_departments.py:95` |
| 32 | Mã code phòng ban '{new_code}' đã tồn tại trong hệ thống. | `api/v1/endpoints/operations/staff_departments.py:181` |
| 33 | Room must be checked in before requesting taxi service | `api/v1/endpoints/operations/taxi.py:209` |
| 34 | Thiếu filename | `api/v1/endpoints/rag.py:156` |
| 35 | Hệ thống chỉ hỗ trợ upload định dạng Markdown (.md). Vui lòng chuyển đổi tài liệu sang file .md trước khi tải lên. | `api/v1/endpoints/rag.py:244` |

## 401 – Chưa đăng nhập / hết phiên (4)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | WWW-Authenticate Bearer X-Auth-Error | `api/v1/endpoints/auth.py:106` |
| 2 | Tên đăng nhập hoặc mật khẩu không chính xác. WWW-Authenticate Bearer | `api/v1/endpoints/auth.py:216` |
| 3 | Missing or invalid Bearer token | `api/v1/endpoints/auth.py:296` |
| 4 | Invalid or expired token | `api/v1/endpoints/auth.py:304` |

## 403 – Không có quyền (13)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | Tài khoản này đã bị vô hiệu hóa (xóa mềm). Vui lòng liên hệ Quản trị viên. | `api/v1/endpoints/auth.py:224` |
| 2 | Account is inactive | `api/v1/endpoints/auth.py:314` |
| 3 | Administrator access required | `api/v1/endpoints/auth.py:325` |
| 4 | Staff profile editing is disabled. Please contact an administrator. | `api/v1/endpoints/auth.py:379` |
| 5 | Role and department are managed by administrators | `api/v1/endpoints/auth.py:386` |
| 6 | Chỉ quản trị viên được sửa sơ đồ tầng | `api/v1/endpoints/guest_maps.py:219` |
| 7 | Hotel department access required | `api/v1/endpoints/operations/catalog_requests.py:83` |
| 8 | This catalog belongs to another department | `api/v1/endpoints/operations/catalog_requests.py:94` |
| 9 | Only maintenance staff or administrators can set repair priority | `api/v1/endpoints/operations/maintenance.py:256` |
| 10 | Reception access required | `api/v1/endpoints/operations/reception_rooms.py:60` |
| 11 | code room_session_required | `api/v1/endpoints/operations/room_service.py:110` |
| 12 | Only administrators can share the Simulator screen | `api/v1/endpoints/workflow_simulation.py:45` |
| 13 | This Simulator session belongs to another user | `api/v1/endpoints/workflow_simulation.py:54` |

## 404 – Không tìm thấy (52)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | Không tìm thấy quảng cáo | `api/v1/endpoints/advertisements.py:256`, `api/v1/endpoints/advertisements.py:277`, `api/v1/endpoints/advertisements.py:350` |
| 2 | Không tìm thấy quảng cáo để xóa | `api/v1/endpoints/advertisements.py:313` |
| 3 | User not found | `api/v1/endpoints/auth.py:312` |
| 4 | Staff account not found | `api/v1/endpoints/auth.py:346`, `api/v1/endpoints/auth.py:373` |
| 5 | No logs found with correlation_id '{correlation_id}' | `api/v1/endpoints/logs.py:151` |
| 6 | Không tìm thấy file YAML của bản đồ trên máy này. | `api/v1/endpoints/map.py:211` |
| 7 | (động: str(exc)) from exc reloaded = await asyncio.to_thread(ros2_runtime_service.r) | `api/v1/endpoints/map.py:259` |
| 8 | Bản đồ trên Supabase có file YAML và PGM. | `api/v1/endpoints/map_files.py:250` |
| 9 | Không tìm thấy bản đồ '{map_id}' | `api/v1/endpoints/map_files.py:286` |
| 10 | Không tìm thấy map '{map_name}' | `api/v1/endpoints/map_files.py:442` |
| 11 | Không tìm thấy Waypoint | `api/v1/endpoints/map_waypoints.py:227`, `api/v1/endpoints/map_waypoints.py:235` |
| 12 | Không tìm thấy Vùng Chức Năng | `api/v1/endpoints/map_waypoints.py:260`, `api/v1/endpoints/map_waypoints.py:271` |
| 13 | Không tìm thấy yêu cầu #{ticket_id} | `api/v1/endpoints/operations/admin_ops.py:181`, `api/v1/endpoints/operations/admin_ops_helpers.py:394` |
| 14 | Conversation session {session_id} not found | `api/v1/endpoints/operations/admin_ops.py:420` |
| 15 | Catalog not found | `api/v1/endpoints/operations/admin_service_catalog.py:37`, `api/v1/endpoints/operations/admin_service_catalog.py:238` |
| 16 | Không tìm thấy yêu cầu Bell Services | `api/v1/endpoints/operations/bell_services.py:256`, `api/v1/endpoints/operations/bell_services.py:291` |
| 17 | Catalog entry not found | `api/v1/endpoints/operations/catalog_requests.py:146` |
| 18 | Catalog request not found | `api/v1/endpoints/operations/catalog_requests.py:266` |
| 19 | Không tìm thấy phiên hỗ trợ Concierge | `api/v1/endpoints/operations/concierge.py:223`, `api/v1/endpoints/operations/concierge.py:252` |
| 20 | Không tìm thấy cảnh báo Concierge | `api/v1/endpoints/operations/concierge.py:359` |
| 21 | File video không tồn tại trên máy chủ | `api/v1/endpoints/operations/concierge_recordings.py:419` |
| 22 | Không tìm thấy phiên hỗ trợ | `api/v1/endpoints/operations/concierge_video_calls.py:199` |
| 23 | Không tìm thấy yêu cầu Buồng phòng | `api/v1/endpoints/operations/housekeeping.py:188` |
| 24 | Không tìm thấy món ăn. | `api/v1/endpoints/operations/kitchen.py:113`, `api/v1/endpoints/operations/kitchen.py:138`, `api/v1/endpoints/operations/kitchen.py:172` |
| 25 | Món ăn gốc {food_item_id} không tồn tại. | `api/v1/endpoints/operations/kitchen_menus.py:41` |
| 26 | Không tìm thấy thực đơn. | `api/v1/endpoints/operations/kitchen_menus.py:187`, `api/v1/endpoints/operations/kitchen_menus.py:207`, `api/v1/endpoints/operations/kitchen_menus.py:236` |
| 27 | Thực đơn với ID {item_in.menu_id} không tồn tại. | `api/v1/endpoints/operations/kitchen_menus.py:281` |
| 28 | Thực đơn không tồn tại. | `api/v1/endpoints/operations/kitchen_menus.py:348` |
| 29 | Món ăn không tồn tại trong danh mục gốc. | `api/v1/endpoints/operations/kitchen_menus.py:352` |
| 30 | Không tìm thấy món ăn trong thực đơn này. | `api/v1/endpoints/operations/kitchen_menus.py:400`, `api/v1/endpoints/operations/kitchen_menus.py:434` |
| 31 | Không tìm thấy yêu cầu kỹ thuật | `api/v1/endpoints/operations/maintenance.py:199`, `api/v1/endpoints/operations/maintenance.py:220` |
| 32 | Maintenance request not found | `api/v1/endpoints/operations/maintenance.py:259` |
| 33 | Không tìm thấy sự cố trong danh mục | `api/v1/endpoints/operations/maintenance.py:381`, `api/v1/endpoints/operations/maintenance.py:411`, `api/v1/endpoints/operations/maintenance.py:437` |
| 34 | Không tìm thấy thông báo | `api/v1/endpoints/operations/notifications.py:118`, `api/v1/endpoints/operations/notifications.py:147` |
| 35 | Không tìm thấy yêu cầu Lễ tân | `api/v1/endpoints/operations/reception.py:168` |
| 36 | Phòng {payload.room_number} không tồn tại trên hệ thống khách sạn. | `api/v1/endpoints/operations/reception_rooms.py:237` |
| 37 | Không tìm thấy phòng | `api/v1/endpoints/operations/reception_rooms.py:342`, `api/v1/endpoints/operations/reception_rooms.py:401` |
| 38 | Không tìm thấy hồ sơ robot '{robot_id}' | `api/v1/endpoints/operations/robot_control.py:128`, `api/v1/endpoints/operations/robot_control.py:149` |
| 39 | Không tìm thấy Job '{job_id}' | `api/v1/endpoints/operations/robot_control.py:292` |
| 40 | Không tìm thấy lịch bảo trì '{schedule_id}' | `api/v1/endpoints/operations/robot_control.py:378`, `api/v1/endpoints/operations/robot_control.py:402` |
| 41 | Không tìm thấy đơn hàng Room Service. | `api/v1/endpoints/operations/room_service.py:165` |
| 42 | Không tìm thấy dịch vụ. | `api/v1/endpoints/operations/room_service.py:376`, `api/v1/endpoints/operations/room_service.py:407`, `api/v1/endpoints/operations/room_service.py:434` |
| 43 | Không tìm thấy tài khoản với ID: {account_id} | `api/v1/endpoints/operations/staff.py:236`, `api/v1/endpoints/operations/staff.py:280`, `api/v1/endpoints/operations/staff.py:351` |
| 44 | Không tìm thấy phòng ban với mã định danh '{department_id}' | `api/v1/endpoints/operations/staff_departments.py:146`, `api/v1/endpoints/operations/staff_departments.py:171`, `api/v1/endpoints/operations/staff_departments.py:213` |
| 45 | Không tìm thấy yêu cầu đặt xe Taxi | `api/v1/endpoints/operations/taxi.py:323`, `api/v1/endpoints/operations/taxi.py:354` |
| 46 | Không tìm thấy file '{safe_name}' | `api/v1/endpoints/rag.py:217` |
| 47 | Không tìm thấy kịch bản với ID '{scenario_id}' | `api/v1/endpoints/scenarios.py:83`, `api/v1/endpoints/scenarios.py:157`, `api/v1/endpoints/scenarios.py:182` |
| 48 | Không tìm thấy kịch bản với ID '{scenario_id}' để cập nhật | `api/v1/endpoints/scenarios.py:111` |
| 49 | Không tìm thấy kịch bản với ID '{scenario_id}' để xóa | `api/v1/endpoints/scenarios.py:213` |
| 50 | Không tìm thấy Workflow | `api/v1/endpoints/workflows.py:214`, `api/v1/endpoints/workflows.py:274`, `api/v1/endpoints/workflows.py:386` (+1) |
| 51 | Không tìm thấy workflow cần gán tuyến | `api/v1/endpoints/workflows.py:342` |
| 52 | Không tìm thấy lượt chạy | `api/v1/endpoints/workflows.py:494` |

## 409 – Xung đột dữ liệu (25)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | /ros2/start_explore Xe thật TỰ ĐI quét map (SLAM + Nav2 + frontier explorer) | `api/v1/endpoints/map.py:138` |
| 2 | /ros2/stop_explore Dừng xe tự quét (giữ SLAM để còn lưu map) | `api/v1/endpoints/map.py:148` |
| 3 | (động: str(exc)) from exc except (MapStorageError, OSError, SQLAlchemyError) as) | `api/v1/endpoints/map.py:219` |
| 4 | (động: detail) | `api/v1/endpoints/map_escort.py:128` |
| 5 | Đây là bản đồ mặc định của hệ thống. | `api/v1/endpoints/map_files.py:477` |
| 6 | Bản đồ đang được sử dụng. Hãy chuyển sang bản đồ khác trước khi xóa. | `api/v1/endpoints/map_files.py:486` |
| 7 | Chưa xác định được bản đồ Nav2 đang sử dụng. Vui lòng thử lại. | `api/v1/endpoints/map_files.py:488` |
| 8 | Vùng cấm “{zone.name}” chạm {overlap} của tuyến “{workflow.name}”. Hãy chỉnh vị trí vùng hoặc sửa tuyến trước. | `api/v1/endpoints/map_waypoints.py:173` |
| 9 | One or more catalog entries have changed | `api/v1/endpoints/operations/admin_service_catalog.py:251` |
| 10 | The catalog entry has changed | `api/v1/endpoints/operations/catalog_requests.py:148` |
| 11 | The menu or dish is no longer available | `api/v1/endpoints/operations/catalog_requests.py:231` |
| 12 | This dish is already in the menu | `api/v1/endpoints/operations/catalog_requests.py:233` |
| 13 | The department no longer exists | `api/v1/endpoints/operations/catalog_requests.py:241` |
| 14 | This request has already been reviewed | `api/v1/endpoints/operations/catalog_requests.py:268` |
| 15 | This repair request is already closed | `api/v1/endpoints/operations/maintenance.py:263` |
| 16 | This front desk service is currently unavailable | `api/v1/endpoints/operations/reception.py:99` |
| 17 | Tên workflow '{name.strip()}' đã tồn tại. Hãy chọn tên khác. | `api/v1/endpoints/workflows.py:46` |
| 18 | Hãy dừng workflow và chờ lượt chạy kết thúc trước khi chỉnh sửa. | `api/v1/endpoints/workflows.py:55` |
| 19 | Dừng workflow trên xe và chờ lượt chạy kết thúc trước khi chỉnh tuyến. | `api/v1/endpoints/workflows.py:60` |
| 20 | Khung giờ trùng với lịch của workflow “{other.name}”. | `api/v1/endpoints/workflows.py:81` |
| 21 | This identifier belongs to another workflow. | `api/v1/endpoints/workflows.py:203` |
| 22 | Tuyến của bước đã được thay đổi. Tải lại workflow trước khi gán. | `api/v1/endpoints/workflows.py:354` |
| 23 | Tuyến đang được workflow '{workflow.name}' sử dụng. Đổi tuyến trong Khu vực của robot trước khi xóa. | `api/v1/endpoints/workflows.py:400` |
| 24 | Workflow đang tắt | `api/v1/endpoints/workflows.py:518` |
| 25 | Không tạo được lượt chạy workflow. | `api/v1/endpoints/workflows.py:528` |

## 413 – Dữ liệu quá lớn (2)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | File video vượt quá giới hạn 100MB | `api/v1/endpoints/operations/concierge_recordings.py:317` |
| 2 | Screen frame is too large | `api/v1/endpoints/workflow_simulation.py:47` |

## 422 – Dữ liệu không hợp lệ (25)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | (động: str(exc)) from exc maps_dir = ros2_runtime_service.maps_dir.resolve() | `api/v1/endpoints/map.py:205` |
| 2 | Tên hoặc mã bản đồ không hợp lệ. | `api/v1/endpoints/map_files.py:197` |
| 3 | Nhập tên phòng trước khi lưu. | `api/v1/endpoints/map_waypoints.py:180` |
| 4 | Invalid catalog fields | `api/v1/endpoints/operations/admin_service_catalog.py:203` |
| 5 | Invalid value for {field} | `api/v1/endpoints/operations/admin_service_catalog.py:230` |
| 6 | Duplicate catalog entries | `api/v1/endpoints/operations/admin_service_catalog.py:242` |
| 7 | A reason is required | `api/v1/endpoints/operations/catalog_requests.py:183` |
| 8 | Required catalog fields are missing | `api/v1/endpoints/operations/catalog_requests.py:186` |
| 9 | No changes supplied | `api/v1/endpoints/operations/catalog_requests.py:193` |
| 10 | Delete requests cannot edit catalog fields | `api/v1/endpoints/operations/catalog_requests.py:195` |
| 11 | Choose a luggage or room move service | `api/v1/endpoints/operations/catalog_requests.py:199` |
| 12 | File bản ghi bị hỏng hoặc không có dữ liệu video hợp lệ | `api/v1/endpoints/operations/concierge_recordings.py:421` |
| 13 | Chưa đọc được bản đồ đã lưu để kiểm tra điểm tuyến. | `api/v1/endpoints/workflows.py:103` |
| 14 | Không thể lưu tuyến: {overlap} chạm vùng cấm “{zone.name}”. | `api/v1/endpoints/workflows.py:111` |
| 15 | Nối node Bắt đầu với một bước trước khi bật workflow. | `api/v1/endpoints/workflows.py:138` |
| 16 | params | `api/v1/endpoints/workflows.py:149` |
| 17 | Scenario names must be at most 150 characters. | `api/v1/endpoints/workflows.py:201` |
| 18 | Guest scenario IDs are reserved for the simulator. | `api/v1/endpoints/workflows.py:225` |
| 19 | Guest scenarios are edited in the simulator. | `api/v1/endpoints/workflows.py:288` |
| 20 | Workflow theo lịch cần ít nhất một lịch đang bật | `api/v1/endpoints/workflows.py:295` |
| 21 | Chọn đúng bước Đi theo tuyến của workflow | `api/v1/endpoints/workflows.py:348` |
| 22 | Tuyến không còn khả dụng | `api/v1/endpoints/workflows.py:357` |
| 23 | Tuyến không thuộc map đang cấu hình | `api/v1/endpoints/workflows.py:360` |
| 24 | Xe thật sử dụng vận tốc cấu hình trong Nav2 và vùng giảm tốc. | `api/v1/endpoints/workflows.py:522` |
| 25 | Workflow chưa có bước | `api/v1/endpoints/workflows.py:535` |

## 429 – Gửi quá nhiều (3)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | Quý khách đã nhập sai mã PIN 5 lần. Hệ thống tạm khóa 1 phút. Quý khách vui lòng thử lại sau ({remaining_sec}s). | `api/v1/endpoints/operations/reception_rooms.py:229` |
| 2 | Quý khách đã nhập sai mã PIN 5 lần. Hệ thống tạm khóa 1 phút. Quý khách vui lòng thử lại sau. | `api/v1/endpoints/operations/reception_rooms.py:266` |
| 3 | Too many shared Simulator screens | `api/v1/endpoints/workflow_simulation.py:56` |

## 500 – Lỗi máy chủ (32)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | Lỗi truy vấn danh sách quảng cáo: {str(e)} | `api/v1/endpoints/advertisements.py:85` |
| 2 | Lỗi nạp quảng cáo robot: {str(e)} | `api/v1/endpoints/advertisements.py:106` |
| 3 | Lỗi tải lên và lưu quảng cáo: {str(e)} | `api/v1/endpoints/advertisements.py:192` |
| 4 | Lỗi tạo quảng cáo: {str(e)} | `api/v1/endpoints/advertisements.py:241` |
| 5 | Lỗi cập nhật quảng cáo: {str(e)} | `api/v1/endpoints/advertisements.py:298` |
| 6 | Lỗi xóa quảng cáo: {str(e)} | `api/v1/endpoints/advertisements.py:332` |
| 7 | Lỗi đẩy quảng cáo xuống robot: {str(e)} | `api/v1/endpoints/advertisements.py:387` |
| 8 | (động: str(e),) | `api/v1/endpoints/ai.py:284` |
| 9 | (động: str(e)) | `api/v1/endpoints/ai.py:339`, `api/v1/endpoints/ai.py:349`, `api/v1/endpoints/map.py:357` |
| 10 | Không thể lưu cấu hình bản đồ, xem log máy chủ. | `api/v1/endpoints/guest_maps.py:340` |
| 11 | Lỗi lưu hình ảnh bản đồ, xem log máy chủ. | `api/v1/endpoints/guest_maps.py:385` |
| 12 | Không thể khôi phục cấu hình mặc định, xem log máy chủ. | `api/v1/endpoints/guest_maps.py:415` |
| 13 | Không thể gửi lệnh di chuyển tới Pi 5: {e} | `api/v1/endpoints/operations/robot_hardware.py:144` |
| 14 | Lỗi khi đọc danh sách tiện ích từ Knowledge Base: {str(e)} | `api/v1/endpoints/rag.py:53` |
| 15 | Lỗi khi lấy thống kê RAG: {str(e)} | `api/v1/endpoints/rag.py:89` |
| 16 | Lỗi khi đọc file nguồn: {str(e)} | `api/v1/endpoints/rag.py:141` |
| 17 | Lỗi khi lưu file nguồn: {str(e)} | `api/v1/endpoints/rag.py:174` |
| 18 | Lỗi khi đồng bộ song ngữ: {str(e)} | `api/v1/endpoints/rag.py:195` |
| 19 | Lỗi khi nạp file Markdown: {str(e)} | `api/v1/endpoints/rag.py:267` |
| 20 | Lỗi khi đọc dữ liệu ChromaDB: {str(e)} | `api/v1/endpoints/rag.py:295` |
| 21 | Lỗi khi thêm/sửa tài liệu ChromaDB: {str(e)} | `api/v1/endpoints/rag.py:322` |
| 22 | Lỗi khi xóa tài liệu ChromaDB: {str(e)} | `api/v1/endpoints/rag.py:343` |
| 23 | Lỗi khi đồng bộ Obsidian Vault: {str(e)} | `api/v1/endpoints/rag.py:363` |
| 24 | Không thể tải danh sách kịch bản: {str(e)} | `api/v1/endpoints/scenarios.py:48` |
| 25 | Không thể tạo kịch bản: {str(e)} | `api/v1/endpoints/scenarios.py:68` |
| 26 | Lỗi khi đọc kịch bản: {str(e)} | `api/v1/endpoints/scenarios.py:92` |
| 27 | Không thể cập nhật kịch bản: {str(e)} | `api/v1/endpoints/scenarios.py:120` |
| 28 | Không thể sinh audio hàng loạt: {str(e)} | `api/v1/endpoints/scenarios.py:140` |
| 29 | Lỗi khi sinh audio cho kịch bản: {str(e)} | `api/v1/endpoints/scenarios.py:167` |
| 30 | Lỗi kiểm tra audio: {str(e)} | `api/v1/endpoints/scenarios.py:198` |
| 31 | Không thể xóa kịch bản: {str(e)} | `api/v1/endpoints/scenarios.py:222` |
| 32 | Không thể reload cache: {str(e)} | `api/v1/endpoints/scenarios.py:240` |

## 502 – Dịch vụ phía sau lỗi (1)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | Chưa xóa được bản đồ trên Supabase. {exc} Cloud map %s could not be deleted (%s) | `api/v1/endpoints/map_files.py:497` |

## 503 – Dịch vụ không sẵn sàng (Pi, ROS, AI…) (14)

| # | Thông điệp | Vị trí |
|---|---|---|
| 1 | (động: str(e),) | `api/v1/endpoints/ai.py:83` |
| 2 | Chưa kiểm tra hoặc ghi được bản đồ. Hãy thử lại. | `api/v1/endpoints/map.py:192` |
| 3 | Chưa ghi được bản sao bản đồ cho Nav2. /ros2/keepout_mask/{map_name} Tạo lại mask vùng cấm (Keepout Filter) và giới hạn tốc độ (Speed Filter) cho Nav2 từ CSDL | `api/v1/endpoints/map.py:245` |
| 4 | Chưa kiểm tra được tên bản đồ. Hãy thử lại. status SUCCESS Không ghi được file bản đồ. | `api/v1/endpoints/map_files.py:208` |
| 5 | Chưa tải được file bản đồ từ Supabase Storage. yaml {safe_name}.yaml text/yaml | `api/v1/endpoints/map_files.py:244` |
| 6 | Backend chưa cấu hình SUPABASE_STORAGE_KEY để đọc ảnh bản đồ. | `api/v1/endpoints/map_files.py:434` |
| 7 | Chưa đọc được ảnh bản đồ đã lưu trên cloud. image/x-portable-graymap | `api/v1/endpoints/map_files.py:438` |
| 8 | Chưa xác nhận được trạng thái xóa trên Supabase. Hãy thử lại. | `api/v1/endpoints/map_files.py:500` |
| 9 | Could not synchronize the service catalog with ChromaDB | `api/v1/endpoints/operations/admin_service_catalog.py:197` |
| 10 | (động: str(exc)) | `api/v1/endpoints/operations/robot_hardware.py:81` |
| 11 | Backend chưa cài đủ thư viện nhận diện độ tuổi và giới tính. Lỗi phân tích nhân trắc học: {exc} | `api/v1/endpoints/operations/robot_hardware.py:83` |
| 12 | Camera Pi chưa có ảnh mới. image/jpeg Cache-Control no-store | `api/v1/endpoints/operations/robot_hardware.py:267` |
| 13 | Không thể kết nối tới WebRTC Streamer trên Pi 5 ({pi_offer_url}): {exc} | `api/v1/endpoints/operations/robot_hardware.py:300` |
| 14 | Không thể kết nối tới Pi 5 API ({target_url}): {exc} | `api/v1/endpoints/operations/robot_hardware.py:355` |
