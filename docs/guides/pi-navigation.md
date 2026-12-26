# Giao Endpoint hoặc tuyến đường cho Pi 5 và chạy khi mất Wi-Fi

Áp dụng cho **Tới Đích** và **Chạy tuyến trên Pi** ở Bản đồ thực tế → Pi 5. Đây là chế độ tùy chọn cho một robot. Các bước Workflow khác, dẫn khách từ kiosk, tạo bản đồ bằng SLAM và lái tay từ xa nằm ngoài luồng này. Tắt các phiên WSL điều khiển xe trước khi chuyển chế độ.

```text
Dashboard → FastAPI → MQTT cmd/mission (QoS 1, retain=false) → Pi 5
Pi 5      → SQLite → Nav2 NavigateToPose / FollowPath → /cmd_vel → MQTT cmd/nav_motion → khóa an toàn → motor
Pi 5      → MQTT mission/status → FastAPI → Dashboard
```

Pi chạy Mosquitto, đọc LiDAR và encoder qua WebSocket cục bộ, chạy map server, AMCL, costmap và Nav2. ROS 2 chỉ khám phá node trên localhost. Cả đường truyền vận tốc lẫn cảm biến đều hoạt động khi mất kết nối tới laptop. MQTT ở đây dùng cho nhiệm vụ, trạng thái và lệnh motor. ROS 2 vẫn dùng DDS nội bộ.

**Chỉ coi nhiệm vụ đã bắt đầu khi Pi báo đang tự đi.** Pi ghi nhiệm vụ rồi chờ Nav2 chấp nhận mới trả ACK. Khi mất ACK, kiểm tra trạng thái trước khi thử lại. ID trùng không tạo chuyến mới. Pi giữ một nhiệm vụ tại một thời điểm. Backend không xếp hàng đích mới khi Pi mất kết nối. Thời hạn nhận lệnh là 5 giây nên cần đồng bộ đồng hồ Pi và máy chủ.

## 1. Chuẩn bị bản đồ và code

Khi xe đã dừng, ngắt nguồn cấp động cơ trong lúc cài đặt. Kiểm tra đúng bản đồ và lưu các vùng trong Dashboard. Cần đủ ba cặp YAML/PGM trong `robot/maps`, `keepout` và `speed`. Ví dụ dưới đây dùng `map_main`. Nếu địa điểm thực tế khác, thay tên map cho đúng.

Tại thư mục HCROBOT trên Windows, chạy PowerShell sau khi đã xác minh đúng máy SSH.

```powershell
python robot/scripts/package_pi_navigation.py map_main hc-nav.tar.gz
scp hc-nav.tar.gz phuc@100.93.152.7:~/
```

Đồng bộ cả **code phần cứng** trong `~/HCROBOT/robot` trên Pi từ cùng phiên bản dự án. Gói trên chỉ chứa phần điều hướng và cấu hình mẫu. Có thể dùng Git Bash `bash robot/scripts/deploy_pi.sh` nếu Pi đã có cây thư mục HCROBOT. Script này chép cả `settings.yaml`, cần đối chiếu GPIO, chiều bánh, encoder, ngưỡng sonar và thông tin MQTT của xe trước. Không ghi mật khẩu vào Git.

Trên Pi, dùng thư mục mới khi cập nhật. Dừng dịch vụ điều hướng cũ trước khi đổi bản đồ.

```bash
mkdir -p ~/hc-nav
tar -xzf ~/hc-nav.tar.gz -C ~/hc-nav
cd ~/hc-nav
sha256sum --quiet -c checksums
cat map.name map.version
cat /etc/os-release
uname -m
```

Nếu map hoặc lớp vùng trên máy chủ thay đổi, đóng gói và nạp lại. Pi từ chối nhận đích nếu các phiên bản khác nhau. Chỉnh sửa vùng không thay đổi nhiệm vụ đang chạy.

## 2. Broker và phần cứng trên Pi

Dùng **một Mosquitto trên Pi**, bật xác thực, giới hạn truy cập qua mạng riêng và áp dụng ACL trong `~/hc-nav/config/pi-nav.acl`. Chế độ ẩn danh trong mẫu phát triển của dự án không phù hợp cho xe thật. Ví dụ cho cài đặt mới, nếu đã có tài khoản hoặc ACL hãy gộp cấu hình và giữ quyền của các dịch vụ khác.

