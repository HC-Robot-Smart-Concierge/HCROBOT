"""Validate Pi vision MQTT payloads before forwarding to ROS."""
import json


def vision_message(data):
    """The JSON text to publish, or None when the packet is not a detection result."""
    try:
        payload = json.loads(data.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.pop('type', None) != 'person_detections':
        return None
    return json.dumps(payload, ensure_ascii=False)
