# Nạp, sao lưu và thử mất mạng cho một Endpoint

Gói này dùng tài khoản `phuc` trên Pi đã có `~/HCROBOT/robot/settings.yaml` và thư mục `scripts`. Pi xử lý AMCL, Nav2, cảm biến và motor ngay từ đầu chuyến. Laptop giao đích qua MQTT và theo dõi trạng thái. Gói chỉ nhận Endpoint, không chạy tuyến hay Workflow Executor. Chọn đúng bản đồ và các lớp vùng của địa điểm thực tế trước khi nạp.

## Giữ lại khả năng quét map bằng WSL

Trước khi nạp, lưu phiên quét đang làm rồi ngừng ghi bản đồ. Từ PowerShell tại thư mục HCROBOT, chạy

```powershell
python robot/scripts/pi_endpoint_release.py backup-laptop
```

Chỉ dùng gói khi thấy dòng `Verified`. Lưu thêm bản sao của `output/hc-mapping-<thời điểm>.zip` trên ổ đĩa riêng. ZIP gồm `robot/maps` (cả vùng cấm và giới hạn tốc độ), `backend/static/maps`, `frontend/public/maps`, `robot/ros2_configs` và bốn tệp BAT khởi chạy. Đây là trạng thái lúc sao lưu. ZIP không chứa bản cài Ubuntu WSL, cơ sở dữ liệu backend hay tệp `.env`. Sao lưu riêng cấu hình backend theo mục 2.

Thử luồng quét cũ khi chưa đổi cấu hình và ghi lại kết quả làm mốc. Dùng tên bản đồ thử mới, không ghi đè `map_main`. Kiểm tra LiDAR có dữ liệu, bản đồ cập nhật và cặp YAML/PGM vừa lưu mở lại được.

Nếu sau khi đổi chế độ mà không lái được để quét, kiểm tra chế độ điều khiển trước. `HCROBOT_PI_NAV=1` chặn lệnh vận tốc từ WSL, kể cả khi bản đồ còn nguyên.

1. Dừng xe, kết thúc nhiệm vụ, cách ly nguồn motor và dừng Nav2 trên Pi. Dừng cả phiên Navigation bản đồ tĩnh trên laptop nếu có.
2. Đưa `HCROBOT_PI_NAV` trong `/etc/hcrobot/mqtt.env` và `PI_NAV_PROFILE` trong `backend/.env` về trạng thái cũ khi dùng WSL. Kiểm tra tài khoản WSL còn quyền MQTT, khởi động lại `hc-robot` và backend. Không chạy đồng thời hai bộ điều hướng.
3. Chạy `.\quet_map_mot_lan.bat` tại thư mục dự án. Từ cửa sổ PowerShell khác tại cùng thư mục, kiểm tra bản quét và lưu dưới tên mới khi đủ dữ liệu.

```powershell
wsl -d Ubuntu-24.04 bash robot/ros2_configs/save_ros2_map.sh "test_scan_$(Get-Date -Format yyyyMMdd_HHmmss)"
```

Nếu driver mới có lỗi thì khôi phục theo mục 5. Nếu cần lấy lại file laptop, giải nén ZIP vào **thư mục mới**, đối chiếu `SHA256SUMS` rồi chỉ chép lại tệp cần thiết khi đã dừng ghi. Giữ cùng phiên bản YAML, ảnh PGM và các lớp vùng của từng map. Tránh phục hồi vị trí cũ trong `last_pose` khi xe đã di chuyển.

## 1. Chuẩn bị và chuyển gói

Cho xe dừng, kết thúc nhiệm vụ đang chạy, tắt phiên điều khiển WSL, cách ly nguồn động cơ và giữ nguồn Pi. Giữ một cách truy cập Pi tại chỗ. Trong PowerShell ở thư mục HCROBOT, đổi địa chỉ nếu Pi dùng IP khác. Nếu đã có gói đúng bản đồ thì có thể bỏ qua bước build.

```powershell
python robot/scripts/pi_endpoint_release.py build map_main output/hc-pi-kit-map_main.tar.gz
Get-FileHash .\output\hc-pi-kit-map_main.tar.gz -Algorithm SHA256
scp -o StrictHostKeyChecking=yes .\output\hc-pi-kit-map_main.tar.gz phuc@100.93.152.7:~/
ssh -o StrictHostKeyChecking=yes phuc@100.93.152.7
```

Nếu SSH báo khóa mới hoặc bị đổi, đối chiếu dấu vân tay trực tiếp tại Pi trước khi cập nhật khóa tin cậy. Nếu không có SSH, có thể chép cùng tệp bằng USB vào thư mục nhà của `phuc` và dùng bàn phím, màn hình tại Pi.

