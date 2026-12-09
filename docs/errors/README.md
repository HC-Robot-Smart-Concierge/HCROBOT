# Danh mục lỗi (unhappy path) hiển thị trên frontend

Danh sách được trích tự động từ mã nguồn ngày 10/12/2026. Mỗi dòng ghi câu người dùng thấy,
cách nó hiện ra và vị trí trong code (`file:dòng`), để viết test case hoặc kiểm tra thủ công.

| File | Nội dung | Số thông điệp |
|---|---|---|
| [frontend-admin.md](frontend-admin.md) | Trang Admin: Khu vực robot làm việc, Điều khiển robot/LiDAR, Workflow, Tri thức, Studio, Quảng cáo, Nhân sự, Phòng ban, Camera… | 161 |
| [frontend-staff-robot.md](frontend-staff-robot.md) | Dashboard phòng ban, trang Nhân viên, Màn hình robot, bản đồ QR cho khách, Đăng nhập, Video call, Giọng nói | 47 |
| [frontend-api-validation.md](frontend-api-validation.md) | Lớp gọi API (`services/`) và kiểm tra dữ liệu (`utils/`), dùng chung cho nhiều màn hình | 92 |
| [backend.md](backend.md) | Câu `detail` backend trả về, xếp theo mã HTTP (400, 403, 404, 409, 422, 500, 503…) | 206 |

## Cách một lỗi hiện ra

| Loại | Ý nghĩa |
|---|---|
| Lỗi khi gọi/xử lý | `throw new Error(...)`. Màn hình bắt lỗi (`catch`) rồi hiện câu này |
| Thông báo nổi | `showNotification(...)` ở góc màn hình Admin |
| Ô báo lỗi trên form | `set…Error(...)` hiện ngay dưới form / trong hộp thoại |
| Dòng trạng thái | `set…Message/Warning(...)` hiện trong thẻ hoặc banner |
| Kiểm tra dữ liệu | Danh sách việc còn thiếu (`issues.push`) trước khi lưu/chạy |
| Chữ báo lỗi trên giao diện | Câu lỗi viết sẵn trong giao diện qua bảng dịch `t()` / `st()` / `rc()` |

`[backend detail / err.message]` nghĩa là màn hình hiện câu lỗi backend trả về (tra trong `backend.md`).
Câu đứng sau là câu dự phòng khi backend không gửi lý do.

## Giới hạn

- Trích bằng mẫu tìm kiếm, nên có thể sót lỗi được ghép từ nhiều biến, và lẫn vài câu mô tả không phải lỗi.
- Dòng ghi `(thông điệp động: …)` là câu được tạo lúc chạy. Phải mở file để xem nội dung đầy đủ.
- Lỗi của trình duyệt (mất mạng, CORS) và lỗi chỉ ghi `console.error` không hiện cho người dùng nên không có ở đây.
