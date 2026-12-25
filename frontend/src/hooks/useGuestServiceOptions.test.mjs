import { describe, expect, it } from 'vitest';
import { preserveCatalogOnError } from './useGuestServiceOptions';

describe('preserveCatalogOnError', () => {
  it('keeps previously loaded menu items on transient background refresh failure', () => {
    const prev = { items: [{ id: 'dish-1', name: 'Phở bò' }], loading: false, error: false };
    expect(preserveCatalogOnError(prev)).toEqual({
      items: [{ id: 'dish-1', name: 'Phở bò' }],
      loading: false,
      error: false,
    });
  });

  it('marks error when initial catalog load fails with no cached items', () => {
    const prev = { items: [], loading: true, error: false };
    expect(preserveCatalogOnError(prev)).toEqual({
      items: [],
      loading: false,
      error: true,
    });
  });
});
