import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterSearch,
} from '../../components/common/FilterBar';
import { useStaffText } from '../../context/StaffLanguage';
import {
  CatalogConfirmDialog, CatalogDialog, CatalogFormActions, CatalogIdentity,
  CatalogRowActions, CatalogStats, CatalogStatus, CatalogTable, CatalogTag, StaffCatalog,
} from '../../components/dashboard/StaffCatalog';
import { Pagination } from '../../components/common/Pagination';
import { handleNumberInputBlockExponent } from '../../utils/numberInputHelper';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  fetchRoomServiceCatalog,
  createRoomServiceCatalogItem,
  updateRoomServiceCatalogItem,
  deleteRoomServiceCatalogItem,
  toggleRoomServiceCatalogItem,
} from '../../services/operationsApi';

export const RoomServiceMenuManagementPage = ({ onNotify = () => {} }) => {
  const st = useStaffText();

  const [isLoading, setIsLoading] = useState(false);
  const [services, setServices] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategories, setSelectedCategories] = useState([]);

  // Modal State
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [editingService, setEditingService] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Form State
  const [formData, setFormData] = useState({
    name: '',
    category: 'bath',
    price: 0,
    unit: 'Chiếc',
    prep_time: 10,
    badge: 'Miễn phí',
    description: '',
    image_url: '',
    display_order: 1,
    is_available: true,
  });

  const CATEGORY_OPTIONS = [
    { id: 'all', name: st("All categories") },
    { id: 'bath', name: st("Towels & amenities") },
    { id: 'spa', name: st("In-room massage") },
    { id: 'bedding', name: st("Pillows & blankets") },
    { id: 'housekeeping', name: st("Room cleaning") },
    { id: 'laundry', name: st("Laundry") },
  ];

  const loadServices = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await fetchRoomServiceCatalog();
      if (Array.isArray(data)) {
        // Loại bỏ triệt để các dịch vụ nước khoáng nếu còn sót
        const cleaned = data.filter(
          (s) => !s.name?.toLowerCase().includes('nước khoáng') && !s.name?.toLowerCase().includes('nuoc khoang')
        );
        setServices(cleaned);
      }
    } catch {
      onNotify(st("Unable to load the service catalog."));
    } finally {
      setIsLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadServices();
  }, [loadServices]);

  // KPIs
  const stats = useMemo(() => {
    const total = services.length;
    const available = services.filter((s) => s.is_available).length;
    const paused = total - available;
    const free = services.filter((s) => Number(s.price) === 0).length;
    return { total, available, paused, free };
  }, [services]);

  // Filtered Services
  const filteredServices = useMemo(() => {
    return services.filter((item) => {
      const matchCategory = selectedCategories.length === 0 || selectedCategories.includes(item.category);
      const q = searchQuery.trim().toLowerCase();
      const matchSearch =
        !q ||
        item.name?.toLowerCase().includes(q) ||
        item.description?.toLowerCase().includes(q) ||
        item.badge?.toLowerCase().includes(q);
      return matchCategory && matchSearch;
    });
  }, [services, selectedCategories, searchQuery]);

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  const totalPages = Math.max(1, Math.ceil(filteredServices.length / pageSize));

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, selectedCategories]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const paginatedServices = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredServices.slice(start, start + pageSize);
  }, [filteredServices, currentPage, pageSize]);

  const handleOpenCreateModal = () => {
    setEditingService(null);
    setFormData({
      name: '',
      category: 'bath',
      price: 0,
      unit: 'Chiếc',
      prep_time: 10,
      badge: 'Miễn phí',
      description: '',
      image_url: '',
      display_order: services.length + 1,
      is_available: true,
    });
    setServiceModalOpen(true);
  };

  const handleOpenEditModal = (service) => {
    setEditingService(service);
    setFormData({
      name: service.name || '',
      category: service.category || 'bath',
      price: Number(service.price) || 0,
      unit: service.unit || 'Chiếc',
      prep_time: Number(service.prep_time) || 10,
      badge: service.badge || '',
      description: service.description || '',
      image_url: service.image_url || '',
      display_order: Number(service.display_order) || 1,
      is_available: service.is_available ?? true,
    });
    setServiceModalOpen(true);
  };

  const handleSaveService = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!formData.name.trim()) {
      onNotify(st("Enter a service name."));
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        name: formData.name.trim(),
        category: formData.category,
        price: Number(formData.price) || 0,
        unit: formData.unit.trim() || 'Lượt',
        prep_time: Number(formData.prep_time) || 10,
        badge: formData.badge.trim() || null,
        description: formData.description.trim() || null,
        image_url: formData.image_url.trim() || null,
        display_order: Number(formData.display_order) || 1,
        is_available: Boolean(formData.is_available),
      };

      if (editingService) {
        const updated = await updateRoomServiceCatalogItem(editingService.id, payload);
        setServices((prev) => prev.map((s) => (s.id === editingService.id ? { ...s, ...updated } : s)));
        onNotify(st("Service updated: {0}", payload.name));
      } else {
        const created = await createRoomServiceCatalogItem(payload);
        setServices((prev) => {
          // Tránh duplicate id nếu backend trả về item đã có
          const filtered = prev.filter((s) => s.id !== created.id);
          return [...filtered, created];
        });
        onNotify(st("Service added: {0}", payload.name));
      }
      setServiceModalOpen(false);
    } catch {
      onNotify(st("Unable to save the service."));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleStatus = async (service) => {
    try {
      const updated = await toggleRoomServiceCatalogItem(service.id);
      setServices((prev) =>
        prev.map((s) => (s.id === service.id ? { ...s, is_available: updated.is_available } : s))
      );
      onNotify(st("Service {0} updated: {1}", service.name, updated.is_available ? st('Available') : st('Paused')));
    } catch {
      onNotify(st("Unable to update service availability."));
    }
  };

  const handleDeleteService = async () => {
    if (!deleteConfirm) return;
    try {
      await deleteRoomServiceCatalogItem(deleteConfirm.id);
      setServices((prev) => prev.filter((s) => s.id !== deleteConfirm.id));
      onNotify(st("Service deleted: {0}", deleteConfirm.name));
      setDeleteConfirm(null);
    } catch {
      onNotify(st("Unable to delete the service."));
    }
  };

  const formatCurrency = (amount) => {
    if (Number(amount) === 0) return st('Complimentary');
    return new Intl.NumberFormat('vi-VN').format(amount) + ' đ';
  };

  return (
    <StaffCatalog
      title={st('Service Management')}
      description={st('Manage room amenities, cleaning, spa and laundry services shown on the robot.')}
      loading={isLoading}
      onRefresh={loadServices}
      primary={{ label: st('Add service'), onClick: handleOpenCreateModal }}
    >
      <CatalogStats items={[
        { label: st('Total services'), value: stats.total },
        { label: st('Available services'), value: stats.available },
        { label: st('Paused services'), value: stats.paused },
        { label: st('Complimentary services'), value: stats.free },
      ]} />

      <FilterBar search={<FilterSearch
        value={searchQuery}
        onChange={(event) => setSearchQuery(event.target.value)}
        onClear={() => setSearchQuery('')}
        clearLabel={st('Clear search')}
        placeholder={st('Search services or descriptions...')}
      />}>
        <FilterMultiChoices
          label={st('Category')}
          allLabel={st('All')}
          values={selectedCategories}
          options={CATEGORY_OPTIONS.filter((option) => option.id !== 'all').map(({ id, name }) => ({ value: id, label: name }))}
          onChange={setSelectedCategories}
        />
        {selectedCategories.length > 0 && (
          <FilterClearButton onClick={() => { setSearchQuery(''); setSelectedCategories([]); }}>
            {st('Clear filters')}
          </FilterClearButton>
        )}
      </FilterBar>

      <CatalogTable label={st('Service Management')}
        columns={[st('Service'), st('Category'), st('Price & unit'), st('Service time'), st('Status')]}
        loading={isLoading} emptyMessage={st('No services match your filters, or the catalog is empty.')}
        pagination={filteredServices.length > 0 && <Pagination currentPage={currentPage} onPageChange={setCurrentPage}
          totalItems={filteredServices.length} pageSize={pageSize} itemName={st('services')} />}>
        {paginatedServices.map((service) => (
          <tr key={service.id}>
            <th scope="row"><CatalogIdentity name={service.name} details={service.description} identifier={service.id}
              imageUrl={service.image_url} badge={service.badge} showImage /></th>
            <td><CatalogTag>{CATEGORY_OPTIONS.find(({ id }) => id === service.category)?.name || service.category}</CatalogTag></td>
            <td>
              <strong className="whitespace-nowrap">{formatCurrency(service.price)}</strong>
              {service.unit && <div className="staff-catalog-detail">{service.unit}</div>}
            </td>
            <td>{service.prep_time} {st('min')}</td>
            <td><CatalogStatus active={service.is_available} /></td>
            <td><CatalogRowActions active={service.is_available} onToggle={() => handleToggleStatus(service)}
              onEdit={() => handleOpenEditModal(service)} onRemove={() => setDeleteConfirm(service)} /></td>
          </tr>
        ))}
      </CatalogTable>

      {serviceModalOpen && (
        <CatalogDialog title={st(editingService ? "Edit room service" : "Add service")}
          onClose={() => setServiceModalOpen(false)} busy={isSubmitting}>
          <form onSubmit={handleSaveService} className="staff-catalog-form space-y-4">
            <div>
              <label htmlFor="room-service-formData-name" className="block mb-1">{st("Service / amenity name")} <span className="text-rose-500">*</span>
              </label>
              <input id="room-service-formData-name"
                type="text"
                required
                placeholder={st("e.g. Premium bath towel, Swedish full-body massage...")}
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="room-service-formData-category" className="block mb-1">{st("Service category")} </label>
                <select id="room-service-formData-category"
                  value={formData.category}
                  onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                >
                  <option value="bath">{st("Room towels & amenities")}</option>
                  <option value="spa">{st("In-room massage & treatments")}</option>
                  <option value="bedding">{st("Extra pillows & blankets")}</option>
                  <option value="housekeeping">{st("Room cleaning & freshening")}</option>
                  <option value="laundry">{st("Laundry & garment care")}</option>
                </select>
              </div>

              <div>
                <label htmlFor="room-service-formData-unit" className="block mb-1">{st("Unit")} </label>
                <input id="room-service-formData-unit"
                  type="text"
                  placeholder={st("Item, set, 60-minute session, visit...")}
                  value={formData.unit}
                  onChange={(e) => setFormData({ ...formData, unit: e.target.value })}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="room-service-formData-price" className="block mb-1">{st("Unit price (VND)")} <span className="text-xs text-stone-600">{st("(0 = Complimentary)")}</span>
                </label>
                <input id="room-service-formData-price"
                  type="number"
                  min="0"
                  step="1000"
                  value={formData.price}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e)}
                  onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="room-service-formData-prep_time" className="block mb-1">{st("Preparation time (minutes)")} </label>
                <input id="room-service-formData-prep_time"
                  type="number"
                  min="1"
                  max="300"
                  value={formData.prep_time}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                  onChange={(e) => setFormData({ ...formData, prep_time: e.target.value })}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="room-service-formData-badge" className="block mb-1">{st("Badge")} </label>
                <input id="room-service-formData-badge"
                  type="text"
                  placeholder={st("Complimentary, Popular, Recommended, Premium...")}
                  value={formData.badge}
                  onChange={(e) => setFormData({ ...formData, badge: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="room-service-formData-display_order" className="block mb-1">{st("Display order")} </label>
                <input id="room-service-formData-display_order"
                  type="number"
                  min="1"
                  value={formData.display_order}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                  onChange={(e) => setFormData({ ...formData, display_order: e.target.value })}
                />
              </div>
            </div>

            <div>
              <label htmlFor="room-service-formData-image_url" className="block mb-1">{st("Image URL")} </label>
              <input id="room-service-formData-image_url"
                type="url"
                placeholder="https://images.unsplash.com/..."
                value={formData.image_url}
                onChange={(e) => setFormData({ ...formData, image_url: e.target.value })}
              />
            </div>

            <div>
              <label htmlFor="room-service-formData-description" className="block mb-1">{st("Description")} </label>
              <textarea id="room-service-formData-description"
                rows="3"
                placeholder={st("Describe the service, materials or preparation process...")}
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="modal_is_available"
                checked={formData.is_available}
                onChange={(e) => setFormData({ ...formData, is_available: e.target.checked })}
                className="h-4 w-4"
              />
              <label htmlFor="modal_is_available" className="select-none cursor-pointer">{st("Make this service available to guests")} </label>
            </div>
            <CatalogFormActions onCancel={() => setServiceModalOpen(false)} busy={isSubmitting}
              saveLabel={editingService ? undefined : st("Add service")} />
          </form>
        </CatalogDialog>
      )}

      {deleteConfirm && (
        <CatalogConfirmDialog title={st("Delete {0}?", deleteConfirm.name)}
          message={st("This service will no longer appear on the robot or guest app.")}
          onClose={() => setDeleteConfirm(null)} onConfirm={handleDeleteService} />
      )}
    </StaffCatalog>
  );
};
