import os
import xml.etree.ElementTree as ET

script_dir = os.path.dirname(os.path.abspath(__file__))
world_path = os.path.join(script_dir, "..", "worlds", "hotel_room.world")
tree = ET.parse(world_path)
root = tree.getroot()
world = root.find('world')
if world is None:
    raise RuntimeError(f"Missing <world> element in {world_path}")

print("=== DANH SACH CAC MODEL TRONG WORLD ===")
for model in world.findall('model'):
    name = model.get('name')
    pose = model.find('pose')
    pose_str = pose.text if pose is not None else "no pose"
    
    # Check sizes
    boxes = [b.text for b in model.findall('.//box/size')]
    cylinders = []
    for c in model.findall('.//cylinder'):
        r_el, l_el = c.find('radius'), c.find('length')
        if r_el is not None and l_el is not None:
            cylinders.append((r_el.text, l_el.text))
    meshes = [m.text for m in model.findall('.//mesh/scale')]
    
    print(f"\nModel: {name} (Pose: {pose_str})")
    if boxes:
        print(f"  Box sizes: {boxes[:3]}")
    if cylinders:
        print(f"  Cylinders (r, l): {cylinders[:3]}")
    if meshes:
        print(f"  Mesh scales: {meshes[:3]}")

print("\n=== TRANG THAI STATE CUA CAC MODEL ===")
state = world.find('state')
if state is not None:
    for sm in state.findall('model'):
        s_name = sm.get('name')
        pose_el = sm.find('pose')
        scale_el = sm.find('scale')
        s_pose = pose_el.text if pose_el is not None else ""
        s_scale = scale_el.text if scale_el is not None else ""
        print(f"{s_name:25}: pose={s_pose} | scale={s_scale}")
