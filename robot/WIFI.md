# Wi-Fi của robot

## Chọn card trên bản đồ

Mở **Bản đồ & Khu vực → Wi-Fi → Ưu tiên**, chọn chế độ và bấm **Áp dụng**. Có thể thao tác tương tự trong mục **Kết nối robot** của workflow. Xem dòng **Card Wi-Fi** để đối chiếu card Pi đang đo, tên giao diện và băng tần. Pi xác nhận lưu lựa chọn qua MQTT trước khi watchdog kiểm tra điều kiện đổi kết nối.

| Chế độ | Cách hoạt động |
| --- | --- |
| Tự động | Theo đường IPv4 hiện tại. Khi hai card đều có đường mạng, ưu tiên USB nếu tín hiệu trên −76 dBm và kiểm tra kết nối thành công. Nếu chỉ có một card đang kết nối, Pi giữ card đó. |
| USB Wi-Fi | Ưu tiên thiết bị trên bus USB, kể cả khi hệ điều hành đặt tên là `wlan0` hoặc `wlx…`. |
| Tích hợp | Ưu tiên Wi-Fi SDIO của Pi 5. Nếu firmware tắt card, lựa chọn này không khả dụng. |

Pi lưu ưu tiên trong `/var/lib/hcrobot/wifi-adapter.json`. Khi hai card đã kết nối, watchdog thử đổi ưu tiên đường IPv4 tạm thời qua NetworkManager. Nếu chọn thủ công một card chưa kết nối, Pi chỉ thử dùng lại cấu hình đang chạy khi card đích thấy cùng SSID. Việc này có thể làm gián đoạn SSH. Chỉ thực hiện khi xe đã đỗ. Nếu kết nối mới không đạt, watchdog thử khôi phục khi xe vẫn đứng yên và không có thao tác đổi mạng khác. Sau một lần thất bại, Pi chờ 5 phút trước lần thử tiếp theo.

Khi rút USB, dịch vụ theo card còn hoạt động. Nếu không còn Wi-Fi, robot cần một card được bật và có cấu hình mạng phù hợp để kết nối lại. Không tự mở card bị vô hiệu hóa trong firmware hay NetworkManager. Tùy chọn dòng lệnh `--interface` ghim giao diện và khóa thay đổi từ Admin.

Mỗi loại card có tệp Heatmap riêng để tránh trộn số đo. Dữ liệu cũ chưa ghi loại card vẫn được giữ trong tệp gốc. Khi chuyển loại card, phần bản đồ chưa có số đo sẽ trống cho tới khi robot chạy qua.

## Cập nhật một lần

Đỗ xe, kết thúc nhiệm vụ và kiểm tra đúng máy trước khi cập nhật. Cập nhật frontend theo quy trình hiện có. Trên laptop, mở Git Bash tại thư mục dự án và thay `user@pi-host` bằng tài khoản và địa chỉ SSH của Pi.

```bash
bash robot/scripts/deploy_wifi.sh user@pi-host --smart-roaming
```

Script dùng SCP và SSH để gửi gói mạng, kiểm tra checksum, sao lưu các tệp sắp thay và bật dịch vụ Wi-Fi. Thư mục mặc định là `~/HCROBOT/robot`. Pi cần NetworkManager, `nmcli`, `iw`, `ip`, `ping`, Python 3 và quyền sudo. Không chép mật khẩu, bản đồ hoặc `settings.yaml`.

Để đổi card từ Admin, cần cập nhật cả backend và mã robot trên Pi, bao gồm `robot/mqtt_bridge.py` và `robot/scripts/wifi_adapter.py` từ cùng phiên bản. Gói Wi-Fi riêng chỉ cập nhật phần giám sát và tự chọn. Nếu đã pull mã trên Pi, có thể dùng `bash robot/setup_wifi_watchdog_service.sh --smart-roaming` từ thư mục gốc dự án để cập nhật dịch vụ. Kiểm tra `systemctl status hcrobot-wifi-watchdog` sau khi cài.

Khi xe đã đỗ và không có nhiệm vụ, nạp lại tiến trình robot để dùng API và camera mới. Nếu đang chạy bằng systemd, dùng lệnh sau trên Pi.

```bash
sudo systemctl restart hc-robot.service
```

