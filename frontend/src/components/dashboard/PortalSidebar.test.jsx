import React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../context/LanguageContext';
import { RoomServiceFrame } from './RoomServiceFrame';

let tree;

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => 'EN', setItem: vi.fn() });
});

afterEach(() => {
  act(() => tree.unmount());
  vi.unstubAllGlobals();
});

function renderPortal(portal, initialMenu, mobile = false) {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: mobile }) });
  const onSelect = vi.fn();
  const onLogout = vi.fn();
  function TestPortal() {
    const [activeMenu, setActiveMenu] = React.useState(initialMenu);
    return (
      <LanguageProvider>
        <RoomServiceFrame
          portal={portal}
          activeMenu={activeMenu}
          onSelectMenu={(menu) => { onSelect(menu); setActiveMenu(menu); }}
          currentUser={{ full_name: 'Sam Lee' }}
          unreadNotifCount={101}
          onLogout={onLogout}
        />
      </LanguageProvider>
    );
  }
  act(() => { tree = create(<TestPortal />); });
  const aside = tree.root.findByType('aside');
  const nav = aside.findByType('nav');
  const button = (label) => aside.findAllByType('button').find((node) =>
    node.props['aria-label'] === label || node.findAllByType('span').some((span) => span.children[0] === label)
  );
  const click = (label) => act(() => button(label).props.onClick());
  return { aside, nav, button, click, onSelect, onLogout };
}

describe('Staff portal sidebar', () => {
  it.each([
    ['reception', 'Reception'],
    ['maintenance', 'Maintenance'],
    ['room_service', 'Room Service'],
    ['bell_services', 'Bell Services'],
    ['kitchen', 'Kitchen'],
    ['overview', 'Staff'],
    ['concierge', 'Concierge'],
  ])('keeps the %s menu and account actions scoped to staff', (portal, department) => {
    const concierge = portal === 'concierge';
    const { nav, button, click, onSelect, onLogout } = renderPortal(portal, concierge ? 'LiveCalls' : 'Dashboard');
    expect(nav.props['aria-label']).toBe(department + ' navigation');
    expect(button(concierge ? 'Live Call Center' : 'Dashboard').props['aria-current']).toBe('page');
    expect(button('Manage Robot')).toBeUndefined();
    expect(Boolean(button('Taxi Dispatch'))).toBe(concierge);
    expect(Boolean(button('History'))).toBe(portal === 'overview');
    expect(button('99+')).toBe(button('Notifications'));
    click('Service Catalog');
    click('Notifications');
    click('Settings');
    expect(onSelect.mock.calls.flat()).toEqual(['ServiceCatalog', 'Notifications', 'Settings']);
    expect(button('Settings').props['aria-current']).toBe('page');
    click('Log out');
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it('expands requests on mobile and closes only after a destination is selected', () => {
    const { nav, button, click, onSelect } = renderPortal('overview', 'Dashboard', true);
    expect(nav.props.hidden).toBe(true);
    click('Expand sidebar');
    click('Service Requests');
    expect(nav.props.hidden).toBe(false);
    expect(button('Requests').props['aria-current']).toBe('page');
    click('Service Requests');
    expect(button('Service Requests').props['aria-expanded']).toBe(false);
    click('Service Requests');
    click('History');
    expect(onSelect.mock.calls.flat()).toEqual(['Requests', 'History']);
    expect(nav.props.hidden).toBe(true);
    expect(button('History').props['aria-current']).toBe('page');
  });

  it('keeps concierge shortcuts and supports Escape on mobile', () => {
    const { aside, nav, click, onSelect } = renderPortal('concierge', 'LiveCalls', true);
    click('Expand sidebar');
    act(() => aside.props.onKeyDown({ key: 'Escape' }));
    expect(nav.props.hidden).toBe(true);
    click('Expand sidebar');
    click('Taxi Dispatch');
    expect(onSelect).toHaveBeenCalledWith('Taxi');
    expect(nav.props.hidden).toBe(true);
  });
});
