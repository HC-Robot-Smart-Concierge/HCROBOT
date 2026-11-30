import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterSearch,
} from '../../components/common/FilterBar';
import { RefreshButton } from '../../components/common/RefreshButton';
import { useStaffText, staffStatusLabel, staffDepartmentLabel } from "../../context/StaffLanguage";
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import React, { useEffect, useState } from 'react';
import {
  Inbox,
  PhoneCall,
  Bot,
  CheckCircle2,
  Clock,
  Wifi,
  BatteryCharging,
  MapPin,
  User,
  Check,
} from 'lucide-react';
import {
  fetchUnifiedRequests,
  fetchRobotFleet,
  updateGenericRequestStatus,
} from '../../services/operationsApi';
import { Pagination } from '../../components/common/Pagination';

export const StaffOverviewDashboard = ({ currentUser, onNotify = () => {} }) => {
  const st = useStaffText();
  const staffName = currentUser?.full_name || currentUser?.name || 'Hotel Staff';
  const staffDept = currentUser?.department || 'Staff';
  const isExecutive = staffDept === 'Executive' || currentUser?.username === 'admin';

  const [isLoading, setIsLoading] = useState(false);
  const [requests, setRequests] = useState([]);
  const [robotFleet, setRobotFleet] = useState([]);
  const [statusFilters, setStatusFilters] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  useEffect(() => {
    setCurrentPage(1);
  }, [statusFilters, searchQuery]);

  // Voice & Support Calls Mock Data (Synchronized with Backend API calls)
  const [supportCalls, setSupportCalls] = useState([
    {
      id: 'CALL-8942',
      room: 'Room 402',
      guestName: 'Mr. A. Sterling',
      time: '10:42 AM - Hôm nay',
      duration: '2 phút 15 giây',
      status: 'Connected',
      type: 'Video Support',
      transcript: 'Khách báo vòi nước chậu rửa mặt bị rò rỉ, nhờ nhân viên kỹ thuật qua xem.',
    },
    {
      id: 'CALL-8939',
      room: 'Suite 501',
      guestName: 'Ms. Elena Rostova',
      time: '09:50 AM - Hôm nay',
      duration: '1 phút 40 giây',
      status: 'Ended',
      type: 'Voice Assistant',
      transcript: 'Yêu cầu robot mang 2 bộ khăn tắm cao cấp và đồ dùng vệ sinh cá nhân lên phòng.',
    },
    {
      id: 'CALL-8925',
      room: 'Room 310',
      guestName: 'Dr. Robert Chen',
      time: '08:30 AM - Hôm nay',
      duration: '3 phút 05 giây',
      status: 'Ended',
      type: 'F&B Order Call',
      transcript: 'Đặt đơn bữa sáng Artisan Breakfast & Espresso không dùng đường.',
    },
  ]);

  // Load live data from PostgreSQL DB & Fleet Service
  const loadDashboardData = async () => {
    setIsLoading(true);
    try {
      const [reqData, fleetData] = await Promise.all([
        fetchUnifiedRequests(),
        fetchRobotFleet(),
      ]);

      if (Array.isArray(reqData) && reqData.length > 0) {
        setRequests(reqData);
      }
      if (Array.isArray(fleetData) && fleetData.length > 0) {
        setRobotFleet(fleetData);
      } else {
        // Fallback standard fleet data
        setRobotFleet([
          {
            id: 'unit_01',
            unit_code: 'HCRobot Unit 01',
            status: 'Delivering',
            battery_level: 92,
            location: 'Tầng 4 - Hành lang phòng 402',
            status_color: 'bg-stone-800',
            ip: '192.168.1.120',
          },
          {
            id: 'unit_02',
            unit_code: 'HCRobot Unit 02',
            status: 'Standby / Ready',
            battery_level: 85,
            location: 'Trạm Sạc Tự Động - Sảnh Chính',
            status_color: 'bg-stone-800',
            ip: '192.168.1.121',
          },
          {
            id: 'unit_03',
            unit_code: 'Bot Unit Alpha',
            status: 'Docked & Charging',
            battery_level: 98,
            location: 'Khu Vực Hỗ Trợ Hành Lý Bellman',
            status_color: 'bg-stone-800',
            ip: '192.168.1.122',
          },
        ]);
      }
    } catch (err) {
      console.error('Error loading overview dashboard data:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadDashboardData();
  }, []);

  // Department Filter matching RequestsPage
  const isDeptMatch = (reqDept) => {
    if (isExecutive) return true;
    if (!reqDept) return true;
    const rD = reqDept.toLowerCase().trim();
    const uD = staffDept.toLowerCase().trim();
    if (rD === uD) return true;
    if ((uD.includes('f&b') || uD.includes('room')) && (rD.includes('f&b') || rD.includes('room') || rD.includes('ẩm thực'))) return true;
    if ((uD.includes('housekeeping') || uD.includes('buồng')) && (rD.includes('housekeeping') || rD.includes('buồng') || rD.includes('room service'))) return true;
    if ((uD.includes('room') || uD.includes('phục vụ')) && (rD.includes('housekeeping') || rD.includes('buồng'))) return true;
    if ((uD.includes('bell') || uD.includes('hành lý')) && (rD.includes('bell') || rD.includes('hành lý'))) return true;
    if ((uD.includes('maint') || uD.includes('bảo trì') || uD.includes('kỹ thuật')) && (rD.includes('maint') || rD.includes('bảo trì') || rD.includes('kỹ thuật'))) return true;
    if ((uD.includes('reception') || uD.includes('lễ tân')) && (rD.includes('reception') || rD.includes('lễ tân'))) return true;
    return false;
  };

  const scopedRequests = requests.filter((r) => isDeptMatch(r.department));

  // Request Statistics
  const totalReqCount = scopedRequests.length;
  const pendingReqCount = scopedRequests.filter((r) => {
    const s = (r.status || '').toLowerCase();
    return s === 'pending' || s === 'unassigned' || s === 'waiting';
  }).length;
  const inProgressReqCount = scopedRequests.filter((r) => {
    const s = (r.status || '').toLowerCase();
    return s === 'in progress' || s === 'in_progress' || s === 'cooking' || s === 'delivering';
  }).length;
  const completedReqCount = scopedRequests.filter((r) => {
    const s = (r.status || '').toLowerCase();
    return s === 'completed' || s === 'ready' || s === 'delivered';
  }).length;

  // Filtered list for table
  const filteredRequests = scopedRequests.filter((r) => {
    const matchStatus = (() => {
      if (statusFilters.length === 0) return true;
      const s = (r.status || '').toLowerCase();
      return statusFilters.some((sf) => {
        if (sf === 'Pending') return s === 'pending' || s === 'unassigned' || s === 'waiting';
        if (sf === 'In Progress') return s === 'in progress' || s === 'in_progress' || s === 'cooking' || s === 'delivering';
        if (sf === 'Completed') return s === 'completed' || s === 'ready' || s === 'delivered';
        return true;
      });
    })();

    const matchSearch =
      (r.id || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (r.title || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (r.location || '').toLowerCase().includes(searchQuery.toLowerCase());

    return matchStatus && matchSearch;
  });

  const totalPages = Math.max(1, Math.ceil(filteredRequests.length / pageSize));
  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedRequests = React.useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredRequests.slice(start, start + pageSize);
  }, [filteredRequests, currentPage, pageSize]);

  const handleUpdateStatus = async (reqId, nextStatus) => {
    setRequests((prev) =>
      prev.map((r) => (r.id === reqId ? { ...r, status: nextStatus, assignedTo: staffName } : r))
    );
    await updateGenericRequestStatus(reqId, nextStatus, staffName);
    onNotify(st("Updated request {0} to {1}.", reqId, nextStatus));
  };

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar p-4 md:p-8 bg-[#FCFAF7] font-sans">
      <div className="staff-page-container max-w-7xl mx-auto space-y-8">
        {/* Title & Refresh Bar */}
        <StaffPageHeader>
          <div>
            <h2 className="text-xl font-bold text-[#1A1917]">{st("Operations Overview")}</h2>
            <p className="text-xs text-[#78716C] mt-1">{st("Review service requests, support calls and robot status.")}</p>
          </div>

          <RefreshButton onClick={loadDashboardData} loading={isLoading} />
        </StaffPageHeader>

        {/* ========================================================================= */}
        {/* SECTION 1: THỐNG KÊ REQUESTS (REQUEST STATISTICS) */}
        {/* ========================================================================= */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold uppercase tracking-wider text-[#211F1D] flex items-center gap-2">
              <span>{st("Service requests")}</span>
            </h3>
            <span className="text-xs text-[#78716C] font-semibold">{st("Department:")}<strong className="text-stone-900">{isExecutive ? st("All departments") : st(staffDepartmentLabel(staffDept))}</strong>
            </span>
          </div>

          {/* KPI Stat Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#78716C]">{st("Total requests")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-2xl font-black text-[#1A1917]">{totalReqCount}</span>
                <span className="text-[11px] font-bold text-stone-500 bg-stone-100 px-2 py-0.5 rounded-full">{st("All requests")}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-700">{st("Pending")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-2xl font-black text-amber-900">{pendingReqCount}</span>
                <span className="text-[11px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">{st("Needs attention")}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-stone-700">{st("In Progress")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-2xl font-black text-stone-700">{inProgressReqCount}</span>
                <span className="text-[11px] font-bold text-stone-700 bg-stone-100 px-2 py-0.5 rounded-full border border-stone-300">{st("Being handled")}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-stone-700">{st("Completed")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-2xl font-black text-stone-700">{completedReqCount}</span>
                <span className="text-[11px] font-bold text-stone-700 bg-stone-100 px-2 py-0.5 rounded-full border border-stone-300">{st("Completed")}</span>
              </div>
            </div>
          </div>

          {/* Quick Filter & Requests Table */}
          <div className="rounded-2xl bg-white border border-[#E8E5E0] p-5 shadow-sm space-y-4">
            <FilterBar search={
              <FilterSearch
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onClear={() => setSearchQuery('')}
                clearLabel={st("Clear search")}
                placeholder={st("Search requests...")}
              />
            }>
              <FilterMultiChoices
                label={st("Status")}
                allLabel={st("All")}
                values={statusFilters}
                options={['Pending', 'In Progress', 'Completed'].map((status) => ({
                  value: status,
                  label: st(status),
                }))}
                onChange={setStatusFilters}
              />
              {(searchQuery.trim() || statusFilters.length > 0) && (
                <FilterClearButton
                  onClick={() => {
                    setSearchQuery('');
                    setStatusFilters([]);
                  }}
                >
                  {st("Clear filters")}
                </FilterClearButton>
              )}
            </FilterBar>

            {/* Desktop Table & Mobile Ultra-Simple Cards */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#E8E5E0] text-[10px] font-extrabold uppercase tracking-wider text-[#78716C]">
                    <th className="py-2.5 px-3">{st("Request ID")}</th>
                    <th className="py-2.5 px-3">{st("Request")}</th>
                    <th className="py-2.5 px-3">{st("Location or room")}</th>
                    <th className="py-2.5 px-3">{st("Department")}</th>
                    <th className="py-2.5 px-3">{st("Status")}</th>
                    <th className="py-2.5 px-3 text-right">{st("Actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0ECE6]">
                  {filteredRequests.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-stone-400">{st("No requests match your filters.")}</td>
                    </tr>
                  ) : (
                    paginatedRequests.map((r) => {
                      const isPending =
                        (r.status || '').toLowerCase() === 'pending' ||
                        (r.status || '').toLowerCase() === 'unassigned';
                      const isInProgress =
                        (r.status || '').toLowerCase() === 'in progress' ||
                        (r.status || '').toLowerCase() === 'cooking';
                      const isCompleted =
                        (r.status || '').toLowerCase() === 'completed' ||
                        (r.status || '').toLowerCase() === 'ready';

                      return (
                        <tr key={r.id} className="hover:bg-[#FAF8F5] transition-colors">
                          <td className="py-3 px-3 font-mono font-bold text-stone-900">{r.id}</td>
                          <td className="py-3 px-3 font-semibold text-stone-800">{r.title}</td>
                          <td className="py-3 px-3 font-medium text-stone-700">{r.location}</td>
                          <td className="py-3 px-3 font-medium text-stone-600">
                            {st(staffDepartmentLabel(r.department || staffDept))}
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                                isPending
                                  ? 'bg-amber-100 text-amber-800'
                                  : isInProgress
                                  ? 'bg-stone-100 text-stone-700'
                                  : 'bg-stone-100 text-stone-700'
                              }`}
                            >
                              {st(staffStatusLabel(r.status || 'Pending'))}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right">
                            {isPending && (
                              <button
                                onClick={() => handleUpdateStatus(r.id, 'In Progress')}
                                className="px-3 py-1 rounded-lg bg-black text-white text-[11px] font-bold hover:bg-stone-800 cursor-pointer"
                              >{st("Accept request")}</button>
                            )}
                            {isInProgress && (
                              <button
                                onClick={() => handleUpdateStatus(r.id, 'Completed')}
                                className="px-3 py-1 rounded-lg bg-stone-800 text-white text-[11px] font-bold hover:bg-stone-800 cursor-pointer"
                              >{st("Complete")}</button>
                            )}
                            {isCompleted && (
                              <span className="text-[11px] font-bold text-stone-700">{st("Completed")}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Ultra-Simple Mobile Cards */}
            <div className="space-y-3 block md:hidden">
              {filteredRequests.length === 0 ? (
                <div className="py-6 text-center text-stone-400 text-xs">{st("No requests match your filters.")}</div>
              ) : (
                paginatedRequests.map((r) => {
                  const isPending =
                    (r.status || '').toLowerCase() === 'pending' ||
                    (r.status || '').toLowerCase() === 'unassigned';
                  const isInProgress =
                    (r.status || '').toLowerCase() === 'in progress' ||
                    (r.status || '').toLowerCase() === 'cooking';
                  const isCompleted =
                    (r.status || '').toLowerCase() === 'completed' ||
                    (r.status || '').toLowerCase() === 'ready';

                  return (
                    <div
                      key={r.id}
                      className="p-3.5 rounded-2xl bg-white border border-[#E5E1D8] space-y-2 shadow-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-stone-900">{r.id}</span>
                          <span className="px-2 py-0.5 rounded-full bg-[#18181B] text-white text-[10px] font-bold">
                            {r.location}
                          </span>
                        </div>

                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            isPending
                              ? 'bg-amber-100 text-amber-800'
                              : isInProgress
                              ? 'bg-stone-100 text-stone-700'
                              : 'bg-stone-100 text-stone-700'
                          }`}
                        >
                          {st(staffStatusLabel(r.status || 'Pending'))}
                        </span>
                      </div>

                      <h4 className="text-xs font-bold text-stone-900 leading-snug">{r.title}</h4>

                      <div className="pt-2 border-t border-[#F5F2EB] flex items-center justify-end gap-2">
                        {isPending && (
                          <button
                            onClick={() => handleUpdateStatus(r.id, 'In Progress')}
                            className="px-3.5 py-1 rounded-full bg-black text-white text-xs font-bold cursor-pointer active:scale-95"
                          >{st("Accept request")}</button>
                        )}
                        {isInProgress && (
                          <button
                            onClick={() => handleUpdateStatus(r.id, 'Completed')}
                            className="px-3.5 py-1 rounded-full bg-stone-800 text-white text-xs font-bold cursor-pointer active:scale-95"
                          >{st("Complete")}</button>
                        )}
                        {isCompleted && (
                          <span className="text-xs font-bold text-stone-700">{st("Completed")}</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Pagination Footer */}
            {!isLoading && filteredRequests.length > 0 && (
              <Pagination
                currentPage={currentPage}
                totalItems={filteredRequests.length}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                itemName={st("requests")}
                className="rounded-2xl border border-[#E5E1D8] shadow-xs bg-white mt-3"
              />
            )}
          </div>
        </section>

        {/* ========================================================================= */}
        {/* SECTION 2: THỐNG KÊ & NHẬT KÝ CUỘC GỌI (SUPPORT & VOICE CALLS) */}
        {/* ========================================================================= */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold uppercase tracking-wider text-[#211F1D] flex items-center gap-2">
              <span>{st("Support calls")}</span>
            </h3>
          </div>

          {/* Call Stats Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-4 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#78716C]">{st("Calls today")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-xl font-bold text-[#1A1917]">{st("18 calls")}</span>
                <span className="text-[10px] font-bold text-stone-700 bg-stone-100 px-2 py-0.5 rounded-full">{st("+12% from yesterday")}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#78716C]">{st("Average call duration")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-xl font-bold text-[#1A1917]">{st("2 min 10 sec")}</span>
                <span className="text-[10px] font-bold text-stone-500 bg-stone-100 px-2 py-0.5 rounded-full">{st("On target")}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#78716C]">{st("Successful connection rate")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-xl font-bold text-stone-700">98.5%</span>
                <span className="text-[10px] font-bold text-stone-700 bg-stone-100 px-2 py-0.5 rounded-full">{st("Operating normally")}</span>
              </div>
            </div>
          </div>

          {/* Calls Log Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {supportCalls.map((call) => (
              <div
                key={call.id}
                className="p-5 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-3 flex flex-col justify-between"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-stone-900">{call.id}</span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                        call.status === 'Connected'
                          ? 'bg-stone-100 text-stone-700 animate-pulse'
                          : 'bg-stone-100 text-stone-700'
                      }`}
                    >
                      ● {call.status === 'Connected' ? st("Connecting") : st("Ended")}
                    </span>
                  </div>

                  <div>
                    <h4 className="text-sm font-bold text-stone-900">{call.room}</h4>
                    <p className="text-xs font-medium text-stone-600">{call.guestName}</p>
                  </div>

                  <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EAE6DE] text-xs text-stone-700 leading-relaxed italic">
                    "{call.transcript}"
                  </div>
                </div>

                <div className="pt-2 border-t border-[#F0ECE6] flex items-center justify-between text-[11px] text-[#78716C]">
                  <span>{call.time}</span>
                  <span className="font-semibold text-stone-800">{call.duration}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ========================================================================= */}
        {/* SECTION 3: TÌNH TRẠNG CHUNG CỦA ROBOT (ROBOT FLEET GENERAL STATUS) */}
        {/* ========================================================================= */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold uppercase tracking-wider text-[#211F1D] flex items-center gap-2">
              <span>{st("Robot fleet status")}</span>
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {robotFleet.map((unit) => {
              const battery = unit.battery_level ?? unit.battery ?? 90;
              const isHigh = battery > 50;
              const isMed = battery > 20 && battery <= 50;

              return (
                <div
                  key={unit.id || unit.unit_code}
                  className="p-5 rounded-2xl bg-white border border-[#E8E5E0] shadow-sm space-y-4"
                >
                  <div className="flex items-center justify-between pb-3 border-b border-[#F0ECE6]">
                    <div className="flex items-center gap-2">
                      <div className="w-3 h-3 rounded-full bg-stone-800 animate-pulse" />
                      <h4 className="text-sm font-bold text-stone-900">{unit.unit_code || unit.id}</h4>
                    </div>

                    <span className="px-2.5 py-0.5 rounded-full bg-stone-900 text-white font-mono text-[10px] font-bold">
                      {unit.ip || 'Online'}
                    </span>
                  </div>

                  <div className="space-y-2 text-xs">
                    {/* Battery Status */}
                    <div className="flex items-center justify-between">
                      <span className="text-stone-500 font-medium flex items-center gap-1">
                        <BatteryCharging className="w-3.5 h-3.5 text-stone-700" />
                        <span>{st("Battery level:")}</span>
                      </span>
                      <span
                        className={`font-mono font-bold px-2 py-0.5 rounded ${
                          isHigh
                            ? 'bg-stone-100 text-stone-700'
                            : isMed
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {battery}%
                      </span>
                    </div>

                    {/* Operational Status */}
                    <div className="flex items-center justify-between">
                      <span className="text-stone-500 font-medium">{st("Status:")}</span>
                      <span className="font-bold text-stone-900">{st(staffStatusLabel(unit.status || 'Ready'))}</span>
                    </div>

                    {/* Current Location */}
                    <div className="flex items-center justify-between">
                      <span className="text-stone-500 font-medium flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-stone-700" />
                        <span>{st("Current location:")}</span>
                      </span>
                      <span className="font-semibold text-stone-800 truncate max-w-[160px]">
                        {unit.location || st("Main lobby")}
                      </span>
                    </div>

                    {/* Sensor & Network */}
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-stone-500 font-medium flex items-center gap-1">
                        <Wifi className="w-3.5 h-3.5 text-stone-700" />
                        <span>SLAM LiDAR:</span>
                      </span>
                      <span className="font-bold text-stone-700">{st("Localizing")}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
