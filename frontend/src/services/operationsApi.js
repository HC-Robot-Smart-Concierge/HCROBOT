// =====================================================================
// AURORA OS - HOTEL OPERATIONS & HCROBOT API SERVICE
// Connects React Frontend with FastAPI Backend (http://localhost:8000)
// =====================================================================

const EMPTY_ROOM_SERVICE_DATA = {
  orders: [],
  delivery_fleet: [],
  deliveryFleet: [],
};

const EMPTY_HOUSEKEEPING_DATA = {
  kpis: { pendingRequests: 0, inProgress: 0, completedToday: 0, staffOnDuty: 0 },
  requests: [],
  floorStatus: { activeFloor: '', roomsCleaned: 0, totalRooms: 0 },
  availableStaff: [],
};

const BASE_URL = '/api/v1/operations';
const AUTH_URL = '/api/v1/auth';

function staffJsonHeaders() {
  const token = localStorage.getItem('aurora_jwt_token');
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/**
 * Generic fetch with fallback to provided mock data if offline or error occurs.
 */
async function fetchWithFallback(url, options = {}, fallbackData = null) {
  try {
    const token = localStorage.getItem('aurora_jwt_token');
    const { headers: customHeaders, ...restOptions } = options || {};
    const response = await fetch(url, {
      ...restOptions,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(customHeaders || {}),
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    console.warn(`[OperationsAPI] Fallback for ${url}:`, error.message);
    return fallbackData;
  }
}

// ---------------------------------------------------------
// 0. Reception / Front Desk
// ---------------------------------------------------------
export const fetchReceptionDashboard = async () => {
  return await fetchWithFallback(
    `${BASE_URL}/dashboard/reception`,
    {},
    { current_request: null, recent_requests: [] }
  );
};

export const fetchReceptionServiceBills = async ({ serviceType = 'all', roomNumber = '' } = {}) => {
  const params = new URLSearchParams();
  if (serviceType && serviceType !== 'all') params.set('service_type', serviceType);
  if (roomNumber) params.set('room_number', roomNumber);
  const qs = params.toString();
  return await fetchWithFallback(`${BASE_URL}/reception/service-bills${qs ? `?${qs}` : ''}`, {}, []);
};

export const updateReceptionRequest = async (requestId, updateData) => {
  return await fetchWithFallback(
    `${BASE_URL}/tasks/${encodeURIComponent(requestId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(updateData),
    },
    { id: requestId, ...updateData }
  );
};

export const createReceptionRequest = async (requestData) => {
  return await fetchWithFallback(
    `${BASE_URL}/reception/requests`,
    {
      method: 'POST',
      body: JSON.stringify(requestData),
    },
    { id: `REC-${Date.now()}`, ...requestData, status: 'Pending' }
  );
};

export const fetchReceptionRequestById = async (requestId) => {
  return await fetchWithFallback(
    `${BASE_URL}/reception/requests/${encodeURIComponent(requestId)}`,
    {},
    null
  );
};

// ---------------------------------------------------------
// 1. Room Service / F&B
// ---------------------------------------------------------
export const fetchRoomServiceDashboard = async (params = {}) => {
  const query = new URLSearchParams(params).toString();
  const url = query ? `${BASE_URL}/dashboard/room-service?${query}` : `${BASE_URL}/dashboard/room-service`;
  return await fetchWithFallback(url, {}, EMPTY_ROOM_SERVICE_DATA);
};

export const createRoomServiceOrder = async (orderData) => {
  const token = localStorage.getItem('aurora_jwt_token');
  const response = await fetch(`${BASE_URL}/room-service/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(orderData),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    if (payload?.detail?.code === 'catalog_changed') {
      throw Object.assign(new Error('Catalog changed'), { code: 'catalog_changed' });
    }
    if (payload?.detail?.code === 'room_session_required') {
      throw Object.assign(new Error('Room verification is required'), { code: payload.detail.code });
    }
    throw new Error(typeof payload?.detail === 'string' ? payload.detail : `HTTP error! status: ${response.status}`);
  }
  return payload;
};

export const updateRoomServiceOrderStatus = async (orderId, statusData) => {
  return await fetchWithFallback(
    `${BASE_URL}/tasks/${encodeURIComponent(orderId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(statusData),
    },
    { id: orderId, ...statusData }
  );
};

export const fetchRoomServiceOrderById = async (orderId) => {
  return await fetchWithFallback(
    `${BASE_URL}/room-service/orders/${encodeURIComponent(orderId)}`,
    {},
    null
  );
};

export const fetchRoomOrdersHistory = async (roomNumber) => {
  return await fetchWithFallback(
    `${BASE_URL}/room-service/rooms/${encodeURIComponent(roomNumber)}/orders`,
    {},
    { room_number: roomNumber, total_orders: 0, total_amount: 0, ordered_items_summary: [], orders: [] }
  );
};

export const fetchRoomOrderedItemsSummary = async (roomNumber) => {
  const history = await fetchRoomOrdersHistory(roomNumber);
  return history?.ordered_items_summary || [];
};

// ---------------------------------------------------------
// 1B. Room Service Catalog Management (Thực đơn / Dịch vụ phòng)
// ---------------------------------------------------------
export const fetchRoomServiceCatalog = async ({ category = null, is_available = null } = {}) => {
  try {
    const params = new URLSearchParams();
    if (category && category !== 'All') params.append('category', category);
    if (is_available !== null && is_available !== undefined) params.append('is_available', is_available);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return await fetchWithFallback(`${BASE_URL}/room-service/services${qs}`, {}, []);
  } catch (error) {
    console.warn('[OperationsAPI] Error fetching room service catalog:', error.message);
    return [];
  }
};

export const createRoomServiceCatalogItem = async (itemData) => {
  try {
    return await fetchWithFallback(
      `${BASE_URL}/room-service/services`,
      {
        method: 'POST',
        body: JSON.stringify(itemData),
      },
      { id: `SVC-${Date.now()}`, ...itemData }
    );
  } catch (error) {
    console.error('[OperationsAPI] Error creating room service item:', error.message);
    throw error;
  }
};

export const updateRoomServiceCatalogItem = async (itemId, updateData) => {
  try {
    return await fetchWithFallback(
      `${BASE_URL}/room-service/services/${encodeURIComponent(itemId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(updateData),
      },
      { id: itemId, ...updateData }
    );
  } catch (error) {
    console.error('[OperationsAPI] Error updating room service item:', error.message);
    throw error;
  }
};

export const deleteRoomServiceCatalogItem = async (itemId) => {
  try {
    return await fetchWithFallback(
      `${BASE_URL}/room-service/services/${encodeURIComponent(itemId)}`,
      {
        method: 'DELETE',
      },
      { id: itemId, detail: 'Đã xóa dịch vụ' }
    );
  } catch (error) {
    console.error('[OperationsAPI] Error deleting room service item:', error.message);
    throw error;
  }
};

export const toggleRoomServiceCatalogItem = async (itemId) => {
  try {
    return await fetchWithFallback(
      `${BASE_URL}/room-service/services/${encodeURIComponent(itemId)}/toggle`,
      {
        method: 'PATCH',
      },
      { id: itemId }
    );
  } catch (error) {
    console.error('[OperationsAPI] Error toggling room service item:', error.message);
    throw error;
  }
};

// ---------------------------------------------------------
// 2. Housekeeping
// ---------------------------------------------------------
export const fetchHousekeepingDashboard = async () => {
  return await fetchWithFallback(`${BASE_URL}/dashboard/housekeeping`, {}, EMPTY_HOUSEKEEPING_DATA);
};

export const createHousekeepingRequest = async (requestData) => {
  return await fetchWithFallback(
    `${BASE_URL}/housekeeping/requests`,
    {
      method: 'POST',
      body: JSON.stringify(requestData),
    },
    { id: `HK-${Date.now()}`, ...requestData, status: 'Unassigned' }
  );
};

export const assignHousekeepingStaff = async (requestId, assignData) => {
  return await fetchWithFallback(
    `${BASE_URL}/tasks/${encodeURIComponent(requestId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(assignData),
    },
    { id: requestId, ...assignData }
  );
};

export const fetchHousekeepingRequestById = async (requestId) => {
  return await fetchWithFallback(
    `${BASE_URL}/housekeeping/requests/${encodeURIComponent(requestId)}`,
    {},
    null
  );
};

// ---------------------------------------------------------
// 3. Bell Services
// ---------------------------------------------------------
// Returns null when the backend is unreachable, so staff never see mock requests as real ones.
export const fetchBellServicesDashboard = async () => {
  return await fetchWithFallback(`${BASE_URL}/dashboard/bell-services`, {}, null);
};

// Throws on failure: a guest or staff member must not be told a request was sent when it was not.
export const createBellRequest = async (requestData) => {
  const token = localStorage.getItem('aurora_jwt_token');
  const response = await fetch(`${BASE_URL}/bell-services/requests`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(requestData),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.id || !result?.ticket_code) {
    const detail = result?.detail;
    const message =
      typeof detail === 'string'
        ? detail
        : detail?.message || 'Unable to create Bell Services request';
    const err = new Error(message);
    err.status = response.status;
    err.code = typeof detail === 'object' ? detail?.code || null : null;
    err.roomNumber = typeof detail === 'object' ? detail?.room_number || null : null;
    err.detail = detail || null;
    throw err;
  }
  return result;
};

export const fetchRoomBellStatus = async (roomNumber) => {
  return await fetchWithFallback(
    `${BASE_URL}/bell-services/rooms/${encodeURIComponent(roomNumber)}/status`,
    {},
    { room_number: roomNumber, pending_count: 0, in_progress_count: 0, completed_count: 0, requests: [] }
  );
};

export const updateBellRequestStatus = async (requestId, statusData) => {
  return await fetchWithFallback(
    `${BASE_URL}/tasks/${encodeURIComponent(requestId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(statusData),
    },
    { id: requestId, ...statusData }
  );
};

export const fetchBellRequestById = async (requestId) => {
  return await fetchWithFallback(
    `${BASE_URL}/bell-services/requests/${encodeURIComponent(requestId)}`,
    {},
    null
  );
};

// ---------------------------------------------------------
// 4. Maintenance
// ---------------------------------------------------------
export const fetchMaintenanceDashboard = async () => {
  return await fetchWithFallback(`${BASE_URL}/dashboard/maintenance`, {}, null);
};

export const createMaintenanceRequest = async (requestData) => {
  const token = localStorage.getItem('aurora_jwt_token');
  const response = await fetch(`${BASE_URL}/maintenance/requests`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(requestData),
  });
  const result = await response.json();
  if (result?.detail?.code === 'catalog_changed') {
    throw Object.assign(new Error('Catalog changed'), { code: 'catalog_changed' });
  }
  if (!response.ok || !result?.id || !result?.ticket_code) {
    throw new Error('Unable to create maintenance request');
  }
  return result;
};

export const updateMaintenanceStatus = (requestId, status) => {
  return fetchWithFallback(
    `${BASE_URL}/maintenance/requests/${encodeURIComponent(requestId)}`,
    { method: 'PATCH', body: JSON.stringify({ status }) },
    null
  );
};

export const updateMaintenancePriority = async (requestId, priority) => {
  const token = localStorage.getItem('aurora_jwt_token');
  const response = await fetch(`${BASE_URL}/maintenance/requests/${encodeURIComponent(requestId)}/priority`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ priority }),
  });
  if (!response.ok) throw new Error('Could not update repair priority');
  return response.json();
};

