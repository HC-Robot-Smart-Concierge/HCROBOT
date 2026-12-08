import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterMultiSelect,
  FilterSearch,
} from '../../components/common/FilterBar';
import { RefreshButton } from '../../components/common/RefreshButton';
import { useStaffText, staffDepartmentLabel, staffStatusLabel } from '../../context/StaffLanguage';
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import React, { useState, useEffect } from 'react';
import { RefreshCw, Clock, CheckCircle2, Check, Eye, User, MapPin, Utensils, ChefHat, Send, Truck, ArrowRight, Sparkles, ConciergeBell, Phone } from 'lucide-react';
import { NewDirectiveModal } from '../../components/dashboard/Modals';
import { Pagination } from '../../components/common/Pagination';
import {
  fetchUnifiedRequests,
  updateGenericRequestStatus,
  createRoomServiceOrder,
  createMaintenanceRequest,
  createOperationalDirective,
} from '../../services/operationsApi';
import { useLanguage } from '../../context/LanguageContext';
import { localizeRequestText } from '../../utils/localizeRequestText';

export const RequestsPage = ({ currentUser, onNotify = () => {}, onNavigate = () => {} }) => {
  const st = useStaffText();
  const { t, language } = useLanguage();
  const lt = (value) => localizeRequestText(value, language);
  const staffDept = currentUser?.department || 'F&B';

  const [statusFilters, setStatusFilters] = useState([]);
  const [deptFilters, setDeptFilters] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isNewModalOpen, setIsNewModalOpen] = useState(false);
  const [selectedDetailReq, setSelectedDetailReq] = useState(null); // Read-only completed detail modal
  const [isLoading, setIsLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  const [requests, setRequests] = useState([]);

  // Load from database on mount
  const loadRequestsFromDb = async () => {
    setIsLoading(true);
    try {
      const data = await fetchUnifiedRequests();
      if (Array.isArray(data)) {
        setRequests(data);
      }
    } catch (err) {
      console.error('Error loading staff requests:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadRequestsFromDb();
  }, []);

  // Real-time WebSocket Listeners for Instant Status Workflows
  useEffect(() => {
    const handleStatusUpdate = (e) => {
      const updated = e.detail;
      if (!updated) return;
      setRequests((prev) =>
        prev.map((r) => {
          const isMatch =
            r.id === updated.id ||
            r.id === updated.raw_id ||
            r.id === `REQ-${updated.id}` ||
            r.id === `REQ-${updated.ticket_code}` ||
            r.raw_id === updated.id ||
            r.raw_id === updated.raw_id ||
            (updated.ticket_code && r.ticket_code === updated.ticket_code);
          if (isMatch) {
            return {
              ...r,
              status: updated.status || r.status,
              progress: updated.progress !== undefined ? updated.progress : r.progress,
            };
          }
          return r;
        })
      );
    };

    const handleNewOrderOrRequest = () => {
      loadRequestsFromDb();
    };

    const handleOrdersCleared = () => {
      setRequests((prev) => prev.filter((r) => r.department !== 'F&B' && r.table_type !== 'room_service'));
    };

    window.addEventListener('app:task_status_updated', handleStatusUpdate);
    window.addEventListener('app:order_created', handleNewOrderOrRequest);
    window.addEventListener('app:request_created', handleNewOrderOrRequest);
    window.addEventListener('app:orders_cleared', handleOrdersCleared);

    return () => {
      window.removeEventListener('app:task_status_updated', handleStatusUpdate);
      window.removeEventListener('app:order_created', handleNewOrderOrRequest);
      window.removeEventListener('app:request_created', handleNewOrderOrRequest);
      window.removeEventListener('app:orders_cleared', handleOrdersCleared);
    };
  }, []);

  // Department Role Filtering & Multi-Department Authorization
  const userDeptLower = String(currentUser?.department || staffDept || '').toLowerCase();
  const userNameLower = String(currentUser?.username || '').toLowerCase();
  const userRoleLower = String(currentUser?.role || '').toLowerCase();
  const userFullNameLower = String(currentUser?.full_name || currentUser?.name || '').toLowerCase();

  const isExecutive =
    currentUser?.department === 'Executive' ||
    userNameLower === 'admin' ||
    userRoleLower === 'admin' ||
    userRoleLower.includes('general manager') ||
    userRoleLower.includes('director') ||
    userRoleLower.includes('executive') ||
    userDeptLower.includes('executive') ||
    userDeptLower.includes('management');

  // Check if current logged-in user belongs to Kitchen (Bếp)
  const isKitchenStaff =
    userDeptLower.includes('kitchen') ||
    userDeptLower.includes('bếp') ||
    userDeptLower.includes('bep') ||
    userDeptLower.includes('chef') ||
    userNameLower.includes('kitchen') ||
    userNameLower.includes('bep') ||
    userFullNameLower.includes('bếp') ||
    userFullNameLower.includes('kitchen');

  // Check if current logged-in user belongs to Room Service / F&B (Phục vụ phòng)
  const isRoomServiceStaff =
    userDeptLower.includes('room') ||
    userDeptLower.includes('phục vụ phòng') ||
    userDeptLower.includes('phuc vu phong') ||
    userDeptLower.includes('f&b') ||
    userNameLower.includes('room_service') ||
    userNameLower.includes('roomservice') ||
    userFullNameLower.includes('phục vụ phòng') ||
    userFullNameLower.includes('room service');

  const isDirectServiceOrder = (r) => {
    if (!r) return false;
    if (r.is_service_request === true || r.extra_data?.is_service_request === true) return true;
    const title = (r.title || '').toLowerCase();
    const desc = (r.description || r.notes || '').toLowerCase();
    const itemsText = (Array.isArray(r.items) ? r.items.map((it) => it.name || it.item_name || '').join(' ') : '').toLowerCase();
    const combined = `${title} ${desc} ${itemsText}`;
    const serviceKeywords = [
      'khăn', 'khan', 'gối', 'goi', 'chăn', 'chan', 'nệm', 'nem',
      'dọn phòng', 'don phong', 'vệ sinh', 've sinh', 'massage', 'mát xa', 'spa',
      'giặt', 'giat', 'ủi', 'ui', 'bàn ủi', 'bàn là', 'tiện ích', 'amenity',
      'dịch vụ phòng', 'dich vu phong', 'súc bình xăng', 'binh xang', 'dép', 'bàn chải'
    ];
    return serviceKeywords.some((k) => combined.includes(k));
  };

  // Helper to determine if a request is a Room Service food order (F&B / Kitchen)
  const isFoodOrder = (r) => {
    if (!r) return false;
    if (isDirectServiceOrder(r)) return false; // Dịch vụ phòng trực tiếp không phải món ăn của Bếp!
    const dept = (r.department || '').toLowerCase();
    const id = (r.id || '').toUpperCase();
    const title = (r.title || '').toLowerCase();
    return (
      dept.includes('room') ||
      dept.includes('f&b') ||
      dept.includes('ẩm thực') ||
      dept.includes('kitchen') ||
      dept.includes('bếp') ||
      id.includes('ORD') ||
      title.includes('room service') ||
      title.includes('order') ||
      r.table_type === 'room_service'
    );
  };

  // The department owns each stage of the service workflow.
  const canUserActOnStage = (step, req = null, isDirectSvc = false) => {
    if (isExecutive) return true; // Quản lý khách sạn có quyền can thiệp/kiểm thử toàn trình

    if (isDirectSvc) {
      if (isKitchenStaff) return false; // Bếp tuyệt đối không can thiệp vào đơn dịch vụ phòng trực tiếp!
      if (step === 1) return isRoomServiceStaff || (!isKitchenStaff);
      if (step === 2 || step === 3) return isRoomServiceStaff || (!isKitchenStaff);
      return false;
    }

    const isKitchenOrder = (isKitchenStaff || req?.department === 'Kitchen' || req?.department === 'DEP-KITCHEN');
    if (isKitchenOrder) {
      // Cho Bếp với quy trình 3 bước (Pending -> Cooking -> Done):
      // Bước 1 (Pending): Đầu bếp trực ca bấm Bếp Nhận Nấu (Accept and cook)
      // Bước 2 (Cooking): Đầu bếp bấm Hoàn Thành (Complete)
      return true;
    }

    if (step === 1) {
      // Bếp hoặc Room Service đều có thể tiếp nhận và bắt đầu nấu
      return isKitchenStaff || isRoomServiceStaff || (!isKitchenStaff);
    }
    if (step === 2) {
      // Bếp nhận nấu: Đầu bếp trực ca có thể tiếp nhận đơn
      return isKitchenStaff || isRoomServiceStaff;
    }
    if (step === 3) {
        return isKitchenStaff;
    }
    if (step === 4 || step === 5) {
      // Bếp nấu xong -> Bếp hoặc Room Service lấy món đi giao và xác nhận hoàn tất
      return isKitchenStaff || isRoomServiceStaff || (!isKitchenStaff);
    }
    return false;
  };

  // Helper to check task status categories
  const isTaskPending = (r) => {
    const s = (r.status || '').toLowerCase().trim();
    return (
      s === 'pending' ||
      s === 'pending action' ||
      s === 'unassigned' ||
      s === 'waiting' ||
      s === 'chờ tiếp nhận'
    );
  };

  const isTaskCompleted = (r) => {
    const s = (r.status || '').toLowerCase().trim();
    return (
      s === 'completed' ||
      s === 'delivered' ||
      s === 'done' ||
      s === 'hoàn tất' ||
      s === 'đã hoàn thành'
    );
  };

  const isTaskInProgress = (r) => {
    return !isTaskCompleted(r) && !isTaskPending(r);
  };

  const KITCHEN_STEPS = [
    { step: 1, title: st("Pending") },
    { step: 2, title: st("Cooking") },
    { step: 3, title: st("Done") },
  ];

  const getKitchenOrderStage = (status) => {
    const s = (status || '').toLowerCase().trim();
    if (
      s === 'pending' ||
      s === 'pending action' ||
      s === 'unassigned' ||
      s === 'waiting' ||
      s === 'chờ tiếp nhận' ||
      s === 'sent to kitchen' ||
      s === 'sent_to_kitchen' ||
      s === 'chuyển sang bếp' ||
      s === 'đã chuyển bếp'
    ) {
      return {
        step: 1,
        label: st("Pending"),
        badgeClass: 'bg-white text-[#252823] border-[#D3BF9C]',
        nextStatus: 'Cooking',
        nextActionName: st("Accept and cook"),
        nextIcon: ChefHat,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("The kitchen accepts and prepares the food"),
        roleBadge: st('Kitchen'),
      };
    }
    if (
      s === 'cooking' ||
      s === 'in preparation' ||
      s === 'in progress' ||
      s === 'đang nấu' ||
      s === 'bếp đang nấu'
    ) {
      return {
        step: 2,
        label: st("Cooking"),
        badgeClass: 'bg-white text-[#252823] border-[#D3BF9C]',
        nextStatus: 'Completed',
        nextActionName: st("Complete"),
        nextIcon: CheckCircle2,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("The kitchen is preparing the food"),
        roleBadge: st('Kitchen'),
      };
    }
    return {
      step: 3,
      label: st("Done"),
      badgeClass: 'bg-[#FAF6EB] text-[#4E4A42] border-[#D3BF9C]',
      nextStatus: null,
      nextActionName: null,
      nextIcon: null,
      actionBtnClass: '',
      deptNote: st("Order fulfilled"),
      roleBadge: st('Kitchen'),
    };
  };

  const FOOD_STEPS = [
    { step: 1, title: st("Guest orders") },
    { step: 2, title: st("Send to kitchen") },
    { step: 3, title: st("Cooking") },
    { step: 4, title: st("Ready") },
    { step: 5, title: st("Room delivery") },
    { step: 6, title: st("Completed") },
  ];

  const getFoodOrderStage = (status) => {
    const s = (status || '').toLowerCase().trim();
    if (
      s === 'pending' ||
      s === 'pending action' ||
      s === 'unassigned' ||
      s === 'waiting' ||
      s === 'chờ tiếp nhận'
    ) {
      return {
        step: 1,
        label: st("Pending"),
        badgeClass: 'bg-white text-[#252823] border-[#D3BF9C]',
        nextStatus: isKitchenStaff ? 'Cooking' : 'Sent to Kitchen',
        nextActionName: isKitchenStaff ? st("Accept and cook") : st("Send to kitchen"),
        nextIcon: ChefHat,
        actionBtnClass: isKitchenStaff ? 'bg-[#9E8055] hover:bg-[#86693F] text-white' : 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: isKitchenStaff ? st("The kitchen accepts and prepares the food") : st("Room Service reviews the order and sends it to the kitchen"),
        roleBadge: isKitchenStaff ? st('Kitchen') : st('Room Service'),
      };
    }
    if (
      s === 'sent to kitchen' ||
      s === 'sent_to_kitchen' ||
      s === 'chuyển sang bếp' ||
      s === 'đã chuyển bếp'
    ) {
      return {
        step: 2,
        label: st("Sent to kitchen"),
        badgeClass: 'bg-[#F2ECE1] text-[#252823] border-[#D3BF9C]',
        nextStatus: 'Cooking',
        nextActionName: st("Accept and cook"),
        nextIcon: ChefHat,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("The kitchen accepts and prepares the food"),
        roleBadge: st('Kitchen'),
      };
    }
    if (
      s === 'cooking' ||
      s === 'in preparation' ||
      s === 'in progress' ||
      s === 'đang nấu' ||
      s === 'bếp đang nấu'
    ) {
      return {
        step: 3,
        label: st("In preparation"),
        badgeClass: 'bg-white text-[#252823] border-[#D3BF9C]',
        nextStatus: 'Ready',
        nextActionName: st("Food ready"),
        nextIcon: Sparkles,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("Food ready; notify Room Service"),
        roleBadge: st('Kitchen'),
      };
    }
    if (
      s === 'ready' ||
      s === 'món đã nấu xong' ||
      s === 'sẵn sàng' ||
      s === 'chờ giao phòng'
    ) {
      return {
        step: 4,
        label: st("Food ready"),
        badgeClass: 'bg-[#FAF6EB] text-[#4E4A42] border-[#D3BF9C]',
        nextStatus: 'Delivering',
        nextActionName: st("Collect and deliver"),
        nextIcon: Truck,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("Room Service collects food and utensils for delivery"),
        roleBadge: st('Room Service'),
      };
    }
    if (
      s === 'delivering' ||
      s === 'in transit' ||
      s === 'đang giao' ||
      s === 'đang giao phòng'
    ) {
      return {
        step: 5,
        label: st("Delivering to room"),
        badgeClass: 'bg-[#F2ECE1] text-[#252823] border-[#D3BF9C]',
        nextStatus: 'Completed',
        nextActionName: st("Confirm delivery"),
        nextIcon: CheckCircle2,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("Food and items delivered to the room"),
        roleBadge: st('Room Service'),
      };
    }
    return {
      step: 6,
      label: st("Completed"),
      badgeClass: 'bg-[#FAF6EB] text-[#4E4A42] border-[#D3BF9C]',
      nextStatus: null,
      nextActionName: null,
      nextIcon: null,
      actionBtnClass: '',
      deptNote: st("Order fulfilled"),
      roleBadge: st("Room Service"),
    };
  };

  const SERVICE_STEPS = [
    { step: 1, title: st("Guest orders") },
    { step: 2, title: st("Accepted") },
    { step: 3, title: st("Room delivery") },
    { step: 4, title: st("Completed") },
  ];

  const getDirectServiceStage = (status) => {
    const s = (status || '').toLowerCase().trim();
    if (
      s === 'pending' ||
      s === 'pending action' ||
      s === 'unassigned' ||
      s === 'waiting' ||
      s === 'chờ tiếp nhận'
    ) {
      return {
        step: 1,
        label: st("Pending"),
        badgeClass: 'bg-white text-[#252823] border-[#D3BF9C]',
        nextStatus: 'In Progress',
        nextActionName: st("Accept request"),
        nextIcon: ConciergeBell,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("Room Service accepts and prepares the requested service"),
        roleBadge: st('Room Service'),
      };
    }
    if (
      s === 'in progress' ||
      s === 'in_progress' ||
      s === 'in preparation' ||
      s === 'tiếp nhận' ||
      s === 'đang xử lý' ||
      s === 'đang chuẩn bị' ||
      s === 'sent to kitchen' ||
      s === 'ready'
    ) {
      return {
        step: 2,
        label: st("Preparing") || "Đang xử lý",
        badgeClass: 'bg-[#F2ECE1] text-[#252823] border-[#D3BF9C]',
        nextStatus: 'Delivering',
        nextActionName: st("Deliver to room") || "Giao phòng",
        nextIcon: Truck,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("Ready for staff to deliver to the room"),
        roleBadge: st('Room Service'),
      };
    }
    if (
      s === 'delivering' ||
      s === 'in transit' ||
      s === 'đang giao' ||
      s === 'đang giao phòng'
    ) {
      return {
        step: 3,
        label: st("Delivering to room") || "Đang giao phòng",
        badgeClass: 'bg-[#F2ECE1] text-[#252823] border-[#D3BF9C]',
        nextStatus: 'Completed',
        nextActionName: st("Confirm delivery") || "Hoàn thành",
        nextIcon: CheckCircle2,
        actionBtnClass: 'bg-[#9E8055] hover:bg-[#86693F] text-white',
        deptNote: st("Delivery in progress. Confirm when delivered."),
        roleBadge: st('Room Service'),
      };
    }
    return {
      step: 4,
      label: st("Completed"),
      badgeClass: 'bg-[#FAF6EB] text-[#4E4A42] border-[#D3BF9C]',
      nextStatus: null,
      nextActionName: null,
      nextIcon: null,
      actionBtnClass: '',
      deptNote: st("Room service completed"),
      roleBadge: st("Room Service"),
    };
  };

  // Reset page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [statusFilters, deptFilters, searchQuery]);

  const isDeptMatch = (reqDept, userDept) => {
    if (!reqDept || !userDept) return true;
    const rD = reqDept.toLowerCase().trim();
    const uD = userDept.toLowerCase().trim();
    if (rD === uD) return true;
    if (
      (uD.includes('f&b') || uD.includes('room') || uD.includes('kitchen') || uD.includes('bếp')) &&
      (rD.includes('f&b') || rD.includes('room') || rD.includes('kitchen') || rD.includes('bếp') || rD.includes('ẩm thực'))
    ) return true;
    if ((uD.includes('housekeeping') || uD.includes('buồng')) && (rD.includes('housekeeping') || rD.includes('buồng') || rD.includes('room service'))) return true;
    if ((uD.includes('room') || uD.includes('phục vụ')) && (rD.includes('housekeeping') || rD.includes('buồng'))) return true;
    if ((uD.includes('bell') || uD.includes('hành lý')) && (rD.includes('bell') || rD.includes('hành lý'))) return true;
    if ((uD.includes('maint') || uD.includes('bảo trì') || uD.includes('kỹ thuật')) && (rD.includes('maint') || rD.includes('bảo trì') || rD.includes('kỹ thuật'))) return true;
    if ((uD.includes('reception') || uD.includes('lễ tân')) && (rD.includes('reception') || rD.includes('lễ tân'))) return true;
    if ((uD.includes('concierge') || uD.includes('trợ lý')) && (rD.includes('concierge') || rD.includes('trợ lý') || rD.includes('live') || rD.includes('taxi') || rD.includes('xe'))) return true;
    if ((uD.includes('taxi') || uD.includes('xe') || uD.includes('vận chuyển')) && (rD.includes('taxi') || rD.includes('xe') || rD.includes('vận chuyển'))) return true;
    return false;
  };

  const deptScopedRequests = requests.filter((request) => {
    if (isExecutive) return true;
    if (!isDeptMatch(request.department, staffDept)) return false;
    if (isDirectServiceOrder(request)) return !isKitchenStaff;
    return !isFoodOrder(request) || isKitchenStaff;
  });

  // Helper phân loại trạng thái theo vai trò người dùng (Bếp vs Room Service/Khác)
  const isReqPendingForUser = (r) => {
    if (isTaskCompleted(r)) return false;
    if ((isKitchenStaff || r?.department === 'Kitchen' || r?.department === 'DEP-KITCHEN') && isFoodOrder(r)) {
      const stage = getKitchenOrderStage(r.status);
      return stage.step === 1;
    }
    if (isDirectServiceOrder(r)) {
      const stage = getDirectServiceStage(r.status);
      return stage.step === 1;
    }
    return isTaskPending(r);
  };

  const isReqInProgressForUser = (r) => {
    if (isTaskCompleted(r) || isTaskPending(r)) return false;
    if ((isKitchenStaff || r?.department === 'Kitchen' || r?.department === 'DEP-KITCHEN') && isFoodOrder(r)) {
      const stage = getKitchenOrderStage(r.status);
      return stage.step === 2;
    }
    if (isDirectServiceOrder(r)) {
      const stage = getDirectServiceStage(r.status);
      return stage.step === 2 || stage.step === 3;
    }
    return isTaskInProgress(r);
  };

  const isReqCompletedForUser = (r) => {
    if (isTaskCompleted(r)) return true;
    if ((isKitchenStaff || r?.department === 'Kitchen' || r?.department === 'DEP-KITCHEN') && isFoodOrder(r)) {
      const stage = getKitchenOrderStage(r.status);
      return stage.step === 3;
    }
    if (isDirectServiceOrder(r)) {
      const stage = getDirectServiceStage(r.status);
      return stage.step === 4;
    }
    return isTaskCompleted(r);
  };

  // Calculate live badge counts
  const pendingCount = deptScopedRequests.filter(isReqPendingForUser).length;
  const inProgressCount = deptScopedRequests.filter(isReqInProgressForUser).length;
  const completedCount = deptScopedRequests.filter(isReqCompletedForUser).length;
  const statusOptions = [
    { value: 'All', label: st('All'), count: deptScopedRequests.length },
    { value: 'Pending', label: st('Pending'), count: pendingCount },
    { value: 'In Progress', label: isKitchenStaff ? st('Cooking') : t('inProgress'), count: inProgressCount },
    { value: 'Completed', label: isKitchenStaff ? st('Done') : st('Completed'), count: completedCount },
  ];

  // Sorting logic based on progress workflow:
  // 1. Pending (chờ tiếp nhận)
  // 2. In Progress (đang xử lý / Bếp nấu)
  // 3. Completed (hoàn thành)
  const getRequestStatusOrder = (req) => {
    const isPending = isReqPendingForUser(req);
    const isInProgress = isReqInProgressForUser(req);
    const isCompleted = isReqCompletedForUser(req);

    if (isPending) return 1;
    if (isInProgress) return 2;
    if (isCompleted) return 3;
    return 4;
  };

  // Filter requests
  const filtered = deptScopedRequests.filter((r) => {
    const matchStatus = (() => {
      if (statusFilters.length === 0) return true;
      return statusFilters.some((sf) => {
        if (sf === 'Pending') return isReqPendingForUser(r);
        if (sf === 'In Progress') return isReqInProgressForUser(r);
        if (sf === 'Completed') return isReqCompletedForUser(r);
        return (r.status || '').toLowerCase().trim() === sf.toLowerCase();
      });
    })();

    const matchDept =
      !isExecutive ||
      deptFilters.length === 0 ||
      deptFilters.some((df) => isDeptMatch(r.department, df) || (r.department || '').toLowerCase() === df.toLowerCase());
    const matchSearch =
      (r.id || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (r.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (r.location || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (r.guestName || r.guest_name || '').toLowerCase().includes(searchQuery.toLowerCase());

    return matchStatus && matchDept && matchSearch;
  });

  // Apply Status Sorting (Pending -> In Progress -> Completed)
  const sortedRequests = [...filtered].sort((a, b) => {
    const scoreA = getRequestStatusOrder(a);
    const scoreB = getRequestStatusOrder(b);
    if (scoreA !== scoreB) {
      return scoreA - scoreB;
    }
    return (b.id || '').localeCompare(a.id || '');
  });

  // Paginated Slicing (10 items per page)
  const totalPages = Math.max(1, Math.ceil(sortedRequests.length / pageSize));
  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedRequests = sortedRequests.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  const handleUpdateTaskStatus = async (reqId, nextStatus) => {
    const response = await updateGenericRequestStatus(reqId, nextStatus);
    if (!response?.success) {
      onNotify(st('Could not update the request. Please try again.'));
      return;
    }
    setRequests((previous) => previous.map((request) =>
      request.id === reqId ? { ...request, status: nextStatus } : request
    ));
    setSelectedDetailReq((previous) => previous?.id === reqId ? { ...previous, status: nextStatus } : previous);

    const statusMessages = {
      'Sent to Kitchen': st("Request #{0} sent to the kitchen.", reqId),
      'Cooking': st("The kitchen is preparing request #{0}.", reqId),
      'Ready': st("Request #{0} is ready for room delivery.", reqId),
      'Delivering': st("Room Service is delivering request #{0}.", reqId),
      'Completed': st("Request #{0} completed.", reqId),
      'In Progress': st("Request #{0} accepted and marked In Progress.", reqId),
    };
    onNotify(statusMessages[nextStatus] || st("Request #{0} updated: {1}", reqId, nextStatus));
  };

  const handleClaim = async (reqId) => {
    const req = requests.find((r) => r.id === reqId);
    if (isFoodOrder(req)) {
      await handleUpdateTaskStatus(reqId, 'Sent to Kitchen');
    } else {
      await handleUpdateTaskStatus(reqId, 'In Progress');
    }
  };

  // Action: Mark Completed -> Persists to Database
  const handleMarkCompleted = async (reqId) => {
    await handleUpdateTaskStatus(reqId, 'Completed');
  };

  // Action: Create New Directive/Request -> Persists to Database
  const handleCreateNew = async (newReq) => {
    const created = {
      id: `REQ-${Math.floor(1000 + Math.random() * 9000)}`,
      department: newReq.department || staffDept,
      title: newReq.title,
      location: newReq.location || 'General',
      guestName: 'Guest / Staff Reported',
      status: 'Pending',
      time: 'Just now',
      notes: newReq.notes || '',
    };
    setRequests([created, ...requests]);

    // Persist to Database according to department
    if (newReq.department === 'Room Service') {
      await createRoomServiceOrder({
        room_number: newReq.location || '502',
        items: [{ name: newReq.title, qty: 1 }],
        note: newReq.notes,
        is_service_request: true,
      });
    } else if (newReq.department === 'Maintenance') {
      await createMaintenanceRequest({
        title: newReq.title,
        location: newReq.location || 'Room 412',
        description: newReq.notes,
      });
    } else {
      await createOperationalDirective({
        title: newReq.title,
        department: newReq.department,
        location: newReq.location || 'Main Floor',
        description: newReq.notes,
      });
    }

    onNotify(st("Request #{0} created.", created.id));
  };

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar p-4 md:p-8 bg-[#FCFAF4] font-sans">
      <div className="staff-page-container max-w-7xl mx-auto space-y-6">
        {/* Header & New Request Button */}
        <StaffPageHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-[#252823]">
                {isExecutive ? st("Hotel service requests") : st("Service requests — {0}", st(staffDepartmentLabel(staffDept)))}
              </h2>
            </div>
            <p className="text-xs text-[#4E4A42] mt-1">
              {isExecutive
                ? st("Receive, coordinate and assign service requests across the hotel.")
                : st("Requests sent by HCRobot to {0}. Staff can claim tasks directly.", st(staffDepartmentLabel(staffDept)))}
            </p>
          </div>

          <div className="flex items-center gap-3">
            {isExecutive && (
              <button
                onClick={() => setIsNewModalOpen(true)}
                className="px-5 py-2 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold transition-all shadow-sm flex items-center gap-2 cursor-pointer"
              >
                <span>{st("New request")}</span>
              </button>
            )}
          </div>
        </StaffPageHeader>

        <FilterBar search={
          <FilterSearch
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onClear={() => setSearchQuery('')}
            clearLabel={st("Clear search")}
            placeholder={st("Search by request ID, room or guest...")}
          />
        }>
          <FilterMultiChoices
            label={st('Status:')}
            allLabel={`${st('All')} (${deptScopedRequests.length})`}
            values={statusFilters}
            options={statusOptions
              .filter((o) => o.value !== 'All')
              .map(({ value, label, count }) => ({ value, label: `${label} (${count})` }))}
            onChange={setStatusFilters}
          />
          {isExecutive && (
            <FilterMultiSelect
              label={st("Department:")}
              allLabel={t('logsAllDepartments')}
              selectedLabel={(n) => (language === 'EN' ? `${n} Departments` : `${n} phòng ban`)}
              values={deptFilters}
              options={['Reception', 'F&B', 'Bell Services', 'Maintenance', 'Concierge', 'Taxi'].map((dept) => ({
                value: dept,
                label: st(staffDepartmentLabel(dept)),
              }))}
              onChange={setDeptFilters}
            />
          )}
          {(searchQuery.trim() || statusFilters.length > 0 || (isExecutive && deptFilters.length > 0)) && (
            <FilterClearButton
              onClick={() => {
                setSearchQuery('');
                setStatusFilters([]);
                setDeptFilters([]);
              }}
            >
              {language === 'EN' ? 'Clear filters' : 'Xóa bộ lọc'}
            </FilterClearButton>
          )}
          <RefreshButton onClick={loadRequestsFromDb} loading={isLoading} iconOnly />
        </FilterBar>

        {/* Requests List */}
        {isLoading ? (
          <div className="py-20 text-center text-stone-500 flex flex-col items-center justify-center space-y-2">
            <RefreshCw className="w-8 h-8 animate-spin text-stone-700" />
            <p className="text-sm font-semibold text-stone-600">{t('opsLoading')}</p>
          </div>
        ) : (
          <div className="space-y-3.5">
            {paginatedRequests.length === 0 ? (
              <div className="p-12 text-center bg-white rounded-2xl border border-[#E2D3B9] text-xs text-stone-500">
                {t('opsEmptyDesc')}
              </div>
            ) : (
              paginatedRequests.map((req) => {
                const isPending = isTaskPending(req);
                const isInProgress = isTaskInProgress(req);
                const isCompleted = isTaskCompleted(req);
                const isDirectSvc = isDirectServiceOrder(req);
                const isFood = !isDirectSvc && isFoodOrder(req);
                const isKitchenOrder = (isKitchenStaff || req.department === 'Kitchen' || req.department === 'DEP-KITCHEN') && isFood;
                const isMultiStep = isFood || isDirectSvc;
                const currentSteps = isKitchenOrder
                  ? KITCHEN_STEPS
                  : isDirectSvc
                  ? SERVICE_STEPS
                  : isFood
                  ? FOOD_STEPS
                  : null;
                const stage = isKitchenOrder
                  ? getKitchenOrderStage(req.status)
                  : isDirectSvc
                  ? getDirectServiceStage(req.status)
                  : isFood
                  ? getFoodOrderStage(req.status)
                  : null;

                return (
                  <div
                    key={req.id}
                    className={`bg-white rounded-2xl border border-[#D3BF9C] p-4 md:p-5 space-y-3.5 transition-all hover:bg-[#FCFAF4] ${
                      isMultiStep
                        ? isKitchenOrder
                          ? stage.step === 3
                            ? 'border-l-4 border-l-[#D3BF9C]'
                            : stage.step === 2
                            ? 'border-l-4 border-l-[#252823]'
                            : ''
                          : (isDirectSvc ? stage.step === 4 : stage.step === 4)
                          ? 'border-l-4 border-l-[#D3BF9C]'
                          : (isDirectSvc ? stage.step === 3 : stage.step === 5)
                          ? 'border-l-4 border-l-[#252823]'
                          : isInProgress
                          ? 'border-l-4 border-l-[#252823]'
                          : ''
                        : isInProgress
                        ? 'border-l-4 border-l-[#252823]'
                        : ''
                    } ${isCompleted ? 'border-l-4 border-l-[#D3BF9C]' : ''}`}
                  >
                    {/* Top Bar: ID, Location, Department & Status */}
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-xs font-bold text-[#252823]">{req.id}</span>
                        <span className="px-2 py-0.5 rounded-full bg-[#252823] text-white text-[10px] font-bold">
                          {req.location}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-[#F7F3EA] text-stone-800 text-[10px] font-bold">
                          {st(staffDepartmentLabel(req.department))}
                        </span>
                        {isFood && (
                          <span className="px-2 py-0.5 rounded-full bg-[#FAF6EB] text-[#252823] border border-[#D3BF9C] text-[10px] font-bold flex items-center gap-1">
                            {st("Food order")} </span>
                        )}
                        {isDirectSvc && (
                          <span className="px-2 py-0.5 rounded-full bg-[#FAF6EB] text-[#252823] border border-[#D3BF9C] text-[10px] font-bold flex items-center gap-1">
                            {st("Room service")} </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isMultiStep ? (
                          <>
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${stage.badgeClass}`}
                            >
                              {stage.label}
                            </span>
                            {stage.roleBadge && stage.step < currentSteps.length && (
                              <span className="hidden sm:inline-block px-2 py-0.5 rounded-full bg-stone-100 text-stone-600 text-[10px] font-semibold border border-[#E0D0B4]">{st("Department:")} {stage.roleBadge}
                              </span>
                            )}
                          </>
                        ) : (
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                              isPending
                                ? 'bg-white text-[#252823] border border-[#D3BF9C]'
                                : isCompleted
                                ? 'bg-[#FAF6EB] text-[#4E4A42] border border-[#D3BF9C]'
                                : 'bg-[#9E8055] text-white'
                            }`}
                          >
                            {st(staffStatusLabel(req.status))}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Request Title (Bold & Clean) */}
                    <h4 className="text-sm font-bold text-[#252823] leading-snug">{lt(req.title)}</h4>

                    {/* Stepper Component: Visual Progress Bar */}
                    {isMultiStep && (
                      <div className="py-2 px-3 bg-[#FCFAF4] rounded-xl border border-[#E0D0B4]/80">
                        <div className="flex items-center justify-between relative">
                          {/* Background connecting line */}
                          <div className="absolute left-3 right-3 top-3 h-0.5 bg-stone-200 z-0" />
                          <div
                            className="absolute left-3 top-3 h-0.5 bg-[#9E8055] transition-all duration-300 z-0"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.max(0, ((stage.step - 1) / (currentSteps.length - 1)) * 100)
                              )}%`,
                            }}
                          />

                          {currentSteps.map((s) => {
                            const isPast = stage.step > s.step;
                            const isCurrent = stage.step === s.step;
                            return (
                              <div
                                key={s.step}
                                className="flex flex-col items-center relative z-10"
                              >
                                <div
                                  className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold transition-all ${
                                    isPast
                                      ? 'bg-[#9E8055] text-white'
                                      : isCurrent
                                      ? 'bg-[#9E8055] text-white ring-4 ring-[#E2D8C8] ring-offset-1 font-black scale-110'
                                      : 'bg-white text-stone-500 border border-[#D3BF9C]'
                                  }`}
                                >
                                  {isPast ? <Check className="w-3 h-3 stroke-[3]" /> : s.step}
                                </div>
                                <span
                                  className={`text-[9px] md:text-[10px] mt-1 font-semibold whitespace-nowrap ${
                                    isCurrent
                                      ? 'text-stone-950 font-bold'
                                      : isPast
                                      ? 'text-[#252823]'
                                      : 'text-stone-500'
                                  }`}
                                >
                                  {s.title}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Ordered Items / Services Pill Preview */}
                    {isMultiStep && Array.isArray(req.items) && req.items.length > 0 && (
                      <div className="p-2.5 rounded-xl bg-stone-50/80 border border-[#E0D0B4]/80 text-xs flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {isDirectSvc ? (
                            <ConciergeBell className="w-3.5 h-3.5 text-[#4E4A42] shrink-0" />
                          ) : (
                            <Utensils className="w-3.5 h-3.5 text-[#4E4A42] shrink-0" />
                          )}
                          <span className="font-semibold text-stone-800 text-[11px]">
                            {isDirectSvc ? st("Requested services:") : st("Order items:")}
                          </span>
                          {req.items.map((it, idx) => (
                            <span
                              key={idx}
                              className="bg-white px-2 py-0.5 rounded-md border border-[#E0D0B4] text-stone-700 text-[11px] font-medium shadow-2xs"
                            >
                              {it.quantity || it.qty || 1}x {it.name || it.item_name}
                            </span>
                          ))}
                        </div>
                        {req.total_amount > 0 && (
                          <span className="font-bold text-stone-900 bg-white text-[#252823] px-2.5 py-0.5 rounded-lg border border-[#D3BF9C] text-[11px]">{st("Total:")} {Number(req.total_amount).toLocaleString('vi-VN')} ₫
                          </span>
                        )}
                      </div>
                    )}

                    {/* Guest & Phone Detail */}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#4E4A42]">
                      <span className="font-semibold text-stone-900 flex items-center gap-1">
                        <User className="w-3.5 h-3.5 text-stone-500" />
                        <span>{req.guestName || req.guest_name || st("Hotel guest")}</span>
                      </span>
                      {(req.guestPhone || req.guest_phone) && (
                        <a
                          href={`tel:${req.guestPhone || req.guest_phone}`}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 bg-white text-[#252823] hover:bg-[#FAF6EB] border border-[#D3BF9C] px-2 py-0.5 rounded text-[11px] font-mono font-bold transition-colors cursor-pointer shadow-2xs"
                          title={st("Call the guest to confirm the order")}
                        >
                          <Phone className="w-3 h-3 text-[#4E4A42]" />
                          <span>{st("Phone:")} {req.guestPhone || req.guest_phone}</span>
                        </a>
                      )}
                      {(req.roomPhone || req.room_phone) && (
                        <span
                          className="inline-flex items-center gap-1 bg-white text-[#252823] border border-[#D3BF9C] px-2 py-0.5 rounded text-[11px] font-mono font-medium shadow-2xs"
                          title={st("Room extension")}
                        >
                          <Phone className="w-3 h-3 text-[#4E4A42]" />
                          <span>{req.roomPhone || req.room_phone}</span>
                        </span>
                      )}
                      {req.notes && <span className="text-stone-500">{st("• Notes:")} {req.notes}</span>}
                    </div>

                    {/* Bottom Action Bar: Compact & Responsive */}
                    <div className="pt-2 border-t border-[#FAF6EB] flex items-center justify-between gap-2 text-xs">
                      <span className="text-[11px] text-[#4E4A42] font-medium hidden md:inline">
                        {isMultiStep ? (
                          stage.deptNote
                        ) : isPending ? (
                          st("Awaiting acceptance")
                        ) : isInProgress ? (
                          st("In Progress")
                        ) : (
                          st("Completed")
                        )}
                      </span>

                      <div className="flex items-center gap-2 w-full md:w-auto justify-end">
                        {/* 1. Multi-Step (Food or Direct Service) Action Button */}
                        {isMultiStep && stage.nextStatus && (
                          canUserActOnStage(stage.step, req, isDirectSvc) ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => handleUpdateTaskStatus(req.id, stage.nextStatus)}
                                className={'px-4 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ' + stage.actionBtnClass}
                                title={stage.deptNote}
                              >
                                {stage.nextIcon && <stage.nextIcon className="w-3.5 h-3.5" />}
                                <span>{stage.nextActionName}</span>
                              </button>
                            </div>
                          ) : (
                            /* Không thuộc quyền bộ phận hiện tại -> hiển thị chip trạng thái chờ trực quan */
                            isDirectSvc ? (
                              <span className="px-3 py-1.5 rounded-full bg-stone-100 text-stone-600 text-xs font-semibold border border-[#E0D0B4]">{st("Waiting")} {stage.roleBadge}
                              </span>
                            ) : (
                              stage.step === 2 ? (
                                <span
                                  className="px-3 py-1.5 rounded-full bg-[#FAF6EB] text-[#252823] text-[11px] font-bold border border-[#D3BF9C] flex items-center gap-1.5 select-none shadow-2xs"
                                  title={st("This order has been sent to the kitchen. Kitchen staff must accept it.")}
                                >
                                  <span>{st("Awaiting kitchen acceptance")}</span>
                                </span>
                              ) : stage.step === 3 ? (
                                <span
                                  className="px-3 py-1.5 rounded-full bg-[#FAF6EB] text-[#252823] text-[11px] font-bold border border-[#D3BF9C] flex items-center gap-1.5 select-none shadow-2xs"
                                  title={st("The kitchen is preparing the food and will notify Room Service when it is ready.")}
                                >
                                  <span>{st("Kitchen is cooking...")}</span>
                                </span>
                              ) : stage.step === 4 ? (
                                <span
                                  className="px-3 py-1.5 rounded-full bg-[#FAF6EB] text-[#252823] text-[11px] font-bold border border-[#D3BF9C] flex items-center gap-1.5 select-none shadow-2xs"
                                  title={st("Food is ready for Room Service to collect and deliver.")}
                                >
                                  <span>{st("Awaiting Room Service collection")}</span>
                                </span>
                              ) : stage.step === 5 ? (
                                <span
                                  className="px-3 py-1.5 rounded-full bg-[#FAF6EB] text-[#252823] text-[11px] font-bold border border-[#D3BF9C] flex items-center gap-1.5 select-none shadow-2xs"
                                  title={st("Room Service is delivering the food to the guest.")}
                                >
                                  <span>{st("Room Service is delivering")}</span>
                                </span>
                              ) : (
                                <span className="px-3 py-1.5 rounded-full bg-stone-100 text-stone-600 text-xs font-semibold border border-[#E0D0B4]">{st("Waiting")} {stage.roleBadge}
                                </span>
                              )
                            )
                          )
                        )}

                        {/* Multi-step Completed indicator */}
                        {isMultiStep && !stage.nextStatus && (
                          <span className="px-3 py-1 rounded-full bg-[#FAF6EB] text-[#4E4A42] text-xs font-bold border border-[#D3BF9C] flex items-center gap-1">
                            <span>{isDirectSvc ? st("Delivered") : st("Order completed")}</span>
                          </span>
                        )}

                        {/* 2. Standard Non-Food: Claim button */}
                        {!isMultiStep && isPending && (
                          <button
                            onClick={() => handleClaim(req.id)}
                            className="rounded-lg bg-[#9E8055] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#86693F]"
                          >
                            {st("Accept request")}
                          </button>
                        )}

                        {/* 3. Standard Non-Food: Complete button */}
                        {!isMultiStep && isInProgress && (
                          <button
                            onClick={() => handleMarkCompleted(req.id)}
                            className="px-4 py-1.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold transition-all shadow-sm cursor-pointer active:scale-95"
                          >
                            <span>{st("Complete task")}</span>
                          </button>
                        )}

                        {/* 5. Xem Chi Tiết button (always visible) */}
                        <button
                          onClick={() => setSelectedDetailReq(req)}
                          className="px-4 py-1.5 rounded-full bg-[#FCFAF4] hover:bg-[#F7F3EA] text-stone-900 border border-[#E0D0B4] text-xs font-bold transition-all shadow-sm cursor-pointer"
                          title={st("View request details")}
                        >
                          <span>{st("View details")}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Pagination Footer */}
        {!isLoading && sortedRequests.length > 0 && (
          <Pagination
            currentPage={currentPage}
            totalItems={sortedRequests.length}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            className="rounded-2xl border border-[#E2D3B9] shadow-sm bg-white"
          />
        )}
      </div>

      {/* 1. Modal: Create New Directive / Request */}
      <NewDirectiveModal
        isOpen={isNewModalOpen}
        onClose={() => setIsNewModalOpen(false)}
        onSubmit={handleCreateNew}
      />

      {/* 2. Modal: Detail View & Direct Action for any task status */}
      {selectedDetailReq && (() => {
        const isModalDirectSvc = isDirectServiceOrder(selectedDetailReq);
        const isModalFood = !isModalDirectSvc && isFoodOrder(selectedDetailReq);
        const isModalMultiStep = isModalFood || isModalDirectSvc;
        const currentModalSteps = isModalDirectSvc ? SERVICE_STEPS : (isModalFood ? FOOD_STEPS : null);
        const modalStage = isModalDirectSvc
          ? getDirectServiceStage(selectedDetailReq.status)
          : (isModalFood ? getFoodOrderStage(selectedDetailReq.status) : null);
        const isModalCompleted = isTaskCompleted(selectedDetailReq);
        const isModalPending = isTaskPending(selectedDetailReq);
        const isModalInProgress = isTaskInProgress(selectedDetailReq);
        const modalItems = Array.isArray(selectedDetailReq.items) ? selectedDetailReq.items : [];

        return (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="max-w-xl w-full bg-white p-6 rounded-3xl border border-[#E0D0B4] shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-200 max-h-[90vh] overflow-y-auto custom-scrollbar">
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-[#E8DCC6] pb-3">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`w-9 h-9 rounded-2xl flex items-center justify-center ${
                      isModalDirectSvc
                        ? 'bg-[#FAF6EB] text-[#252823]'
                        : isModalFood
                        ? 'bg-[#FAF6EB] text-[#252823]'
                        : isModalCompleted
                        ? 'bg-[#FAF6EB] text-[#4E4A42] border border-[#D3BF9C]'
                        : 'bg-stone-100 text-stone-800'
                    }`}
                  >
                    {isModalDirectSvc ? (
                      <ConciergeBell className="w-5 h-5 text-[#252823]" />
                    ) : isModalFood ? (
                      <ChefHat className="w-5 h-5 text-[#252823]" />
                    ) : isModalCompleted ? (
                      <CheckCircle2 className="w-5 h-5" />
                    ) : (
                      <Clock className="w-5 h-5" />
                    )}
                  </div>
                  <div>
                    <h3 className="text-base font-black text-stone-900 tracking-tight">
                      {isModalDirectSvc
                        ? st("Service request #{0}", selectedDetailReq.id)
                        : isModalFood
                        ? st("Room Service order #{0}", selectedDetailReq.id)
                        : isModalCompleted
                        ? st("Completed request details")
                        : st("Request details #{0}", selectedDetailReq.id)}
                    </h3>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-stone-500 font-mono mt-0.5">
                      <span>{st("Location:")} {selectedDetailReq.location}</span>
                      <span>{st("• Guest:")} {selectedDetailReq.guestName || selectedDetailReq.guest_name || st("Hotel guest")}</span>
                      {(selectedDetailReq.guestPhone || selectedDetailReq.guest_phone) && (
                        <span className="bg-white text-[#252823] border border-[#D3BF9C] px-1.5 py-0.2 rounded text-[10px]">{st("Phone:")} {selectedDetailReq.guestPhone || selectedDetailReq.guest_phone}
                        </span>
                      )}
                      {(selectedDetailReq.roomPhone || selectedDetailReq.room_phone) && (
                        <span className="bg-white text-[#252823] border border-[#D3BF9C] px-1.5 py-0.2 rounded text-[10px] font-medium">
                          {selectedDetailReq.roomPhone || selectedDetailReq.room_phone}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedDetailReq(null)}
                  className="w-8 h-8 rounded-full bg-stone-100 text-stone-500 hover:bg-stone-200 flex items-center justify-center font-bold text-xs cursor-pointer transition-colors"
                >
                  X
                </button>
              </div>

              {/* Modal Body */}
              <div className="space-y-4 text-xs">
                {/* Badges Bar */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-[#F2ECE1] text-[#252823] font-bold text-[11px] border border-[#D3BF9C]">{st("Department:")} {st(staffDepartmentLabel(selectedDetailReq.department))}
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-stone-900 text-white font-bold text-[11px] flex items-center gap-1">
                    {selectedDetailReq.location}
                  </span>

                  {isModalMultiStep ? (
                    <>
                      <span
                        className={`px-2.5 py-1 rounded-full font-bold text-[11px] border ${modalStage.badgeClass}`}
                      >
                        {modalStage.label}
                      </span>
                      {modalStage.roleBadge && (
                        <span className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-700 font-semibold text-[11px] border border-[#E0D0B4]">{st("Department:")} {modalStage.roleBadge}
                        </span>
                      )}
                    </>
                  ) : (
                    <span
                      className={`px-2.5 py-1 rounded-full font-bold text-[11px] border ${
                        isModalCompleted
                          ? 'bg-[#FAF6EB] text-[#4E4A42] border-[#D3BF9C]'
                          : isModalPending
                          ? 'bg-white text-[#252823] border-[#D3BF9C]'
                          : 'bg-[#F2ECE1] text-[#252823] border-[#D3BF9C]'
                      }`}
                    >
                      {st(staffStatusLabel(selectedDetailReq.status))}
                    </span>
                  )}
                </div>

                {/* Stepper for Direct Service or Food Orders */}
                {isModalMultiStep && (
                  <div className="py-2.5 px-3.5 bg-[#FCFAF4] rounded-2xl border border-[#E0D0B4]">
                    <div className="text-[11px] font-bold text-stone-700 mb-2 flex items-center justify-between">
                      <span>{st("PROGRESS:")}</span>
                      <span className="text-[#252823] font-extrabold">{modalStage.deptNote}</span>
                    </div>
                    <div className="flex items-center justify-between relative mt-1">
                      <div className="absolute left-3 right-3 top-3 h-0.5 bg-stone-200 z-0" />
                      <div
                        className="absolute left-3 top-3 h-0.5 bg-[#9E8055] transition-all duration-300 z-0"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.max(0, ((modalStage.step - 1) / (currentModalSteps.length - 1)) * 100)
                          )}%`,
                        }}
                      />

                      {currentModalSteps.map((s) => {
                        const isPast = modalStage.step > s.step;
                        const isCurrent = modalStage.step === s.step;
                        return (
                          <div key={s.step} className="flex flex-col items-center relative z-10">
                            <div
                              className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold transition-all ${
                                isPast
                                  ? 'bg-[#9E8055] text-white'
                                  : isCurrent
                                  ? 'bg-[#9E8055] text-white ring-4 ring-[#E2D8C8] ring-offset-1 font-black scale-110'
                                  : 'bg-white text-stone-500 border border-[#D3BF9C]'
                              }`}
                            >
                              {isPast ? <Check className="w-3 h-3 stroke-[3]" /> : s.step}
                            </div>
                            <span
                              className={`text-[9px] md:text-[10px] mt-1 font-semibold whitespace-nowrap ${
                                isCurrent
                                  ? 'text-stone-950 font-bold'
                                  : isPast
                                  ? 'text-[#252823]'
                                  : 'text-stone-500'
                              }`}
                            >
                              {s.title}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Ordered Items / Services Detailed Table */}
                {isModalMultiStep && modalItems.length > 0 && (
                  <div className="p-3.5 rounded-2xl bg-white border border-[#E0D0B4] space-y-2 shadow-2xs">
                    <div className="flex items-center justify-between font-bold text-stone-800 text-[11px] pb-1.5 border-b border-[#E8DCC6]">
                      <span>{isModalDirectSvc ? st("SERVICES / ITEMS") : st("FOOD ORDERED")}</span>
                      <span>{st("QUANTITY & UNIT PRICE")}</span>
                    </div>
                    <div className="divide-y divide-[#E8DCC6]">
                      {modalItems.map((it, idx) => {
                        const q = it.quantity || it.qty || 1;
                        const p = it.price || 0;
                        return (
                          <div
                            key={idx}
                            className="py-1.5 flex items-center justify-between text-xs"
                          >
                            <span className="font-semibold text-stone-800">
                              {it.name || it.item_name}
                            </span>
                            <div className="flex items-center gap-3 text-stone-600">
                              <span className="font-bold text-stone-900">x{q}</span>
                              {p > 0 && (
                                <span className="font-medium">
                                  {Number(p * q).toLocaleString('vi-VN')} ₫
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {selectedDetailReq.total_amount > 0 && (
                      <div className="pt-2 border-t border-[#E0D0B4] flex items-center justify-between font-black text-xs text-stone-900">
                        <span>{st("TOTAL:")}</span>
                        <span className="text-[#252823] text-sm">
                          {Number(selectedDetailReq.total_amount).toLocaleString('vi-VN')} ₫
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Title & Content */}
                <div className="p-4 rounded-2xl bg-[#FCFAF4] border border-[#E8DCC6] space-y-2">
                  <h4 className="text-sm font-extrabold text-stone-900">
                    {lt(selectedDetailReq.title)}
                  </h4>
                  <div className="text-stone-600 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-stone-800">{st("Guest / requester:")}{' '}
                      </span>
                      <span className="font-medium text-stone-900">
                        {selectedDetailReq.guestName ||
                          selectedDetailReq.guest_name ||
                          st("Hotel guest")}
                      </span>
                      {(selectedDetailReq.guestPhone || selectedDetailReq.guest_phone) && (
                        <span className="bg-white text-[#252823] border border-[#D3BF9C] px-2 py-0.5 rounded text-[11px] font-mono">{st("Mobile phone:")} {selectedDetailReq.guestPhone || selectedDetailReq.guest_phone}
                        </span>
                      )}
                      {(selectedDetailReq.roomPhone || selectedDetailReq.room_phone) && (
                        <span className="bg-white text-[#252823] border border-[#D3BF9C] px-2 py-0.5 rounded text-[11px] font-mono font-medium">{st("Extension:")} {selectedDetailReq.roomPhone || selectedDetailReq.room_phone}
                        </span>
                      )}
                    </div>
                    {selectedDetailReq.notes && (
                      <p>
                        <span className="font-semibold text-stone-800">{st("Detailed notes:")} </span>
                        {selectedDetailReq.notes}
                      </p>
                    )}
                  </div>
                </div>

                {/* Handler & Execution Information */}
                <div className="p-4 rounded-2xl bg-stone-50 border border-[#E0D0B4] space-y-2.5">
                  <div className="flex items-center gap-2 text-stone-900 font-bold text-xs">
                    <User className="w-4 h-4 text-stone-700" />
                    <span>{st("ASSIGNMENT DETAILS")}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-stone-700">
                    <div>
                      <span className="text-stone-500 text-[11px] block">{st("Time:")}</span>
                      <span className="font-bold text-stone-900 text-xs">
                        {selectedDetailReq.time || st("Just completed")}
                      </span>
                    </div>
                    <div>
                      <span className="text-stone-500 text-[11px] block">{st("Source:")}</span>
                      <span className="font-medium text-stone-800 text-xs">
                        {selectedDetailReq.source || st('Robot App / Front Desk')}
                      </span>
                    </div>
                    {selectedDetailReq.assigned_robot && (
                      <div>
                        <span className="text-stone-500 text-[11px] block">{st("Assigned robot:")}</span>
                        <span className="font-medium text-[#252823] text-xs">
                          {selectedDetailReq.assigned_robot}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {isModalCompleted && (
                  <div className="p-3 rounded-xl bg-stone-100 border border-[#E0D0B4] text-[11px] text-stone-600 flex items-center gap-2">
                    <span className="text-sm"></span>
                    <span>
                      <strong>{st("Read-only record:")}</strong> {st("This completed request is saved in the audit log.")} </span>
                  </div>
                )}
              </div>

              {/* Modal Footer with Direct Actions */}
              <div className="flex items-center justify-between pt-3 border-t border-[#E8DCC6] gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedDetailReq(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-stone-200 hover:bg-stone-300 text-stone-800 transition-all cursor-pointer shadow-xs"
                >{st("Close")} </button>

                <div className="flex items-center gap-2">
                  {/* Multi-step action button inside modal */}
                  {isModalMultiStep && modalStage.nextStatus && (
                    canUserActOnStage(modalStage.step, selectedDetailReq, isModalDirectSvc) ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleUpdateTaskStatus(selectedDetailReq.id, modalStage.nextStatus)}
                          className={`px-5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-sm flex items-center gap-2 ${modalStage.actionBtnClass}`}
                        >
                          {modalStage.nextIcon && <modalStage.nextIcon className="w-4 h-4" />}
                          <span>{modalStage.nextActionName}</span>
                        </button>
                      </div>
                    ) : (
                      <span className="px-4 py-2 rounded-xl bg-stone-100 text-stone-700 text-xs font-semibold border border-[#E0D0B4] flex items-center gap-1.5 shadow-2xs">{st("This step is handled by")} {modalStage.roleBadge} {st("staff")} </span>
                    )
                  )}

                  {/* Standard non-multi-step buttons inside modal */}
                  {!isModalMultiStep && isModalPending && (
                    <button
                      type="button"
                      onClick={() => handleClaim(selectedDetailReq.id)}
                      className="px-5 py-2 rounded-xl text-xs font-bold bg-[#9E8055] hover:bg-[#86693F] text-white transition-all cursor-pointer shadow-sm"
                    >{st("Accept request")} </button>
                  )}

                  {!isModalMultiStep && isModalInProgress && (
                    <button
                      type="button"
                      onClick={() => handleMarkCompleted(selectedDetailReq.id)}
                      className="px-5 py-2 rounded-xl text-xs font-bold bg-[#9E8055] hover:bg-[#86693F] text-white transition-all cursor-pointer shadow-sm"
                    >{st("Complete task")} </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