```bash
sudo apt install mosquitto mosquitto-clients python3-paho-mqtt
sudo install -d -m 0750 /etc/hcrobot
sudo install -o root -g mosquitto -m 0640 config/pi-nav.acl /etc/mosquitto/pi-nav.acl
sudo touch /etc/mosquitto/pi-nav.passwd
sudo mosquitto_passwd /etc/mosquitto/pi-nav.passwd hc-motor
sudo mosquitto_passwd /etc/mosquitto/pi-nav.passwd hc-nav
sudo mosquitto_passwd /etc/mosquitto/pi-nav.passwd hc-backend
sudo chown root:mosquitto /etc/mosquitto/pi-nav.passwd
sudo chmod 640 /etc/mosquitto/pi-nav.passwd
```

Thiết lập listener MQTT đang dùng. Chỉ khai báo cổng một lần. Giới hạn cổng 1883 cho localhost và máy chủ qua mạng riêng, ví dụ Tailscale.

```conf
listener 1883
allow_anonymous false
password_file /etc/mosquitto/pi-nav.passwd
acl_file /etc/mosquitto/pi-nav.acl
```

Trong `/etc/hcrobot/mqtt.env` của `hc-robot.service`, đặt các giá trị dưới đây và thay mật khẩu mẫu.

```dotenv
HCROBOT_PI_NAV=1
HCROBOT_MQTT_BROKER=127.0.0.1
HCROBOT_MQTT_USERNAME=hc-motor
HCROBOT_MQTT_PASSWORD=THAY_MAT_KHAU_MOTOR
```

Tạo riêng `/etc/hcrobot/nav.env` cho Nav2.

```dotenv
MQTT_USERNAME=hc-nav
MQTT_PASSWORD=THAY_MAT_KHAU_NAV
MQTT_ROBOT_ID=hc_pi5_01
MQTT_TOPIC_PREFIX=hcrobot
```

```bash
sudo chmod 600 /etc/hcrobot/mqtt.env /etc/hcrobot/nav.env
sudo systemctl restart mosquitto
sudo systemctl restart hc-robot
sudo journalctl -u hc-robot -n 40 --no-pager
```

Nếu chưa có dịch vụ phần cứng thì dùng `bash ~/HCROBOT/robot/setup_autostart_service.sh` sau khi cấu hình cảm biến. Chế độ này chặn vận tốc từ WSL và lái tay qua mạng. Lệnh **Dừng** vẫn được phép. Không dùng `--no-safety` hay bỏ qua cảm biến.

## 3. Chọn một cách chạy Nav2 trên Pi

**Pi đã có ROS 2 Jazzy** với `/opt/ros/jazzy/setup.bash` và kho gói ROS tương ứng. Mẫu systemd dùng tài khoản `phuc`, thư mục `/home/phuc/hc-nav`.

```bash
cd ~/hc-nav
sudo apt install ros-jazzy-navigation2 ros-jazzy-robot-state-publisher ros-jazzy-slam-toolbox ros-jazzy-rmw-fastrtps-cpp python3-numpy python3-websockets python3-paho-mqtt
sudo install -m 0644 config/hc-pi-nav.service /etc/systemd/system/hc-pi-nav.service
sudo systemctl daemon-reload
sudo systemctl enable --now hc-pi-nav
sudo journalctl -u hc-pi-nav -f
```

**Pi Debian ARM64 có Docker và chưa có Jazzy**. Mẫu Docker chạy ROS trên Pi, dùng mạng host để truy cập phần cứng qua localhost. Chỉ build khi có mạng, giữ volume để lưu SQLite và vị trí. Không chạy đồng thời mẫu systemd ở trên.

```bash
cd ~/hc-nav
sudo docker build -t hc-pi-nav -f config/Dockerfile.pi-nav .
sudo docker run -d --name hc-pi-nav --network host --restart unless-stopped \
  --env-file /etc/hcrobot/nav.env -v hc-nav-state:/var/lib/hc-nav hc-pi-nav
sudo docker logs -f hc-pi-nav
```

Nếu Pi chưa xác nhận được vị trí, giữ xe đứng yên tại vị trí có đặc trưng LiDAR rõ trên đúng bản đồ và xem log localization manager. Không vô hiệu hóa điều kiện định vị. Cần kiểm tra tải CPU, độ trễ scan và encoder trên Pi thật.

## 4. Máy chủ và Dashboard

Thêm vào `backend/.env`. Thay tên tài khoản, mật khẩu và địa chỉ theo cấu hình thật. `PI_NAV_PROFILE` phải trùng **ID** robot được chọn trên Dashboard. Mẫu liên kết một hồ sơ với đúng MQTT robot ID trong `robot/settings.yaml`.

```dotenv
PI_NAV_PROFILE=RC-001
MQTT_ENABLED=true
MQTT_BROKER_HOST=100.93.152.7
MQTT_ROBOT_ID=hc_pi5_01
MQTT_TOPIC_PREFIX=hcrobot
MQTT_USERNAME=hc-backend
MQTT_PASSWORD=THAY_MAT_KHAU_BACKEND
```