Nếu đang chạy thủ công, dừng rồi mở lại bằng đúng lệnh và tham số cũ. Nếu chạy camera riêng, nạp lại tiến trình đó. Tránh chạy hai bản điều khiển cùng lúc.

Nếu dùng USB, chạy `bash robot/scripts/deploy_wifi.sh --package` trên laptop, chép `output/hc-pi-wifi-upgrade.tar.gz` sang Pi, giải nén trong thư mục trống rồi chạy `bash install.sh --smart-roaming` bằng tài khoản sở hữu thư mục robot. Với thư mục cài đặt khác, dùng `HCROBOT_DIR=/duong/dan/robot bash install.sh --smart-roaming`. Nạp lại tiến trình robot như trên.

## Đo kết nối từ Pi

Đặt địa chỉ gốc của backend mà Pi truy cập được trong `/etc/hcrobot/wifi.env` trên Pi. Ví dụ, nếu backend đang chạy trên máy lab ở cổng 8000, thay `backend.lab` bằng tên máy hoặc IP thực tế.

```ini
HCROBOT_BACKEND_URL=http://backend.lab:8000
```

Sau khi sửa tệp, khởi động lại `hcrobot-wifi-watchdog.service` khi xe đã đỗ. Pi gọi `/health` tại địa chỉ trên và kiểm tra phản hồi JSON. Khi bỏ trống địa chỉ, Admin báo chưa có dữ liệu ở dòng **Pi → Backend**. Dòng **Pi → MQTT** theo dõi phiên MQTT của robot, có thể là broker cục bộ. Dòng **MQTT** phản ánh trạng thái robot do backend nhận được. Nếu chỉ mất dịch vụ trong khi Internet còn hoạt động, watchdog báo lỗi để tránh liên tục đổi mạng khi máy chủ đang ngừng hoạt động.

## Bản đồ sóng Wi-Fi

Gói Wi-Fi cập nhật phần đo và lưu trên Pi. Trình dẫn đường cũng cần bản mới của `robot/ros2_configs/lidar_ws_to_ros2.py`. Với WSL, khởi động lại phiên Nav2 từ mã mới. Với Nav2 cục bộ trên Pi, đóng gói lại đúng bản đồ và chế độ đang dùng theo [hướng dẫn Pi Navigation](../docs/guides/pi-navigation.md). Gói Nav2 có kiểm tra checksum, nên cần cập nhật cả gói. Chỉ chạy một bộ điều khiển xe tại một thời điểm.

1. Mở **Bản đồ & Khu vực → Chú thích → Bản đồ sóng Wi-Fi** trong chế độ xe thật. Bật định vị trên đúng bản đồ và kiểm tra vị trí xe.
2. Cho xe đi qua các vị trí cần đo. Pi tự thu mẫu kể cả khi đóng Admin. Nếu đã bật Nav2 cục bộ, Pi tiếp tục đo khi laptop mất kết nối. Với WSL, khi mất luồng tọa độ, Pi tạm ngừng ghi tới khi có định vị mới.
3. Chọn tên mạng để xem RSSI trung bình theo ô 0,5 m. Xanh đậm từ −60 dBm, xanh nhạt từ −70 tới dưới −60, cam trên −76 tới dưới −70, đỏ từ −76 trở xuống. Lớp tím **Mất Wi-Fi · mọi mạng** chỉ ghi các lần `iw` xác nhận đã ngắt kết nối. Vùng chưa có số đo để trống. Tín hiệu mạnh vẫn có thể đi kèm lỗi Internet, backend hoặc MQTT.

Pi yêu cầu tọa độ mỗi 2 giây, bỏ qua trạng thái định vị quá 0,75 giây và bỏ mẫu nếu tổng thời gian hỏi và đo quá 1 giây. Khi xe ở nguyên một ô, cùng mạng, ghi tối đa một mẫu mỗi 30 giây. Dữ liệu lưu trong `~/.local/state/hcrobot/wifi-heatmap.sqlite3` của tài khoản chạy LiDAR, tách theo robot, tên bản đồ, phiên bản khi Nav2 cung cấp và SSID. Với WSL, dùng tên mới nếu thay đổi hệ tọa độ bản đồ. Pi giữ dữ liệu theo ngày khoảng 30 ngày, giới hạn 24.000 bản ghi tổng hợp. Admin hiển thị tối đa 4.096 ô gần nhất mỗi lần tải, cập nhật sau 10 giây hoặc 30 giây khi giảm tải.

