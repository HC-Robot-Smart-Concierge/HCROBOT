import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';

const DEFAULT_WIDTH = 368;
const EXPANDED_WIDTH = 500;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 180;
const EDGE_MARGIN = 12;
const RIGHT_RAIL_MARGIN = 56;

/** Clamp drag translation so the popup header stays reachable inside its host container. */
export function clampPopupOffset(dx, dy, baseRect, hostRect, rightMargin = EDGE_MARGIN) {
  if (!baseRect || !hostRect) return { x: dx, y: dy };
  const minDx = hostRect.left + EDGE_MARGIN - baseRect.left;
  const maxDx = hostRect.right - rightMargin - baseRect.right;
  const minDy = hostRect.top + EDGE_MARGIN - baseRect.top;
  const maxDy = hostRect.bottom - EDGE_MARGIN - baseRect.bottom;
  return {
    x: Math.min(Math.max(dx, Math.min(minDx, maxDx)), Math.max(minDx, maxDx)),
    y: Math.min(Math.max(dy, Math.min(minDy, maxDy)), Math.max(minDy, maxDy)),
  };
}

/** Clamp resized popup dimensions within safe min/max bounds. */
export function clampPopupSize(width, height, hostRect) {
  const maxW = hostRect ? Math.max(MIN_WIDTH, hostRect.width - 72) : 760;
  const maxH = hostRect ? Math.max(MIN_HEIGHT, hostRect.height - EDGE_MARGIN * 2) : 800;
  return {
    width: Math.min(Math.max(width, MIN_WIDTH), maxW),
    height: height == null ? null : Math.min(Math.max(height, MIN_HEIGHT), maxH),
  };
}

function computeNextSize(active, dx, dy) {
  const { mode, originSize, hostRect } = active;
  if (mode === 'resize-bl') {
    return clampPopupSize(originSize.width - dx, originSize.height + dy, hostRect);
  }
  if (mode === 'resize-br') {
    return clampPopupSize(originSize.width + dx, originSize.height + dy, hostRect);
  }
  if (mode === 'resize-b') {
    return { width: null, height: clampPopupSize(originSize.width, originSize.height + dy, hostRect).height };
  }
  if (mode === 'resize-l') {
    return { width: clampPopupSize(originSize.width - dx, null, hostRect).width, height: undefined };
  }
  if (mode === 'resize-r') {
    return { width: clampPopupSize(originSize.width + dx, null, hostRect).width, height: undefined };
  }
  return null;
}

