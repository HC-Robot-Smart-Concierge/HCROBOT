import { describe, expect, it } from 'vitest';
import { catalogCategoryKey, displayCatalogValue } from './staffCatalogPresentation';

describe('Kitchen catalog categories', () => {
  it('groups legacy and bilingual dish names under one filter', () => {
    const categories = ['Món chính', 'Mon chinh', 'Main course', 'main dishes'];
    for (const catalog of ['dishes', 'menu-items']) {
      expect(new Set(categories.map((value) => catalogCategoryKey(catalog, value)))).toEqual(new Set(['Món chính']));
      expect(displayCatalogValue('category', 'Mon chinh', catalog, true)).toBe('Main course');
      expect(displayCatalogValue('category', 'Side dish', catalog, false)).toBe('Món phụ');
    }
  });

  it('keeps distinct groups and translates the filters in both languages', () => {
    expect(catalogCategoryKey('dishes', 'Rau & Món thêm')).not.toBe(catalogCategoryKey('dishes', 'Món phụ'));
    expect(displayCatalogValue('category', 'Mì - Cơm - Pasta', 'dishes', true)).toBe('Noodles, Rice & Pasta');
    expect(displayCatalogValue('category', 'Súp & Cháo', 'dishes', true)).toBe('Soups & Porridge');
    expect(displayCatalogValue('category', 'Seafood', 'menu-items', false)).toBe('Hải sản');
    expect(displayCatalogValue('category', 'Buffet', 'menus', false)).toBe('Tiệc tự chọn');
  });

  it('allows custom groups and leaves the other departments’ filter values intact', () => {
    expect(catalogCategoryKey('dishes', 'Chef’s specials')).toBe('Chef’s specials');
    expect(catalogCategoryKey('room-service', 'bath')).toBe('bath');
    expect(displayCatalogValue('category', 'bath', 'room-service', true)).toBe('Towels & amenities');
  });
});
