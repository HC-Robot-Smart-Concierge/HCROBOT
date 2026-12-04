import sys, ast, json, xml.etree.ElementTree as ET
sys.path.insert(0, ".")
from tests.report5.ut_spec import FUNCTIONS, ROWS
junit = ET.parse(sys.argv[1]).getroot()
res = {}
for c in junit.iter("testcase"):
    key = c.get("name").split("[", 1)[1].rstrip("]")
    res[key] = "F" if (c.find("failure") is not None or c.find("error") is not None) else "P"
CLASS = {"advertisements": "advertisements.py", "facility_ads_sync": "facility_ads_sync.py", "logger_service": "logger_service.py", "logs_router": "logs.py", "feedback_service": "feedback_service.py", "concierge_router": "concierge.py", "video_call_manager": "VideoCallManager", "concierge_recordings": "concierge_recordings.py", "cloudinary_service": "CloudinaryService", "reception_rooms": "reception_rooms.py", "housekeeping": "housekeeping.py", "reception": "reception.py", "admin_ops_helpers": "admin_ops_helpers.py", "taxi": "taxi.py", "room_service_helpers": "room_service_helpers.py", "workflow_router": "workflows.py", "workflow_runtime": "WorkflowRuntime", "ros2_service": "Ros2RuntimeService", "map_router": "map.py", "waypoint_router": "map_waypoints.py", "robot_control": "robot_control.py", "rag_endpoint": "rag.py", "obsidian_service": "ObsidianRAGService", "ai_endpoint": "ai.py", "chat_service": "ai_chat_service.py", "chroma": "chroma.py", "ollama_service": "ollama_service.py", "scenario_matcher": "ScenarioService", "auth_endpoint": "auth.py", "staff_endpoint": "staff.py", "prompt_guard": "prompt_guard.py", "speech_language": "speech_language.py", "security": "security.py", "session_manager": "SessionMemoryManager"}
out = []
for code, (module, name, path, req) in FUNCTIONS.items():
    tree = ast.parse(open(path, encoding="utf-8").read())
    wanted = [w.strip(" ()") for w in name.replace("(", "/").replace(")", "").split("/")]
    wanted = [w for w in wanted if w and not w[0].isupper()]
    found = {}
    for n in ast.walk(tree):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in wanted:
            found[n.name] = n.end_lineno - n.lineno + 1
    assert set(wanted) <= set(found), (code, wanted, found)
    cases = [dict(id=r[1], type=r[2], desc=r[3], input=r[4], expected=r[5], result=res[f"{code}-{r[1]}"]) for r in ROWS if r[0] == code]
    out.append(dict(code=code, cls=CLASS[module], name=name, path=path, req=req, loc=sum(found.values()), cases=cases))
json.dump(out, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)
for f in out: print(f["code"], f["loc"], len(f["cases"]), sum(c["result"] == "P" for c in f["cases"]))