// A non-modal popup keeps the map available for placing points and drawing zones.
export default function PhysicalMapPopup({
  vi = true,
  title,
  subtitle,
  open = true,
  anchor = 'right',
  autoFocus = true,
  className = 'hc-cream-popup',
  contentRef,
  openerRef,
  onClose,
  onFocus,
  zIndex = 40,
  initialOffset = { x: 0, y: 0 },
  closeOnOutsideClick = true,
  children,
}) {
  const popupRef = useRef(null);
  const triggerRef = useRef(null);
  const interactionRef = useRef(null);
  const [offset, setOffset] = useState(initialOffset);
  const [size, setSize] = useState({ width: DEFAULT_WIDTH, height: null });
  const [isMaximized, setIsMaximized] = useState(false);
  const isLeftAnchor = anchor === 'left';
  const rightBoundMargin = isLeftAnchor ? RIGHT_RAIL_MARGIN : EDGE_MARGIN;

  useEffect(() => {
    if (!open) return;
    triggerRef.current = openerRef?.current || document.activeElement;
    if (autoFocus) {
      popupRef.current?.focus({ preventScroll: true });
    }
  }, [open, openerRef, autoFocus]);

  // A dragged popup may grow when a workflow is selected or the editor is expanded.
  useEffect(() => {
    const popup = popupRef.current;
    const host = popup?.offsetParent;
    if (!open || !host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const left = popup.offsetLeft;
      const top = popup.offsetTop;
      const base = { left, top, right: left + popup.offsetWidth, bottom: top + popup.offsetHeight };
      const bounds = { left: 0, top: 0, right: host.clientWidth, bottom: host.clientHeight };
      setOffset((current) => {
        const next = clampPopupOffset(current.x, current.y, base, bounds, rightBoundMargin);
        return next.x === current.x && next.y === current.y ? current : next;
      });
    });
    observer.observe(host);
    observer.observe(popup);
    return () => observer.disconnect();
  }, [open, rightBoundMargin]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event) => {
      if (!closeOnOutsideClick || interactionRef.current) return;
      if (popupRef.current?.contains(event.target) || openerRef?.current?.contains(event.target)) return;
      if (!openerRef && event.target.closest?.('[data-physical-map-sidebar]')) return;
      onClose();
    };
    const handleKeyDown = (event) => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      if (!popupRef.current?.contains(document.activeElement)) return;
      event.preventDefault();
      onClose();
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose, closeOnOutsideClick, openerRef]);

  useEffect(() => {
    if (!open) return;
    const handlePointerMove = (event) => {
      const active = interactionRef.current;
      if (!active) return;
      const dx = event.clientX - active.startX;
      const dy = event.clientY - active.startY;
      if (active.mode === 'drag') {
        const rawDx = isLeftAnchor
          ? Math.max(0, active.originOffset.x + dx)
          : Math.min(0, active.originOffset.x + dx);
        setOffset(clampPopupOffset(rawDx, active.originOffset.y + dy, active.baseRect, active.hostRect, rightBoundMargin));
        return;
      }
      const nextSize = computeNextSize(active, dx, dy);
      if (nextSize) {
        setSize((prev) => ({
          width: nextSize.width ?? prev.width,
          height: nextSize.height === undefined ? prev.height : nextSize.height,
        }));
      }
    };
    const stopInteraction = () => {
      interactionRef.current = null;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopInteraction);
    window.addEventListener('pointercancel', stopInteraction);
    return () => {
      interactionRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopInteraction);
      window.removeEventListener('pointercancel', stopInteraction);
    };
  }, [open, isLeftAnchor, rightBoundMargin]);

  const startDrag = (event) => {
    if (event.button !== 0 || event.target.closest('button')) return;
    const popupEl = popupRef.current;
    const hostRect = popupEl?.offsetParent?.getBoundingClientRect();
    const rect = popupEl?.getBoundingClientRect();
    if (!rect || !hostRect) return;
    const baseRect = {
      left: rect.left - offset.x,
      right: rect.right - offset.x,
      top: rect.top - offset.y,
      bottom: rect.bottom - offset.y,
    };
    interactionRef.current = { mode: 'drag', startX: event.clientX, startY: event.clientY, originOffset: offset, baseRect, hostRect };
  };

  const startResize = (mode) => (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setIsMaximized(false);
    const popupEl = popupRef.current;
    const rect = popupEl?.getBoundingClientRect();
    const hostRect = popupEl?.offsetParent?.getBoundingClientRect();
    if (!rect || !hostRect) return;
    interactionRef.current = {
      mode,
      startX: event.clientX,
      startY: event.clientY,
      originSize: { width: rect.width, height: rect.height },
      hostRect,
    };
  };

  const toggleMaximize = () => {
    setIsMaximized((prev) => !prev);
  };

  const activeWidth = isMaximized ? EXPANDED_WIDTH : size.width;
  const style = {
    zIndex,
    width: `${activeWidth}px`,
    maxWidth: 'calc(100% - 4.25rem)',
    ...(!isMaximized && size.height != null ? { height: `${size.height}px` } : {}),
    transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`,
  };

  const anchorPositionClass = isLeftAnchor ? 'left-3' : 'right-14';

  return (
    <section
      ref={popupRef}
      hidden={!open}
      role="dialog"
      aria-modal="false"
      aria-label={title}
      tabIndex={-1}
      onPointerDownCapture={() => onFocus?.()}
      style={style}
      className={`pm-popup ${className} absolute top-3 ${anchorPositionClass} flex max-h-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-2xl border border-[#D3BF9C] bg-[#FAF6EB]/95 text-[#252823] shadow-2xl backdrop-blur-xl outline-none`}
    >
      <div
        onPointerDown={startDrag}
        onDoubleClick={toggleMaximize}
        title={vi ? 'Kéo để di chuyển • Nhấp đúp để mở rộng/thu gọn' : 'Drag to move • Double-click to expand/collapse'}
        className="flex shrink-0 touch-none cursor-grab select-none items-center justify-between gap-2 border-b border-[#D3BF9C]/80 px-4 py-3 active:cursor-grabbing"
      >
        <div className="min-w-0">
          <h2 className="truncate text-sm font-bold text-[#252823]">{title}</h2>
          {subtitle && <p className="truncate text-xs font-medium text-stone-600" title={subtitle}>{subtitle}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={toggleMaximize}
            title={isMaximized ? (vi ? 'Thu nhỏ popup' : 'Restore popup size') : (vi ? 'Phóng to popup' : 'Expand popup')}
            aria-label={isMaximized ? (vi ? 'Thu nhỏ popup' : 'Restore popup size') : (vi ? 'Phóng to popup' : 'Expand popup')}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#4E4A42] transition-colors hover:bg-[#F2ECE1] hover:text-[#252823]"
          >
            {isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              triggerRef.current?.focus();
            }}
            title={vi ? 'Đóng popup (Esc)' : 'Close popup (Esc)'}
            aria-label={vi ? 'Đóng popup' : 'Close popup'}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#4E4A42] transition-colors hover:bg-[#F2ECE1] hover:text-[#252823]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div ref={contentRef} className="pm-popup-body min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{children}</div>

      {!isMaximized && (
        <>
          <div
            onPointerDown={startResize(isLeftAnchor ? 'resize-r' : 'resize-l')}
            aria-hidden="true"
            className={`absolute inset-y-3 ${isLeftAnchor ? 'right-0' : 'left-0'} w-1.5 cursor-ew-resize`}
          />
          <div
            onPointerDown={startResize('resize-b')}
            aria-hidden="true"
            className="absolute inset-x-3 bottom-0 h-1.5 cursor-ns-resize"
          />
          <div
            onPointerDown={startResize(isLeftAnchor ? 'resize-br' : 'resize-bl')}
            title="Kéo để thay đổi kích thước"
            aria-hidden="true"
            className={`absolute bottom-0 ${isLeftAnchor ? 'right-0 cursor-nwse-resize' : 'left-0 cursor-nesw-resize'} h-3.5 w-3.5`}
          />
        </>
      )}
    </section>
  );
}
