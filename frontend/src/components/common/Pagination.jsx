import React, { useState, useEffect } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { handleNumberInputBlockExponent, sanitizeDigitsOnly } from '../../utils/numberInputHelper';

/**
 * Reusable Pagination Component (20 items/page by default)
 * Matches the requested UX design with numbered pills and jump-to-page input.
 */
export const Pagination = ({
  currentPage = 1,
  totalItems = 0,
  pageSize = 10,
  onPageChange = () => {},
  itemName = 'mục',
  className = '',
}) => {
  const { t } = useLanguage();
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const [jumpPage, setJumpPage] = useState(currentPage);

  useEffect(() => {
    setJumpPage(currentPage);
  }, [currentPage]);

  const handleJump = (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const target = parseInt(jumpPage, 10);
    if (!isNaN(target) && target >= 1 && target <= totalPages) {
      onPageChange(target);
    } else {
      setJumpPage(currentPage);
    }
  };

  // Generate pagination page numbers array with smart ellipsis (...)
  const getPageNumbers = () => {
    const pages = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      if (currentPage <= 4) {
        pages.push(1, 2, 3, 4, 5, '...', totalPages);
      } else if (currentPage >= totalPages - 3) {
        pages.push(1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
      } else {
        pages.push(1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalPages);
      }
    }
    return pages;
  };

  const startItem = totalItems === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endItem = Math.min(currentPage * pageSize, totalItems);

  return (
    <div
      className={`py-2 px-4 border-t flex flex-col sm:flex-row items-center justify-between gap-2 text-xs select-none ${className}`}
      style={{
        backgroundColor: '#F2ECE1',
        borderColor: '#D3BF9C',
        color: '#252823',
      }}
    >
      {/* Left: Range text */}
      <div className="text-[11px]" style={{ color: '#4E4A42' }}>
        {t('pagShowing')} <span className="font-bold" style={{ color: '#252823' }}>{startItem}</span> -{' '}
        <span className="font-bold" style={{ color: '#252823' }}>{endItem}</span> {t('pagOf')}{' '}
        <span className="font-bold" style={{ color: '#252823' }}>{totalItems}</span> {itemName === 'mục' ? t('pagItems') : itemName} ({pageSize} {t('pagPerPage')})
      </div>

      {/* Right: Pagination buttons and Jump Input */}
      <div className="flex items-center gap-3 flex-wrap justify-center sm:justify-end">
        {/* Page Buttons List */}
        <div className="flex items-center gap-1">
          {/* Previous Button */}
          <button
            type="button"
            onClick={() => onPageChange(Math.max(1, currentPage - 1))}
            disabled={currentPage <= 1}
            className="w-6 h-6 rounded border flex items-center justify-center text-xs font-bold disabled:opacity-40 disabled:pointer-events-none cursor-pointer hover:bg-stone-100 transition-colors"
            style={{
              backgroundColor: '#FFFFFF',
              borderColor: '#D3BF9C',
              color: '#252823',
            }}
            title={t('pagPrev')}
          >
            ‹
          </button>

          {/* Numbered Buttons */}
          {getPageNumbers().map((p, idx) => {
            if (p === '...') {
              return (
                <span
                  key={`ellipsis-${idx}`}
                  className="w-6 h-6 flex items-center justify-center text-xs select-none"
                  style={{ color: '#4E4A42' }}
                >
                  ...
                </span>
              );
            }

            const isCurrent = p === currentPage;
            return (
              <button
                key={`page-${p}`}
                type="button"
                onClick={() => onPageChange(p)}
                className="w-6 h-6 rounded text-xs font-semibold flex items-center justify-center border cursor-pointer transition-colors"
                style={{
                  backgroundColor: isCurrent ? '#252823' : '#FFFFFF',
                  color: isCurrent ? '#FAF6EB' : '#252823',
                  borderColor: isCurrent ? '#252823' : '#E2D8C8',
                }}
              >
                {p}
              </button>
            );
          })}

          {/* Next Button */}
          <button
            type="button"
            onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
            disabled={currentPage >= totalPages}
            className="w-6 h-6 rounded border flex items-center justify-center text-xs font-bold disabled:opacity-40 disabled:pointer-events-none cursor-pointer hover:bg-stone-100 transition-colors"
            style={{
              backgroundColor: '#FFFFFF',
              borderColor: '#D3BF9C',
              color: '#252823',
            }}
            title={t('pagNext')}
          >
            ›
          </button>
        </div>

        {/* Jump-to-page input box without form wrapper */}
        <div className="flex items-center gap-1 pl-2 border-l" style={{ borderColor: '#D3BF9C' }}>
          <input
            type="number"
            min={1}
            max={totalPages}
            value={jumpPage}
            onKeyDown={(e) => {
              handleNumberInputBlockExponent(e, { allowDecimal: false });
              if (e.key === 'Enter') {
                e.preventDefault();
                handleJump(e);
              }
            }}
            onChange={(e) => setJumpPage(sanitizeDigitsOnly(e.target.value))}
            className="w-10 py-0.5 px-1 text-center font-mono text-xs rounded border focus:outline-none"
            style={{
              backgroundColor: '#FFFFFF',
              borderColor: '#D3BF9C',
              color: '#252823',
            }}
          />
          <span className="text-[11px] select-none" style={{ color: '#4E4A42' }}>/ {totalPages}</span>
          <button
            type="button"
            onClick={handleJump}
            className="px-2 py-0.5 rounded text-[11px] font-semibold border cursor-pointer hover:opacity-80 transition-opacity"
            style={{
              backgroundColor: '#252823',
              borderColor: '#252823',
              color: '#FAF6EB',
            }}
          >
            {t('pagGo')}
          </button>
        </div>
      </div>
    </div>
  );
};
