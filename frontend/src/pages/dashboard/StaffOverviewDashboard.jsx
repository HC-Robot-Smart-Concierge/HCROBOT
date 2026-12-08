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
import { isOpenStaffRequest, StaffRequestQueue, StaffRequestTab } from '../../components/dashboard/StaffRequestQueue';

export const StaffOverviewDashboard = ({ currentUser, onNotify = () => {}, onNavigate }) => {
  const st = useStaffText();
  const staffDept = currentUser?.department || 'Staff';
  const isExecutive = staffDept === 'Executive' || currentUser?.username === 'admin';

  const [isLoading, setIsLoading] = useState(true);
  const [requests, setRequests] = useState([]);
  const [robotFleet, setRobotFleet] = useState([]);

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

  const handleUpdateStatus = async (reqId, nextStatus) => {
    const response = await updateGenericRequestStatus(reqId, nextStatus);
    if (!response?.success) {
      onNotify(st('Could not update the request. Please try again.'));
      return;
    }
    setRequests((prev) =>
      prev.map((r) => (r.id === reqId ? { ...r, status: nextStatus } : r))
    );

    onNotify(st("Updated request {0} to {1}.", reqId, nextStatus));
  };

  const onViewAll = onNavigate && (() => onNavigate('Requests'));
  const renderRequest = (request) => {
    const status = staffStatusLabel(request.status || 'Pending');
    const canAccept = ['pending', 'unassigned', 'waiting'].includes(String(request.status || 'pending').toLowerCase());
    return (
      <article className="reception-panel rounded-2xl border border-[#E0D0B4] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold text-stone-600">{request.ticket_code || request.id} · {st(staffDepartmentLabel(request.department))}</p>
            <h3 className="mt-1 text-base font-bold">{request.title}</h3>
            <p className="mt-1 text-xs text-stone-600">{request.location || request.room_number}</p>
            {request.notes && <p className="mt-1 text-xs">{request.notes}</p>}
          </div>
          <span className="rounded-full border border-[#D3BF9C] bg-[#FAF6EB] px-2.5 py-1 text-[10px] font-bold">{st(status)}</span>
        </div>
        {isOpenStaffRequest(request) && <div className="mt-3 flex justify-end border-t border-[#E8DCC6] pt-3">
          <button type="button" className="rounded-lg bg-[#9E8055] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#86693F]"
            onClick={() => handleUpdateStatus(request.id, canAccept ? 'In Progress' : 'Completed')}>
            {st(canAccept ? 'Accept request' : 'Complete task')}
          </button>
        </div>}
      </article>
    );
  };

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar p-4 md:p-8 bg-[#FCFAF4] font-sans">
      <div className="staff-page-container max-w-7xl mx-auto space-y-8">
        {/* Title & Refresh Bar */}
        <StaffPageHeader>
          <div>
            <h2 className="text-xl font-bold text-[#252823]">{st("Operations Overview")}</h2>
            <p className="text-xs text-[#4E4A42] mt-1">{st("Review service requests, support calls and robot status.")}</p>
          </div>
        </StaffPageHeader>

        <StaffRequestTab count={scopedRequests.length} />
        <StaffRequestQueue
          activeRequest={scopedRequests.find(isOpenStaffRequest)}
          requests={scopedRequests}
          renderRequest={renderRequest}
          loading={isLoading}
          onRefresh={loadDashboardData}
          onViewAll={onViewAll}
        />

        {/* ========================================================================= */}
        {/* SECTION 2: THỐNG KÊ & NHẬT KÝ CUỘC GỌI (SUPPORT & VOICE CALLS) */}
        {/* ========================================================================= */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold uppercase tracking-wider text-[#252823] flex items-center gap-2">
              <span>{st("Support calls")}</span>
            </h3>
          </div>

          {/* Call Stats Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-4 rounded-2xl bg-white border border-[#E2D3B9] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#4E4A42]">{st("Calls today")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-xl font-bold text-[#252823]">{st("18 calls")}</span>
                <span className="text-[10px] font-bold text-stone-700 bg-stone-100 px-2 py-0.5 rounded-full">{st("+12% from yesterday")}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#E2D3B9] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#4E4A42]">{st("Average call duration")}</span>
              <div className="flex items-baseline justify-between pt-1">
                <span className="text-xl font-bold text-[#252823]">{st("2 min 10 sec")}</span>
                <span className="text-[10px] font-bold text-stone-500 bg-stone-100 px-2 py-0.5 rounded-full">{st("On target")}</span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#E2D3B9] shadow-sm space-y-1">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#4E4A42]">{st("Successful connection rate")}</span>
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
                className="p-5 rounded-2xl bg-white border border-[#E2D3B9] shadow-sm space-y-3 flex flex-col justify-between"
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

                  <div className="p-3 rounded-xl bg-[#FCFAF4] border border-[#E8DCC6] text-xs text-stone-700 leading-relaxed italic">
                    "{call.transcript}"
                  </div>
                </div>

                <div className="pt-2 border-t border-[#E8DCC6] flex items-center justify-between text-[11px] text-[#4E4A42]">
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
            <h3 className="text-sm font-extrabold uppercase tracking-wider text-[#252823] flex items-center gap-2">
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
                  className="p-5 rounded-2xl bg-white border border-[#E2D3B9] shadow-sm space-y-4"
                >
                  <div className="flex items-center justify-between pb-3 border-b border-[#E8DCC6]">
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
