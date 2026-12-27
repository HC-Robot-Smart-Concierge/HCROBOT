# Kiểm tra và khôi phục workflow xe thật

## Thao tác của quản trị viên

1. Mở **Bản đồ & Khu vực → Thư viện workflow** và chọn đúng robot, bản đồ, workflow.
2. Chọn **Chạy & lịch → Chạy ngay** đối với workflow xe thật trên WSL. Với tuyến riêng trên Pi, chọn **Chạy trên Pi**. Khi Pi báo có tuyến gián đoạn, nút **Xem mốc khôi phục** mở tuyến đã lưu cùng số vòng trước đó.
3. Xem **Kiểm tra trước khi chạy**. Mục đỏ khóa thao tác. Mục vàng là cảnh báo. Sau khi xử lý nguyên nhân, bấm **Kiểm tra lại**. Các mục đạt được gộp trong **Đã đạt**.
4. Nếu có mốc hợp lệ, xem thời gian, vòng và bước hoặc điểm vào lại tuyến. Chọn **Tiếp tục** hoặc **Chạy từ đầu** và xác nhận. Việc khởi động lại phần mềm hay kết nối lại Wi-Fi không tự gửi lệnh tiếp tục.

## Chế độ tiết kiệm trên Pi 5

Trong **Bản đồ & Khu vực**, bấm **Tiết kiệm** cạnh Wi‑Fi. Ở màn hình hẹp, bấm biểu tượng chiếc lá. Bảng hiển thị trạng thái thực tế, điện áp đầu vào, nhiệt độ, CPU, RAM và swap. Dấu gạch ngang là số đo chưa có. Nút chọn chỉ dùng được khi backend nhận dữ liệu mới từ Pi đã ghép với robot.

| Lựa chọn | Hoạt động |
| --- | --- |
| Tự động (mặc định) | Pi lấy mẫu khoảng 2 giây/lần, giảm tải sau hai mẫu liên tiếp vượt cùng ngưỡng và chờ 30 giây ổn định trước khi trở lại bình thường. |
| Tiết kiệm | Giữ giới hạn kể cả khi tải đã giảm. |
| Bình thường | Tắt giảm tải chủ động. Giới hạn do đường truyền yếu và cảnh báo hiện tại của phần cứng vẫn có hiệu lực. |

Ngưỡng bật tự động gồm đầu vào dưới 4,85 V, nhiệt độ từ 75 °C, CPU hoặc RAM từ 85%, hoạt động swap từ 256 trang/giây hoặc đường truyền bị giới hạn. Để thoát, các số đo hiện có cần đạt ít nhất 4,90 V, tối đa 70 °C, CPU 70%, RAM 78%, swap 64 trang/giây và kết nối đã ổn định. Dung lượng swap đã dùng riêng lẻ không kích hoạt giảm tải.

Khi tiết kiệm, video từ xa giới hạn ở 5 hình/giây và tối đa 320 × 240. Báo cáo phần cứng định kỳ và tóm tắt pin trên bản đồ giãn thành 4 giây. Lớp Wi‑Fi đang mở cập nhật mỗi 30 giây. Luồng nhận diện người cục bộ, LiDAR, cảm biến an toàn, định vị, phanh và tần suất lệnh di chuyển giữ nguyên.

Pi giảm tải ngay khi báo đang giới hạn hiệu năng hoặc thiếu áp. Riêng cờ thiếu áp hiện tại từ firmware hoặc hwmon sẽ chặn chạy mới và yêu cầu dừng workflow đang chạy khi bộ điều khiển nhận cảnh báo. Tuyến Pi lưu tiến trình gián đoạn. WSL dùng mốc hợp lệ gần nhất. Kiểm tra nguồn, xác nhận vị trí và chọn tiếp tục thủ công nếu có mốc. Lịch sử thiếu áp hoặc điện áp dưới 4,85 V riêng lẻ không kích hoạt dừng.

Admin đổi chế độ qua MQTT. Pi lưu lựa chọn trong `/var/lib/hcrobot/eco.json` và tiếp tục điều chỉnh cục bộ khi mất Wi‑Fi. Cần cập nhật cả dịch vụ robot chạy `main.py` và bộ Nav2 nếu chạy tuyến trên Pi. Chỉ cập nhật gói Wi‑Fi sẽ không có bộ điều khiển tiết kiệm. Bản cập nhật không thay đổi giới hạn dòng USB hoặc cấu hình cấp nguồn.

## Điều kiện chạy

Hệ thống kiểm tra robot, MQTT, quyền điều khiển, trạng thái động cơ, dừng khẩn cấp, lượt đang chạy, bản đồ, định vị, Nav2, cảm biến, điểm đến và vùng an toàn. Pi phải báo xe đứng yên, có phiên điều khiển và phiên bản bản đồ trùng với máy chủ. Hãy đồng bộ đồng hồ giữa máy chủ và Pi để hệ thống nhận ra dữ liệu mới.

Pin từ 20% trở xuống, Wi-Fi từ −76 dBm trở xuống hoặc thiếu số đo sẽ hiện cảnh báo. Nhánh xử lý pin yếu của workflow vẫn dùng ngưỡng riêng. Backend kiểm tra lại khi nhận lệnh. Nếu nội dung workflow, bản đồ hoặc tuyến vừa được chỉnh, hãy tải lại và kiểm tra trước khi gửi lệnh mới.

## Mốc lưu

