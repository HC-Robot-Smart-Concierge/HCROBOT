import React from 'react';
import { ChevronUp, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useRobotControlText } from '../../context/RobotControlLanguage';

// Shared monochrome Manual Control presentation used identically across Control & SLAM and Live Camera.
export const RobotManualControls = ({
  speed,
  speedDraft,
  onSpeedDraftChange,
  onSpeedChange,
  activeMotion = 'stop',
  onMove,
  onStop,
  stopOnLeave = false,
}) => {
  const rc = useRobotControlText();

  // If left mouse button is held while dragging off a D-pad button, stop immediately.
  const handleMouseLeave = stopOnLeave
    ? (event) => {
        if (event.buttons & 1) onStop();
      }
    : undefined;

  const displaySpeed = speedDraft ?? speed;

  const isForwardActive = activeMotion === 'w' || activeMotion === 'wa' || activeMotion === 'wd';
  const isLeftActive = activeMotion === 'a' || activeMotion === 'wa' || activeMotion === 'sa';
  const isRightActive = activeMotion === 'd' || activeMotion === 'wd' || activeMotion === 'sd';
  const isBackwardActive = activeMotion === 's' || activeMotion === 'sa' || activeMotion === 'sd';

  return (
    <div className="robot-manual-controls w-full flex flex-col items-center gap-3 select-none">
      {/* Row 1: Speed Label & Percentage */}
      <div className="w-full flex items-center justify-between text-xs">
        <span style={{ color: '#4E4A42' }}>{rc('Drive speed')}</span>
        <strong className="font-mono font-bold" style={{ color: '#252823' }}>
          {displaySpeed}%
        </strong>
      </div>

      {/* Row 2: Continuous Speed Slider (20% - 100%) */}
      <div className="w-full">
        <input
          type="range"
          aria-label={rc('Drive speed')}
          min={20}
          max={100}
          step={5}
          value={displaySpeed}
          onChange={(e) => onSpeedDraftChange(Number(e.target.value))}
          onPointerUp={(e) => {
            onSpeedChange(Number(e.currentTarget.value));
            onSpeedDraftChange(null);
          }}
          onKeyUp={(e) => {
            onSpeedChange(Number(e.currentTarget.value));
            onSpeedDraftChange(null);
          }}
          className="w-full h-1.5 rounded-lg appearance-none cursor-pointer accent-[#252823]"
          style={{ backgroundColor: '#F2ECE1' }}
          title={rc('Drag to adjust motor speed (20% - 100%)')}
        />
      </div>

      {/* Row 3: 4 Uniform Speed Presets */}
      <div className="w-full grid grid-cols-4 gap-1.5">
        {[
          { val: 30, label: '30%', title: rc('30% speed (slow, for mapping)') },
          { val: 50, label: '50%', title: rc('50% speed (Key: 1)') },
          { val: 75, label: '75%', title: rc('75% speed (Key: 2)') },
          { val: 100, label: '100%', title: rc('100% speed (Key: 3)') },
        ].map((lvl) => {
          const isSelected = speed === lvl.val;
          return (
            <button
              key={lvl.val}
              type="button"
              onClick={() => onSpeedChange(lvl.val)}
              aria-pressed={isSelected}
              className="min-h-10 py-1.5 rounded-lg font-mono text-[11px] font-semibold border transition-all cursor-pointer"
              style={{
                backgroundColor: isSelected ? '#252823' : '#FCFAF4',
                color: isSelected ? '#FAF6EB' : '#252823',
                borderColor: isSelected ? '#252823' : '#E2D8C8',
              }}
              title={lvl.title}
            >
              {lvl.label}
            </button>
          );
        })}
      </div>

      {/* Row 4: Cross D-Pad Cluster (W, A, S, D + STOP) */}
      <div className="relative size-[156px] my-1 flex items-center justify-center">
        {/* W - Forward */}
        <button
          type="button"
          onMouseDown={() => onMove('w')}
          onMouseUp={onStop}
          onMouseLeave={handleMouseLeave}
          onTouchStart={(event) => {
            event.preventDefault();
            onMove('w');
          }}
          onTouchEnd={onStop}
          onTouchCancel={onStop}
          aria-label={rc('Forward (W / Up arrow)')}
          className="absolute top-0 size-12 touch-none rounded-lg flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer border"
          style={{
            backgroundColor: isForwardActive ? '#252823' : '#FCFAF4',
            color: isForwardActive ? '#FAF6EB' : '#252823',
            borderColor: isForwardActive ? '#252823' : '#E2D8C8',
          }}
          title={rc('Forward (W / Up arrow)')}
        >
          <ChevronUp className="w-4 h-4" />
          <span className="text-[8px] font-mono leading-none font-bold opacity-70">W</span>
        </button>

        {/* A - Turn Left */}
        <button
          type="button"
          onMouseDown={() => onMove('a')}
          onMouseUp={onStop}
          onMouseLeave={handleMouseLeave}
          onTouchStart={(event) => {
            event.preventDefault();
            onMove('a');
          }}
          onTouchEnd={onStop}
          onTouchCancel={onStop}
          aria-label={rc('Turn Left (A / Left arrow)')}
          className="absolute left-0 size-12 touch-none rounded-lg flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer border"
          style={{
            backgroundColor: isLeftActive ? '#252823' : '#FCFAF4',
            color: isLeftActive ? '#FAF6EB' : '#252823',
            borderColor: isLeftActive ? '#252823' : '#E2D8C8',
          }}
          title={rc('Turn Left (A / Left arrow)')}
        >
          <ChevronLeft className="w-4 h-4" />
          <span className="text-[8px] font-mono leading-none font-bold opacity-70">A</span>
        </button>

        {/* STOP - Center */}
        <button
          type="button"
          onClick={onStop}
          className="size-12 rounded-lg flex flex-col items-center justify-center transition-all cursor-pointer border z-10"
          style={{
            backgroundColor: '#252823',
            color: '#FAF6EB',
            borderColor: '#252823',
          }}
          title={rc('Stop (Space / X)')}
        >
          <span className="text-[10px] font-bold uppercase leading-none">{rc('Stop')}</span>
        </button>

        {/* D - Turn Right */}
        <button
          type="button"
          onMouseDown={() => onMove('d')}
          onMouseUp={onStop}
          onMouseLeave={handleMouseLeave}
          onTouchStart={(event) => {
            event.preventDefault();
            onMove('d');
          }}
          onTouchEnd={onStop}
          onTouchCancel={onStop}
          aria-label={rc('Turn Right (D / Right arrow)')}
          className="absolute right-0 size-12 touch-none rounded-lg flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer border"
          style={{
            backgroundColor: isRightActive ? '#252823' : '#FCFAF4',
            color: isRightActive ? '#FAF6EB' : '#252823',
            borderColor: isRightActive ? '#252823' : '#E2D8C8',
          }}
          title={rc('Turn Right (D / Right arrow)')}
        >
          <ChevronRight className="w-4 h-4" />
          <span className="text-[8px] font-mono leading-none font-bold opacity-70">D</span>
        </button>

        {/* S - Backward */}
        <button
          type="button"
          onMouseDown={() => onMove('s')}
          onMouseUp={onStop}
          onMouseLeave={handleMouseLeave}
          onTouchStart={(event) => {
            event.preventDefault();
            onMove('s');
          }}
          onTouchEnd={onStop}
          onTouchCancel={onStop}
          aria-label={rc('Backward (S / Down arrow)')}
          className="absolute bottom-0 size-12 touch-none rounded-lg flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer border"
          style={{
            backgroundColor: isBackwardActive ? '#252823' : '#FCFAF4',
            color: isBackwardActive ? '#FAF6EB' : '#252823',
            borderColor: isBackwardActive ? '#252823' : '#E2D8C8',
          }}
          title={rc('Backward (S / Down arrow)')}
        >
          <span className="text-[8px] font-mono leading-none font-bold opacity-70">S</span>
          <ChevronDown className="w-4 h-4" />
        </button>
      </div>

      <p className="text-[10px]" style={{ color: '#4E4A42' }}>
        {rc('Hold to move · Release to stop')}
      </p>
    </div>
  );
};
