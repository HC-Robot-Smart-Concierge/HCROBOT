import { catalogFieldLabels } from './adminCatalogDocument';
import { normalizeVoiceText } from './menuVoiceAssistant';
import { getSystemTimezone, parseUtcDate } from './systemTimezone';

export const catalogNames = {
  types: ['Loại dịch vụ', 'Service types'],
  maintenance: ['Danh mục sự cố', 'Issue catalog'],
  'room-service': ['Dịch vụ phòng', 'Room services'],
  dishes: ['Danh mục món ăn', 'Dish catalog'],
  menus: ['Thực đơn', 'Menus'],
  'menu-items': ['Món trong thực đơn', 'Menu items'],
  bell: ['Dịch vụ hành lý', 'Bell services'],
  reception: ['Dịch vụ lễ tân', 'Front desk services'],
  taxi: ['Danh bạ hãng taxi', 'Taxi directory'],
};

export const catalogCategories = {
  maintenance: {
    hvac: ['Điều hòa và thông gió', 'AC & Climate'],
    plumbing: ['Nước và vệ sinh', 'Plumbing'],
    electrical: ['Điện và chiếu sáng', 'Electrical'],
    door_lock: ['Khóa cửa và thẻ từ', 'Door & Lock'],
    media_network: ['Wi-Fi và tivi', 'Wi-Fi & Media'],
    other: ['Khác', 'Other'],
  },
  'room-service': {
    bath: ['Khăn và đồ dùng phòng', 'Towels & amenities'],
    spa: ['Massage tại phòng', 'In-room massage'],
    bedding: ['Gối và chăn', 'Pillows & blankets'],
    housekeeping: ['Dọn phòng', 'Room cleaning'],
    laundry: ['Giặt ủi', 'Laundry'],
  },
  dishes: {
    'Khai vị': ['Khai vị', 'Starter'],
    'Món chính': ['Món chính', 'Main course'],
    'Đồ uống': ['Đồ uống', 'Drinks'],
    'Tráng miệng': ['Tráng miệng', 'Dessert'],
    'Ăn nhẹ': ['Ăn nhẹ', 'Snack'],
    'Món phụ': ['Món phụ', 'Side dish'],
    'Khai vị & Ăn nhẹ': ['Khai vị & Ăn nhẹ', 'Appetizers & Snacks'],
    'Súp & Cháo': ['Súp & Cháo', 'Soups & Porridge'],
    'Salad & Gỏi': ['Salad & Gỏi', 'Salads'],
    'Hải sản': ['Hải sản', 'Seafood'],
    'Mì – Cơm – Pasta': ['Mì – Cơm – Pasta', 'Noodles, Rice & Pasta'],
    'Lẩu': ['Lẩu', 'Hotpot'],
    'Rau & Món thêm': ['Rau & Món thêm', 'Sides & Vegetables'],
    'Trái cây & Tráng miệng': ['Trái cây & Tráng miệng', 'Desserts & Fruit'],
  },
  menus: {
    Food: ['Món ăn', 'Food'],
    Beverage: ['Đồ uống', 'Beverage'],
    Dessert: ['Tráng miệng', 'Dessert'],
    Combo: ['Combo', 'Combo'],
    'Room Service': ['Phục vụ tại phòng', 'Room Service'],
    'A La Carte': ['Gọi món', 'À la carte'],
    Buffet: ['Tiệc tự chọn', 'Buffet'],
  },
  bell: {
    luggage: ['Hành lý', 'Luggage'],
    room_move: ['Chuyển phòng', 'Room move'],
    lost_found: ['Đồ thất lạc', 'Lost & Found'],
  },
  reception: { request: ['Yêu cầu lễ tân', 'Front desk request'] },
  taxi: { taxi: ['Hãng taxi', 'Taxi company'] },
};

function categoryAliases(labels, variants) {
  const aliases = Object.entries(labels).flatMap(([key, names]) => [key, ...names].map((name) => [name, key]));
  return new Map([...aliases, ...Object.entries(variants)].map(([name, key]) => [normalizeVoiceText(name), key]));
}

const dishCategoryAliases = categoryAliases(catalogCategories.dishes, {
  Appetizer: 'Khai vị',
  Appetizers: 'Khai vị',
  'Main dishes': 'Món chính',
  'Main dish': 'Món chính',
  Beverage: 'Đồ uống',
  Beverages: 'Đồ uống',
  Desserts: 'Tráng miệng',
  Snacks: 'Ăn nhẹ',
  'Side dishes': 'Món phụ',
  'Desserts & Fruits': 'Trái cây & Tráng miệng',
});
const menuCategoryAliases = categoryAliases(catalogCategories.menus, {
  Drinks: 'Beverage',
  Beverages: 'Beverage',
  Desserts: 'Dessert',
});

