// =====================================================================
// AURORA OS - LOGS & AUDIT TRAIL API SERVICE
// Connects React Frontend with FastAPI Backend (/api/v1/logs)
// =====================================================================

const BASE_URL = '/api/v1/logs';

async function fetchWithFallback(url, options = {}, fallbackData = null) {
  try {
    const token = localStorage.getItem('aurora_jwt_token');
    const response = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
      ...options,
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    if (options.signal?.aborted) return null;
    console.warn(`[LogsAPI] Fallback for ${url}:`, error.message);
    return fallbackData;
  }
}

/**
 * Lấy danh sách Logs phân trang và hỗ trợ bộ lọc (level, category, actor_type, department, search, v.v.)
 */
const serializeMultiParam = (val) => (Array.isArray(val) ? val.join(',') : val);

export const fetchLogs = async (params = {}) => {
  const query = new URLSearchParams();
  const level = serializeMultiParam(params.level);
  const category = serializeMultiParam(params.category);
  const actorType = serializeMultiParam(params.actor_type);
  const department = serializeMultiParam(params.department);
  if (params.page) query.append('page', params.page);
  if (params.limit) query.append('limit', params.limit);
  if (level && level !== 'ALL') query.append('level', level);
  if (category && category !== 'ALL') query.append('category', category);
  if (actorType && actorType !== 'ALL') query.append('actor_type', actorType);
  if (department && department !== 'ALL') query.append('department', department);
  if (params.search) query.append('search', params.search);
  if (params.correlation_id) query.append('correlation_id', params.correlation_id);
  if (params.robot_id) query.append('robot_id', params.robot_id);

  const qs = query.toString() ? `?${query.toString()}` : '';
  return await fetchWithFallback(`${BASE_URL}${qs}`, {}, { status: 'success', total: 0, items: [], total_pages: 1 });
};

/**
 * Thống kê tổng hợp KPIs cho trang Logs
 */
export const fetchLogStatistics = async () => {
  return await fetchWithFallback(`${BASE_URL}/statistics`, {}, {
    status: 'success',
    data: {
      total: 0,
      errors: 0,
      critical: 0,
      warnings: 0,
      ai_requests: 0,
      robot_events: 0,
      dispatch_events: 0,
    },
  });
};

/**
 * Truy vết toàn bộ vòng đời của một transaction qua correlation_id
 */
export const fetchLogTrace = async (correlationId) => {
  return await fetchWithFallback(`${BASE_URL}/trace/${encodeURIComponent(correlationId)}`, {}, null);
};

/**
 * Lấy danh sách Audit Trail bảo mật & cấu hình
 */
export const fetchAuditLogs = async (params = {}, { signal } = {}) => {
  const query = new URLSearchParams();
  const actorType = serializeMultiParam(params.actor_type);
  if (params.page) query.append('page', params.page);
  if (params.limit) query.append('limit', params.limit);
  if (params.action) query.append('action', params.action);
  if (params.actor_id) query.append('actor_id', params.actor_id);
  if (params.resource_type) query.append('resource_type', params.resource_type);
  if (actorType) query.append('actor_type', actorType);
  if (params.search) query.append('search', params.search);

  const qs = query.toString() ? `?${query.toString()}` : '';
  return await fetchWithFallback(`${BASE_URL}/audit-logs${qs}`, { signal });
};

/**
 * Lấy URL xuất file CSV hoặc JSON
 */
export const getLogExportUrl = (format = 'csv', filters = {}) => {
  const query = new URLSearchParams();
  const level = serializeMultiParam(filters.level);
  const category = serializeMultiParam(filters.category);
  const actorType = serializeMultiParam(filters.actor_type);
  const department = serializeMultiParam(filters.department);
  query.append('format', format);
  if (level && level !== 'ALL') query.append('level', level);
  if (category && category !== 'ALL') query.append('category', category);
  if (actorType && actorType !== 'ALL') query.append('actor_type', actorType);
  if (department && department !== 'ALL') query.append('department', department);
  if (filters.search) query.append('search', filters.search);

  return `${BASE_URL}/export?${query.toString()}`;
};
