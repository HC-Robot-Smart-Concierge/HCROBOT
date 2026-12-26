# MQTT giữa Backend, ROS 2 và Pi

Mosquitto chạy trên Pi. Các tiến trình trên Pi kết nối tới `127.0.0.1:1883`. Backend và WSL dùng địa chỉ LAN hoặc Tailscale của Pi. Backend mặc định dùng `PI5_SSH_HOST` khi chưa đặt `MQTT_BROKER_HOST`. Đồng bộ đồng hồ trước khi thử. Pi từ chối lệnh chạy thiếu thời điểm gửi, quá hạn, trùng hoặc đi trước đồng hồ Pi quá 250 ms.

## Cấu hình

| Nơi chạy | Cấu hình |
|---|---|
| Backend | `backend/.env` với `MQTT_ENABLED=true`, `MQTT_BROKER_HOST=<IP-Pi>`, `MQTT_BROKER_PORT=1883`, `MQTT_TOPIC_PREFIX=hcrobot`, `MQTT_ROBOT_ID=hc_pi5_01` |
| WSL và WASD laptop | Backend chuyển cấu hình qua WSLENV khi khởi chạy WSL. Khi chạy tay, xuất cùng các biến trên vì WSL không tự nạp `backend/.env`. |
| Pi và dịch vụ vision | `robot/settings.yaml` với `robot.id`, `robot.mqtt.topic_prefix`, `robot.mqtt.broker_host` và `robot.mqtt.broker_port`. Các biến `HCROBOT_MQTT_BROKER` và `HCROBOT_MQTT_PORT` được ưu tiên. |

- Cài `paho-mqtt` cho Backend, WSL, Python chạy `main.py` và môi trường riêng của camera. Nếu đã cài vision từ trước, chạy `~/.venvs/hc-robot-vision/bin/python -m pip install "paho-mqtt>=1.6.1"` trên Pi trước khi đồng bộ code.
- Cấu hình mẫu `robot/config/mosquitto.conf` cho phép kết nối ẩn danh. Chỉ dùng mẫu đó trong môi trường thử cô lập. Với robot thật, giới hạn mạng truy cập, tắt anonymous, cấu hình tài khoản và quyền theo topic trên broker. Dùng mạng riêng được mã hóa cho cổng 1883.
- Backend và WSL dùng `MQTT_USERNAME`, `MQTT_PASSWORD`. Hai service Pi dùng `HCROBOT_MQTT_USERNAME`, `HCROBOT_MQTT_PASSWORD`. Các mẫu systemd mới đọc `/etc/hcrobot/mqtt.env`. Cập nhật unit cũ nếu cần và giữ file mật khẩu ngoài Git.
- Khởi động broker trước các service. Dừng robot và các nguồn lệnh trước khi cập nhật đồng thời Pi, WSL và Backend. Cần khởi động lại các tiến trình sau khi chép file. Khi dùng LiDAR standalone, vẫn cần `main.py` làm bên nhận lệnh motor.

## Topic

Mọi topic bên dưới có tiền tố `hcrobot/hc_pi5_01/` theo cấu hình mặc định.

| Topic | Nguồn → đích | QoS |
|---|---|---|
| `cmd/motion` | Backend, ROS 2, WASD, LiDAR → Pi | 0 cho WASD và LiDAR chạy liên tục, 1 cho Backend, ROS 2 và stop |
| `cmd/system` | Backend → Pi | 1 |
| `ack`, `alert`, `status` | Pi → Backend | 1 |
| `telemetry/sensors`, `telemetry/hardware` | Pi → Backend, ROS 2 nhận cảm biến, camera đọc trạng thái mạng trong bản tin cảm biến | 0 |
| `telemetry/motion` | Pi → ROS 2, trạng thái điều khiển, không phải vận tốc đo từ encoder | 0 |
| `vision/request` | ROS 2 → vision mỗi giây. Vision tạm nghỉ khi không có yêu cầu mới trong 5 giây. | 0 |
| `vision/persons` | Vision → ROS 2 → `/robot/person_detections` | 0 |

Chỉ giữ lại `status` trên broker. Không đặt retain cho lệnh. Khi mất lệnh chạy, watchdog mặc định dừng sau khoảng một giây. Mất liên lạc với broker vẫn có thể phanh trực tiếp trong tiến trình Pi. Luồng quét LiDAR thô tiếp tục dùng WebSocket. ROS 2 DDS và mạng riêng có thể dùng UDP nội bộ.

