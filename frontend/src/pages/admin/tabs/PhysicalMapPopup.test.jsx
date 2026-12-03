import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../../context/LanguageContext';
import { AdminPhysicalMapTab } from './AdminPhysicalMapTab';
import { clampPopupOffset, clampPopupSize } from './PhysicalMapPopup';

it('renders the Physical Map and its route panel entry on first load', () => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  try {
    const html = renderToStaticMarkup(<LanguageProvider><AdminPhysicalMapTab /></LanguageProvider>);
    expect(html).toContain('<canvas');
    expect(html).toContain('Thư viện tuyến đường');
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('PhysicalMapPopup geometry helpers', () => {
  const hostRect = { left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 };
  const baseRect = { left: 760, top: 12, right: 1144, bottom: 312 };

  it('clamps drag offsets inside the host viewport', () => {
    expect(clampPopupOffset(-2000, -500, baseRect, hostRect)).toEqual({ x: -748, y: 0 });
    expect(clampPopupOffset(500, 1000, baseRect, hostRect)).toEqual({ x: 44, y: 476 });
    expect(clampPopupOffset(-100, 80, baseRect, hostRect)).toEqual({ x: -100, y: 80 });
  });

  it('clamps resized popup dimensions to min/max bounds', () => {
    expect(clampPopupSize(120, 80, hostRect)).toEqual({ width: 280, height: 180 });
    expect(clampPopupSize(2000, 1500, hostRect)).toEqual({ width: 1128, height: 776 });
    expect(clampPopupSize(480, null, hostRect)).toEqual({ width: 480, height: null });
  });
});
