import React, { useEffect, useId, useRef } from 'react';
import { useStaffText } from '../../context/StaffLanguage';
import { RefreshButton } from '../common/RefreshButton';
import { StaffPageHeader } from './RoomServiceFrame';
import './staff-catalog.css';

export function CatalogButton({ variant = 'default', type = 'button', children, ...props }) {
  return <button type={type} className="staff-catalog-button" data-variant={variant} {...props}>{children}</button>;
}

export function StaffCatalog({ title, description, loading, onRefresh, primary, children }) {
  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar">
      <div className="staff-page-container staff-catalog">
        <StaffPageHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1>{title}</h1>
            <p>{description}</p>
          </div>
          <div className="flex items-center gap-2">
            <RefreshButton onClick={onRefresh} loading={loading} disabled={primary?.disabled} />
            {primary && <CatalogButton variant="primary" onClick={primary.onClick} disabled={primary.disabled}>{primary.label}</CatalogButton>}
          </div>
        </StaffPageHeader>
        {children}
      </div>
    </div>
  );
}

export function CatalogStats({ items }) {
  return (
    <div className="staff-catalog-stats">
      {items.map(({ label, value }) => (
        <div className="staff-catalog-stat" key={label}>
          <div>{label}</div>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

export function CatalogTable({ label, columns, loading, emptyMessage, pagination, children }) {
  const st = useStaffText();
  return (
    <section className="staff-catalog-list" aria-label={label}>
      <div className="staff-catalog-scroll" tabIndex={0} role="group" aria-label={label}>
        <table className="staff-catalog-table" aria-busy={loading || undefined}>
          <thead>
            <tr>
              {columns.map((column) => <th key={column} scope="col">{column}</th>)}
              <th scope="col">{st('Actions')}</th>
            </tr>
          </thead>
          <tbody>
            {React.Children.count(children) > 0 ? children : (
              <tr><td className="staff-catalog-empty" colSpan={columns.length + 1}>
                {loading ? st('Loading catalog...') : emptyMessage}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      {pagination}
    </section>
  );
}

export function CatalogTag({ children, status }) {
  return <span className="staff-catalog-tag" data-status={status}>{children}</span>;
}

export function CatalogStatus({ active }) {
  const st = useStaffText();
  return <CatalogTag status={active ? 'active' : 'paused'}>{st(active ? 'Active' : 'Paused')}</CatalogTag>;
}

export function CatalogIdentity({ name, details, identifier, badge, imageUrl, showImage }) {
  return (
    <div className="staff-catalog-identity">
      {showImage && <div className="staff-catalog-thumbnail">
        {imageUrl && <img key={imageUrl} src={imageUrl} alt="" loading="lazy" onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }} />}
      </div>}
      <div className="min-w-0">
        <div className="staff-catalog-name">
          <span>{name}</span>
          {badge && <CatalogTag>{badge}</CatalogTag>}
        </div>
        {details && <p className="staff-catalog-detail">{details}</p>}
        {identifier && <small className="staff-catalog-id">{identifier}</small>}
      </div>
    </div>
  );
}

export function CatalogRowActions({ active, onToggle, onEdit, onRemove, removeLabel, disabled, children }) {
  const st = useStaffText();
  return (
    <div className="staff-catalog-row-actions">
      {children}
      <CatalogButton variant="toggle" onClick={onToggle} disabled={disabled}>{st(active ? 'Pause' : 'Resume')}</CatalogButton>
      <CatalogButton onClick={onEdit} disabled={disabled}>{st('Edit')}</CatalogButton>
      <CatalogButton variant="remove" onClick={onRemove} disabled={disabled}>{removeLabel || st('Delete')}</CatalogButton>
    </div>
  );
}

export function CatalogDialog({ title, onClose, busy, compact, children }) {
  const st = useStaffText();
  const heading = useId();
  const dialog = useRef(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="staff-catalog-dialog" data-compact={compact || undefined} aria-labelledby={heading}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <div className="staff-catalog-dialog-header">
        <h2 id={heading}>{title}</h2>
        <CatalogButton onClick={onClose} disabled={busy}>{st('Close')}</CatalogButton>
      </div>
      <div className="staff-catalog-dialog-body">{children}</div>
    </dialog>
  );
}

export function CatalogFormActions({ onCancel, busy, saveLabel }) {
  const st = useStaffText();
  return (
    <div className="staff-catalog-dialog-actions">
      <CatalogButton onClick={onCancel} disabled={busy}>{st('Cancel')}</CatalogButton>
      <CatalogButton type="submit" variant="primary" disabled={busy}>
        {busy ? st('Saving...') : saveLabel || st('Save changes')}
      </CatalogButton>
    </div>
  );
}

export function CatalogConfirmDialog({ title, message, onClose, onConfirm, confirmLabel, busy }) {
  const st = useStaffText();
  return (
    <CatalogDialog title={title} onClose={onClose} busy={busy} compact>
      {message && <p className="staff-catalog-confirm-text">{message}</p>}
      <div className="staff-catalog-dialog-actions">
        <CatalogButton onClick={onClose} disabled={busy} autoFocus>{st('Cancel')}</CatalogButton>
        <CatalogButton variant="danger" onClick={onConfirm} disabled={busy}>{confirmLabel || st('Delete')}</CatalogButton>
      </div>
    </CatalogDialog>
  );
}