export const fetchMaintenanceRequestById = async (requestId) => {
  return await fetchWithFallback(
    `${BASE_URL}/maintenance/requests/${encodeURIComponent(requestId)}`,
    {},
    null
  );
};

export const fetchMaintenanceCatalog = ({ category = null, is_active = null } = {}) => {
  const query = new URLSearchParams();
  if (category) query.set('category', category);
  if (is_active != null) query.set('is_active', is_active);
  const qs = query.toString();
  return fetchWithFallback(`${BASE_URL}/maintenance/catalog${qs ? '?' + qs : ''}`);
};

export const createMaintenanceCatalogItem = (itemData) => fetchWithFallback(
  `${BASE_URL}/maintenance/catalog`,
  { method: 'POST', body: JSON.stringify(itemData) }
);

export const updateMaintenanceCatalogItem = (itemId, itemData) => fetchWithFallback(
  `${BASE_URL}/maintenance/catalog/${encodeURIComponent(itemId)}`,
  { method: 'PUT', body: JSON.stringify(itemData) }
);

export const deleteMaintenanceCatalogItem = (itemId) => fetchWithFallback(
  `${BASE_URL}/maintenance/catalog/${encodeURIComponent(itemId)}`,
  { method: 'DELETE' }
);

export const toggleMaintenanceCatalogItem = (itemId) => fetchWithFallback(
  `${BASE_URL}/maintenance/catalog/${encodeURIComponent(itemId)}/toggle`,
  { method: 'PATCH' }
);

