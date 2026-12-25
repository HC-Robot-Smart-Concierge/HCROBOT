import argparse
import sys
import time
from ros2_configs.ros2_mqtt_cmd import Ros2MqttMotionClient
import logging

logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] [%(levelname)s] %(message)s',
    datefmt='%H:%M:%S'
)
logger = logging.getLogger("LaptopTeleop")


def get_key_nonblocking() -> str:
    """Đọc 1 phím từ bàn phím không chặn (Non-blocking keyboard read)."""
    try:
        import msvcrt
        if msvcrt.kbhit():
            ch = msvcrt.getch().decode('utf-8', errors='ignore')
            return ch.lower()
        return ''
    except ImportError:
        pass

    if sys.platform != "win32":
        try:
            import select
            import tty
            import termios
            fd = sys.stdin.fileno()
            old_settings = termios.tcgetattr(fd)
            try:
                tty.setraw(fd)
                rlist, _, _ = select.select([fd], [], [], 0.05)
                if rlist:
                    ch = sys.stdin.read(1)
                    return ch.lower()
                return ''
            finally:
                termios.tcsetattr(fd, termios.TCSADRAIN, old_settings)
        except Exception:
            return ''
    return ''


def main():
    parser = argparse.ArgumentParser(description="MQTT WASD controller")
    parser.add_argument("host", nargs="?")
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    client = Ros2MqttMotionClient.from_env(default_host="100.93.152.7")
    client.source = "laptop"
    if args.host:
        client.broker_host = args.host
    if args.port is not None:
        client.broker_port = args.port

    print("\n" + "=" * 60)
    print(f"  LAPTOP REMOTE WASD CONTROLLER -> PI 5 ({client.broker_host}:{client.broker_port})")
    print("=" * 60)
    print("  [W] : ĐI THẲNG (Forward)")
    print("  [S] : LÙI (Backward)")
    print("  [A] : QUẸO TRÁI (Turn Left)")
    print("  [D] : QUẸO PHẢI (Turn Right)")
    print("  [X] hoặc [Space] : DỪNG (Stop)")
    print("  [Q] : THOÁT (Quit)")
    print("=" * 60)
    print("Nhấn phím WASD để gửi lệnh trực tiếp sang Pi 5 qua Tailscale...\n")

    if not client.start():
        raise SystemExit("Không khởi động được MQTT. Kiểm tra paho-mqtt.")
    last_key = 0.0
    current_cmd = "stop"
    last_sent_time = 0

    try:
        while True:
            key = get_key_nonblocking()
            now = time.monotonic()
            if key in ("q", "\x03"):
                break
            if not client.connected:
                current_cmd = "stop"
            elif key in ("w", "a", "s", "d"):
                current_cmd = key
                last_key = now
            elif key in ("x", " ") or (current_cmd != "stop" and now - last_key > 0.35):
                current_cmd = "stop"
                client.publish_command("stop")
            # An idle terminal must not continuously cancel local navigation.
            if current_cmd != "stop" and now - last_sent_time >= 0.1:
                pwm = 38 if current_cmd in ("a", "d") else 30
                client.publish_command(current_cmd, speed=pwm, qos=0)
                last_sent_time = now
            elif current_cmd == "stop" and client.stop_retry_due:
                client.publish_command("stop")

            time.sleep(0.02)
    except KeyboardInterrupt:
        print("\nĐã dừng Laptop Teleop.")
    finally:
        try:
            if not client.stop_and_wait():
                logger.warning("Pi chưa xác nhận lệnh dừng.")
            client.close()
        except Exception:
            pass


if __name__ == '__main__':
    main()
