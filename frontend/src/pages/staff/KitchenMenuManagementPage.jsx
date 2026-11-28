import { RefreshButton } from '../../components/common/RefreshButton';
import { useStaffText } from "../../context/StaffLanguage";
import React, { useState, useEffect, useMemo } from 'react';
import {
  UtensilsCrossed,
  ChefHat,
  Plus,
  Search,
  Edit3,
  Trash2,
  CheckCircle2,
  XCircle,
  BookOpen,
  Layers,
  Clock,
  Sparkles,
  ArrowRight,
  AlertCircle,
  Filter,
  Check,
  X,
  Tag,
  DollarSign,
  Image as ImageIcon,
} from 'lucide-react';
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
import { StaffPageHeader } from '../../components/dashboard/RoomServiceFrame';
import { Pagination } from '../../components/common/Pagination';

export const KitchenMenuManagementPage = ({ currentUser, onNotify = () => {}, onNavigate = () => {} }) => {
  const st = useStaffText();
  const foodCategoryLabel = (category) => st({ 'Khai vị': 'Starter', 'Món chính': 'Main course', 'Đồ uống': 'Drinks', 'Tráng miệng': 'Dessert', 'Ăn nhẹ': 'Snack', 'Món phụ': 'Side dish' }[category] || category);
  const staffName = currentUser?.full_name || currentUser?.name || 'Đầu Bếp Trực Ca';

  // Active Tab: 'food_items' | 'menus' | 'menu_items'
  const [activeTab, setActiveTab] = useState('food_items');

  // Loading States
  const [isLoading, setIsLoading] = useState(false);

  // Data States
  const [foodItems, setFoodItems] = useState([]);
  const [menus, setMenus] = useState([]);
  const [menuItems, setMenuItems] = useState([]);

  // Filter & Search States
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedMenuId, setSelectedMenuId] = useState('');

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
    if (!menuId) return;
    try {
      const items = await fetchKitchenMenuItems({ menu_id: menuId });
      if (Array.isArray(items)) {
        setMenuItems(items);
      }
    } catch (err) {
      console.error('Error loading menu items:', err);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    if (selectedMenuId) {
      loadMenuItemsForCurrentMenu(selectedMenuId);
    }
  }, [selectedMenuId]);

  // KPIs
  const totalFoods = foodItems.length;
  const availableFoods = foodItems.filter((f) => f.is_available).length;
  const totalMenus = menus.length;
  const activeMenus = menus.filter((m) => m.is_active).length;

  // Filtered Food Items
  const filteredFoods = useMemo(() => {
    return foodItems.filter((f) => {
      const matchCategory = selectedCategory === 'All' || f.category === selectedCategory;
      const matchSearch =
        !searchQuery.trim() ||
        (f.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (f.description || '').toLowerCase().includes(searchQuery.toLowerCase());
      return matchCategory && matchSearch;
    });
  }, [foodItems, selectedCategory, searchQuery]);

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
    return menuItems.filter((item) => {
      const itemName = item.name || item.food_item?.name || '';
      return (
        !searchQuery.trim() ||
        itemName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (item.category || '').toLowerCase().includes(searchQuery.toLowerCase())
      );
    });
  }, [menuItems, searchQuery]);

  // Pagination states matching Admin portal standard
  const gridPageSize = 9;
  const listPageSize = 10;
  const [foodsPage, setFoodsPage] = useState(1);
  const [menusPage, setMenusPage] = useState(1);
  const [menuItemsPage, setMenuItemsPage] = useState(1);

  const totalFoodsPages = Math.max(1, Math.ceil(filteredFoods.length / listPageSize));
  const totalMenusPages = Math.max(1, Math.ceil(filteredMenus.length / gridPageSize));
  const totalMenuItemsPages = Math.max(1, Math.ceil(filteredMenuItems.length / listPageSize));

  useEffect(() => {
    setFoodsPage(1);
  }, [searchQuery, selectedCategory]);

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
    const start = (menusPage - 1) * gridPageSize;
    return filteredMenus.slice(start, start + gridPageSize);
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
      onNotify(`${nextVal ? 'Mở phục vụ' : 'Tạm ngưng món'}: ${food.name}`);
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
      onNotify(`${nextVal ? 'Kích hoạt' : 'Tạm dừng thực đơn'}: ${menu.name}`);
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
      onNotify(`${nextVal ? 'Mở phục vụ' : 'Tạm dừng phục vụ món'}: ${item.name || item.food_item?.name}`);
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

  return (
    <div className="staff-page-body flex-1 overflow-y-auto custom-scrollbar font-sans">
      <div className="staff-page-container space-y-5">
        {/* Top Header */}
        <StaffPageHeader className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h1>{st("Kitchen Menu Management")}</h1>
            <p>{st("Manage the dish catalog and assign dishes to guest menus.")}</p>
          </div>

          <div className="flex items-center gap-2">
            <RefreshButton onClick={loadData} loading={isLoading} />

            {activeTab === 'food_items' && (
              <button
                type="button"
                onClick={() => handleOpenFoodModal()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{st("Add dish")}</span>
              </button>
            )}

            {activeTab === 'menus' && (
              <button
                type="button"
                onClick={() => handleOpenMenuModal()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{st("Create menu")}</span>
              </button>
            )}

            {activeTab === 'menu_items' && (
              <button
                type="button"
                onClick={handleOpenAssignModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#262626] hover:bg-[#404040] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{st("Add dish to menu")}</span>
              </button>
            )}
          </div>
        </StaffPageHeader>

        {/* KPI Summary Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <article className="bg-white px-5 py-4 rounded-xl border border-[#BFBFBD]">
            <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{st("Dish catalog")}</p>
            <p className="text-[22px] font-bold text-[#262626] mt-2">
              {totalFoods} <span className="text-[11px] font-medium text-[#777]">{st("dishes")}</span>
            </p>
          </article>

          <article className="bg-white px-5 py-4 rounded-xl border border-[#BFBFBD]">
            <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{st("Menus")}</p>
            <p className="text-[22px] font-bold text-[#262626] mt-2">
              {totalMenus} <span className="text-[11px] font-medium text-[#777]">{st("menus")}</span>
            </p>
          </article>

          <article className="bg-white px-5 py-4 rounded-xl border border-[#BFBFBD]">
            <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{st("Active menus")}</p>
            <p className="text-[22px] font-bold text-stone-700 mt-2">
              {activeMenus} <span className="text-[11px] font-medium text-[#777]">/{totalMenus}</span>
            </p>
          </article>

          <article className="bg-white px-5 py-4 rounded-xl border border-[#BFBFBD]">
            <p className="text-[11px] font-semibold uppercase text-[#8C8C8C]">{st("Available dishes")}</p>
            <p className="text-[22px] font-bold text-[#262626] mt-2">
              {availableFoods} <span className="text-[11px] font-medium text-[#777]">/{totalFoods}</span>
            </p>
          </article>
        </div>

        {/* Tab Selector Bar */}
        <div className="staff-page-tabs" aria-label={st("Kitchen Menu Management")}>
          <button
            type="button"
            onClick={() => {
              setActiveTab('food_items');
              setSearchQuery('');
            }}
            aria-pressed={activeTab === 'food_items'}
          >
            <span>{st("Dish catalog")}</span>
            <span className="staff-tab-count">
              {totalFoods}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('menus');
              setSearchQuery('');
            }}
            aria-pressed={activeTab === 'menus'}
          >
            <span>{st("Menus")}</span>
            <span className="staff-tab-count">
              {totalMenus}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('menu_items');
              setSearchQuery('');
            }}
            aria-pressed={activeTab === 'menu_items'}
          >
            <span>{st("Menu items")}</span>
            <span className="staff-tab-count">
              {menuItems.length}
            </span>
          </button>
        </div>

        {/* Filter & Search Bar */}
        <div className="p-3.5 rounded-xl bg-white border border-[#BFBFBD] flex flex-col md:flex-row items-center justify-between gap-3">
          <div className="relative w-full md:w-80">
            <Search className="w-4 h-4 text-[#777] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={
                activeTab === 'food_items'
                  ? st("Search the dish catalog...")
                  : activeTab === 'menus'
                  ? st("Search menus...")
                  : st("Search this menu...")
              }
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-1.5 rounded-lg bg-[#FAF9F6] border border-[#DDD8CE] text-xs font-medium text-[#262626] outline-none focus:border-[#262626]"
            />
          </div>

          {activeTab === 'food_items' && (
            <div className="staff-request-filters w-full md:w-auto">
              {FOOD_CATEGORIES.map((cat) => (
                <button
                  key={foodCategoryLabel(cat)}
                  type="button"
                  aria-pressed={selectedCategory === cat}
                  onClick={() => setSelectedCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}

          {activeTab === 'menu_items' && (
            <div className="flex items-center gap-2 w-full md:w-auto">
              <label className="text-xs font-semibold text-[#403D39] shrink-0">{st("Select menu:")}</label>
              <select
                value={selectedMenuId}
                onChange={(e) => setSelectedMenuId(e.target.value)}
                className="w-full md:w-64 px-3 py-1.5 rounded-lg bg-[#FAF9F6] border border-[#DDD8CE] text-xs font-semibold text-[#262626] outline-none cursor-pointer focus:border-[#262626]"
              >
                {menus.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.items?.length || 0}{st("dishes)")}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* -------------------------------------------------------------
            TAB 1: KHO MÓN ĂN GỐC (FOOD ITEMS - MASTER CATALOG)
            ------------------------------------------------------------- */}
        {activeTab === 'food_items' && (
          <div className="space-y-4">
            {filteredFoods.length === 0 ? (
              <div className="p-12 text-center bg-white rounded-xl border border-[#BFBFBD] text-xs text-stone-500 space-y-2">
                <ChefHat className="w-8 h-8 text-stone-300 mx-auto" />
                <p>{st("No dishes match your search.")}</p>
                <button
                  onClick={() => handleOpenFoodModal()}
                  className="mt-2 px-4 py-1.5 rounded-lg bg-[#262626] text-white text-xs font-bold"
                >{st("Add the first dish")}</button>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-[#BFBFBD] overflow-hidden">
                <div className="divide-y divide-stone-100">
                  {paginatedFoods.map((food) => (
                    <div
                      key={food.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#FAF9F6] transition-all"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {/* Thumbnail */}
                        <div className="w-14 h-14 rounded-xl bg-stone-100 overflow-hidden shrink-0 border border-stone-200 relative">
                          {food.image_url ? (
                            <img
                              src={food.image_url}
                              alt={food.name}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                e.target.style.display = 'none';
                              }}
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-stone-300">
                              <UtensilsCrossed className="w-5 h-5" />
                            </div>
                          )}
                        </div>

                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-sm font-bold text-stone-900">{food.name}</h4>
                            <span className="px-2 py-0.2 rounded-md bg-stone-100 text-stone-600 text-[10px] font-semibold">
                              {foodCategoryLabel(food.category || 'Món chính')}
                            </span>
                            <span
                              className={`px-2 py-0.2 rounded-md text-[10px] font-bold border ${
                                food.is_available
                                  ? 'bg-stone-100 text-stone-700 border-stone-300'
                                  : 'bg-rose-50 text-rose-800 border-rose-200'
                              }`}
                            >
                              {food.is_available ? st("Available") : st("Paused")}
                            </span>
                          </div>

                          <div className="flex items-center gap-3 text-xs text-stone-500 flex-wrap">
                            <span className="inline-flex items-center gap-1 font-semibold text-[#262626]">
                              <Clock className="w-3.5 h-3.5 text-stone-400" />
                              <span>{food.prep_time_minutes || 15} {st("min")}</span>
                            </span>
                            <span className="font-mono text-[11px] text-stone-400">• #{food.id}</span>
                            {food.description && (
                              <span className="text-stone-600 line-clamp-1">{food.description}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Actions */}
                      <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                        <button
                          onClick={() => handleToggleFoodAvailability(food)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                            food.is_available
                              ? 'bg-stone-100 hover:bg-stone-200 text-stone-700'
                              : 'bg-stone-100 hover:bg-stone-200 text-stone-700'
                          }`}
                        >
                          {food.is_available ? st("Pause") : st("Resume")}
                        </button>

                        <button
                          onClick={() => handleOpenFoodModal(food)}
                          title={st("Edit dish")}
                          className="px-3 py-1.5 rounded-lg bg-white hover:bg-stone-100 border border-[#BFBFBD] text-stone-800 text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>{st("Edit")}</span>
                        </button>

                        <button
                          onClick={() => setDeleteConfirm({ type: 'food', id: food.id, name: food.name })}
                          title={st("Delete dish from catalog")}
                          className="p-1.5 rounded-lg bg-white hover:bg-rose-50 border border-[#BFBFBD] text-rose-600 transition-all cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <Pagination
                  currentPage={foodsPage}
                  totalItems={filteredFoods.length}
                  pageSize={listPageSize}
                  onPageChange={setFoodsPage}
                  itemName={st("dishes")}
                />
              </div>
            )}
          </div>
        )}

        {/* -------------------------------------------------------------
            TAB 2: DANH SÁCH THỰC ĐƠN (MENUS)
            ------------------------------------------------------------- */}
        {activeTab === 'menus' && (
          <div className="space-y-4">
            {filteredMenus.length === 0 ? (
              <div className="p-12 text-center bg-white rounded-xl border border-[#BFBFBD] text-xs text-stone-500 space-y-2">
                <BookOpen className="w-8 h-8 text-stone-300 mx-auto" />
                <p>{st("No menus yet.")}</p>
                <button
                  onClick={() => handleOpenMenuModal()}
                  className="mt-2 px-4 py-1.5 rounded-lg bg-[#262626] text-white text-xs font-bold"
                >{st("Create the first menu")}</button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {paginatedMenus.map((menu) => (
                    <div
                      key={menu.id}
                      className="bg-white rounded-xl border border-[#BFBFBD] p-5 transition-all flex flex-col justify-between space-y-4"
                    >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2.5 py-0.5 rounded-full bg-stone-100 border border-stone-300 text-stone-700 text-[10px] font-bold">
                          {st(menu.category || 'Food')}
                        </span>

                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                            menu.is_active
                              ? 'bg-stone-100 text-stone-700 border-stone-300'
                              : 'bg-stone-100 text-stone-600 border-stone-200'
                          }`}
                        >
                          {menu.is_active ? st("Active") : st("Inactive")}
                        </span>
                      </div>

                      <h4 className="text-base font-bold text-stone-900 leading-snug">{menu.name}</h4>

                      {menu.description && (
                        <p className="text-xs text-stone-600 line-clamp-2">{menu.description}</p>
                      )}

                      <div className="pt-2 flex items-center justify-between text-xs text-stone-600">
                        <span className="font-semibold">{st("Dishes in this menu:")}</span>
                        <span className="font-bold text-stone-900 bg-stone-100 px-2 py-0.5 rounded-md">
                          {menu.items?.length || 0}{st("dishes")}</span>
                      </div>
                    </div>

                    {/* Actions Bar */}
                    <div className="pt-3 border-t border-stone-100 flex items-center justify-between gap-2">
                      <button
                        onClick={() => {
                          setSelectedMenuId(menu.id);
                          setActiveTab('menu_items');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                      >
                        <span>{st("Manage dishes")}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handleToggleMenuStatus(menu)}
                          title={menu.is_active ? st("Pause menu") : st("Activate menu")}
                          className="p-1.5 rounded-xl bg-white hover:bg-stone-100 border border-stone-200 text-stone-700 transition-all cursor-pointer"
                        >
                          {menu.is_active ? <CheckCircle2 className="w-4 h-4 text-stone-700" /> : <XCircle className="w-4 h-4 text-stone-400" />}
                        </button>

                        <button
                          onClick={() => handleOpenMenuModal(menu)}
                          title={st("Edit menu")}
                          className="p-1.5 rounded-xl bg-white hover:bg-stone-100 border border-stone-200 text-stone-700 transition-all cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        <button
                          onClick={() => setDeleteConfirm({ type: 'menu', id: menu.id, name: menu.name })}
                          title={st("Delete menu")}
                          className="p-1.5 rounded-xl bg-white hover:bg-rose-50 border border-stone-200 text-rose-600 transition-all cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
                </div>
                <Pagination
                  currentPage={menusPage}
                  totalItems={filteredMenus.length}
                  pageSize={gridPageSize}
                  onPageChange={setMenusPage}
                  itemName={st("menus")}
                  className="rounded-xl border overflow-hidden"
                />
              </>
            )}
          </div>
        )}

        {/* -------------------------------------------------------------
            TAB 3: MÓN TRONG THỰC ĐƠN (MENU ITEMS)
            ------------------------------------------------------------- */}
        {activeTab === 'menu_items' && (
          <div className="space-y-4">
            {filteredMenuItems.length === 0 ? (
              <div className="p-12 text-center bg-white rounded-xl border border-[#BFBFBD] text-xs text-stone-500 space-y-2">
                <UtensilsCrossed className="w-8 h-8 text-stone-300 mx-auto" />
                <p>{st("This menu has no dishes.")}</p>
                <button
                  onClick={handleOpenAssignModal}
                  className="mt-2 px-4 py-1.5 rounded-lg bg-[#262626] text-white text-xs font-bold"
                >{st("Add a dish from the catalog")}</button>
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-[#BFBFBD] overflow-hidden">
                <div className="divide-y divide-stone-100">
                  {paginatedMenuItems.map((item, idx) => {
                    const name = item.name || item.food_item?.name || 'Món ăn';
                    const category = item.category || item.food_item?.category || 'Món chính';
                    const img = item.image_url || item.food_item?.image_url;

                    return (
                      <div
                        key={item.id}
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#FAF9F6] transition-all"
                      >
                        <div className="flex items-center gap-3">
                          {/* Thumbnail */}
                          <div className="w-14 h-14 rounded-xl bg-stone-100 overflow-hidden shrink-0 border border-stone-200 relative">
                            {img ? (
                              <img src={img} alt={name} className="w-full h-full object-cover" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-stone-300">
                                <UtensilsCrossed className="w-5 h-5" />
                              </div>
                            )}
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h4 className="text-sm font-bold text-stone-900">{name}</h4>
                              <span className="px-2 py-0.2 rounded-md bg-stone-100 text-stone-600 text-[10px] font-semibold">
                                {foodCategoryLabel(category)}
                              </span>
                              <span
                                className={`px-2 py-0.2 rounded-md text-[10px] font-bold border ${
                                  item.is_available
                                    ? 'bg-stone-100 text-stone-700 border-stone-300'
                                    : 'bg-rose-50 text-rose-800 border-rose-200'
                                }`}
                              >
                                {item.is_available ? st("Available") : st("Paused")}
                              </span>
                            </div>

                            <div className="flex items-center gap-3 text-xs text-stone-500">
                              <span className="font-bold text-[#262626] text-sm">
                                {Number(item.price || 0).toLocaleString('vi-VN')} ₫
                              </span>
                              <span>{st("• Position #")}{item.display_order || (menuItemsPage - 1) * listPageSize + idx + 1}</span>
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-2 self-end sm:self-auto">
                          <button
                            onClick={() => handleToggleMenuItemAvailability(item)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                              item.is_available
                                ? 'bg-stone-100 hover:bg-stone-200 text-stone-700'
                                : 'bg-stone-100 hover:bg-stone-200 text-stone-700'
                            }`}
                          >
                            {item.is_available ? st("Pause") : st("Resume")}
                          </button>

                          <button
                            onClick={() => handleOpenEditItemModal(item)}
                            title={st("Edit price or position")}
                            className="px-3 py-1.5 rounded-lg bg-white hover:bg-stone-100 border border-[#BFBFBD] text-stone-800 text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>{st("Edit price")}</span>
                          </button>

                          <button
                            onClick={() =>
                              setDeleteConfirm({
                                type: 'menu_item',
                                id: item.id,
                                name,
                                menuId: selectedMenuId,
                              })
                            }
                            title={st("Remove from this menu")}
                            className="p-1.5 rounded-lg bg-white hover:bg-rose-50 border border-[#BFBFBD] text-rose-600 transition-all cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <Pagination
                  currentPage={menuItemsPage}
                  totalItems={filteredMenuItems.length}
                  pageSize={listPageSize}
                  onPageChange={setMenuItemsPage}
                  itemName={st("dishes")}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* -------------------------------------------------------------
          MODAL 1: THÊM / SỬA MÓN ĂN GỐC (FOOD ITEM)
          ------------------------------------------------------------- */}
      {foodModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl border border-[#E5E1D8] shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="px-6 py-4 bg-stone-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ChefHat className="w-5 h-5 text-amber-300" />
                <h3 className="text-sm font-bold">
                  {editingFood ? st("Edit dish") : st("Add dish to catalog")}
                </h3>
              </div>
              <button
                onClick={() => setFoodModalOpen(false)}
                className="p-1 hover:bg-stone-800 rounded-lg text-stone-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveFoodItem} className="p-6 space-y-4">
              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Dish name *")}</label>
                <input
                  type="text"
                  required
                  placeholder={st("For example, Wagyu steak")}
                  value={foodForm.name}
                  onChange={(e) => setFoodForm({ ...foodForm, name: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-semibold text-stone-900 outline-none focus:border-stone-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-stone-700 block mb-1">{st("Category")}</label>
                  <select
                    value={foodForm.category}
                    onChange={(e) => setFoodForm({ ...foodForm, category: e.target.value })}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-semibold text-stone-900 outline-none"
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
                  <label className="text-xs font-bold text-stone-700 block mb-1">{st("Preparation time (minutes)")}</label>
                  <input
                    type="number"
                    min="1"
                    max="180"
                    value={foodForm.prep_time_minutes}
                    onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                    onChange={(e) => setFoodForm({ ...foodForm, prep_time_minutes: Math.max(1, Number(e.target.value) || 1) })}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-semibold text-stone-900 outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Image URL")}</label>
                <input
                  type="url"
                  placeholder="https://images.unsplash.com/..."
                  value={foodForm.image_url}
                  onChange={(e) => setFoodForm({ ...foodForm, image_url: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-medium text-stone-900 outline-none"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Description and ingredients")}</label>
                <textarea
                  rows="3"
                  placeholder={st("Enter ingredients, flavor or allergen information.")}
                  value={foodForm.description}
                  onChange={(e) => setFoodForm({ ...foodForm, description: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-medium text-stone-900 outline-none"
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
                <label htmlFor="food_avail" className="text-xs font-bold text-stone-800 cursor-pointer">{st("Available to order")}</label>
              </div>

              <div className="pt-3 border-t border-stone-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setFoodModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-stone-100 hover:bg-stone-200 text-stone-700 cursor-pointer"
                >{st("Cancel")}</button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-[#18181B] hover:bg-black text-white shadow-xs cursor-pointer"
                >
                  {editingFood ? st("Save changes") : st("Add to catalog")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------
          MODAL 2: TẠO / SỬA THỰC ĐƠN (MENU)
          ------------------------------------------------------------- */}
      {menuModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl border border-[#E5E1D8] shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="px-6 py-4 bg-stone-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-amber-300" />
                <h3 className="text-sm font-bold">
                  {editingMenu ? st("Edit menu") : st("Create menu")}
                </h3>
              </div>
              <button
                onClick={() => setMenuModalOpen(false)}
                className="p-1 hover:bg-stone-800 rounded-lg text-stone-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveMenu} className="p-6 space-y-4">
              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Menu name *")}</label>
                <input
                  type="text"
                  required
                  placeholder={st("For example, Breakfast Buffet")}
                  value={menuForm.name}
                  onChange={(e) => setMenuForm({ ...menuForm, name: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-semibold text-stone-900 outline-none focus:border-stone-500"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Menu type")}</label>
                <select
                  value={menuForm.category}
                  onChange={(e) => setMenuForm({ ...menuForm, category: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-semibold text-stone-900 outline-none"
                >
                  {MENU_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Menu description")}</label>
                <textarea
                  rows="3"
                  placeholder={st("For example, served from 06:00 to 10:00 in the main restaurant")}
                  value={menuForm.description}
                  onChange={(e) => setMenuForm({ ...menuForm, description: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-medium text-stone-900 outline-none"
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
                <label htmlFor="menu_active" className="text-xs font-bold text-stone-800 cursor-pointer">{st("Activate this menu")}</label>
              </div>

              <div className="pt-3 border-t border-stone-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMenuModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-stone-100 hover:bg-stone-200 text-stone-700 cursor-pointer"
                >{st("Cancel")}</button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-[#18181B] hover:bg-black text-white shadow-xs cursor-pointer"
                >
                  {editingMenu ? st("Save changes") : st("Create menu")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------
          MODAL 3: GÁN MÓN VÀO THỰC ĐƠN (ASSIGN FOOD TO MENU)
          ------------------------------------------------------------- */}
      {assignModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl border border-[#E5E1D8] shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="px-6 py-4 bg-stone-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Plus className="w-5 h-5 text-amber-300" />
                <h3 className="text-sm font-bold">{st("Add dish to menu:")} {currentMenu?.name}</h3>
              </div>
              <button
                onClick={() => setAssignModalOpen(false)}
                className="p-1 hover:bg-stone-800 rounded-lg text-stone-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAssignFoodToMenu} className="p-6 space-y-4">
              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Dish from catalog *")}</label>
                <select
                  required
                  value={assignForm.food_item_id}
                  onChange={(e) => setAssignForm({ ...assignForm, food_item_id: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-bold text-stone-900 outline-none"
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
                  <label className="text-xs font-bold text-stone-700 block mb-1">{st("Menu price (VND) *")}</label>
                  <input
                    type="number"
                    min="0"
                    step="1000"
                    required
                    placeholder={st("For example, 85000")}
                    value={assignForm.price}
                    onKeyDown={(e) => handleNumberInputBlockExponent(e)}
                    onChange={(e) => setAssignForm({ ...assignForm, price: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-bold text-amber-900 outline-none"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-stone-700 block mb-1">{st("Display order")}</label>
                  <input
                    type="number"
                    min="0"
                    value={assignForm.display_order}
                    onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                    onChange={(e) => setAssignForm({ ...assignForm, display_order: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-semibold text-stone-900 outline-none"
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
                <label htmlFor="assign_avail" className="text-xs font-bold text-stone-800 cursor-pointer">{st("Available to order from this menu")}</label>
              </div>

              <div className="pt-3 border-t border-stone-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAssignModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-stone-100 hover:bg-stone-200 text-stone-700 cursor-pointer"
                >{st("Cancel")}</button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-[#18181B] hover:bg-black text-white shadow-xs cursor-pointer"
                >{st("Add to menu")}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------
          MODAL 4: ĐỔI GIÁ & THỨ TỰ MÓN TRONG MENU
          ------------------------------------------------------------- */}
      {editingMenuItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl border border-[#E5E1D8] shadow-2xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="px-6 py-4 bg-stone-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <DollarSign className="w-5 h-5 text-amber-300" />
                <h3 className="text-sm font-bold">{st("Edit menu price")}</h3>
              </div>
              <button
                onClick={() => setEditingMenuItem(null)}
                className="p-1 hover:bg-stone-800 rounded-lg text-stone-300 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditMenuItem} className="p-6 space-y-4">
              <p className="text-xs font-bold text-stone-900">{st("Dish:")}<span className="text-amber-800">{editingMenuItem.name || editingMenuItem.food_item?.name}</span>
              </p>

              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Price for this menu (VND)")}</label>
                <input
                  type="number"
                  min="0"
                  step="1000"
                  required
                  value={editItemForm.price}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e)}
                  onChange={(e) => setEditItemForm({ ...editItemForm, price: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-sm font-black text-amber-900 outline-none"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-stone-700 block mb-1">{st("Display order")}</label>
                <input
                  type="number"
                  min="0"
                  value={editItemForm.display_order}
                  onKeyDown={(e) => handleNumberInputBlockExponent(e, { allowDecimal: false })}
                  onChange={(e) => setEditItemForm({ ...editItemForm, display_order: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full px-3.5 py-2 rounded-xl bg-[#FAF8F5] border border-stone-300 text-xs font-semibold text-stone-900 outline-none"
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
                <label htmlFor="edit_avail" className="text-xs font-bold text-stone-800 cursor-pointer">{st("Available to order from this menu")}</label>
              </div>

              <div className="pt-3 border-t border-stone-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingMenuItem(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-stone-100 hover:bg-stone-200 text-stone-700 cursor-pointer"
                >{st("Cancel")}</button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-[#18181B] hover:bg-black text-white shadow-xs cursor-pointer"
                >{st("Save price")}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* -------------------------------------------------------------
          MODAL 5: XÁC NHẬN XÓA / GỠ MÓN (CONFIRM DELETE / REMOVE)
          ------------------------------------------------------------- */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-3xl border border-[#E5E1D8] shadow-2xl w-full max-w-sm overflow-hidden p-6 space-y-4">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="w-10 h-10 rounded-2xl bg-rose-100 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5 text-rose-700" />
              </div>
              <h3 className="text-sm font-bold text-stone-900">
                {deleteConfirm.type === 'menu_item' ? st("Remove dish from menu") : st("Confirm deletion")}
              </h3>
            </div>

            <p className="text-xs text-stone-600 leading-relaxed">
              {deleteConfirm.type === 'menu_item' ? (
                <>{st("Remove {0} from this menu?", deleteConfirm.name)}
                  <span className="block mt-1 text-stone-700 font-medium">{st("The dish will remain in the catalog.")}</span>
                </>
              ) : (
                <>{st("Delete {0}?", deleteConfirm.name)}{' '}
                  {deleteConfirm.type === 'food' && st("This permanently deletes the dish from the catalog and removes it from all menus.")}
                  {deleteConfirm.type === 'menu' && st("The menu will be deleted. Its dishes remain in the catalog.")}
                </>
              )}
            </p>

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                onClick={() => setDeleteConfirm(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-stone-100 hover:bg-stone-200 text-stone-700 cursor-pointer"
              >{st("Cancel")}</button>
              <button
                onClick={() => {
                  if (deleteConfirm.type === 'food') handleDeleteFoodItem(deleteConfirm.id);
                  if (deleteConfirm.type === 'menu') handleDeleteMenu(deleteConfirm.id);
                  if (deleteConfirm.type === 'menu_item') handleRemoveItemFromMenu(deleteConfirm.id);
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs cursor-pointer"
              >
                {deleteConfirm.type === 'menu_item' ? st("Remove from menu") : st("Delete")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
