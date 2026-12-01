import {
  FilterBar,
  FilterClearButton,
  FilterMultiChoices,
  FilterSearch,
  FilterSelect,
} from '../../components/common/FilterBar';
import { useStaffText } from "../../context/StaffLanguage";
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  fetchKitchenFoodItems,
  createKitchenFoodItem,
  updateKitchenFoodItem,
  deleteKitchenFoodItem,
  fetchKitchenMenus,
  createKitchenMenu,
  updateKitchenMenu,
  deleteKitchenMenu,
  fetchKitchenMenuItems,
  assignFoodItemToMenu,
  updateKitchenMenuItem,
  removeKitchenMenuItem,
} from '../../services/operationsApi';
import { handleNumberInputBlockExponent } from '../../utils/numberInputHelper';
import {
  CatalogButton, CatalogConfirmDialog, CatalogDialog, CatalogFormActions, CatalogIdentity,
  CatalogRowActions, CatalogStats, CatalogStatus, CatalogTable, CatalogTag, StaffCatalog,
} from '../../components/dashboard/StaffCatalog';
import { Pagination } from '../../components/common/Pagination';

export const KitchenMenuManagementPage = ({ onNotify = () => {} }) => {
  const st = useStaffText();
  const foodCategoryLabel = (category) => st({ 'Khai vị': 'Starter', 'Món chính': 'Main course', 'Đồ uống': 'Drinks', 'Tráng miệng': 'Dessert', 'Ăn nhẹ': 'Snack', 'Món phụ': 'Side dish' }[category] || category);

  // Active Tab: 'food_items' | 'menus' | 'menu_items'
  const [activeTab, setActiveTab] = useState('food_items');

  // Loading States
  const [isLoading, setIsLoading] = useState(false);

  // Data States
  const [foodItems, setFoodItems] = useState([]);
  const [menus, setMenus] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [loadedMenuId, setLoadedMenuId] = useState('');
  const menuItemsRequest = useRef(0);

  // Filter & Search States
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategories, setSelectedCategories] = useState([]);
  const [selectedMenuId, setSelectedMenuId] = useState('');
  const menuItemsReady = loadedMenuId === selectedMenuId;

  // Modals
  const [foodModalOpen, setFoodModalOpen] = useState(false);
  const [editingFood, setEditingFood] = useState(null); // null = create, object = edit

  const [menuModalOpen, setMenuModalOpen] = useState(false);
  const [editingMenu, setEditingMenu] = useState(null);

  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [editingMenuItem, setEditingMenuItem] = useState(null);

  // Delete Confirm Modal
  const [deleteConfirm, setDeleteConfirm] = useState(null); // { type: 'food'|'menu'|'menu_item', id, name, menuId }

  // Food Form State
  const [foodForm, setFoodForm] = useState({
    name: '',
    category: 'Món chính',
    description: '',
    image_url: '',
    prep_time_minutes: 15,
    is_available: true,
  });

  // Menu Form State
  const [menuForm, setMenuForm] = useState({
    name: '',
    category: 'Food',
    description: '',
    is_active: true,
  });

  // Assign Food to Menu Form State
  const [assignForm, setAssignForm] = useState({
    menu_id: '',
    food_item_id: '',
    price: 0,
    display_order: 0,
    is_available: true,
  });

  // Edit Menu Item Form State
  const [editItemForm, setEditItemForm] = useState({
    price: 0,
    display_order: 0,
    is_available: true,
  });

  // Categories list
  const FOOD_CATEGORIES = ['All', 'Khai vị', 'Món chính', 'Đồ uống', 'Tráng miệng', 'Ăn nhẹ', 'Món phụ'];
  const MENU_CATEGORIES = ['Food', 'Beverage', 'Dessert', 'Room Service', 'A La Carte', 'Buffet', 'Combo'];

  // Load All Data
  const loadData = async () => {
    setIsLoading(true);
    try {
      const [foodsData, menusData] = await Promise.all([
        fetchKitchenFoodItems(),
        fetchKitchenMenus(),
      ]);

      if (Array.isArray(foodsData)) setFoodItems(foodsData);
      if (Array.isArray(menusData)) {
        setMenus(menusData);
        // Default select first menu if not selected
        if (!selectedMenuId && menusData.length > 0) {
          setSelectedMenuId(menusData[0].id);
        }
      }
    } catch (err) {
      console.error('Error loading kitchen menu data:', err);
      onNotify(st("Could not load menus."));
    } finally {
      setIsLoading(false);
    }
  };

  // Load Menu Items when selectedMenuId changes
  const loadMenuItemsForCurrentMenu = async (menuId) => {
    const request = ++menuItemsRequest.current;
    if (!menuId) return;
    try {
      const items = await fetchKitchenMenuItems({ menu_id: menuId });
      if (request === menuItemsRequest.current) setMenuItems(Array.isArray(items) ? items : []);
    } catch (err) {
      console.error('Error loading menu items:', err);
      if (request === menuItemsRequest.current) setMenuItems([]);
    } finally {
      if (request === menuItemsRequest.current) setLoadedMenuId(menuId);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    loadMenuItemsForCurrentMenu(selectedMenuId);
  }, [selectedMenuId]);

  // KPIs
  const totalFoods = foodItems.length;
  const availableFoods = foodItems.filter((f) => f.is_available).length;
  const totalMenus = menus.length;
  const activeMenus = menus.filter((m) => m.is_active).length;

  // Filtered Food Items
  const filteredFoods = useMemo(() => {
    return foodItems.filter((f) => {
      const matchCategory = selectedCategories.length === 0 || selectedCategories.includes(f.category);
      const matchSearch =
        !searchQuery.trim() ||
        (f.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (f.description || '').toLowerCase().includes(searchQuery.toLowerCase());
      return matchCategory && matchSearch;
    });
  }, [foodItems, selectedCategories, searchQuery]);

  // Filtered Menus
  const filteredMenus = useMemo(() => {
    return menus.filter((m) => {
      return (
        !searchQuery.trim() ||
        (m.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (m.category || '').toLowerCase().includes(searchQuery.toLowerCase())
      );
    });
  }, [menus, searchQuery]);

  // Filtered Menu Items
  const currentMenu = useMemo(() => {
    return menus.find((m) => m.id === selectedMenuId);
  }, [menus, selectedMenuId]);

  const filteredMenuItems = useMemo(() => {
    if (!selectedMenuId || !menuItemsReady) return [];
    return menuItems.filter((item) => {
      const itemName = item.name || item.food_item?.name || '';
      return (
        !searchQuery.trim() ||
        itemName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.category || '').toLowerCase().includes(searchQuery.toLowerCase())
      );
    });
  }, [menuItems, menuItemsReady, searchQuery, selectedMenuId]);

  // Pagination states matching Admin portal standard
  const listPageSize = 10;
  const [foodsPage, setFoodsPage] = useState(1);
  const [menusPage, setMenusPage] = useState(1);
  const [menuItemsPage, setMenuItemsPage] = useState(1);

  const totalFoodsPages = Math.max(1, Math.ceil(filteredFoods.length / listPageSize));
  const totalMenusPages = Math.max(1, Math.ceil(filteredMenus.length / listPageSize));
  const totalMenuItemsPages = Math.max(1, Math.ceil(filteredMenuItems.length / listPageSize));

  useEffect(() => {
    setFoodsPage(1);
  }, [searchQuery, selectedCategories]);

  useEffect(() => {
    setMenusPage(1);
  }, [searchQuery]);

  useEffect(() => {
    setMenuItemsPage(1);
  }, [searchQuery, selectedMenuId]);

  useEffect(() => {
    if (foodsPage > totalFoodsPages) setFoodsPage(totalFoodsPages);
  }, [foodsPage, totalFoodsPages]);

  useEffect(() => {
    if (menusPage > totalMenusPages) setMenusPage(totalMenusPages);
  }, [menusPage, totalMenusPages]);

  useEffect(() => {
    if (menuItemsPage > totalMenuItemsPages) setMenuItemsPage(totalMenuItemsPages);
  }, [menuItemsPage, totalMenuItemsPages]);

  const paginatedFoods = useMemo(() => {
    const start = (foodsPage - 1) * listPageSize;
    return filteredFoods.slice(start, start + listPageSize);
  }, [filteredFoods, foodsPage]);

  const paginatedMenus = useMemo(() => {
    const start = (menusPage - 1) * listPageSize;
    return filteredMenus.slice(start, start + listPageSize);
  }, [filteredMenus, menusPage]);

  const paginatedMenuItems = useMemo(() => {
    const start = (menuItemsPage - 1) * listPageSize;
    return filteredMenuItems.slice(start, start + listPageSize);
  }, [filteredMenuItems, menuItemsPage]);

  // -------------------------------------------------------------
  // ACTIONS: Food Items (Master Catalog)
  // -------------------------------------------------------------
  const handleOpenFoodModal = (food = null) => {
    if (food) {
      setEditingFood(food);
      setFoodForm({
        name: food.name || '',
        category: food.category || 'Món chính',
        description: food.description || '',
        image_url: food.image_url || '',
        prep_time_minutes: food.prep_time_minutes || 15,
        is_available: food.is_available ?? true,
      });
    } else {
      setEditingFood(null);
      setFoodForm({
        name: '',
        category: 'Món chính',
        description: '',
        image_url: '',
        prep_time_minutes: 15,
        is_available: true,
      });
    }
    setFoodModalOpen(true);
  };

  const handleSaveFoodItem = async (e) => {
    e.preventDefault();
    if (!foodForm.name.trim()) {
      onNotify(st("Enter a dish name."));
      return;
    }

    try {
      if (editingFood) {
        // Update
        const updated = await updateKitchenFoodItem(editingFood.id, foodForm);
        setFoodItems((prev) => prev.map((f) => (f.id === editingFood.id ? { ...f, ...updated } : f)));
        onNotify(st("Updated dish {0}.", foodForm.name));
      } else {
        // Create
        const created = await createKitchenFoodItem(foodForm);
        setFoodItems((prev) => [created, ...prev]);
        onNotify(st("Added {0} to the dish catalog.", foodForm.name));
      }
      setFoodModalOpen(false);
    } catch (err) {
      console.error('Error saving food item:', err);
      onNotify(st("Could not save the dish. Please try again."));
    }
  };

  const handleToggleFoodAvailability = async (food) => {
    const nextVal = !food.is_available;
    try {
      await updateKitchenFoodItem(food.id, { is_available: nextVal });
      setFoodItems((prev) =>
        prev.map((f) => (f.id === food.id ? { ...f, is_available: nextVal } : f))
      );
      onNotify(st(nextVal ? 'Resumed {0}.' : 'Paused {0}.', food.name));
    } catch {
      onNotify(st("Could not update dish availability."));
    }
  };

  const handleDeleteFoodItem = async (foodId) => {
    try {
      await deleteKitchenFoodItem(foodId);
      setFoodItems((prev) => prev.filter((f) => f.id !== foodId));
      onNotify(st("Dish removed from the catalog."));
      setDeleteConfirm(null);
    } catch {
      onNotify(st("Could not delete the dish."));
    }
  };

  // -------------------------------------------------------------
  // ACTIONS: Menus
  // -------------------------------------------------------------
  const handleOpenMenuModal = (menu = null) => {
    if (menu) {
      setEditingMenu(menu);
      setMenuForm({
        name: menu.name || '',
        category: menu.category || 'Food',
        description: menu.description || '',
        is_active: menu.is_active ?? true,
      });
    } else {
      setEditingMenu(null);
      setMenuForm({
        name: '',
        category: 'Food',
        description: '',
        is_active: true,
      });
    }
    setMenuModalOpen(true);
  };

  const handleSaveMenu = async (e) => {
    e.preventDefault();
    if (!menuForm.name.trim()) {
      onNotify(st("Enter a menu name."));
      return;
    }

    try {
      if (editingMenu) {
        const updated = await updateKitchenMenu(editingMenu.id, menuForm);
        setMenus((prev) => prev.map((m) => (m.id === editingMenu.id ? { ...m, ...updated } : m)));
        onNotify(st("Updated menu {0}.", menuForm.name));
      } else {
        const created = await createKitchenMenu(menuForm);
        setMenus((prev) => [...prev, created]);
        setSelectedMenuId(created.id);
        onNotify(st("Created menu {0}.", menuForm.name));
      }
      setMenuModalOpen(false);
    } catch {
      onNotify(st("Could not save the menu."));
    }
  };

  const handleToggleMenuStatus = async (menu) => {
    const nextVal = !menu.is_active;
    try {
      await updateKitchenMenu(menu.id, { is_active: nextVal });
      setMenus((prev) =>
        prev.map((m) => (m.id === menu.id ? { ...m, is_active: nextVal } : m))
      );
      onNotify(st(nextVal ? 'Resumed {0}.' : 'Paused {0}.', menu.name));
    } catch {
      onNotify(st("Could not update the menu status."));
    }
  };

  const handleDeleteMenu = async (menuId) => {
    try {
      await deleteKitchenMenu(menuId);
      const remaining = menus.filter((m) => m.id !== menuId);
      setMenus(remaining);
      if (selectedMenuId === menuId) {
        setSelectedMenuId(remaining.length > 0 ? remaining[0].id : '');
      }
      onNotify(st("Menu deleted."));
      setDeleteConfirm(null);
    } catch {
      onNotify(st("Could not delete the menu."));
    }
  };

  // -------------------------------------------------------------
  // ACTIONS: Menu Items (Items inside Menu)
  // -------------------------------------------------------------
  const handleOpenAssignModal = () => {
    if (!selectedMenuId) {
      onNotify(st("Select a menu first."));
      return;
    }
    setAssignForm({
      menu_id: selectedMenuId,
      food_item_id: foodItems.length > 0 ? foodItems[0].id : '',
      price: 50000,
      display_order: menuItems.length + 1,
      is_available: true,
    });
    setAssignModalOpen(true);
  };

  const handleAssignFoodToMenu = async (e) => {
    e.preventDefault();
    if (!assignForm.food_item_id) {
      onNotify(st("Select a dish from the catalog."));
      return;
    }

    try {
      const assigned = await assignFoodItemToMenu(selectedMenuId, {
        food_item_id: assignForm.food_item_id,
        price: Number(assignForm.price) || 0,
        display_order: Number(assignForm.display_order) || 0,
        is_available: assignForm.is_available,
      });

      // Reload items for current menu
      await loadMenuItemsForCurrentMenu(selectedMenuId);
      onNotify(st("Added {0} to the menu.", currentMenu?.name));
      setAssignModalOpen(false);
    } catch {
      onNotify(st("Could not add the dish to the menu."));
    }
  };

  const handleOpenEditItemModal = (item) => {
    setEditingMenuItem(item);
    setEditItemForm({
      price: item.price || 0,
      display_order: item.display_order || 0,
      is_available: item.is_available ?? true,
    });
  };

  const handleSaveEditMenuItem = async (e) => {
    e.preventDefault();
    if (!editingMenuItem) return;

    try {
      await updateKitchenMenuItem(selectedMenuId, editingMenuItem.id, {
        price: Number(editItemForm.price),
        display_order: Number(editItemForm.display_order),
        is_available: editItemForm.is_available,
      });

      setMenuItems((prev) =>
        prev.map((it) =>
          it.id === editingMenuItem.id
            ? {
                ...it,
                price: Number(editItemForm.price),
                display_order: Number(editItemForm.display_order),
                is_available: editItemForm.is_available,
              }
            : it
        )
      );
      onNotify(st("Menu item updated."));
      setEditingMenuItem(null);
    } catch {
      onNotify(st("Could not update the menu item."));
    }
  };

  const handleToggleMenuItemAvailability = async (item) => {
    const nextVal = !item.is_available;
    try {
      await updateKitchenMenuItem(selectedMenuId, item.id, { is_available: nextVal });
      setMenuItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, is_available: nextVal } : it))
      );
      onNotify(st(nextVal ? 'Resumed {0}.' : 'Paused {0}.', item.name || item.food_item?.name));
    } catch {
      onNotify(st("Could not update the menu item status."));
    }
  };

  const handleRemoveItemFromMenu = async (menuItemId) => {
    try {
      await removeKitchenMenuItem(selectedMenuId, menuItemId);
      setMenuItems((prev) => prev.filter((it) => it.id !== menuItemId));
      onNotify(st("Dish removed from the menu."));
      setDeleteConfirm(null);
    } catch {
      onNotify(st("Could not remove the dish from the menu."));
    }
  };

  const tabActions = {
    food_items: { label: st('Add dish'), onClick: () => handleOpenFoodModal() },
    menus: { label: st('Create menu'), onClick: () => handleOpenMenuModal() },
    menu_items: { label: st('Add dish to menu'), onClick: handleOpenAssignModal, disabled: Boolean(selectedMenuId && !menuItemsReady) },
  };
  const selectTab = (tab) => {
    setSearchQuery('');
    setActiveTab(tab);
  };

  return (
    <StaffCatalog
      title={st('Kitchen Menu Management')}
      description={st('Manage the dish catalog and assign dishes to guest menus.')}
      loading={isLoading}
      onRefresh={() => Promise.all([loadData(), loadMenuItemsForCurrentMenu(selectedMenuId)])}
      primary={tabActions[activeTab]}
    >
      <CatalogStats items={[
        { label: st('Dish catalog'), value: totalFoods },
        { label: st('Menus'), value: totalMenus },
        { label: st('Active menus'), value: activeMenus },
        { label: st('Available dishes'), value: availableFoods },
      ]} />

      <div className="staff-page-tabs" aria-label={st('Kitchen Menu Management')}>
        {[
          ['food_items', st('Dish catalog'), totalFoods],
          ['menus', st('Menus'), totalMenus],
          ['menu_items', st('Menu items'), selectedMenuId && menuItemsReady ? menuItems.length : 0],
        ].map(([tab, label, count]) => (
          <button key={tab} type="button" aria-pressed={activeTab === tab} onClick={() => selectTab(tab)}>
            {label} <span className="staff-tab-count">{count}</span>
          </button>
        ))}
      </div>

      <FilterBar search={<FilterSearch
        value={searchQuery}
        onChange={(event) => setSearchQuery(event.target.value)}
        onClear={() => setSearchQuery('')}
        clearLabel={st('Clear search')}
        placeholder={st(activeTab === 'food_items' ? 'Search the dish catalog...'
          : activeTab === 'menus' ? 'Search menus...' : 'Search this menu...')}
      />}>
        {activeTab === 'food_items' && (
          <>
            <FilterMultiChoices
              label={st('Category')}
              allLabel={st('All')}
              values={selectedCategories}
              options={FOOD_CATEGORIES.filter((category) => category !== 'All').map((category) => ({
                value: category, label: foodCategoryLabel(category),
              }))}
              onChange={setSelectedCategories}
            />
            {selectedCategories.length > 0 && (
              <FilterClearButton onClick={() => { setSearchQuery(''); setSelectedCategories([]); }}>
                {st('Clear filters')}
              </FilterClearButton>
            )}
          </>
        )}
        {activeTab === 'menu_items' && (
          <FilterSelect label={st('Select menu:')} value={selectedMenuId} onChange={(event) => setSelectedMenuId(event.target.value)}>
            {menus.map((menu) => <option key={menu.id} value={menu.id}>{menu.name} ({menu.items?.length || 0} {st('dishes')})</option>)}
          </FilterSelect>
        )}
      </FilterBar>

      {activeTab === 'food_items' && (
        <CatalogTable label={st('Dish catalog')} columns={[st('Dish'), st('Category'), st('Preparation time'), st('Status')]}
          loading={isLoading} emptyMessage={st('No dishes match your search.')}
          pagination={filteredFoods.length > 0 && <Pagination currentPage={foodsPage} onPageChange={setFoodsPage}
            totalItems={filteredFoods.length} pageSize={listPageSize} itemName={st('dishes')} />}>
          {paginatedFoods.map((food) => (
            <tr key={food.id}>
              <th scope="row"><CatalogIdentity name={food.name} details={food.description} identifier={food.id} imageUrl={food.image_url} showImage /></th>
              <td><CatalogTag>{foodCategoryLabel(food.category)}</CatalogTag></td>
              <td>{food.prep_time_minutes} {st('min')}</td>
              <td><CatalogStatus active={food.is_available} /></td>
              <td><CatalogRowActions active={food.is_available}
                onToggle={() => handleToggleFoodAvailability(food)}
                onEdit={() => handleOpenFoodModal(food)}
                onRemove={() => setDeleteConfirm({ type: 'food', id: food.id, name: food.name })} /></td>
            </tr>
          ))}
        </CatalogTable>
      )}

      {activeTab === 'menus' && (
        <CatalogTable label={st('Menus')} columns={[st('Menu'), st('Category'), st('Dishes'), st('Status')]}
          loading={isLoading} emptyMessage={st(searchQuery.trim() ? 'No menus match your search.' : 'No menus yet.')}
          pagination={filteredMenus.length > 0 && <Pagination currentPage={menusPage} onPageChange={setMenusPage}
            totalItems={filteredMenus.length} pageSize={listPageSize} itemName={st('menus')} />}>
          {paginatedMenus.map((menu) => (
            <tr key={menu.id}>
              <th scope="row"><CatalogIdentity name={menu.name} details={menu.description} /></th>
              <td><CatalogTag>{st(menu.category || 'Food')}</CatalogTag></td>
              <td>{menu.items?.length || 0}</td>
              <td><CatalogStatus active={menu.is_active} /></td>
              <td>
                <CatalogRowActions active={menu.is_active}
                  onToggle={() => handleToggleMenuStatus(menu)}
                  onEdit={() => handleOpenMenuModal(menu)}
                  onRemove={() => setDeleteConfirm({ type: 'menu', id: menu.id, name: menu.name })}>
                  <CatalogButton onClick={() => { setSelectedMenuId(menu.id); selectTab('menu_items'); }}>{st('Manage dishes')}</CatalogButton>
                </CatalogRowActions>
              </td>
            </tr>
          ))}
        </CatalogTable>
      )}

      {activeTab === 'menu_items' && (
        <CatalogTable label={st('Menu items')} columns={[st('Dish'), st('Category'), st('Price'), st('Display order'), st('Status')]}
          loading={isLoading || Boolean(selectedMenuId && !menuItemsReady)}
          emptyMessage={st(searchQuery.trim() ? 'No dishes match your search.' : 'This menu has no dishes.')}
          pagination={filteredMenuItems.length > 0 && <Pagination currentPage={menuItemsPage} onPageChange={setMenuItemsPage}
            totalItems={filteredMenuItems.length} pageSize={listPageSize} itemName={st('dishes')} />}>
          {paginatedMenuItems.map((item, index) => {
            const name = item.name || item.food_item?.name || st('Dish');
            const category = item.category || item.food_item?.category || 'Món chính';
            return (
              <tr key={item.id}>
                <th scope="row"><CatalogIdentity name={name} imageUrl={item.image_url || item.food_item?.image_url} showImage /></th>
                <td><CatalogTag>{foodCategoryLabel(category)}</CatalogTag></td>
                <td className="whitespace-nowrap font-semibold">{Number(item.price || 0).toLocaleString('vi-VN')} ₫</td>
                <td>{item.display_order || (menuItemsPage - 1) * listPageSize + index + 1}</td>
                <td><CatalogStatus active={item.is_available} /></td>
                <td><CatalogRowActions active={item.is_available}
                  onToggle={() => handleToggleMenuItemAvailability(item)}
                  onEdit={() => handleOpenEditItemModal(item)}
                  onRemove={() => setDeleteConfirm({ type: 'menu_item', id: item.id, name, menuId: selectedMenuId })}
                  removeLabel={st('Remove from menu')} /></td>
              </tr>
            );
          })}
        </CatalogTable>
      )}

      {foodModalOpen && (
        <CatalogDialog title={st(editingFood ? 'Edit dish' : 'Add dish')} onClose={() => setFoodModalOpen(false)}>
          <form onSubmit={handleSaveFoodItem} className="staff-catalog-form space-y-4">
            <div>
              <label htmlFor="kitchen-foodForm-name" className="block mb-1">{st("Dish name *")}</label>
              <input id="kitchen-foodForm-name"
                type="text"
                required
                placeholder={st("For example, Wagyu steak")}
                value={foodForm.name}
                onChange={(e) => setFoodForm({ ...foodForm, name: e.target.value })}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="kitchen-foodForm-category" className="block mb-1">{st("Category")}</label>
                <select id="kitchen-foodForm-category"
                  value={foodForm.category}
                  onChange={(e) => setFoodForm({ ...foodForm, category: e.target.value })}
                >
                  <option value="Món chính">{st("Main course")}</option>
                  <option value="Khai vị">{st("Starter")}</option>
                  <option value="Tráng miệng">{st("Dessert")}</option>
                  <option value="Đồ uống">{st("Drinks")}</option>
                  <option value="Ăn nhẹ">{st("Snack")}</option>
                  <option value="Món phụ">{st("Side dish")}</option>
                </select>
              </div>

              <div>
                <label htmlFor="kitchen-foodForm-prep_time_minutes" className="block mb-1">{st("Preparation time (minutes)")}</label>
                <input id="kitchen-foodForm-prep_time_minutes"
                  type="number"
                  min="1"
                  max="180"
                  value={foodForm.prep_time_minutes}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                  onChange={(e) => setFoodForm({ ...foodForm, prep_time_minutes: Math.max(1, Number(e.target.value) || 1) })}
                />
              </div>
            </div>

            <div>
              <label htmlFor="kitchen-foodForm-image_url" className="block mb-1">{st("Image URL")}</label>
              <input id="kitchen-foodForm-image_url"
                type="url"
                placeholder="https://images.unsplash.com/..."
                value={foodForm.image_url}
                onChange={(e) => setFoodForm({ ...foodForm, image_url: e.target.value })}
              />
            </div>

            <div>
              <label htmlFor="kitchen-foodForm-description" className="block mb-1">{st("Description and ingredients")}</label>
              <textarea id="kitchen-foodForm-description"
                rows="3"
                placeholder={st("Enter ingredients, flavor or allergen information.")}
                value={foodForm.description}
                onChange={(e) => setFoodForm({ ...foodForm, description: e.target.value })}
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="food_avail"
                checked={foodForm.is_available}
                onChange={(e) => setFoodForm({ ...foodForm, is_available: e.target.checked })}
                className="w-4 h-4 rounded text-stone-900 cursor-pointer"
              />
              <label htmlFor="food_avail" className="block mb-1">{st("Available to order")}</label>
            </div>
            <CatalogFormActions onCancel={() => setFoodModalOpen(false)} saveLabel={editingFood ? undefined : st('Add dish')} />
          </form>
        </CatalogDialog>
      )}

      {menuModalOpen && (
        <CatalogDialog title={st(editingMenu ? 'Edit menu' : 'Create menu')} onClose={() => setMenuModalOpen(false)}>
          <form onSubmit={handleSaveMenu} className="staff-catalog-form space-y-4">
            <div>
              <label htmlFor="kitchen-menuForm-name" className="block mb-1">{st("Menu name *")}</label>
              <input id="kitchen-menuForm-name"
                type="text"
                required
                placeholder={st("For example, Breakfast Buffet")}
                value={menuForm.name}
                onChange={(e) => setMenuForm({ ...menuForm, name: e.target.value })}
              />
            </div>

            <div>
              <label htmlFor="kitchen-menuForm-category" className="block mb-1">{st("Menu type")}</label>
              <select id="kitchen-menuForm-category"
                value={menuForm.category}
                onChange={(e) => setMenuForm({ ...menuForm, category: e.target.value })}
              >
                {MENU_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="kitchen-menuForm-description" className="block mb-1">{st("Menu description")}</label>
              <textarea id="kitchen-menuForm-description"
                rows="3"
                placeholder={st("For example, served from 06:00 to 10:00 in the main restaurant")}
                value={menuForm.description}
                onChange={(e) => setMenuForm({ ...menuForm, description: e.target.value })}
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="menu_active"
                checked={menuForm.is_active}
                onChange={(e) => setMenuForm({ ...menuForm, is_active: e.target.checked })}
                className="w-4 h-4 rounded text-stone-900 cursor-pointer"
              />
              <label htmlFor="menu_active" className="block mb-1">{st("Activate this menu")}</label>
            </div>
            <CatalogFormActions onCancel={() => setMenuModalOpen(false)} saveLabel={editingMenu ? undefined : st('Create menu')} />
          </form>
        </CatalogDialog>
      )}

      {assignModalOpen && (
        <CatalogDialog title={st('Add dish to menu')} onClose={() => setAssignModalOpen(false)}>
          <form onSubmit={handleAssignFoodToMenu} className="staff-catalog-form space-y-4">
            <div>
              <label htmlFor="kitchen-assignForm-food_item_id" className="block mb-1">{st("Dish from catalog *")}</label>
              <select id="kitchen-assignForm-food_item_id"
                required
                value={assignForm.food_item_id}
                onChange={(e) => setAssignForm({ ...assignForm, food_item_id: e.target.value })}
              >
                <option value="">{st("Select dish")}</option>
                {foodItems.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({foodCategoryLabel(f.category)})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="kitchen-assignForm-price" className="block mb-1">{st("Menu price (VND) *")}</label>
                <input id="kitchen-assignForm-price"
                  type="number"
                  min="0"
                  step="1000"
                  required
                  placeholder={st("For example, 85000")}
                  value={assignForm.price}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e)}
                  onChange={(e) => setAssignForm({ ...assignForm, price: Math.max(0, Number(e.target.value) || 0) })}
                />
              </div>

              <div>
                <label htmlFor="kitchen-assignForm-display_order" className="block mb-1">{st("Display order")}</label>
                <input id="kitchen-assignForm-display_order"
                  type="number"
                  min="0"
                  value={assignForm.display_order}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                  onChange={(e) => setAssignForm({ ...assignForm, display_order: Math.max(0, Number(e.target.value) || 0) })}
                />
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="assign_avail"
                checked={assignForm.is_available}
                onChange={(e) => setAssignForm({ ...assignForm, is_available: e.target.checked })}
                className="w-4 h-4 rounded text-stone-900 cursor-pointer"
              />
              <label htmlFor="assign_avail" className="block mb-1">{st("Available to order from this menu")}</label>
            </div>
            <CatalogFormActions onCancel={() => setAssignModalOpen(false)} saveLabel={st('Add to menu')} />
          </form>
        </CatalogDialog>
      )}

      {editingMenuItem && (
        <CatalogDialog title={st('Edit menu item')} onClose={() => setEditingMenuItem(null)}>
          <form onSubmit={handleSaveEditMenuItem} className="staff-catalog-form space-y-4">
            <p className="text-xs font-bold text-stone-900">{st("Dish:")} <span className="text-stone-600">{editingMenuItem.name || editingMenuItem.food_item?.name}</span>
              </p>

            <div>
              <label htmlFor="kitchen-editItemForm-price" className="block mb-1">{st("Price for this menu (VND)")}</label>
              <input id="kitchen-editItemForm-price"
                type="number"
                min="0"
                step="1000"
                required
                value={editItemForm.price}
                onKeyDown={(e) => handleNumberInputBlockExponent(e)}
                onChange={(e) => setEditItemForm({ ...editItemForm, price: Math.max(0, Number(e.target.value) || 0) })}
              />
            </div>

            <div>
              <label htmlFor="kitchen-editItemForm-display_order" className="block mb-1">{st("Display order")}</label>
              <input id="kitchen-editItemForm-display_order"
                type="number"
                min="0"
                value={editItemForm.display_order}
                onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                onChange={(e) => setEditItemForm({ ...editItemForm, display_order: Math.max(0, Number(e.target.value) || 0) })}
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="edit_avail"
                checked={editItemForm.is_available}
                onChange={(e) => setEditItemForm({ ...editItemForm, is_available: e.target.checked })}
                className="w-4 h-4 rounded text-stone-900 cursor-pointer"
              />
              <label htmlFor="edit_avail" className="block mb-1">{st("Available to order from this menu")}</label>
            </div>
            <CatalogFormActions onCancel={() => setEditingMenuItem(null)} />
          </form>
        </CatalogDialog>
      )}

      {deleteConfirm && (
        <CatalogConfirmDialog
          title={deleteConfirm.type === 'menu_item' ? st('Remove {0} from this menu?', deleteConfirm.name) : st('Delete {0}?', deleteConfirm.name)}
          message={st({
            food: 'This permanently deletes the dish from the catalog and removes it from all menus.',
            menu: 'The menu will be deleted. Its dishes remain in the catalog.',
            menu_item: 'The dish will remain in the catalog.',
          }[deleteConfirm.type])}
          onClose={() => setDeleteConfirm(null)}
          onConfirm={() => {
            if (deleteConfirm.type === 'food') handleDeleteFoodItem(deleteConfirm.id);
            if (deleteConfirm.type === 'menu') handleDeleteMenu(deleteConfirm.id);
            if (deleteConfirm.type === 'menu_item') handleRemoveItemFromMenu(deleteConfirm.id);
          }}
          confirmLabel={deleteConfirm.type === 'menu_item' ? st('Remove from menu') : undefined}
        />
      )}
    </StaffCatalog>
  );
};