Trên Pi, chạy `sha256sum ~/hc-pi-kit-map_main.tar.gz`. Chỉ tiếp tục nếu trùng kết quả PowerShell. Chạy từng bước và dừng nếu có lỗi.

```bash
umask 077
dir=$(mktemp -d "$HOME/hc-install.XXXXXXXX")
cd "$dir"
tar -xzf "$HOME/hc-pi-kit-map_main.tar.gz"
sha256sum --quiet -c SHA256SUMS
cat hc-nav/map.name hc-nav/map.version hc-nav/config/pi-nav.mode
pwd
```

Kiểm tra tên map, phiên bản và chế độ `endpoint`. Ghi lại đường dẫn do `pwd` in ra và giữ bộ cài này để khôi phục.

## 2. Sao lưu trước khi đổi cấu hình

```bash
sudo python3 -I release.py backup
```

Ghi lại **ID cuối đường dẫn** `/var/backups/hcrobot/<ID>` của dòng `Verified backup`. Đặt biến `ID` bằng giá trị thật. Dùng ID này để trở lại trạng thái trước khi cài.

```bash
ID='THAY_BANG_ID_VUA_LUU'
sudo python3 -I release.py verify "$ID"
```

Phiên bản bộ cài mới lưu thêm thư mục `~/HCROBOT/robot/maps` nếu có trên Pi. Dòng `Pi mapping directory saved: True` xác nhận có bản sao thư mục này. Nếu thấy `False`, kiểm tra lại vị trí lưu map, nhất là khi dùng đường dẫn riêng. Bản đồ WSL trên laptop được sao lưu riêng ở bước đầu.

Lệnh kiểm tra trả về trạng thái tự khởi động và trạng thái đang chạy của từng dịch vụ. Giữ riêng bản sao vì nó có thể chứa mật khẩu. Công cụ sao lưu các tệp driver sẽ thay, `settings.yaml`, `~/hc-nav`, cấu hình MQTT và Nav2 tiêu chuẩn, ACL, tệp mật khẩu mẫu của dự án và hai unit systemd của robot. Xem danh sách chính xác trong `DRIVERS` và `CONFIG` của [mã bộ cài](../../robot/scripts/pi_endpoint_release.py). Sao lưu riêng đường dẫn tùy chỉnh nếu có.

Bản sao nằm trên cùng thẻ nhớ và không bao gồm hệ điều hành, gói apt, image hay volume Docker, cơ sở dữ liệu nhiệm vụ và chốt dừng khẩn cấp. Nếu cần phục hồi cả thẻ, tạo thêm ảnh thẻ nhớ khi Pi đã tắt an toàn. Không xóa chốt dừng để thử nghiệm.

Trước khi sửa `backend/.env`, quay lại PowerShell trên laptop và giữ bản cũ, ghi lại tên bản sao. Nếu chưa có tệp thì chỉ cần ghi nhận điều đó.

```powershell
if (Test-Path .\backend\.env) {
    Copy-Item -LiteralPath .\backend\.env -Destination ".\backend\.env.before-pi-$(Get-Date -Format yyyyMMdd-HHmmss)" -PassThru
}
```

## 3. Cài khi nguồn động cơ vẫn cách ly

Trên Pi, dừng `hc-pi-nav` nếu đã có bằng `sudo systemctl stop hc-pi-nav` hoặc `sudo docker stop hc-pi-nav` tùy cách chạy. Dừng `hc-robot` bằng `sudo systemctl stop hc-robot` nếu đã cài. Kiểm tra không còn phiên `main.py` hoặc Nav2 chạy thủ công. Nếu dùng Docker, giữ container cũ đã dừng, đổi tên trước khi tạo container mới để có thể quay lại.

Trong thư mục bộ cài, chạy lần lượt

```bash
sudo python3 -I release.py install
cd ~/hc-nav
sha256sum --quiet -c checksums
cat map.name map.version config/pi-nav.mode
```

Bước cài kiểm tra gói, tạo thêm một bản sao rồi cập nhật driver và `~/hc-nav`. Bước này giữ nguyên `settings.yaml` và các tệp môi trường, không khởi động dịch vụ. Nếu cài bị gián đoạn, giữ nguồn motor cách ly và khôi phục theo mục 5.

