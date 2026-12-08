import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterSearch,
} from '../../components/common/FilterBar';
import { useStaffText } from "../../context/StaffLanguage";
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import React, { useState } from 'react';
import {
  MessageSquare,
  Download,
  Eye,
} from 'lucide-react';
import { Pagination } from '../../components/common/Pagination';

export const HistoryPage = ({ currentUser, onNotify = () => {} }) => {
  const st = useStaffText();
  const [ratingFilters, setRatingFilters] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedConversation, setSelectedConversation] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 20;

  const staffName = currentUser?.full_name || currentUser?.name || 'Hotel Staff';

  // Sample Guest & Robot Conversation Logs with Ratings
  const sampleConversations = [
    {
      id: 'SESS-9042',
      room: 'Room 402',
      guestName: 'Mr. A. Sterling',
      guestTier: 'VIP Gold',
      time: '10:15 AM - Hôm nay',
      duration: '1 phút 45 giây',
      rating: 5.0,
      feedback: 'Robot phục vụ rất nhanh, trả lời thông minh và lịch sự.',
      interactionType: 'Voice Conversation',
      robotUnit: 'HCRobot Unit 01',
      transcript: [
        { time: '10:15:02', speaker: 'guest', text: 'Chào em, cho anh hỏi nhà hàng buffet sáng mở cửa đến mấy giờ?' },
        { time: '10:15:06', speaker: 'robot', text: 'Dạ chào anh Sterling. Nhà hàng Buffet Sáng tại Tầng 2 phục vụ từ 06:00 đến 10:30 sáng hằng ngày.' },
        { time: '10:15:18', speaker: 'guest', text: 'Cho anh xin thêm 2 chai nước suối lên phòng 402 luôn nhé.' },
        { time: '10:15:23', speaker: 'robot', text: 'Dạ vâng. Em đã tạo yêu cầu gửi 2 chai nước suối tới phòng 402. Xe tự hành đang chuẩn bị di chuyển.' },
      ],
    },
    {
      id: 'SESS-9038',
      room: 'Suite 501',
      guestName: 'Ms. Elena Rostova',
      guestTier: 'Premium VIP',
      time: '09:30 AM - Hôm nay',
      duration: '2 phút 10 giây',
      rating: 5.0,
      feedback: 'Mang khăn tắm và đồ dùng phòng siêu nhanh, robot lịch sự.',
      interactionType: 'Voice & Touchscreen',
      robotUnit: 'HCRobot Unit 02',
      transcript: [
        { time: '09:30:10', speaker: 'guest', text: 'Robot ơi, phòng chị cần thêm khăn tắm với bộ bàn chải đánh răng.' },
        { time: '09:30:15', speaker: 'robot', text: 'Dạ vâng, em chào chị Elena. Em đã ghi nhận mang 2 bộ khăn tắm cao cấp và đồ dùng cá nhân lên Suite 501.' },
        { time: '09:30:28', speaker: 'guest', text: 'Cảm ơn em nhé.' },
        { time: '09:30:31', speaker: 'robot', text: 'Dạ chúc chị có một ngày nghỉ dưỡng tuyệt vời tại Aurora Hotel.' },
      ],
    },
    {
      id: 'SESS-9025',
      room: 'Room 310',
      guestName: 'Dr. Robert Chen',
      guestTier: 'Standard Member',
      time: '08:45 AM - Hôm nay',
      duration: '1 phút 15 giây',
      rating: 4.0,
      feedback: 'Robot trả lời ổn, tuy nhiên âm thanh nói hơi nhỏ khi đứng ngoài hành lang.',
      interactionType: 'Voice Assistant',
      robotUnit: 'HCRobot Unit 01',
      transcript: [
        { time: '08:45:00', speaker: 'guest', text: 'Tôi muốn đặt bữa sáng lên phòng.' },
        { time: '08:45:05', speaker: 'robot', text: 'Dạ vâng, anh Chen có thể chọn món trên màn hình cảm ứng hoặc bảo em gửi thực đơn F&B qua ứng dụng.' },
        { time: '08:45:15', speaker: 'guest', text: 'Gửi thực đơn cho tôi.' },
        { time: '08:45:18', speaker: 'robot', text: 'Dạ em đã gửi thực đơn điện tử tới ứng dụng phòng 310. Anh vui lòng kiểm tra.' },
      ],
    },
    {
      id: 'SESS-9012',
      room: 'Room 502',
      guestName: 'Mr. John Smith',
      guestTier: 'VIP Platinum',
      time: '07:50 AM - Hôm nay',
      duration: '3 phút 20 giây',
      rating: 3.0,
      feedback: 'Robot trả lời đúng lịch trình nhưng sự cố thảm bẩn cần nhân viên hỗ trợ.',
      interactionType: 'Escalated to Support',
      robotUnit: 'Bot Unit Alpha',
      transcript: [
        { time: '07:50:05', speaker: 'guest', text: 'Phòng tôi bị đổ rượu ra thảm, cần nhân viên qua xử lý gấp.' },
        { time: '07:50:11', speaker: 'robot', text: 'Dạ em rất tiếc về sự cố này. Em đang chuyển yêu cầu trực tiếp tới bộ phận Buồng phòng Housekeeping đến hỗ trợ anh Smith ngay.' },
        { time: '07:50:25', speaker: 'guest', text: 'Bao lâu thì nhân viên tới?' },
        { time: '07:50:30', speaker: 'robot', text: 'Dạ nhân viên trực ca Housekeeping sẽ có mặt tại phòng 502 trong vòng 5 phút.' },
      ],
    },
  ];

  const [conversations] = useState(sampleConversations);

  // Filter conversations
  const filteredConversations = conversations.filter((c) => {
    const matchRating = (() => {
      if (ratingFilters.length === 0) return true;
      return ratingFilters.some((rf) => {
        if (rf === '5Star') return c.rating >= 5.0;
        if (rf === '4Star') return c.rating >= 4.0 && c.rating < 5.0;
        if (rf === 'NeedsImp') return c.rating < 4.0;
        return true;
      });
    })();

    const matchSearch =
      c.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.room.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.guestName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.feedback.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.transcript.some((t) => t.text.toLowerCase().includes(searchQuery.toLowerCase()));

    return matchRating && matchSearch;
  });

  // Calculate statistics
  const totalCalls = conversations.length;
  const avgRating = (
    conversations.reduce((acc, curr) => acc + curr.rating, 0) / totalCalls
  ).toFixed(1);
  const fiveStarCount = conversations.filter((c) => c.rating >= 5.0).length;
  const satisfactionRate = Math.round((fiveStarCount / totalCalls) * 100);

  // Pagination
  const paginatedConversations = filteredConversations.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar p-4 md:p-8 bg-[#FCFAF4] font-sans select-none">
      <div className="staff-page-container max-w-7xl mx-auto space-y-6">
        {/* Title Header */}
        <StaffPageHeader>
          <div>
            <h2 className="text-[16px] font-bold text-[#252823]">{st("Guest Conversation History")}</h2>
            <p className="text-[12px] text-[#4E4A42] mt-0.5">{st("Review guest conversations, feedback and ratings.")}</p>
          </div>

          <button
            onClick={() => onNotify(st("Exporting the conversation report."))}
            className="px-4 py-2 rounded-xl bg-white border border-[#E0D0B4] text-xs font-semibold text-[#252823] hover:bg-[#FAF6EB] transition-all flex items-center gap-2 cursor-pointer self-start sm:self-auto"
          >
            <Download className="w-3.5 h-3.5 text-[#4E4A42]" />
            <span>{st("Export report")}</span>
          </button>
        </StaffPageHeader>

        {/* 4 Neutral Metric KPI Cards (Strict White & Gray) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl bg-white border border-[#E2D3B9] space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42]">{st("Total conversations")}</span>
            <div className="flex items-baseline justify-between pt-1">
              <span className="text-xl font-bold text-[#252823]">{totalCalls}</span>
              <span className="text-[10px] font-semibold text-[#666] bg-[#FAF6EB] px-2 py-0.5 rounded border border-[#E0D0B4]">{st("All time")}</span>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white border border-[#E2D3B9] space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42]">{st("Average rating")}</span>
            <div className="flex items-baseline justify-between pt-1">
              <span className="text-xl font-bold text-[#252823]">{avgRating} / 5.0</span>
              <span className="text-[10px] font-semibold text-[#666] bg-[#FAF6EB] px-2 py-0.5 rounded border border-[#E0D0B4]">
                {fiveStarCount} {st("five-star ratings")}</span>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white border border-[#E2D3B9] space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42]">{st("Satisfaction rate")}</span>
            <div className="flex items-baseline justify-between pt-1">
              <span className="text-xl font-bold text-[#252823]">{satisfactionRate}%</span>
              <span className="text-[10px] font-semibold text-[#666] bg-[#FAF6EB] px-2 py-0.5 rounded border border-[#E0D0B4]">{st("Positive responses")}</span>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white border border-[#E2D3B9] space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#4E4A42]">{st("Robots in service")}</span>
            <div className="flex items-baseline justify-between pt-1">
              <span className="text-xl font-bold text-[#252823]">100%</span>
              <span className="text-[10px] font-semibold text-[#666] bg-[#FAF6EB] px-2 py-0.5 rounded border border-[#E0D0B4]">{st("Ready")}</span>
            </div>
          </div>
        </div>

        <FilterBar search={
          <FilterSearch
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            onClear={() => {
              setSearchQuery('');
              setCurrentPage(1);
            }}
            clearLabel={st("Clear search")}
            placeholder={st("Search by session, room or guest...")}
          />
        }>
          <FilterMultiChoices
            label={st("Rating:")}
            allLabel={st("All ratings")}
            values={ratingFilters}
            options={[
              { value: '5Star', label: st("5 stars") },
              { value: '4Star', label: st("4 stars") },
              { value: 'NeedsImp', label: st("Below 4 stars") },
            ]}
            onChange={(nextValues) => {
              setRatingFilters(nextValues);
              setCurrentPage(1);
            }}
          />
          {(searchQuery.trim() || ratingFilters.length > 0) && (
            <FilterClearButton
              onClick={() => {
                setSearchQuery('');
                setRatingFilters([]);
                setCurrentPage(1);
              }}
            >
              {st("Clear filters")}
            </FilterClearButton>
          )}
          <span className="text-xs text-stone-600">{st("Showing:")} {filteredConversations.length} {st("sessions")}</span>
        </FilterBar>

        {/* Conversation List Cards (White & Gray Theme) */}
        <div className="space-y-4">
          {paginatedConversations.length === 0 ? (
            <div className="p-12 text-center bg-white rounded-xl border border-[#E2D3B9] text-xs text-[#4E4A42]">{st("No conversations match your search.")}</div>
          ) : (
            paginatedConversations.map((item) => (
              <div
                key={item.id}
                className="p-5 rounded-xl bg-white border border-[#E2D3B9] space-y-4"
              >
                {/* Banner Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E8DCC6]">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#252823]">{item.id}</span>
                    <span className="px-2.5 py-0.5 rounded bg-[#252823] text-white text-[10px] font-bold">
                      {item.room}
                    </span>
                  </div>

                  {/* Rating Badge & Time */}
                  <div className="flex items-center gap-2 self-start sm:self-auto">
                    <span className="text-[11px] text-[#4E4A42]">{item.time}</span>
                    <span className="px-3 py-1 rounded bg-[#FAF6EB] text-[#252823] text-xs font-bold border border-[#E0D0B4]">{st("Rating:")}{item.rating.toFixed(1)} / 5.0
                    </span>
                  </div>
                </div>

                {/* Feedback Comment */}
                {item.feedback && (
                  <div className="p-3 rounded-lg bg-[#FAF6EB] border border-[#E2D3B9] text-xs text-[#252823]">
                    <span className="font-bold text-[#252823]">{st("Guest feedback:")} </span>
                    <span className="italic">"{item.feedback}"</span>
                  </div>
                )}

                {/* Footer Action */}
                <div className="pt-2 flex items-center justify-between border-t border-[#E8DCC6] text-xs">
                  <span className="text-[#4E4A42]">{st("Duration:")}{' '}<strong className="text-[#252823]">{item.duration}</strong>
                  </span>

                  <button
                    onClick={() => setSelectedConversation(item)}
                    className="px-4 py-1.5 rounded-lg bg-[#FAF6EB] hover:bg-[#F2ECE1] text-[#252823] border border-[#E0D0B4] text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5 text-[#4E4A42]" />
                    <span>{st("View transcript")}</span>
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Pagination Footer */}
        {filteredConversations.length > 0 && (
          <Pagination
            currentPage={currentPage}
            totalItems={filteredConversations.length}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            className="rounded-xl border border-[#E2D3B9] bg-white"
          />
        )}
      </div>

      {/* Modal: Full Conversation Transcript (Monochrome Gray/White Theme) */}
      {selectedConversation && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-2xl w-full bg-white p-6 rounded-2xl border border-[#E2D3B9] shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2D3B9] pb-3">
              <div>
                <h3 className="text-base font-bold text-[#252823]">{st("Conversation details")}{selectedConversation.id}
                </h3>
                <p className="text-[11px] text-[#4E4A42]">
                  {selectedConversation.room} • {selectedConversation.guestName}
                </p>
              </div>

              <button
                onClick={() => setSelectedConversation(null)}
                className="w-8 h-8 rounded-full bg-[#FAF6EB] text-[#4E4A42] hover:bg-[#F2ECE1] flex items-center justify-center font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div className="space-y-3 text-xs">
              <div className="p-3 rounded-lg bg-[#FAF6EB] border border-[#E2D3B9] flex items-center justify-between">
                <span className="font-bold text-[#252823]">{st("Rating:")}{selectedConversation.rating.toFixed(1)} / 5.0
                </span>
                <span className="text-[11px] text-[#666]">
                  {st(selectedConversation.interactionType)}
                </span>
              </div>

              {selectedConversation.feedback && (
                <div className="p-3 rounded-lg bg-[#FCFAF4] border border-[#E2D3B9] text-[#252823]">
                  <span className="font-bold">{st("Feedback:")} </span>
                  <span className="italic">"{selectedConversation.feedback}"</span>
                </div>
              )}

              {/* Full Transcript */}
              <div className="space-y-2 max-h-80 overflow-y-auto custom-scrollbar p-3 rounded-lg bg-[#FAF6EB] border border-[#E2D3B9]">
                {selectedConversation.transcript.map((line, i) => (
                  <div key={i} className="p-2.5 rounded-lg bg-white border border-[#E2D3B9] space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-[#4E4A42] font-mono">
                      <span className="font-bold text-[#252823]">
                        {line.speaker === 'robot' ? 'HCRobot' : selectedConversation.guestName}
                      </span>
                      <span>{line.time}</span>
                    </div>
                    <p className="text-[#252823] font-medium text-xs">"{line.text}"</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                onClick={() => setSelectedConversation(null)}
                className="px-5 py-2 rounded-lg bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold transition-all cursor-pointer"
              >{st("Close")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