## Khi Wi-Fi yếu

Pi ước tính thời gian truyền bằng cách so sánh giờ nhận với trường `ts` của máy gửi. Hãy đồng bộ đồng hồ Pi, backend và WSL. Thời gian khứ hồi ACK được đo riêng bằng đồng hồ đơn điệu trên máy gửi. Backend và ROS 2 gửi kèm kết quả gần nhất trong lệnh tiếp theo.

| Biến môi trường trên Pi | Mặc định | Tác dụng |
|---|---|---|
| `HCROBOT_MQTT_MAX_MOTION_AGE` | 0,50 giây | Bỏ lệnh chạy hoặc đổi tốc độ quá hạn. Giá trị tối đa là 1 giây và không vượt thời gian watchdog. |
| `HCROBOT_MQTT_CMD_TIMEOUT` | 1,0 giây | Tính từ lúc gửi lệnh chạy gần nhất được Pi chấp nhận. Kiểm tra mỗi 50 ms và trước khi xử lý lệnh chạy tiếp theo. |
| `HCROBOT_MQTT_WEAK_PWM` | 35% | Giới hạn PWM của lệnh điều khiển từ xa khi mạng yếu. Dải cấu hình 20–100%. Với lệnh vi sai, Pi giảm hai bánh theo cùng tỷ lệ rồi làm tròn. |

Ví dụ, lệnh chạy đến sau 300 ms chỉ còn khoảng 700 ms trước hạn tự phanh. Sau khi watchdog phanh hoặc Pi mất kết nối broker, Pi chặn cả lệnh có dấu thời gian trong 250 ms đầu sau sự kiện để bù sai lệch đồng hồ. Lệnh mới sau khoảng này có thể cho xe chạy lại. `stop` và `emergency_stop` vẫn được xử lý khi gói đến muộn.

- Pi bật chế độ mạng yếu sau hai mẫu liên tiếp có độ trễ một chiều từ 200 ms hoặc ACK từ 400 ms. Một mẫu từ 400 ms một chiều hoặc ACK từ 800 ms cũng đủ. Mất kết nối, tự phanh, bỏ lệnh quá trễ hoặc nhận báo quá hạn ACK cũng kích hoạt chế độ này.
- Để trở lại bình thường, cần ít nhất 5 mẫu tốt liên tiếp và ít nhất 5 giây kể từ lần trễ gần nhất. Mẫu tốt có độ trễ dưới 150 ms và ACK dưới 300 ms nếu có số đo. Nếu xe vẫn đang chạy với PWM giới hạn, Pi giữ trần đó đến khi dừng. Phím cục bộ và tác vụ `pi_nav` đăng ký trong tiến trình Pi không phụ thuộc vào chất lượng Wi-Fi của laptop.
- Chu kỳ gửi trạng thái chuyển động, cảm biến và phần cứng mặc định tăng từ 0,15 / 0,5 / 2 giây lên 0,30 / 1 / 4 giây. Khi trạng thái chuyển động thay đổi, Pi gửi ở lượt kế tiếp. Việc giảm tần suất gửi không thay đổi tần suất đọc cảm biến hay kiểm tra vật cản tại Pi.
- Camera cần `paho-mqtt`, `PyYAML` và quyền đọc `telemetry/sensors`. Khi mạng yếu, WebRTC và MJPEG từ xa giới hạn ở 8 hình/giây và rộng tối đa 424 px. MJPEG dùng chất lượng tối đa 50. Luồng MJPEG tại `127.0.0.1` cho nhận diện vẫn giữ ảnh gốc. Sau khi có dữ liệu, nếu mất cập nhật trên 4 giây, camera giữ mức giảm tải đến khi nhận dữ liệu mới. Kiểm tra `video_limited`, `fps` và `jpeg_quality` tại `/health` của camera.
- Trên thanh trạng thái điều khiển, **MQTT** hiển thị thời gian từ backend đến lúc nhận ACK của Pi trong 15 giây gần nhất. Di chuột để xem độ trễ một chiều, số lệnh trễ, lần tự phanh, mất kết nối và quá hạn ACK. Dữ liệu cảm biến quá 3 giây bị đánh dấu cũ. Xem sự kiện `motion_link` trong Telemetry Trace và trường `motion_link` tại `GET /api/v1/operations/robot/mqtt-status`. Bộ đếm được đặt lại khi khởi động lại dịch vụ tương ứng.

