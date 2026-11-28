import React from 'react';
import { useStaffText } from '../../../context/StaffLanguage';

export const ConciergeTestCallModal = ({
  isOpen,
  onClose,
  onSubmit,
  testForm,
  setTestForm,
}) => {
  const st = useStaffText();
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-palette-charcoal/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl max-w-md w-full p-6 shadow-xl border border-palette-silver">
        <h2 className="text-base font-bold text-palette-charcoal mb-4">{st("Simulate a call from the robot kiosk")}</h2>
        <form onSubmit={onSubmit} className="space-y-3">
          <div>
            <label className="text-xs font-semibold text-palette-charcoal">{st("Kiosk location")}</label>
            <input
              type="text"
              required
              value={testForm.room_number}
              onChange={(e) => setTestForm({ ...testForm, room_number: e.target.value })}
              className="w-full mt-1 px-3 py-1.5 border border-palette-silver rounded-lg text-xs outline-none focus:border-palette-charcoal"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-palette-charcoal">{st("Guest name")}</label>
            <input
              type="text"
              required
              value={testForm.guest_name}
              onChange={(e) => setTestForm({ ...testForm, guest_name: e.target.value })}
              className="w-full mt-1 px-3 py-1.5 border border-palette-silver rounded-lg text-xs outline-none focus:border-palette-charcoal"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-palette-charcoal">{st("Call summary")}</label>
            <textarea
              rows="3"
              value={testForm.transcript}
              onChange={(e) => setTestForm({ ...testForm, transcript: e.target.value })}
              className="w-full mt-1 px-3 py-1.5 border border-palette-silver rounded-lg text-xs outline-none focus:border-palette-charcoal"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-palette-silver/50">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs text-palette-slate hover:text-palette-charcoal hover:bg-palette-stone rounded-lg font-semibold transition-all cursor-pointer"
            >
              {st("Cancel")}
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-xs bg-palette-charcoal hover:bg-neutral-800 text-palette-cream rounded-lg font-semibold transition-all shadow-sm cursor-pointer"
            >
              {st("Start simulated call")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