Hoàn thành **mục 2, 3, 4** trong [hướng dẫn cấu hình Pi](pi-navigation.md#2-broker-và-phần-cứng-trên-pi). Bỏ qua bước chép code lần nữa. Đối chiếu các điểm sau trước khi cấp nguồn động cơ.

- Mosquitto có xác thực và ACL trên Pi. Driver đọc `/etc/hcrobot/mqtt.env` với `HCROBOT_PI_NAV=1` và `HCROBOT_MQTT_BROKER=127.0.0.1`. Kiểm tra unit cũ có nạp tệp này. Nav2 dùng `/etc/hcrobot/nav.env`. ID MQTT, tên topic và quyền phải khớp.
- Chỉ chạy một bộ Nav2 trên Pi, bằng systemd **hoặc** Docker. Kiểm tra log động cơ, LiDAR, encoder, định vị và bản đồ. Không tiếp tục nếu thiếu cảm biến, sai vị trí hoặc chưa xác định đúng chiều bánh.
- Trên laptop, đặt địa chỉ broker trỏ tới Pi. Có thể để trống `PI_NAV_PROFILE` để liên kết robot qua Admin hoặc cấu hình cố định ID Dashboard như `RC-001`. Chạy `.\start_all.bat --pi-nav` rồi chọn **Bản đồ thực tế → Pi 5**. WSL không phát vận tốc trong chế độ này.

## Bật và tắt Pi tự hành

Cài cùng phiên bản driver và Nav2 có hỗ trợ chuyển chế độ. Giữ `HCROBOT_PI_NAV=1` trong `/etc/hcrobot/mqtt.env` để bật các kiểm tra phần cứng lúc khởi động. Giữ Mosquitto, dịch vụ phần cứng và Nav2 trên Pi hoạt động ở cả hai chế độ. Khi chạy lần đầu và chưa có lựa chọn đã lưu, cấu hình này khởi động ở chế độ Pi tự hành. Chuyển về WSL trước khi thử luồng điều khiển từ laptop.

1. Mở **Admin → Đồng bộ Pi 5 → Pi tự hành**. Nếu chưa liên kết, kiểm tra đúng MQTT robot ID, chọn hồ sơ robot, nhấn **Liên kết** và xác nhận. Thao tác này chỉ gán hồ sơ. Cấu hình cố định `PI_NAV_PROFILE` được ưu tiên. Nếu dùng liên kết qua Admin, backend lưu lựa chọn trong `output/runtime/pi-map-sync.json` theo địa chỉ, cổng, prefix và ID MQTT.
2. Dừng xe, kết thúc nhiệm vụ đang chạy và dừng các lệnh lái hoặc quét map. Khi bật **Pi tự hành**, xác nhận chuyển quyền, chờ trạng thái **Đang bật** rồi kiểm tra map và định vị trước khi giao đích. Pi điều hướng ngay từ đầu, mất Wi-Fi không làm đổi chế độ.
3. Khi tắt, đợi **Đã tắt · WSL** rồi chọn **Mở bản đồ WSL**. Bật Nav2 trên laptop ở trang bản đồ nếu cần hoặc mở phiên quét WSL như trước. Công tắc không tự khởi động WSL. Pi vẫn nhận bản đồ và chạy Nav2 ở chế độ chờ. Nút thử tắt Wi-Fi chỉ dùng ở chế độ Pi.
4. Nếu mất phản hồi, xem trạng thái cập nhật sau khi kết nối lại. Motor từ chối đổi khi đang di chuyển hoặc có chốt dừng khẩn cấp. Driver lưu lựa chọn tại `/var/lib/hcrobot/nav-controller` trên Pi, riêng với dữ liệu bản đồ. ACK của motor và trạng thái điều hướng phải cùng xác nhận chế độ mới.

## Đồng bộ Pi 5 trong Admin

Sau khi cài bản mới, vào **Admin → Đồng bộ Pi 5**. Tab này quản lý một Pi ứng với hồ sơ đã liên kết và `MQTT_ROBOT_ID` của backend. Không cần giữ tab mở. Backend phải chạy và kết nối được broker trên xe.

- Cập nhật driver và gói Nav2 cùng phiên bản. Nếu dùng Docker, build lại image và giữ volume `hc-nav-state`. Mẫu ACL trong `~/hc-nav/config/pi-nav.acl` cho phép `hc-backend` ghi và `hc-motor` đọc `hcrobot/hc_pi5_01/cmd/wifi`. Gộp vào ACL đang dùng và thay ID, prefix nếu cần. Giữ xác thực Mosquitto, giới hạn kết nối trong mạng riêng.
- **Tự động đồng bộ** mặc định bật cho Pi đã cấu hình. Backend đối chiếu map cục bộ trong `robot/maps` với danh sách Pi báo về mỗi 4 giây, gửi lần lượt khi xe dừng. Lựa chọn được lưu tại `output/runtime/pi-map-sync.json`. Phiên quét WSL có thể kết thúc trước, khi dịch vụ tự hành trên Pi kết nối lại thì quá trình đồng bộ tiếp tục. Map chỉ có trên cloud cần được tải về backend trước.
- Mỗi phiên bản gồm YAML và PGM cho bản đồ, vùng cấm và giới hạn tốc độ. Khi thiếu cả một cặp vùng, backend tạo từ vùng đã lưu trong CSDL. Khi thiếu một tệp trong cặp, hãy lưu lại lớp vùng trong **Bản đồ & Khu vực**. Lệnh `sync_map` qua MQTT QoS 1 không retain, dùng gói nén tối đa 1 MiB sau mã hóa Base64, mỗi ảnh tối đa 8 MiB. Pi kiểm tra phiên bản SHA-256, kích thước, độ phân giải và gốc tọa độ trước khi báo đã lưu. Gói lỗi sẽ được thử lại sau 45 giây. Có thể bấm **Gửi** để thử ngay.
- **Kích hoạt** chỉ dùng khi đúng khu vực, robot đứng yên và đã lưu đúng phiên bản. Pi đổi bản đồ, khởi động lại Nav2 bằng systemd hoặc Docker rồi định vị lại. Đợi đúng tên map, phiên bản và xác nhận định vị trước khi chọn Endpoint. Đổi tọa độ Endpoint trên cùng map chỉ cần gửi lệnh đích mới.
- Pi lưu phiên bản riêng trong `~/.local/state/hcrobot/maps-v1/` của tài khoản chạy Nav2 hoặc thư mục tương ứng bên trong volume Docker. Bản đồ đóng gói ban đầu trong `~/hc-nav/maps` và các bản quét cũ vẫn được giữ. Kho này nằm ngoài phạm vi sao lưu của `release.py`. Nếu cần trở về bản đóng gói khi không mở được tab, dừng xe và Nav2, sao lưu thư mục này, đổi tên riêng `active.json` rồi khởi động lại Nav2. Giữ nguyên tệp nhiệm vụ và chốt dừng.
- **Tắt Wi-Fi** áp dụng cho radio Wi-Fi của Pi, giữ nguyên Ethernet, Mosquitto nội bộ và Nav2. Dịch vụ `hc-robot` trên máy Pi cần chạy với quyền quản lý mạng như unit mặc định của dự án, NetworkManager và systemd. Pi đặt lịch bật lại bằng [systemd-run](https://man7.org/linux/man-pages/man1/systemd-run.1.html) trước khi dùng [nmcli](https://networkmanager.pages.freedesktop.org/NetworkManager/NetworkManager/nmcli.html) để tắt radio. Nếu không đặt được lịch, Pi từ chối thao tác. Lệnh **Bật Wi-Fi** sớm chỉ đến được Pi nếu còn đường mạng khác. Hẹn giờ bật radio không đảm bảo kết nối thành công với điểm phát.
- Thử 30 giây khi xe đứng yên trước và xác nhận Pi tự kết nối lại. Chỉ thử khi di chuyển nếu đã có người giám sát tại xe, có thể ngắt motor độc lập và đã thực hiện kiểm tra ở mục 4. Nếu không tự nối lại, dùng màn hình và bàn phím tại Pi để chạy `sudo nmcli radio wifi on` rồi kiểm tra `nmcli device status`.

## 4. Thử ngắt mạng trong chuyến đi

1. Chuẩn bị khu vực phẳng, trống, có giới hạn và không có người trong đường chạy. Có người đứng cạnh công tắc cắt nguồn motor độc lập với mạng và Pi. Kiểm tra dừng vật lý khi bánh nhấc khỏi mặt đất trên giá chắc chắn. Nếu không có cách dừng tại chỗ đã kiểm chứng, chỉ thử mô phỏng.
2. Đặt xe xuống, kiểm tra lại tư thế trên bản đồ. Thử đi chậm đến một đích gần khi còn mạng và kiểm tra lệnh **Dừng**. Chỉ làm bài tiếp theo nếu chuyến có mạng và thao tác dừng hoạt động đúng.
3. Gửi **Tới Đích** một lần cho điểm đủ xa để quan sát. Chờ Pi xác nhận **Đang tự đi** (`RUNNING`) và xe thực sự chuyển động. Ngắt sớm hơn có thể làm mất lệnh hoặc mất phản hồi xác nhận.
4. Lần đầu, ngắt **kết nối từ máy chạy backend tới Pi**. Có thể tắt Wi-Fi laptop nếu đó là đường duy nhất, hoặc dừng riêng tiến trình FastAPI. Đóng tab trình duyệt không làm mất kết nối backend. Giữ nguồn Pi, Mosquitto, cảm biến, driver và Nav2. Nút Dừng trên Dashboard không tới được Pi khi mất liên lạc.
5. Theo dõi trực tiếp. Nếu đường thông và định vị còn tốt, xe cần đi tiếp rồi dừng tại đích. Nếu có nguy hiểm hoặc xe lệch hướng, cắt nguồn motor tại chỗ ngay. Dừng vì mất định vị, lỗi cảm biến hoặc không tìm được đường là tình huống cần xem log, không được bỏ qua lớp bảo vệ.
6. Nối lại mạng hoặc khởi động lại backend ở cùng chế độ. Kiểm tra đúng mã nhiệm vụ và kết quả mới nhất, thường là `SUCCEEDED` khi tới đích. Không bấm gửi lại để lấy trạng thái. Kiểm tra xe không tự chạy thêm chuyến.
7. Chỉ thử mất Wi-Fi của chính Pi sau khi các bước trên đạt và đã có cách kết nối lại tại chỗ. Không dùng phiên SSH duy nhất để tự ngắt mạng Pi. Thử mất kết nối backend chưa chứng minh được phần cứng vẫn hoạt động khi giao diện Wi-Fi của Pi tắt.

Nav2 không bảo đảm dừng an toàn trong mọi tình huống. Xem [giới hạn được nêu trong tài liệu Nav2](https://docs.nav2.org/jazzy/configuration_and_development/configuration_guide/core_servers/collision_monitor/configuring_collision_monitor_node/).

## 5. Khôi phục bản trước

Dừng xe, cách ly motor, dừng backend và các phiên điều khiển. Vào lại thư mục bộ cài đã ghi ở mục 1, đặt lại `ID` bằng ID sao lưu đầu tiên. Kiểm tra trạng thái cũ bằng `sudo python3 -I release.py verify "$ID"`. Dừng hai dịch vụ robot hoặc container như mục 3. Nếu vừa tạo unit `hc-pi-nav` và trước đây nó chưa bật, chạy `sudo systemctl disable --now hc-pi-nav` trước khi khôi phục. Làm tương tự cho unit phần cứng nếu mới thêm. Dừng Mosquitto sẽ ngắt mọi máy dùng broker này, cần chọn lúc không có thiết bị khác phụ thuộc.

```bash
sudo systemctl stop mosquitto
sudo python3 -I release.py rollback "$ID"
sudo systemctl daemon-reload
```

Mặc định `rollback` khôi phục bản đồ đóng gói cùng Nav2 ở `~/hc-nav`, giữ nguyên thư mục map quét `~/HCROBOT/robot/maps`. Chỉ khi dữ liệu ở đó cũng cần phục hồi và bản sao có thư mục này, thay lệnh rollback ở trên bằng `sudo python3 -I release.py rollback "$ID" --restore-maps`. Lệnh này khôi phục cả code và map, đồng thời chuyển thư mục map hiện tại nếu khác sang `maps.replaced-<ID mới>` để đối chiếu. Không dùng tùy chọn này chỉ vì WSL chưa điều khiển được xe.

Chỉ tiếp tục khi khôi phục thành công. Công cụ sao lưu thêm trạng thái trước khi khôi phục, chuyển tệp thay đổi sang tên dự phòng và kiểm tra lại từng tệp. Tự đối chiếu trạng thái `enabled` và `active` đã in. Chỉ bật lại tự khởi động cho dịch vụ từng được bật, khởi động lại các dịch vụ từng chạy theo thứ tự broker, phần cứng và điều hướng nếu có. Với Docker, giữ container mới ở trạng thái dừng và khôi phục tên, cấu hình khởi động của container cũ. Công cụ không tự bật dịch vụ hay đổi container.

Khôi phục `backend/.env` từ bản sao riêng. Nếu đã liên kết qua Admin, giữ bản sao và đổi tên `output/runtime/pi-map-sync.json` khi backend đã dừng để bỏ liên kết này. Nếu trước đây dùng WSL, kiểm tra `PI_NAV_PROFILE` trống, chế độ Pi tự hành đã tắt, quyền MQTT đúng và không còn Nav2 trên Pi đang điều khiển xe. Chạy lại `.\start_all.bat` theo cấu hình cũ. Kiểm tra an toàn tại chỗ trước khi vận hành lại.
