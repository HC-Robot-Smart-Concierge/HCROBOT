// Thanh icon ben phai cua tab Physical Map: bam icon de mo popup tuong ung.
// 7 nhom chuc nang cot loi + 1 nut dong/mo tat ca.

export const PANEL_SECTIONS = [
  { key: 'SYSTEM', label: 'Hệ thống & Định vị', labelEn: 'System & Localization' },
  { key: 'APPEARANCE', label: 'Hiển thị bản đồ', labelEn: 'Map Display' },
  { key: 'MAP_ITEMS', label: 'Điểm mốc & Vùng', labelEn: 'Waypoints & Zones', tab: true },
  { key: 'ROUTES', label: 'Thư viện workflow', labelEn: 'Workflow Library', tab: true },
  { key: 'TELEOP', label: 'Lái tay', labelEn: 'Manual Teleop', tab: true },
  { key: 'HARDWARE', label: 'Trạng thái phần cứng', labelEn: 'Hardware Status', tab: true },
  { key: 'DIAGNOSTICS', label: 'MQTT Trace & Log', labelEn: 'MQTT Trace & Log', tab: true },
];

export function panelSectionLabel(section, language = 'VI') {
  if (!section) return language === 'EN' ? 'Control Panel' : 'Bảng điều khiển';
  return language === 'EN' ? (section.labelEn || section.label) : section.label;
}

export const PANEL_STORAGE_KEY = 'hcrobot.physicalMap.panel';
const DEFAULT_PANEL = { open: true, section: 'SYSTEM' };
const SECTION_KEYS = new Set(PANEL_SECTIONS.map((s) => s.key));
const LEGACY_SECTION_MAP = {
  telemetry: 'SYSTEM',
  nav2: 'SYSTEM',
  pose: 'SYSTEM',
  WAYPOINTS: 'MAP_ITEMS',
  ZONES: 'MAP_ITEMS',
  ADD: 'MAP_ITEMS',
  TRACE_LOG: 'DIAGNOSTICS',
};

export function normalizePanelSection(section) {
  if (!section) return DEFAULT_PANEL.section;
  if (SECTION_KEYS.has(section)) return section;
  return LEGACY_SECTION_MAP[section] || DEFAULT_PANEL.section;
}

// clicked = key cua icon; null = nut thu gon/mo rong (giu nguyen phan dang chon).
export function nextPanelState(state, clicked) {
  if (clicked == null) return { open: !state.open, section: state.section };
  if (state.open && state.section === clicked) return { open: false, section: clicked };
  return { open: true, section: clicked };
}

// Keep the workflow popup clear of other tools while editing routes.
export function showMapPanel(current, section) {
  if (section === 'ROUTES') return ['ROUTES'];
  const panels = current.filter((key) => key !== 'ROUTES');
  return panels.includes(section) ? panels : [...panels, section];
}

// Kich thuoc canvas = dung khung chua (px nguyen); toi thieu 320 x 240 khi khung chua do duoc.
export function fitCanvasSize(width, height) {
  const w = Number.isFinite(width) ? Math.floor(width) : 0;
  const h = Number.isFinite(height) ? Math.floor(height) : 0;
  return { width: Math.max(320, w), height: Math.max(240, h) };
}

export function loadPanelState() {
  try {
    const raw = localStorage.getItem(PANEL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PANEL };
    const data = JSON.parse(raw);
    return {
      open: typeof data?.open === 'boolean' ? data.open : DEFAULT_PANEL.open,
      section: normalizePanelSection(data?.section),
    };
  } catch {
    return { ...DEFAULT_PANEL };
  }
}

export function savePanelState(state) {
  try {
    localStorage.setItem(
      PANEL_STORAGE_KEY,
      JSON.stringify({ open: !!state.open, section: normalizePanelSection(state.section) })
    );
  } catch {
    // trinh duyet chan luu tru: bo qua, chi mat phan ghi nho
  }
}