Cài thư viện từ `backend/requirements.txt` nếu thiếu, sau đó chạy `.\start_all.bat --pi-nav` và tải lại Dashboard. Chọn **Pi 5**, đúng hồ sơ và bản đồ. Không mở thêm WSL Navigation. Mặc định khi `PI_NAV_PROFILE` trống, giao diện vẫn theo luồng WSL.

## 5. Chạy tuyến đã vẽ

1. Vào **Bản đồ thực tế → Pi 5 → Thư viện workflow**. Để trống lựa chọn workflow để mở thư viện tuyến riêng, hoặc chọn một bước **Đi theo tuyến** đã gán.
2. Chọn tuyến đã lưu đúng bản đồ hoặc tạo, vẽ và lưu tuyến gồm 2–200 điểm. Với tuyến mở, chọn 1 vòng. Để chạy 2–100 vòng, dùng **Khép kín tuyến** rồi lưu lại để kiểm tra cả chặng quay về. Số vòng trên Pi chỉ áp dụng cho lượt chạy này.
3. Bấm **Chạy tuyến trên Pi**. Nếu nút bị khóa, kiểm tra bản đồ, trạng thái định vị và dịch vụ FollowPath. Gói Pi cũ chỉ có Endpoint cần được thay bằng gói mới. Nếu chạy Docker, cần build lại image và tạo lại container với cùng volume.
4. Chờ Pi xác nhận. Pi lưu toàn bộ tuyến và số vòng trong SQLite, dùng NavigateToPose tới điểm đầu, rồi FollowPath với bộ điều khiển FollowDrawnPath cho từng đoạn. Xe có thể dừng ngắn ở mỗi điểm. Pi kiểm tra lại chặng trước khi đi, không tự vẽ đường vòng nếu một chặng bị chặn. Mỗi chặng, kể cả tới điểm đầu, có thời hạn 120 giây.
5. Dashboard hiển thị vòng và điểm đang đi tới, tính cả điểm cuối trở về đầu của tuyến kín. **Dừng xe** yêu cầu phanh và hủy tuyến khi còn mạng. Lệnh chạy tuyến chỉ thực thi tuyến được chọn, không chạy các bước khác như chờ, nói, nhánh pin, lịch hay lặp vô hạn trong Workflow.

## 6. Nghiệm thu mất mạng

1. Kiểm tra phanh tại chỗ, LiDAR, sonar, encoder và định vị. Dùng khu vực trống có người trực nút ngắt nguồn động cơ. Thử **Dừng** khi còn mạng trước.
2. Giao một Endpoint gần. Chờ trạng thái **Đang tự đi**. Tắt Wi-Fi của laptop hoặc ngắt riêng đường mạng tới backend. Giữ nguồn, Mosquitto và Nav2 trên Pi hoạt động. Nút dừng từ Dashboard không thể truyền lệnh trong lúc mất mạng.
3. Quan sát xe. Khi dữ liệu và đường đi hợp lệ, xe phải tiếp tục, dừng tại đích. Khi có lỗi cục bộ, xe phải dừng. Khôi phục mạng, kiểm tra trạng thái và tọa độ tự cập nhật. Không bấm gửi lại.
4. Trên giá kê bánh, thử mất dữ liệu cảm biến và mất broker nội bộ. Xác nhận phanh và không tự chạy lại khi khôi phục. Khởi động lại tiến trình giữa chuyến phải báo `INTERRUPTED` thay vì tự chạy tiếp.
5. Thử riêng tuyến ngắn khép kín hai vòng. Ngắt kết nối laptop sau khi xe bắt đầu chặng đầu, giữ nguyên broker nội bộ. Kiểm tra xe đi đúng thứ tự, kết thúc đủ hai vòng khi đường thông và cảm biến tốt. Kết nối lại và kiểm tra trạng thái **Đã hoàn tất tuyến**. Xe không được tự chạy vòng thứ ba.
6. Nhật ký nhiệm vụ ở `~/.local/state/hcrobot/missions.sqlite3` của tài khoản chạy Nav2. Dashboard đồng bộ trạng thái gần nhất và vị trí khi có định vị, không phát lại toàn bộ lịch sử scan.

Muốn quay lại luồng WSL, dừng xe và dịch vụ Nav2 trên Pi, bỏ `HCROBOT_PI_NAV=1` cùng `PI_NAV_PROFILE`, khởi động lại phần cứng và backend rồi tải lại Dashboard. Kiểm tra quyền MQTT của WSL trước khi dùng lại.
