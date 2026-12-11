import asyncio
import json
import logging
import socket
import time
from typing import Dict, Any, Optional, List
from fastapi import WebSocket

logger = logging.getLogger(__name__)

_HOST_IPS_CACHE: tuple[float, List[str]] = (0.0, [])
_LAN_PEERS_CACHE: tuple[float, List[str]] = (0.0, [])
_NETWORK_CACHE_TTL_SEC = 60.0


def get_host_ips() -> List[str]:
    """Lấy danh sách địa chỉ IPv4 thực tế của máy chủ (LAN Wi-Fi và Tailscale) hỗ trợ WebRTC P2P (có cache 60s)."""
    global _HOST_IPS_CACHE
    now = time.monotonic()
    if _HOST_IPS_CACHE[1] and (now - _HOST_IPS_CACHE[0]) < _NETWORK_CACHE_TTL_SEC:
        return list(_HOST_IPS_CACHE[1])

    ips = []
    # 1. Thử qua default gateway (thường là Wi-Fi / Ethernet LAN)
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.5)
        s.connect(('8.8.8.8', 80))
        primary_ip = s.getsockname()[0]
        s.close()
        if primary_ip and primary_ip != '127.0.0.1':
            ips.append(primary_ip)
    except Exception:
        pass

    # 2. Lấy thêm các IP phụ của host (đặc biệt là IP Tailscale 100.x.x.x)
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if ip and ip != '127.0.0.1' and not ip.startswith('169.254.') and ip not in ips:
                ips.append(ip)
    except Exception:
        pass

    result = ips if ips else ['127.0.0.1']
    _HOST_IPS_CACHE = (now, result)
    return list(result)


def get_lan_ip() -> str:
    """Lấy địa chỉ IPv4 chính của máy chủ."""
    return get_host_ips()[0]


def is_private_or_tailscale_ip(ip_str: Optional[str]) -> bool:
    """Kiểm tra IP có phải là IP mạng nội bộ (LAN 192.168.x.x, 10.x.x.x, 172.16.x.x) hoặc Tailscale (100.x.x.x) hay không."""
    if not ip_str:
        return False
    try:
        import ipaddress
        ip = ipaddress.ip_address(ip_str)
        return ip.is_private or ip_str.startswith("100.")
    except Exception:
        return False


def get_lan_peer_ips() -> List[str]:
    """Lấy danh sách các IP thiết bị nội bộ (Wi-Fi LAN) từ bảng ARP với cache 60s để không block signaling."""
    global _LAN_PEERS_CACHE
    now = time.monotonic()
    if (now - _LAN_PEERS_CACHE[0]) < _NETWORK_CACHE_TTL_SEC and _LAN_PEERS_CACHE[0] > 0:
        return list(_LAN_PEERS_CACHE[1])

    import subprocess
    import re
    ips = []
    host_ips = get_host_ips()

    # 1. Quét các thiết bị động trong cùng mạng LAN qua bảng ARP
    try:
        out = subprocess.check_output('arp -a', shell=True, text=True, timeout=1.5)
        for line in out.splitlines():
            m = re.search(r'((?:192\.168\.|10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)\d+\.\d+)\s+([0-9a-fA-F-]+)\s+dynamic', line.strip())
            if m:
                ip = m.group(1)
                if not ip.endswith('.1') and not ip.endswith('.255') and ip not in host_ips and ip not in ips:
                    ips.append(ip)
    except Exception:
        pass

    _LAN_PEERS_CACHE = (now, ips)
    return list(ips)


