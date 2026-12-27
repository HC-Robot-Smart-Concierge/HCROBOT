# Wi-Fi của robot

## Cập nhật một lần

Đỗ xe, kết thúc nhiệm vụ và kiểm tra đúng máy trước khi cập nhật. Cập nhật frontend theo quy trình hiện có. Trên laptop, mở Git Bash tại thư mục dự án và thay `user@pi-host` bằng tài khoản và địa chỉ SSH của Pi.

```bash
bash robot/scripts/deploy_wifi.sh user@pi-host --smart-roaming
```

Script dùng SCP và SSH để gửi gói mạng, kiểm tra checksum, sao lưu các tệp sắp thay và bật dịch vụ Wi-Fi. Thư mục mặc định là `~/HCROBOT/robot`. Pi cần NetworkManager, `nmcli`, `iw`, `ip`, `ping`, Python 3 và quyền sudo. Giao diện mặc định là `wlan0`. Không chép mật khẩu, bản đồ hoặc `settings.yaml`.

Khi xe đã đỗ và không có nhiệm vụ, nạp lại tiến trình robot để dùng API và camera mới. Nếu đang chạy bằng systemd, dùng lệnh sau trên Pi.

```bash
sudo systemctl restart hc-robot.service
```

Nếu đang chạy thủ công, dừng rồi mở lại bằng đúng lệnh và tham số cũ. Nếu chạy camera riêng, nạp lại tiến trình đó. Tránh chạy hai bản điều khiển cùng lúc.

Nếu dùng USB, chạy `bash robot/scripts/deploy_wifi.sh --package` trên laptop, chép `output/hc-pi-wifi-upgrade.tar.gz` sang Pi, giải nén trong thư mục trống rồi chạy `bash install.sh --smart-roaming` bằng tài khoản sở hữu thư mục robot. Với thư mục cài đặt khác, dùng `HCROBOT_DIR=/duong/dan/robot bash install.sh --smart-roaming`. Nạp lại tiến trình robot như trên.

## Kiểm tra trên Pi

```bash
systemctl is-active hcrobot-wifi-watchdog.service
journalctl -u hcrobot-wifi-watchdog.service -n 25 --no-pager
cat /run/hcrobot-wifi-link.json
curl -s http://127.0.0.1:8000/api/v1/system/roaming_ready
```

Trong Admin, mở **Bản đồ & Khu vực → Kết nối robot** hoặc **Thư viện workflow → Theo dõi → Kết nối robot**. Kiểm tra BSSID, tự đổi điểm phát, lần thử gần nhất và giảm tải. Nếu thiếu thông tin, kiểm tra dịch vụ Pi và tuổi của mẫu đo. Khi robot chỉ chạy dịch vụ LiDAR riêng và không có dữ liệu bộ điều khiển, Pi sẽ hoãn chuyển chủ động.

## Cách hoạt động

- Pi lấy mẫu khoảng 2 giây một lần. Dịch vụ cũ vẫn kiểm tra Internet và đổi sang mạng đã lưu khi mất Internet. Smart Roaming xử lý các điểm phát khác nhau trong cùng mạng.
- Với sóng từ −76 dBm trở xuống liên tục ít nhất 8 giây, Pi chỉ chủ động quét khi xác minh được trạng thái dừng. Điểm mới cần mạnh hơn ít nhất 12 dB, cùng SSID và kiểu bảo mật. Pi dùng lại hồ sơ NetworkManager hiện tại và bỏ qua hồ sơ đã khóa BSSID. Tài liệu [nmcli của NetworkManager](https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nmcli.html) mô tả tham số `ap` dùng cho lần kích hoạt này.
- Kiểm tra lại khi vừa quét xong, hoãn nếu robot di chuyển hoặc Admin đang đổi mạng. Sau khi đổi, kiểm tra BSSID, sóng và Internet. Nếu không đạt, Pi thử quay về điểm cũ khi có thể. Hai lần quét chủ động cách nhau ít nhất 30 giây, nghỉ 90 giây sau một lần thử chuyển. NetworkManager vẫn có thể tự chuyển điểm phát độc lập.
- Pi giảm tải sau hai mẫu xấu liên tiếp và phục hồi sau ba mẫu tốt. Ngoài RSSI, Pi xét độ trễ tới gateway từ 250 ms và mất gói từ 10% trên tối đa 10 mẫu khi đã có phản hồi. Chỉ hạ camera từ xa và tần suất dữ liệu Admin. Luồng cảm biến ROS 2 không dùng ngưỡng này.
- Nếu màn hình không nhận phản hồi bắt đầu dẫn đường, nó tra lại trạng thái theo mã chuyến và không phát lại lệnh đi. Tải lại cùng tab có thể khôi phục chuyến khi mã còn hiệu lực (tối đa 15 phút). Khi chưa xác minh được lệnh dừng, kiểm tra trực tiếp và dùng nút dừng nếu cần. Không coi mất kết nối là xác nhận xe đã dừng.

## Thử nghiệm tại trường

Dùng hai điểm phát cùng SSID đã được phép sử dụng. Đưa xe tới vùng sóng yếu rồi đỗ, quan sát BSSID trước và sau. Kiểm tra thử khi không có điểm tốt hơn, khi Admin đang chuyển mạng và khi Pi không đọc được trạng thái dừng. Chuyển AP có thể làm rớt phiên SSH hiện tại. Watchdog tự chạy trên Pi sau khi khởi động lại.

Để tắt chuyển điểm phát chủ động nhưng giữ giảm tải và cơ chế dự phòng Internet, chạy lệnh sau trong thư mục robot trên Pi.

```bash
bash setup_wifi_watchdog_service.sh --link-monitor
```
