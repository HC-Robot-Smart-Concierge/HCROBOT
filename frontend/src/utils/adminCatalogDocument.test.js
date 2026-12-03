import { describe, expect, it } from 'vitest';
import { catalogSources, readCatalogDocument } from './adminCatalogDocument';
import { extractMarkdownTables } from './markdownTableHelper';

const catalogData = {
  types: {
    columns: ['id', 'code', 'department', 'name', 'description', 'is_active', 'updated_at'],
    editable: ['name', 'description', 'is_active'],
    rows: [
      { id: 'ST-TOWEL', code: 'TOWEL', department: 'Room Service', name: 'Thay khăn',
        description: 'Khăn tắm | Khăn mặt\nHai bộ', is_active: true, updated_at: '2026-12-02T01:02:03' },
      { id: 'ST-TAXI', code: 'TAXI', department: 'Concierge', name: 'Đặt taxi',
        description: null, is_active: false, updated_at: '2026-12-02T02:00:00' },
    ],
  },
};

describe('service catalog Markdown documents', () => {
  it('includes every service type with its existing description and language labels', () => {
    for (const english of [false, true]) {
      const [types] = catalogSources(catalogData, english);
      const [table] = extractMarkdownTables(types.content);
      expect(table.rows.map(([id]) => id)).toEqual(['ST-TOWEL', 'ST-TAXI']);
      expect(table.rows[0][4]).toBe(catalogData.types.rows[0].description);
      expect(readCatalogDocument(types.content, types, english)).toEqual([]);
    }
  });

  it('returns changes from multiple rows with their IDs and revisions', () => {
    const [types] = catalogSources(catalogData, false);
    const markdown = types.content.replace('Thay khăn', 'Thêm khăn').replace('Đặt taxi', 'Gọi taxi');
    expect(readCatalogDocument(markdown, types, false)).toEqual([
      { id: 'ST-TOWEL', revision: '2026-12-02T01:02:03', fields: { name: 'Thêm khăn' } },
      { id: 'ST-TAXI', revision: '2026-12-02T02:00:00', fields: { name: 'Gọi taxi' } },
    ]);
  });

  it('protects IDs, reference columns and omitted rows against silent changes', () => {
    const [types] = catalogSources(catalogData, true);
    for (const invalid of [
      types.content.replace('ST-TOWEL', 'ST-UNKNOWN'),
      types.content.replace('Room Service', 'Reception'),
      types.content.replace(/^\| ST-TAXI .*\n/m, ''),
      types.content.replace('| Yes |', '| sometimes |'),
    ]) {
      expect(() => readCatalogDocument(invalid, types, true)).toThrow();
    }
  });
});