class VideoCallManager:
    """
    Quản lý phòng gọi và WebSocket Signaling Hub cho WebRTC Video Call 2 chiều
    giữa Robot Kiosk (Guest) và Concierge Staff Dashboard (Tổng đài viên).
    Hỗ trợ chuẩn hóa alias (ticket_code, request_id, support_session_id) về cùng 1 phòng.
    """

    def __init__(self):
        # session_id -> { "guest": {"ws": ws, ...}, "staff": {"ws": ws, ...} }
        self.rooms: Dict[str, Dict[str, Dict[str, Any]]] = {}
        # alias -> canonical_session_id
        self.aliases: Dict[str, str] = {}

    def register_alias(self, canonical_id: str, *aliases: Optional[str]):
        """Đăng ký các định danh tương đương (ticket_code, req.id, session_code) về cùng phòng gọi."""
        if not canonical_id:
            return
        c_id = canonical_id.strip()
        for a in aliases:
            if a and isinstance(a, str):
                alias_clean = a.strip()
                self.aliases[alias_clean] = c_id
        logger.info(f"[VideoCall] Registered aliases for canonical room '{c_id}': {list(aliases)}")

    def resolve_session_id(self, session_id: str) -> str:
        """Chuẩn hóa session_id về canonical ID duy nhất để 2 bên luôn gặp nhau."""
        if not session_id:
            return "default-room"
        s = session_id.strip()
        # Nếu đã có alias trực tiếp
        if s in self.aliases:
            return self.aliases[s]
        return s

    async def connect(self, websocket: WebSocket, session_id: str, role: str, name: str = "User"):
        """Kết nối WebSocket của một peer vào phòng gọi đã được chuẩn hóa."""
        await websocket.accept()
        canonical_session = self.resolve_session_id(session_id)

        if canonical_session not in self.rooms:
            self.rooms[canonical_session] = {}

        self.rooms[canonical_session][role] = {
            "ws": websocket,
            "role": role,
            "name": name,
        }
        logger.info(
            f"[VideoCall] Peer joined: role='{role}', name='{name}', "
            f"input_session='{session_id}', canonical_room='{canonical_session}'"
        )

        # Gửi thông tin server LAN IP và Tailscale IPs cho peer để hỗ trợ de-anonymize mDNS candidate
        try:
            host_ips = await asyncio.to_thread(get_host_ips)
            await websocket.send_text(json.dumps({
                "type": "server_info",
                "lan_ip": host_ips[0],
                "all_ips": host_ips,
            }))
        except Exception:
            pass

        # Thông báo cho peer còn lại trong phòng (nếu đã vào trước)
        other_role = "staff" if role == "guest" else "guest"
        if other_role in self.rooms[canonical_session]:
            other_peer = self.rooms[canonical_session][other_role]
            # Báo cho người vừa vào biết người kia đã có mặt
            try:
                await websocket.send_text(json.dumps({
                    "type": "peer_joined",
                    "role": other_role,
                    "name": other_peer["name"],
                    "is_initiator": (role == "guest"),
                }))
            except Exception as e:
                logger.warning(f"[VideoCall] Failed to send peer_joined to new peer: {e}")

            # Báo cho người kia biết bạn mới vào
            try:
                await other_peer["ws"].send_text(json.dumps({
                    "type": "peer_joined",
                    "role": role,
                    "name": name,
                    "is_initiator": (role == "guest"),
                }))
            except Exception as e:
                logger.warning(f"[VideoCall] Failed to send peer_joined to existing peer: {e}")

    def disconnect(self, websocket: WebSocket, session_id: str):
        """Ngắt kết nối và dọn dẹp phòng gọi khi peer rời đi."""
        canonical_session = self.resolve_session_id(session_id)
        if canonical_session in self.rooms:
            for role, data in list(self.rooms[canonical_session].items()):
                if data["ws"] == websocket:
                    logger.info(f"[VideoCall] Peer disconnected: role='{role}', canonical_room='{canonical_session}'")
                    del self.rooms[canonical_session][role]
                    break

            # Nếu phòng trống -> xóa phòng
            if not self.rooms[canonical_session]:
                del self.rooms[canonical_session]
            else:
                # Báo cho peer còn lại rằng đối phương đã ngắt kết nối
                for remaining_role, data in self.rooms[canonical_session].items():
                    try:
                        import asyncio
                        asyncio.create_task(data["ws"].send_text(json.dumps({
                            "type": "peer_disconnected",
                            "message": "Đối phương đã ngắt kết nối cuộc gọi.",
                        })))
                    except Exception:
                        pass

    async def forward_signaling_message(self, websocket: WebSocket, session_id: str, message_data: Dict[str, Any]):
        """Chuyển tiếp gói tin signaling (offer, answer, candidate, hangup, check_peer,...) tới peer đối diện."""
        canonical_session = self.resolve_session_id(session_id)
        if canonical_session not in self.rooms:
            return

        room = self.rooms[canonical_session]
        msg_type = message_data.get("type")

        # Ping / Keepalive
        if msg_type in ("check_peer", "ping"):
            try:
                await websocket.send_text(json.dumps({"type": "pong"}))
            except Exception:
                pass
            return

        # Xác định role của bên gửi tin nhắn
        sender_role = None
        for r_name, r_data in room.items():
            if r_data["ws"] == websocket:
                sender_role = r_name
                break

        # De-anonymize mDNS (.local) ICE candidates bang IP phu hop cua nguoi gui
        if msg_type == "candidate" and "candidate" in message_data:
            cand_obj = message_data.get("candidate")
            if isinstance(cand_obj, dict) and "candidate" in cand_obj:
                cand_str = cand_obj.get("candidate", "")
                if ".local" in cand_str:
                    # Forward candidate goc truoc
                    for role, data in room.items():
                        if data["ws"] != websocket:
                            try:
                                await data["ws"].send_text(json.dumps(message_data))
                            except Exception as e:
                                logger.warning(f"[VideoCall] Loi forward candidate goc toi {role}: {e}")

                    # Chon tap IP phu hop cua nguoi gui de de-anonymize .local
                    target_ips = []
                    client_host = websocket.client.host if websocket.client else None

                    if sender_role == "staff":
                        # Staff luon la AdminStaff tren Laptop may chu -> luon de-anonymize bang LAN IP & Tailscale IP cua Laptop
                        target_ips = await asyncio.to_thread(get_host_ips)
                    elif is_private_or_tailscale_ip(client_host):
                        # Guest ket noi truc tiep bang IP LAN hoac Tailscale
                        target_ips = [client_host]
                    else:
                        # Guest ket noi qua Cloudflare proxy -> de-anonymize bang IP thuc cua dien thoai trong bang ARP (non-blocking)
                        target_ips = await asyncio.to_thread(get_lan_peer_ips)

                    import re
                    for t_ip in target_ips:
                        if not t_ip:
                            continue
                        unmdns_str = re.sub(r'([a-zA-Z0-9_\-]+\.local)', t_ip, cand_str)
                        if unmdns_str != cand_str:
                            logger.info(f"[VideoCall] Forwarding de-anonymized candidate ({t_ip}) for {sender_role}")
                            alt_msg = dict(message_data)
                            alt_cand = dict(cand_obj)
                            alt_cand["candidate"] = unmdns_str
                            alt_msg["candidate"] = alt_cand
                            for role, data in room.items():
                                if data["ws"] != websocket:
                                    try:
                                        await data["ws"].send_text(json.dumps(alt_msg))
                                    except Exception as e:
                                        logger.warning(f"[VideoCall] Loi forward unmdns candidate ({t_ip}) toi {role}: {e}")
                    return

        receivers = [role for role, data in room.items() if data["ws"] != websocket]
        if msg_type in ("live_subtitle", "live_audio", "live_audio_status"):
            # Chẩn đoán luồng phiên dịch 2 chiều: chỉ log metadata, không log nội dung câu nói/âm thanh
            logger.info(
                f"[VideoCall Relay] type={msg_type} sender={sender_role} -> {receivers or 'NO_PEER'} "
                f"utteranceId={message_data.get('utteranceId')} seq={message_data.get('seq')} "
                f"needsTrans={message_data.get('needsTranslation')} "
                f"audioLen={len(message_data.get('audioBase64') or '')} room='{canonical_session}'"
            )

        for role, data in room.items():
            if data["ws"] != websocket:
                try:
                    await data["ws"].send_text(json.dumps(message_data))
                except Exception as e:
                    logger.warning(f"[VideoCall] Lỗi chuyển tiếp signaling tới {role} in '{canonical_session}': {e}")

    def get_room_state(self, session_id: str) -> Dict[str, Any]:
        """Lấy trạng thái hiện tại của phòng gọi."""
        canonical_session = self.resolve_session_id(session_id)
        if canonical_session not in self.rooms:
            return {"active": False, "canonical_room": canonical_session, "peers": []}
        return {
            "active": True,
            "canonical_room": canonical_session,
            "peers": [
                {"role": data["role"], "name": data["name"]}
                for data in self.rooms[canonical_session].values()
            ]
        }


video_call_manager = VideoCallManager()