- **WSL / ROS 2** lưu bước chưa hoàn thành và vòng trong dữ liệu lượt chạy. Số bước tính cả các điểm đã mở rộng của tuyến. Nếu máy chủ khởi động lại, cần chờ lượt cũ hết hạn và giải phóng robot. Với cấu hình mặc định, lượt chạy mất tín hiệu có thể mất khoảng một phút để chuyển sang trạng thái lỗi. Nếu còn nhật ký cục bộ, hệ thống đối chiếu thêm các sự kiện đã ghi sau lần lưu gần nhất.
- **Tuyến vẽ trên WSL** có thể vào lại chặng đang bám sau khi định vị lại. Nếu xe chưa vào được tuyến, xe vẫn phải đến điểm đầu. Bước chờ dang dở hoặc khoảng nghỉ giữa hai vòng được tính lại từ đầu.
- **Pi 5** lưu vòng và điểm trong `~/.local/state/hcrobot/missions.sqlite3`. Khi bộ điều khiển khởi động lại giữa chặng, Pi dùng Nav2 để trở về đầu chặng chưa hoàn tất. Pi chỉ hỗ trợ khôi phục tuyến riêng ở chế độ có FollowPath.
- Mỗi bộ điều khiển chỉ xét lượt xe mới nhất của nó. Hủy thủ công, hoàn thành, thay đổi kế hoạch hoặc bản đồ và hết thời gian chạy theo lịch đều làm mất hiệu lực của mốc tương ứng. Hệ thống không khôi phục phiên khách đang tương tác, nhánh pin yếu, workflow chỉ chạy trên màn hình hoặc lệnh đi tới một điểm riêng lẻ trên Pi.

## Tránh vật cản trên tuyến riêng của Pi 5

Pi tự quyết định dừng, kiểm tra khoảng trống và tính đường vòng khi đang bám từng chặng bằng FollowPath. Hãy xem trạng thái tại **Thư viện workflow → Chạy trên Pi**. Phần tiếp cận điểm đầu dùng NavigateToPose. Workflow chạy trên WSL vẫn dùng cơ chế tránh vật cản riêng.

| Thời gian bị chắn | Hành vi mặc định của Pi |
| --- | --- |
| 0–5 giây | Phanh, chờ lệnh cũ kết thúc và quan sát vật cản. |
| 5–15 giây | Tiếp tục đứng yên, đối chiếu LiDAR và siêu âm ở hai bên. |
| Từ 15 giây | Khi đủ khoảng trống để quay, Pi thử tính đường vòng và nhập lại chính chặng đang đi. Đường vòng phải qua các kiểm tra bản đồ, thân xe và vùng cấm. |
| Chưa có lối phù hợp | Xe đứng chờ, báo Admin và kiểm tra lại điều kiện tìm đường sau mỗi 5 giây. |

Nếu đường cũ thông sớm, Pi có thể đi tiếp sau ít nhất một giây thông thoáng và một lần cập nhật bản đồ vật cản. Pi giữ nguyên điểm đích và số vòng. Khi gặp vật cản thứ hai trên đường vòng, Pi chờ lối đó thông. Nếu bộ điều khiển liên tiếp từ chối chặng ở cùng vị trí, xe dừng chờ hỗ trợ.

Pi cần MQTT nội bộ, định vị, cảm biến và Nav2 còn hoạt động. Mất Wi-Fi với máy chủ có thể làm chậm thông báo. Khi kết nối lại, backend nhận trạng thái mới và gửi cảnh báo nếu xe vẫn đang chờ hỗ trợ. Việc nhấn **Dừng xe** hủy chuyến. Nếu Pi khởi động lại, quản trị viên cần kiểm tra và xác nhận mốc khôi phục.

Hai biến môi trường của dịch vụ Nav2 trên Pi là `HCROBOT_PI_OBSERVE_SEC` (mặc định 5) và `HCROBOT_PI_DETOUR_SEC` (mặc định 15). Cả hai mốc tính từ lúc bị chắn. Mốc đầu phải từ 1 giây và nhỏ hơn mốc thứ hai, tối đa 300 giây. Với systemd, cấu hình được đọc từ `/etc/hcrobot/nav.env`.

Trước khi phục vụ khách, thử trong khu vực kiểm soát với vật cản mềm, người giám sát và nút dừng khẩn cấp sẵn sàng. Kiểm tra đường thông sớm, lối bị chặn cả hai bên, dừng khi đang tính đường, mất kết nối máy chủ và việc xe đến đúng điểm tiếp theo.

## Cập nhật

Cập nhật frontend, backend và các tệp trong `robot/ros2_configs` trên máy chạy WSL. Mốc WSL nằm trong cột JSON hiện có của lượt chạy. Không cần tạo bảng mới. Các lượt WSL cũ chưa ghi mốc và phiên bản bản đồ không đủ dữ liệu để tiếp tục.

Khi dùng Pi, cập nhật gói Nav2 hỗ trợ tuyến và giữ nguyên thư mục trạng thái của Pi. Chọn gói có đúng tên và phiên bản bản đồ. Pi cũ chưa báo `route_recovery` sẽ không hiện lựa chọn tiếp tục. Có thể đóng gói lại từ thư mục dự án bằng lệnh `python robot/scripts/package_pi_navigation.py MapLastest output/hc-nav-workflow-MapLastest.tar.gz`, thay tên bản đồ khi cần.