export const fetchRoomMaintenanceStatus = async (roomNumber) => {
  try {
    return await fetchWithFallback(
      `${BASE_URL}/maintenance/rooms/${encodeURIComponent(roomNumber)}/status`,
      {},
      { room_number: roomNumber, total_requests: 0, pending_count: 0, in_progress_count: 0, completed_count: 0, requests: [] }
    );
  } catch (error) {
    console.warn('[OperationsAPI] Error fetching room maintenance status:', error.message);
    return { room_number: roomNumber, total_requests: 0, pending_count: 0, in_progress_count: 0, completed_count: 0, requests: [] };
  }
};

// ---------------------------------------------------------
// 5. Operational Directives
// ---------------------------------------------------------
export const createOperationalDirective = async (directiveData) => {
  return await fetchWithFallback(
    `${BASE_URL}/directives`,
    {
      method: 'POST',
      body: JSON.stringify(directiveData),
    },
    { id: `DIR-${Date.now()}`, ...directiveData, status: 'Unassigned' }
  );
};

// ---------------------------------------------------------
// 6. Unified Requests & Generic Database Update
// ---------------------------------------------------------
export const fetchUnifiedRequests = async () => {
  return await fetchWithFallback(`${BASE_URL}/tasks`, {}, []);
};

export const fetchRoomAllRequests = async (roomNumber) => {
  const tasks = await fetchWithFallback(
    `${BASE_URL}/tasks?room_number=${encodeURIComponent(roomNumber)}`,
    {},
    []
  );
  return {
    room_number: roomNumber,
    total_requests: Array.isArray(tasks) ? tasks.length : 0,
    requests: Array.isArray(tasks) ? tasks : [],
  };
};

export const fetchDepartmentTasks = async (department, status = null) => {
  const query = new URLSearchParams();
  if (department && department !== 'All') query.append('department', department);
  if (status && status !== 'All') query.append('status', status);
  const qs = query.toString() ? `?${query.toString()}` : '';
  return await fetchWithFallback(`${BASE_URL}/tasks${qs}`, {}, []);
};