## Kiểm tra trên Pi

```bash
systemctl is-active hcrobot-wifi-watchdog.service
journalctl -u hcrobot-wifi-watchdog.service -n 25 --no-pager
cat /run/hcrobot-wifi-link.json
curl -s http://127.0.0.1:8000/api/v1/system/roaming_ready
```

Trong Admin, mở **Bản đồ & Khu vực → Kết nối robot** hoặc **Thư viện workflow → Theo dõi → Kết nối robot**. Kiểm tra BSSID, tự đổi điểm phát, lần thử gần nhất và giảm tải. Nếu thiếu thông tin, kiểm tra dịch vụ Pi và tuổi của mẫu đo. Khi robot chỉ chạy dịch vụ LiDAR riêng và không có dữ liệu bộ điều khiển, Pi sẽ hoãn chuyển chủ động.

## Cách hoạt động

- Pi lấy mẫu khoảng 2 giây một lần. Sau ba lần kiểm tra mất Internet, watchdog chỉ thử Wi-Fi dự phòng khi xác minh được xe đang dừng và Admin không đổi mạng thủ công. Pi kiểm tra lại trước khi quét, chuyển hồ sơ và quay về mạng cũ. Smart Roaming xử lý các điểm phát khác nhau trong cùng mạng.
- Với sóng từ −76 dBm trở xuống liên tục ít nhất 8 giây, Pi chỉ chủ động quét khi xác minh được trạng thái dừng. Điểm mới cần mạnh hơn ít nhất 12 dB, cùng SSID và kiểu bảo mật. Pi dùng lại hồ sơ NetworkManager hiện tại và bỏ qua hồ sơ đã khóa BSSID. Tài liệu [nmcli của NetworkManager](https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nmcli.html) mô tả tham số `ap` dùng cho lần kích hoạt này.
- Kiểm tra lại khi vừa quét xong, hoãn nếu robot di chuyển hoặc Admin đang đổi mạng. Sau khi đổi, kiểm tra BSSID, sóng, Internet, MQTT của Pi và backend khi đã cấu hình. Nếu không đạt, Pi thử quay về điểm cũ khi có thể. Hai lần quét chủ động cách nhau ít nhất 30 giây, nghỉ 90 giây sau một lần thử chuyển. NetworkManager vẫn có thể tự chuyển điểm phát độc lập.
- Pi giảm tải sau hai mẫu xấu liên tiếp và phục hồi sau ba mẫu tốt. Ngoài RSSI, Pi xét độ trễ tới gateway từ 250 ms và mất gói từ 10% trên tối đa 10 mẫu khi đã có phản hồi. Chỉ hạ camera từ xa và tần suất dữ liệu Admin. Luồng cảm biến ROS 2 không dùng ngưỡng này.
- Nếu màn hình không nhận phản hồi bắt đầu dẫn đường, nó tra lại trạng thái theo mã chuyến và không phát lại lệnh đi. Khi mất xác minh, cùng tab vẫn giữ chuyến, nút Dừng và khóa chuyến mới. Mã chuyến có hiệu lực tối đa 15 phút. Nếu mã hết hạn hoặc máy chủ mất bản ghi, nút Dừng có thể không gửi được lệnh. Nhân viên cần kiểm tra xe trực tiếp, dừng nhiệm vụ từ Admin nếu cần và xác nhận xe đã dừng trước khi đóng tab và mở phiên kiosk mới.

## Thử nghiệm tại trường

Dùng hai điểm phát cùng SSID đã được phép sử dụng. Đưa xe tới vùng sóng yếu rồi đỗ, quan sát BSSID trước và sau. Kiểm tra thử khi không có điểm tốt hơn, khi Admin đang chuyển mạng và khi Pi không đọc được trạng thái dừng. Chuyển AP có thể làm rớt phiên SSH hiện tại. Watchdog tự chạy trên Pi sau khi khởi động lại.

Để tắt chuyển điểm phát chủ động nhưng giữ giảm tải và cơ chế dự phòng Internet, chạy lệnh sau trong thư mục robot trên Pi.

```bash
bash setup_wifi_watchdog_service.sh --link-monitor
```