export function catalogCategoryKey(catalog, value) {
  const aliases = catalog === 'menus' ? menuCategoryAliases
    : ['dishes', 'menu-items'].includes(catalog) ? dishCategoryAliases : null;
  return aliases?.get(normalizeVoiceText(value)) ?? value;
}

export const catalogPriorities = {
  LOW: ['Thấp', 'Low'], NORMAL: ['Bình thường', 'Normal'],
  HIGH: ['Cao', 'High'], URGENT: ['Khẩn cấp', 'Urgent'],
};

const departments = {
  'DEP-RECEPTION': ['Lễ tân', 'Reception'],
  'DEP-BELL': ['Hành lý', 'Bell Services'],
  'DEP-MAINTENANCE': ['Kỹ thuật', 'Maintenance'],
  'DEP-ROOMSERVICE': ['Dịch vụ phòng', 'Room Service'],
  'DEP-HOUSEKEEPING': ['Buồng phòng', 'Housekeeping'],
  'DEP-FB': ['Ẩm thực', 'Food & Beverage'],
  'DEP-KITCHEN': ['Bếp', 'Kitchen'],
  'DEP-RESTAURANT': ['Nhà hàng', 'Restaurant'],
  'DEP-CONCIERGE': ['Hỗ trợ khách', 'Concierge'],
  'DEP-TAXI': ['Điều phối taxi', 'Taxi & Transport'],
};

const operations = { add: ['Thêm', 'Add'], edit: ['Sửa', 'Edit'], delete: ['Xóa', 'Delete'] };
const statuses = { pending: ['Chờ duyệt', 'Pending'], approved: ['Đã duyệt', 'Approved'], rejected: ['Đã từ chối', 'Rejected'] };
const localized = (values, key, english) => values[key]?.[english ? 1 : 0] ?? key;

export const catalogName = (key, english) => localized(catalogNames, key, english);
export const fieldLabel = (key, english) => localized(catalogFieldLabels, key, english);
export const departmentLabel = (key, english) => localized(departments, key, english);
export const operationLabel = (key, english) => localized(operations, key, english);
export const ticketStatus = (key, english) => localized(statuses, key, english);
export const entryName = (entry, english) => entry?.[english ? 'name_en' : 'name_vi'] || entry?.name || entry?.id;
export const entryDetails = (entry, english) => entry?.[english ? 'description_en' : 'description_vi'] || entry?.description;

export function displayCatalogValue(key, value, catalog, english) {
  if (value == null || value === '') return '—';
  if (key === 'category') {
    return localized(catalogCategories[catalog === 'menu-items' ? 'dishes' : catalog] || {}, catalogCategoryKey(catalog, value), english);
  }
  if (key === 'priority') return localized(catalogPriorities, value, english);
  if (key === 'price') return new Intl.NumberFormat(english ? 'en-VN' : 'vi-VN', { style: 'currency', currency: 'VND' }).format(value);
  if (['prep_time', 'prep_time_minutes', 'estimated_fix_time'].includes(key)) return `${value} ${english ? 'min' : 'phút'}`;
  if (typeof value === 'boolean') return value ? (english ? 'Yes' : 'Có') : (english ? 'No' : 'Không');
  return value;
}

export function displayTicketDate(date, english, timeZone = null) {
  const parsed = parseUtcDate(date);
  if (!parsed) return String(date || '');
  return new Intl.DateTimeFormat(english ? 'en-GB' : 'vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: timeZone || getSystemTimezone(),
  }).format(parsed);
}

export function catalogErrorMessage(error, english) {
  const messages = {
    403: ['Tài khoản không có quyền thao tác với danh mục này.', 'Your account cannot change this catalog.'],
    404: ['Mục này không còn trong danh mục.', 'This entry is no longer in the catalog.'],
    409: ['Dữ liệu đã thay đổi hoặc món đã có trong thực đơn. Hãy tải lại để kiểm tra.', 'The entry changed or the dish is already in the menu. Refresh to check.'],
    422: ['Kiểm tra lại thông tin và các trường bắt buộc.', 'Check the details and required fields.'],
  };
  return (messages[error.status] || ['Không thể thực hiện thao tác. Hãy thử lại.', 'Could not complete the action. Try again.'])[english ? 1 : 0];
}