export const updateGenericRequestStatus = async (ticketId, status, assignedTo = null) => {
  return await fetchWithFallback(
    `${BASE_URL}/tasks/${encodeURIComponent(ticketId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        status,
        ...(assignedTo != null && { assigned_to: assignedTo }),
      }),
    },
    null
  );
};

export const restockInventory = async (stockId, addQuantity = 10) => {
  return await fetchWithFallback(
    `${BASE_URL}/stock/${encodeURIComponent(stockId)}/restock?add_quantity=${addQuantity}`,
    {
      method: 'PATCH',
    },
    { id: stockId, quantity: 20, level: 'normal' }
  );
};

// ---------------------------------------------------------
// 7. Staff Profile & Password Update in Database
// ---------------------------------------------------------
export const changeStaffPassword = async (currentPassword, newPassword, username = null) => {
  return await fetchWithFallback(
    `${AUTH_URL}/change-password`,
    {
      method: 'POST',
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword,
        username,
      }),
    },
    { message: 'Mật khẩu đã được cập nhật!' }
  );
};

export const updateStaffProfile = async (profileData) => {
  const token = localStorage.getItem('aurora_jwt_token') || localStorage.getItem('aurora_token');
  const headers = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return await fetchWithFallback(
    `${AUTH_URL}/profile`,
    {
      method: 'PATCH',
      headers,
      body: JSON.stringify(profileData),
    },
    profileData
  );
};

// ---------------------------------------------------------
// 8. Common Fleet & Staff
// ---------------------------------------------------------
export const fetchRobotFleet = async () => {
  return await fetchWithFallback(`${BASE_URL}/fleet`, {}, []);
};

export const fetchStaffRoster = async () => {
  return await fetchWithFallback(`${BASE_URL}/staff`, {}, []);
};

// ---------------------------------------------------------
// 9. Admin Central Operations API Helpers
// ---------------------------------------------------------
export const fetchAdminSummary = async () => {
  return await fetchWithFallback(`${BASE_URL}/admin/summary`, {}, {
    total_active: 0,
    all_count: 0,
    reception_count: 0,
    room_service_count: 0,
    bell_services_count: 0,
    maintenance_count: 0,
    concierge_count: 0,
    taxi_count: 0,
    directives_count: 0,
  });
};

export const fetchAdminTasks = async (params = {}) => {
  const query = new URLSearchParams();
  const deptParam = Array.isArray(params.department) ? params.department.join(',') : params.department;
  const statusParam = Array.isArray(params.status) ? params.status.join(',') : params.status;
  if (deptParam && deptParam !== 'All') query.append('department', deptParam);
  if (statusParam && statusParam !== 'All') query.append('status', statusParam);
  if (params.search) query.append('search', params.search);
  if (params.limit) query.append('limit', params.limit);
  if (params.offset) query.append('offset', params.offset);

  const qs = query.toString() ? `?${query.toString()}` : '';
  return await fetchWithFallback(`${BASE_URL}/tasks${qs}`, {}, []);
};

export const dispatchAdminTask = async (taskData) => {
  return await fetchWithFallback(
    `${BASE_URL}/admin/dispatch`,
    {
      method: 'POST',
      body: JSON.stringify(taskData),
    },
    null
  );
};

export const updateAdminTask = async (ticketId, updateData) => {
  return await fetchWithFallback(
    `${BASE_URL}/tasks/${encodeURIComponent(ticketId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(updateData),
    },
    { success: true, id: ticketId, ...updateData }
  );
};

export const fetchAdminConversations = async (status = 'all') => {
  const qs = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
  return await fetchWithFallback(`${BASE_URL}/admin/conversations${qs}`, {}, []);
};

export const fetchAdminConversationDetail = async (sessionId) => {
  return await fetchWithFallback(
    `${BASE_URL}/admin/conversations/${encodeURIComponent(sessionId)}`,
    {},
    null
  );
};

// ---------------------------------------------------------
// 10. Department & System Notification Center
// ---------------------------------------------------------
  export const fetchNotifications = async (department = null, limit = 50, viewerId = null) => {
    const params = new URLSearchParams();
      if (department) {
        params.append('department', department);
      }
      if (limit) params.append('limit', limit);
      if (viewerId) params.append('viewer_id', viewerId);
      const qs = params.toString() ? `?${params.toString()}` : '';
      return await fetchWithFallback(`${BASE_URL}/notifications${qs}`, {}, []);
    };

    export const createNotification = async (notifData) => {
      return await fetchWithFallback(
        `${BASE_URL}/notifications`,
        {
          method: 'POST',
          body: JSON.stringify(notifData),
        },
        { id: `NOTIF-${Date.now()}`, ...notifData, is_read: false, created_at: new Date().toISOString() }
      );
    };

      export const toggleNotificationRead = async (notificationId, department = null, viewerId = null) => {
        const params = new URLSearchParams();
        if (department) params.append('department', department);
        if (viewerId) params.append('viewer_id', viewerId);
        const qs = params.toString() ? `?${params.toString()}` : '';
        return await fetchWithFallback(
          `${BASE_URL}/notifications/${encodeURIComponent(notificationId)}/read${qs}`,
          {
            method: 'PATCH',
          },
          { success: true, id: notificationId }
        );
      };

        export const markAllNotificationsRead = async (department = null, viewerId = null) => {
          const params = new URLSearchParams();
            if (department) {
              params.append('department', department);
            }
            if (viewerId) params.append('viewer_id', viewerId);
            const qs = params.toString() ? `?${params.toString()}` : '';
            return await fetchWithFallback(
              `${BASE_URL}/notifications/mark-all-read${qs}`,
              {
                method: 'POST',
              },
              { success: true, department }
            );
          };

            export const deleteNotification = async (notificationId, department = null, viewerId = null) => {
              const params = new URLSearchParams();
              if (department) params.append('department', department);
              if (viewerId) params.append('viewer_id', viewerId);
              const qs = params.toString() ? `?${params.toString()}` : '';
              return await fetchWithFallback(
                `${BASE_URL}/notifications/${encodeURIComponent(notificationId)}${qs}`,
                {
                  method: 'DELETE',
                },
                { success: true, id: notificationId }
              );
            };

            export const fetchAnalyticsSummary = async (period = 'all') => {
              const safePeriod = ['all', 'weekly', 'monthly'].includes(period) ? period : 'all';
              return await fetchWithFallback(`${BASE_URL}/analytics/summary?period=${encodeURIComponent(safePeriod)}`, {}, {
                period: safePeriod,
                total_tasks: 0,
                active_tasks: 0,
                completed_tasks: 0,
                completion_rate: 0,
                robot_assigned_tasks: 0,
                human_tasks: 0,
                robot_rate: 0,
                total_sessions: 0,
                total_messages: 0,
                total_staff: 0,
                fallback_staff: 0,
                total_robots: 1,
                dept_distribution: {
                  Reception: 0,
                  Concierge: 0,
                  'F&B': 0,
                  Kitchen: 0,
                  'Bell Services': 0,
                  Maintenance: 0,
                  Taxi: 0,
                },
                recent_activities: [],
              });
            };
            export const fetchAdminTaskDetail = async (ticketId) => {
              return await fetchWithFallback(
                `${BASE_URL}/tasks/${encodeURIComponent(ticketId)}`,
                {},
                null
              );
            };

            export const sendRobotControlCommand = async (command, speed = 60) => {
              return await fetchWithFallback(
                `${BASE_URL}/robot/control`,
                {
                  method: 'POST',
                  body: JSON.stringify({
                    command,
                    speed,
                  }),
                },
                { success: true, command }
              );
            };

            // ---------------------------------------------------------
            // 11. Departments & Service Types Directory
            // ---------------------------------------------------------
            export const fetchDepartments = async () => {
              return await fetchWithFallback(`${BASE_URL}/departments`, {}, []);
            };

            export const fetchDepartmentDetail = async (departmentId) => {
              return await fetchWithFallback(
                `${BASE_URL}/departments/${encodeURIComponent(departmentId)}`,
                {},
                null
              );
            };

            export const fetchServiceTypes = async (departmentId = null) => {
              const query = departmentId ? `?department_id=${encodeURIComponent(departmentId)}` : '';
              return await fetchWithFallback(`${BASE_URL}/service-types${query}`, {}, []);
            };

            export const fetchStaffDepartments = async () => {
              return await fetchWithFallback(`${BASE_URL}/departments`, {}, []);
            };

            // ---------------------------------------------------------
            // 12. Kitchen Food Items, Menus & Menu Items Management
            // ---------------------------------------------------------

            // 12A. Kho món ăn gốc (Master Food Catalog)
            export const fetchKitchenFoodItems = async ({ category = null, search = null, is_available = null } = {}) => {
              const params = new URLSearchParams();
              if (category && category !== 'All') params.append('category', category);
              if (search) params.append('search', search);
              if (is_available !== null && is_available !== undefined) params.append('is_available', is_available);
              const qs = params.toString() ? `?${params.toString()}` : '';
              return await fetchWithFallback(`${BASE_URL}/kitchen/food-items${qs}`, {}, []);
            };

            export const createKitchenFoodItem = async (foodData) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/food-items`,
                {
                  method: 'POST',
                  body: JSON.stringify(foodData),
                },
                { id: `FOOD-${Date.now()}`, ...foodData }
              );
            };

            export const getKitchenFoodItem = async (foodId) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/food-items/${encodeURIComponent(foodId)}`,
                {},
                null
              );
            };

            export const updateKitchenFoodItem = async (foodId, foodData) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/food-items/${encodeURIComponent(foodId)}`,
                {
                  method: 'PUT',
                  body: JSON.stringify(foodData),
                },
                { id: foodId, ...foodData }
              );
            };

            export const deleteKitchenFoodItem = async (foodId) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/food-items/${encodeURIComponent(foodId)}`,
                {
                  method: 'DELETE',
                },
                { id: foodId, detail: 'Đã xóa' }
              );
            };

            // 12B. Danh sách bộ thực đơn (Menus)
            export const fetchKitchenMenus = async ({ category = null, is_active = null } = {}) => {
              const params = new URLSearchParams();
              if (category && category !== 'All') params.append('category', category);
              if (is_active !== null && is_active !== undefined) params.append('is_active', is_active);
              const qs = params.toString() ? `?${params.toString()}` : '';
              return await fetchWithFallback(`${BASE_URL}/kitchen/menus${qs}`, {}, []);
            };

            export const createKitchenMenu = async (menuData) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menus`,
                {
                  method: 'POST',
                  body: JSON.stringify(menuData),
                },
                { id: `MENU-${Date.now()}`, ...menuData, items: [] }
              );
            };

            export const getKitchenMenu = async (menuId) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menus/${encodeURIComponent(menuId)}`,
                {},
                null
              );
            };

            export const updateKitchenMenu = async (menuId, menuData) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menus/${encodeURIComponent(menuId)}`,
                {
                  method: 'PUT',
                  body: JSON.stringify(menuData),
                },
                { id: menuId, ...menuData }
              );
            };

            export const deleteKitchenMenu = async (menuId) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menus/${encodeURIComponent(menuId)}`,
                {
                  method: 'DELETE',
                },
                { id: menuId, detail: 'Đã xóa thực đơn' }
              );
            };

            // 12C. Món ăn trong thực đơn (Menu Items)
            export const fetchKitchenMenuItems = async ({ menu_id = null, category = null } = {}) => {
              const params = new URLSearchParams();
              if (menu_id) params.append('menu_id', menu_id);
              if (category && category !== 'All') params.append('category', category);
              const qs = params.toString() ? `?${params.toString()}` : '';
              return await fetchWithFallback(`${BASE_URL}/kitchen/menu-items${qs}`, {}, []);
            };

            export const createKitchenMenuItem = async (itemData) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menu-items`,
                {
                  method: 'POST',
                  body: JSON.stringify(itemData),
                },
                { id: `ITEM-${Date.now()}`, ...itemData }
              );
            };

            export const assignFoodItemToMenu = async (menuId, assignData) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menus/${encodeURIComponent(menuId)}/items`,
                {
                  method: 'POST',
                  body: JSON.stringify(assignData),
                },
                { id: `ITEM-${Date.now()}`, menu_id: menuId, ...assignData }
              );
            };

            export const updateKitchenMenuItem = async (menuId, menuItemId, updateData) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menus/${encodeURIComponent(menuId)}/items/${encodeURIComponent(menuItemId)}`,
                {
                  method: 'PATCH',
                  body: JSON.stringify(updateData),
                },
                { id: menuItemId, menu_id: menuId, ...updateData }
              );
            };

            export const removeKitchenMenuItem = async (menuId, menuItemId) => {
              return await fetchWithFallback(
                `${BASE_URL}/kitchen/menus/${encodeURIComponent(menuId)}/items/${encodeURIComponent(menuItemId)}`,
                {
                  method: 'DELETE',
                },
                { id: menuItemId, menu_id: menuId, detail: 'Đã gỡ món khỏi thực đơn' }
              );
            };


            // ---------------------------------------------------------
            // 7. Room PIN Verification & Guest Check-In / Check-Out
            // ---------------------------------------------------------

            /**
             * Xác thực mã PIN đã cấp khi nhận phòng tại Robot Kiosk
             */
            export const verifyRoomPin = async (roomNumber, pin = null, action = null, items = null, note = null, skipTicketCreation = false, sessionId = null) => {
              const response = await fetch(`${BASE_URL}/rooms/verify-pin`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  room_number: String(roomNumber),
                  pin: pin ? String(pin) : null,
                  action,
                  items,
                  note,
                  skip_ticket_creation: Boolean(skipTicketCreation),
                  create_ticket: !skipTicketCreation,
                  session_id: sessionId ? String(sessionId) : null,
                }),
              });

              if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                const detail = errorData.detail;
                const msg = typeof detail === 'object' && detail ? detail.message : (detail || 'Mã PIN phòng không chính xác. Quý khách vui lòng thử lại sau.');
                const err = new Error(msg);
                err.data = typeof detail === 'object' ? detail : errorData;
                err.not_checked_in = Boolean(err.data?.not_checked_in);
                err.destination_key = err.data?.destination_key || (err.not_checked_in ? 'front_desk' : null);
                err.room_number = err.data?.room_number || roomNumber;
                throw err;
              }

              return readVerifiedRoomResponse(response);
            };

            async function readVerifiedRoomResponse(response) {
              const data = await response.json();
              if (data?.verified !== true || data?.success !== true || !data?.room_number) {
                throw new Error('Room verification was not confirmed');
              }
              return data;
            }

            export const fetchVerifiedRoomSession = async (sessionId, signal) => {
              const response = await fetch(`${BASE_URL}/rooms/session?session_id=${encodeURIComponent(sessionId)}`, {
                cache: 'no-store', signal,
              });
              if (!response.ok) throw new Error('Could not check the verified room session');
              return (await response.json()).room_number;
            };

            /**
             * Lấy danh sách toàn bộ phòng và trạng thái check-in, mã PIN
             */
            export const fetchAllRooms = async () => {
              return await fetchWithFallback(`${BASE_URL}/rooms`, {}, []);
            };

            /**
             * Lễ tân thực hiện Check-in và cấp mã PIN phòng
             */
            export const checkInRoom = async (roomId, checkInData) => {
              const response = await fetch(`${BASE_URL}/rooms/${encodeURIComponent(roomId)}/check-in`, {
                method: 'POST',
                headers: staffJsonHeaders(),
                body: JSON.stringify(checkInData),
              });

              if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.detail || 'Lỗi khi thực hiện Check-in.');
              }

              return await response.json();
            };

            /**
             * Lễ tân thực hiện Check-out và hủy mã PIN phòng
             */
            export const checkOutRoom = async (roomId) => {
              const response = await fetch(`${BASE_URL}/rooms/${encodeURIComponent(roomId)}/check-out`, {
                method: 'POST',
                headers: staffJsonHeaders(),
              });

              if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.detail || 'Lỗi khi thực hiện Check-out.');
              }

              return await response.json();
            };

            /**
             * Đồng bộ danh sách phòng trực tiếp từ file RAG hệ thống
             */
            export const syncRoomsFromRAG = async () => {
              const response = await fetch(`${BASE_URL}/rooms/sync-rag`, {
                method: 'POST',
                headers: staffJsonHeaders(),
              });

              if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.detail || 'Lỗi khi đồng bộ phòng từ file RAG.');
              }

              return await response.json();
            };

            // ---------------------------------------------------------
            // 11. Robot Profile, Job Execution History & Maintenance (RC-001)
            // ---------------------------------------------------------
            async function requestRobotJson(url, options = {}) {
              const token = localStorage.getItem('aurora_jwt_token');
              const response = await fetch(url, {
                ...options,
                headers: {
                  'Content-Type': 'application/json',
                  ...(token ? { Authorization: `Bearer ${token}` } : {}),
                  ...(options.headers || {}),
                },
              });

              if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.detail || `HTTP error ${response.status}`);
              }

              return await response.json();
            }

            export const piSyncRequest = (path = '', body) => requestRobotJson(
              BASE_URL + '/robot/pi-sync' + path,
              { method: !body ? 'GET' : path === '/auto' ? 'PUT' : 'POST',
                body: body ? JSON.stringify(body) : undefined,
                cache: 'no-store', signal: AbortSignal.timeout(body ? 20000 : 6000) },
            );

            export const fetchRobotMission = (id) => requestRobotJson(
              `${BASE_URL}/robot/mission?robot_id=${encodeURIComponent(id)}`,
              { cache: 'no-store', signal: AbortSignal.timeout(4000) },
            );
            export const sendRobotMission = (task) => {
              const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
                (byte) => byte.toString(16).padStart(2, '0')).join('');
              return requestRobotJson(`${BASE_URL}/robot/mission${task.route ? '/route' : ''}`, {
                method: 'POST', body: JSON.stringify({ mission_id: id, ...task }), signal: AbortSignal.timeout(7000),
              });
            };
            export const stopRobotMission = (id) => requestRobotJson(
              `${BASE_URL}/robot/mission/stop?robot_id=${encodeURIComponent(id)}`,
              { method: 'POST', signal: AbortSignal.timeout(7000) },
            );

            export const fetchRobotProfile = async (robotId = 'RC-001') => {
              return await requestRobotJson(`${BASE_URL}/robot/profile?robot_id=${encodeURIComponent(robotId)}`);
            };

            export const listRobotProfiles = async (options) => requestRobotJson(`${BASE_URL}/fleet`, options);

            export const createRobotProfile = async (profileData) => requestRobotJson(`${BASE_URL}/robot/profile`, {
              method: 'POST',
              body: JSON.stringify(profileData),
            });

            export const updateRobotProfile = async (profileData, robotId = 'RC-001') => {
              return await requestRobotJson(`${BASE_URL}/robot/profile?robot_id=${encodeURIComponent(robotId)}`, {
                method: 'PUT',
                body: JSON.stringify(profileData),
              });
            };

            export const verifyRobotConnection = async ({
              robotId = 'RC-001',
              ipAddress = null,
              macAddress = null,
              syncToProfile = true,
            } = {}) => {
              return await requestRobotJson(`${BASE_URL}/robot/verify-connection`, {
                method: 'POST',
                body: JSON.stringify({
                  robot_id: robotId,
                  ip_address: ipAddress || null,
                  mac_address: macAddress || null,
                  sync_to_profile: Boolean(syncToProfile),
                }),
              });
            };

            export const buildRobotSshWsUrl = ({ robotId = 'RC-001', host = '' } = {}) => {
              const token = localStorage.getItem('aurora_jwt_token') || '';
              const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
              const params = new URLSearchParams({ token, robot_id: robotId });
              if (host && host.trim()) params.set('host', host.trim());
              return `${protocol}//${window.location.host}${BASE_URL}/robot/ssh/ws?${params.toString()}`;
            };

            export const closeRobotSsh = (robotId) => requestRobotJson(
              `${BASE_URL}/robot/ssh/session?robot_id=${encodeURIComponent(robotId)}`,
              { method: 'DELETE', signal: AbortSignal.timeout(8000) },
            );

            export const fetchRobotSshStatus = async (robotId = 'RC-001') => {
              return await requestRobotJson(`${BASE_URL}/robot/ssh/status?robot_id=${encodeURIComponent(robotId)}`);
            };

            export const fetchRobotPiConfig = async (robotId = 'RC-001') => {
              return await requestRobotJson(`${BASE_URL}/robot/pi-config?robot_id=${encodeURIComponent(robotId)}`);
            };

            export const updateRobotPiConfig = async (robotId = 'RC-001', configPayload = {}) => {
              return await requestRobotJson(`${BASE_URL}/robot/pi-config?robot_id=${encodeURIComponent(robotId)}`, {
                method: 'PUT',
                body: JSON.stringify(configPayload),
              });
            };

            export const fetchRobotWifiNetworks = async (robotId = 'RC-001', { rescan = true } = {}) => {
              return await requestRobotJson(
                `${BASE_URL}/robot/wifi?robot_id=${encodeURIComponent(robotId)}&rescan=${rescan ? 'true' : 'false'}`
              );
            };

            export const updateRobotWifiPriority = async (robotId = 'RC-001', payload = {}) => {
              return await requestRobotJson(`${BASE_URL}/robot/wifi/priority?robot_id=${encodeURIComponent(robotId)}`, {
                method: 'PUT',
                body: JSON.stringify(payload),
              });
            };

            export const connectRobotWifi = async (robotId = 'RC-001', payload = {}) => {
              return await requestRobotJson(`${BASE_URL}/robot/wifi/connect?robot_id=${encodeURIComponent(robotId)}`, {
                method: 'POST',
                body: JSON.stringify(payload),
              });
            };

            export const addRobotWifiProfile = async (robotId = 'RC-001', payload = {}) => {
              return await requestRobotJson(`${BASE_URL}/robot/wifi/profiles?robot_id=${encodeURIComponent(robotId)}`, {
                method: 'POST',
                body: JSON.stringify(payload),
              });
            };

            export const deleteRobotWifiProfile = async (robotId = 'RC-001', { connectionName, uuid = '' } = {}) => {
              const params = new URLSearchParams({
                robot_id: robotId,
                connection_name: connectionName || '',
              });
              if (uuid) params.set('uuid', uuid);
              return await requestRobotJson(`${BASE_URL}/robot/wifi/profiles?${params.toString()}`, {
                method: 'DELETE',
              });
            };

            export const fetchRobotActivityLogs = async (robotId = 'RC-001', limit = 30) => {
              return await requestRobotJson(
                `${BASE_URL}/robot/logs?robot_id=${encodeURIComponent(robotId)}&limit=${encodeURIComponent(limit)}`
              );
            };

            export const fetchRobotJobs = async (params = {}) => {
              const query = new URLSearchParams();
              query.append('robot_id', params.robotId || 'RC-001');
              const statusParam = Array.isArray(params.status) ? params.status.join(',') : params.status;
              const triggerParam = Array.isArray(params.triggerType) ? params.triggerType.join(',') : params.triggerType;
              if (statusParam && statusParam !== 'ALL') query.append('status', statusParam);
              if (triggerParam && triggerParam !== 'ALL') query.append('trigger_type', triggerParam);
              if (params.limit) query.append('limit', String(params.limit));
              if (params.offset) query.append('offset', String(params.offset));
              return await requestRobotJson(`${BASE_URL}/robot/jobs?${query.toString()}`);
            };

            export const fetchRobotJobDetail = async (jobId) => {
              return await requestRobotJson(`${BASE_URL}/robot/jobs/${encodeURIComponent(jobId)}`);
            };

            export const createRobotJob = async (jobData) => {
              return await requestRobotJson(`${BASE_URL}/robot/jobs`, {
                method: 'POST',
                body: JSON.stringify(jobData),
              });
            };

            export const fetchRobotMaintenance = async (params = {}) => {
              const query = new URLSearchParams();
              query.append('robot_id', params.robotId || 'RC-001');
              const statusParam = Array.isArray(params.status) ? params.status.join(',') : params.status;
              const compParam = Array.isArray(params.component) ? params.component.join(',') : params.component;
              if (statusParam && statusParam !== 'all') query.append('status', statusParam);
              if (compParam && compParam !== 'all') query.append('component', compParam);
              return await requestRobotJson(`${BASE_URL}/robot/maintenance?${query.toString()}`);
            };

            export const createRobotMaintenance = async (payload) => {
              return await requestRobotJson(`${BASE_URL}/robot/maintenance`, {
                method: 'POST',
                body: JSON.stringify(payload),
              });
            };

            export const updateRobotMaintenance = async (scheduleId, payload) => {
              return await requestRobotJson(`${BASE_URL}/robot/maintenance/${encodeURIComponent(scheduleId)}`, {
                method: 'PUT',
                body: JSON.stringify(payload),
              });
            };

export const deleteRobotMaintenance = async (scheduleId) => {
              return await requestRobotJson(`${BASE_URL}/robot/maintenance/${encodeURIComponent(scheduleId)}`, {
                method: 'DELETE',
              });
            };

// ---------------------------------------------------------
// Global System Settings & System Timezone
// ---------------------------------------------------------
export const fetchSystemSettings = async () => {
  const response = await fetch(`${BASE_URL}/system-settings`, {
    headers: staffJsonHeaders(),
  });
  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status}`);
  }
  return await response.json();
};

export const updateSystemSettings = async (payload) => {
  const response = await fetch(`${BASE_URL}/system-settings`, {
    method: 'PUT',
    headers: staffJsonHeaders(),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error(errBody.detail || `HTTP error! status: ${response.status}`);
  }
  return await response.json();
};
