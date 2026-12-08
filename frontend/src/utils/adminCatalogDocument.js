import { extractMarkdownTables, formatMarkdownTable } from './markdownTableHelper';
import { formatSystemIsoDateTime, parseUtcDate } from './systemTimezone';

export const catalogFieldLabels = {
  id: ['Mã bản ghi', 'Record ID'],
  code: ['Mã dịch vụ', 'Service code'],
  department: ['Bộ phận', 'Department'],
  department_id: ['Mã bộ phận', 'Department ID'],
  name: ['Tên', 'Name'],
  name_vi: ['Tên tiếng Việt', 'Vietnamese name'],
  name_en: ['Tên tiếng Anh', 'English name'],
  category: ['Phân loại', 'Category'],
  priority: ['Mức ưu tiên', 'Priority'],
  description: ['Mô tả', 'Description'],
  description_vi: ['Mô tả tiếng Việt', 'Vietnamese description'],
  description_en: ['Mô tả tiếng Anh', 'English description'],
  estimated_fix_time: ['Dự kiến xử lý (phút)', 'Estimated repair time (minutes)'],
  prep_time: ['Thời gian chuẩn bị (phút)', 'Preparation time (minutes)'],
  prep_time_minutes: ['Thời gian chuẩn bị (phút)', 'Preparation time (minutes)'],
  is_active: ['Đang bật', 'Enabled'],
  is_available: ['Đang phục vụ', 'Available'],
  display_order: ['Thứ tự hiển thị', 'Display order'],
  price: ['Giá', 'Price'],
  unit: ['Đơn vị tính', 'Unit'],
  currency: ['Tiền tệ', 'Currency'],
  badge: ['Nhãn', 'Badge'],
  image_url: ['Đường dẫn ảnh', 'Image URL'],
  menu_id: ['Mã thực đơn', 'Menu ID'],
  menu_name: ['Tên thực đơn', 'Menu name'],
  food_item_id: ['Mã món ăn', 'Dish ID'],
  created_at: ['Ngày tạo', 'Created at'],
  updated_at: ['Lần cập nhật', 'Updated at'],
  hotline: ['Số điện thoại', 'Phone number'],
  short_code: ['Số rút gọn', 'Short code'],
};

const documents = [
  ['types', 'service-types.md', 'Loại dịch vụ', 'Service types'],
  ['maintenance', 'maintenance-catalog.md', 'Danh mục sự cố kỹ thuật', 'Maintenance catalog'],
  ['room-service', 'room-service-catalog.md', 'Danh mục dịch vụ phòng', 'Room service catalog'],
  ['dishes', 'kitchen-dishes.md', 'Danh mục món ăn', 'Dish catalog'],
  ['menus', 'kitchen-menus.md', 'Thực đơn', 'Menus'],
  ['menu-items', 'kitchen-menu-items.md', 'Giá và món trong thực đơn', 'Menu items and prices'],
  ['bell', 'bell-services.md', 'Dịch vụ hành lý', 'Bell services'],
  ['reception', 'reception-services.md', 'Dịch vụ lễ tân', 'Front desk services'],
  ['taxi', 'taxi-partners.md', 'Danh bạ hãng taxi', 'Taxi directory'],
];

const yes = (english) => english ? 'Yes' : 'Có';
const no = (english) => english ? 'No' : 'Không';
const fieldValue = (field, value, english, timeZone) => {
  if (typeof value === 'boolean') return value ? yes(english) : no(english);
  if ((field === 'created_at' || field === 'updated_at') && value) {
    return formatSystemIsoDateTime(value, timeZone) || value;
  }
  return value ?? '';
};

export function catalogSources(data, english, timeZone = null) {
  return documents.flatMap(([key, filename, vi, en]) => {
    const source = data[key];
    if (!source) return [];
    const title = english ? en : vi;
    const { columns, rows, editable } = source;
    const headers = columns.map((field) => catalogFieldLabels[field][english ? 1 : 0]);
    const tableRows = rows.map((row) => columns.map((field) => fieldValue(field, row[field], english, timeZone)));
    const content = `# ${title}\n\n${formatMarkdownTable(headers, tableRows)}\n`;
    const lastModified = rows.reduce((latest, row) => {
      if (!row.updated_at) return latest;
      if (!latest) return row.updated_at;
      const rowMs = parseUtcDate(row.updated_at)?.getTime();
      const latestMs = parseUtcDate(latest)?.getTime();
      if (rowMs != null && latestMs != null) return rowMs > latestMs ? row.updated_at : latest;
      return row.updated_at > latest ? row.updated_at : latest;
    }, '');
    return [{
      filename, title, content, key, columns, headers, rows, editable,
      isCatalog: true,
      readOnly: editable.length === 0,
      lockedColumns: columns.flatMap((field, index) => editable.includes(field) ? [] : [index]),
      language: english ? 'en' : 'vi',
      file_size_kb: (new TextEncoder().encode(content).length / 1024).toFixed(1),
      last_modified: lastModified ? (formatSystemIsoDateTime(lastModified, timeZone) || lastModified.replace('T', ' ').slice(0, 16)) : '—',
    }];
  });
}

export function readCatalogDocument(markdown, source, english) {
  const [table, extra] = extractMarkdownTables(markdown);
  const [original] = extractMarkdownTables(source.content);
  const entries = new Map(source.rows.map((row, index) => [row.id, { row, cells: original.rows[index] }]));
  const valid = table && !extra && markdown.split('\n')[0].trim() === `# ${source.title}`
    && table.headers.join('|') === source.headers.join('|')
    && table.rows.length === entries.size
    && table.rows.every((row) => row.length === source.columns.length && entries.has(row[0]))
    && new Set(table.rows.map(([id]) => id)).size === entries.size
    && markdown.split('\n').every((line, index) =>
      index === 0 || !line.trim() || (index >= table.startLine && index <= table.endLine));
  const structureError = english
    ? 'Keep the heading, columns, record IDs and reference values. Use the status column to hide entries.'
    : 'Giữ nguyên tiêu đề, cột, mã bản ghi và dữ liệu tham chiếu. Dùng cột trạng thái để ẩn mục.';
  if (!valid) throw new Error(structureError);

  return table.rows.flatMap((cells) => {
    const { row, cells: originalCells } = entries.get(cells[0]);
    const fields = {};
    for (const [index, field] of source.columns.entries()) {
      const value = cells[index];
      if (value === originalCells[index]) continue;
      if (!source.editable.includes(field)) throw new Error(structureError);
      const label = source.headers[index];
      if (typeof row[field] === 'boolean') {
        if (value.toLowerCase() === yes(english).toLowerCase()) fields[field] = true;
        else if (value.toLowerCase() === no(english).toLowerCase()) fields[field] = false;
        else throw new Error(english ? `Enter Yes or No for ${label}.` : `Nhập Có hoặc Không cho trường ${label}.`);
      } else if (typeof row[field] === 'number') {
        const number = Number(value);
        if (!value || !Number.isFinite(number)) {
          throw new Error(english ? `Enter a number for ${label}.` : `Nhập số cho trường ${label}.`);
        }
        if (number !== row[field]) fields[field] = number;
      } else {
        fields[field] = value || null;
      }
    }
    return Object.keys(fields).length ? [{ id: row.id, revision: row.updated_at, fields }] : [];
  });
}
