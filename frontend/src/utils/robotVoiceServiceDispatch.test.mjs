import { afterEach, expect, it, vi } from 'vitest';
import { dispatchVerifiedServiceRequest } from './robotVoiceServiceDispatch';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['dining', { menu_item_id: 'offer-7', food_item_id: 'dish-5' }, 'Kitchen'],
  ['room-service', { room_service_item_id: 'svc-3' }, 'Room Service'],
])('keeps the %s selection and quote after PIN without reclassifying the name', async (catalog, ids, department) => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  const post = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ order_number: 'TEST-02' }) });
  vi.stubGlobal('fetch', post);
  const lines = [{ name: 'Mây bạc', qty: 2, price: 62000, ...ids }];
  const result = await dispatchVerifiedServiceRequest({
    action: 'room_service', itemsText: 'Cho tôi hai Mây bạc', roomNumber: '301',
    sessionId: 'pin-test', catalogMatch: { catalog, lines },
  });
  expect(post).toHaveBeenCalledTimes(1);
  expect(JSON.parse(post.mock.calls[0][1].body)).toMatchObject({
    room_session_id: 'pin-test', items: lines, is_service_request: catalog === 'room-service',
  });
  expect(result.department).toBe(department);
});

it('never retries an outdated order as a free-text request', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  const post = vi.fn().mockResolvedValue({
    ok: false, status: 409, json: async () => ({ detail: { code: 'catalog_changed' } }),
  });
  vi.stubGlobal('fetch', post);
  await expect(dispatchVerifiedServiceRequest({
    action: 'food_order', roomNumber: '301', sessionId: 'pin-test',
    catalogMatch: { catalog: 'dining', lines: [{ name: 'Mây bạc', qty: 2, price: 62000, menu_item_id: 'offer-7' }] },
  })).rejects.toMatchObject({ code: 'catalog_changed' });
  expect(post).toHaveBeenCalledTimes(1);
});

it.each([
  ['food_order', 'Tôi muốn gọi một tô phở bò', 'Kitchen'],
  ['food_order', 'Vui lòng mang lên một đĩa nem rán', 'Kitchen'],
  ['food_order', 'Please bring spaghetti', 'Kitchen'],
  ['restaurant', 'Cho tôi gọi gỏi cuốn', 'Kitchen'],
  ['amenity_order', 'Mang lên một ly sạch', 'Room Service'],
  ['housekeeping', 'Vui lòng mang 2 khăn tắm', 'Room Service'],
  ['laundry', 'Tôi muốn giặt ủi', 'Room Service'],
  // Compatibility with kiosks talking to an earlier backend.
  ['room_service', 'Tôi muốn gọi một tô phở bò', 'Kitchen'],
  ['room_service', 'Toi muon goi mot to pho bo', 'Kitchen'],
  ['room_service', 'Vui lòng mang spaghetti', 'Kitchen'],
  ['room_service', 'Thêm gối', 'Room Service'],
  ['room_service', 'Cho phong 301 2 goi', 'Room Service'],
  ['room_service', 'Cho tôi xin dầu gội', 'Room Service'],
])('%s routes "%s" to %s with the verified session', async (action, itemsText, department) => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  const post = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ order_number: 'TEST-01' }) });
  vi.stubGlobal('fetch', post);
  const result = await dispatchVerifiedServiceRequest({ action, itemsText, roomNumber: '301', sessionId: 'pin-test' });
  expect(post).toHaveBeenCalledTimes(1);
  const [url, options] = post.mock.calls[0];
  expect(url).toBe('/api/v1/operations/room-service/orders');
  expect(JSON.parse(options.body)).toMatchObject({
    room_number: '301', room_session_id: 'pin-test', is_service_request: department === 'Room Service',
  });
  expect(result.department).toBe(department);
  expect(result.spokenMessage).toContain(department === 'Kitchen' ? 'Bếp' : 'Buồng phòng');
});