Các giá trị trên là mức khởi đầu cho thử nghiệm. Độ trễ thường xuyên vượt 500 ms có thể khiến robot liên tục dừng. Cần kiểm tra PWM tối thiểu làm bánh quay trên xe thật và kiểm tra độ trễ với camera đang phát.

## Dừng và mở khóa

- Lệnh chạy gửi kèm nguồn điều khiển và PWM trong cùng gói. Lệnh vi sai dùng `drive:trái:phải`. Khi người vận hành tiếp quản, Pi chặn luồng tự hành còn phát liên tục. Đồng bộ đồng hồ Pi và máy điều khiển vì Pi kiểm tra thời điểm gửi lệnh.
- Khi chạy bình thường, Pi chặn chuyển động nếu thiếu gói ESP32 mới. Các cờ `--motor-only`, `--no-safety` và `--drive-test` chỉ dùng cho thử nghiệm có chủ đích. Tự hành trên Pi cần encoder và LiDAR mới. ROS 2 kiểm tra cả kết nối WebSocket, độ mới của scan và nguồn odometry hợp lệ trong lúc chạy.
- `stop` phanh thông thường. ROS 2 gửi lại khi chưa nhận ACK thành công của Pi. Nút dừng tự quét còn hủy mã phiên trong `output/runtime/explore-request` để WSL không khởi chạy explorer sau khi đếm ngược.
- **E-STOP** gửi `emergency_stop` qua MQTT và gọi API Pi song song. Pi hủy các tác vụ đang chạy, phanh tại chỗ và lưu khóa trong `robot/.motion_estop`. Lệnh mới, kết nối lại và khởi động lại dịch vụ đều không mở khóa. ACK xác nhận Pi đã xử lý lệnh, không đo được bánh đã đứng yên.
- Trước khi mở khóa, kiểm tra robot, dừng các nguồn tự hành và nhả phím điều khiển ít nhất một giây. Chọn **Mở khóa E-STOP** trên trang quản trị và xác nhận. Giao diện lấy mã khóa hiện tại bằng `emergency_status` rồi gửi `reset_emergency_stop` kèm `estop_id`. Pi từ chối mã cũ và lệnh có cờ retain. Sau khi mở khóa, cần gửi lệnh mới.
- Broker cần cho phép ROS 2 và dịch vụ LiDAR độc lập đọc `ack`. Chỉ cấp quyền ghi lệnh cho các máy điều khiển được phép. Mã khóa dùng để phân biệt các lần dừng, quyền điều khiển phụ thuộc vào cấu hình broker. Khi cập nhật, đồng bộ Pi, backend, WSL và giao diện trước khi chạy.

## Kiểm thử

Từ thư mục gốc, chạy `python -m pytest -q --noconftest robot/mqtt_motion_test.py robot/tests/test_person_vision.py robot/tests/test_pi_guest_detection.py robot/tests/test_encoder_guard.py robot/tests/test_route_navigation_safety.py`. Test TCP dùng broker aMQTT chỉ trên loopback, cổng tạm và motor giả. Cài `amqtt==0.11.3` và `paho-mqtt==2.1.0` trong môi trường kiểm thử riêng để chạy test này. Các test video dùng khung hình tổng hợp, cần OpenCV và NumPy cho MJPEG, thêm aiortc và aiohttp cho WebRTC. Khi thiếu thư viện, pytest sẽ báo skip.

Trên Pi, kiểm tra `ss -lnt` cho TCP 1883 và `ss -lun` cho các cổng cũ 9997–9999. Kiểm tra trạng thái, ACK và watchdog với bánh xe được kê an toàn trước khi thử trên sàn. Không dùng lệnh dừng qua mạng thay cho nút ngắt vật lý.

Đóng client laptop chỉ kiểm tra được đường truyền cục bộ. Khi Nav2 còn chạy trên WSL, ngắt Wi-Fi làm mất nguồn lệnh. Muốn đi hết nhiệm vụ khi mất Wi-Fi cần chạy điều hướng và lưu nhiệm vụ trên Pi.
