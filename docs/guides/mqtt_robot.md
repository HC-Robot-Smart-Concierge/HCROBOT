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
| `telemetry/sensors`, `telemetry/hardware` | Pi → Backend, ROS 2 nhận cảm biến | 0 |
| `telemetry/motion` | Pi → ROS 2, trạng thái điều khiển, không phải vận tốc đo từ encoder | 0 |
| `vision/request` | ROS 2 → vision mỗi giây. Vision tạm nghỉ khi không có yêu cầu mới trong 5 giây. | 0 |
| `vision/persons` | Vision → ROS 2 → `/robot/person_detections` | 0 |

Chỉ giữ lại `status` trên broker. Không đặt retain cho lệnh. Khi mất lệnh chạy, watchdog mặc định dừng sau khoảng một giây. Mất liên lạc với broker vẫn có thể phanh trực tiếp trong tiến trình Pi. Luồng quét LiDAR thô tiếp tục dùng WebSocket. ROS 2 DDS và mạng riêng có thể dùng UDP nội bộ.

## Kiểm thử

Từ thư mục gốc, chạy `python -m pytest -q --noconftest robot/mqtt_motion_test.py robot/tests/test_person_vision.py robot/tests/test_pi_guest_detection.py robot/tests/test_encoder_guard.py robot/tests/test_route_navigation_safety.py`. Test TCP dùng broker aMQTT chỉ trên loopback, cổng tạm và motor giả. Cài `amqtt==0.11.3` và `paho-mqtt==2.1.0` trong môi trường kiểm thử riêng để chạy test này. Khi thiếu thư viện, pytest sẽ báo skip.

Trên Pi, kiểm tra `ss -lnt` cho TCP 1883 và `ss -lun` cho các cổng cũ 9997–9999. Kiểm tra trạng thái, ACK và watchdog với bánh xe được kê an toàn trước khi thử trên sàn. Không dùng lệnh dừng qua mạng thay cho nút ngắt vật lý.

Đóng client laptop chỉ kiểm tra được đường truyền cục bộ. Khi Nav2 còn chạy trên WSL, ngắt Wi-Fi làm mất nguồn lệnh. Muốn đi hết nhiệm vụ khi mất Wi-Fi cần chạy điều hướng và lưu nhiệm vụ trên Pi.
