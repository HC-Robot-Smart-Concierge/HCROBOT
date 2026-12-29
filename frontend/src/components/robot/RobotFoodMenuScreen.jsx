import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  ShoppingBag,
  X,
  Plus,
  Minus,
  Trash2,
  ArrowLeft,
  CheckCircle2,
  Utensils,
  Clock,
  Sparkles,
  Info,
  ChefHat,
  Edit3,
  Home,
} from 'lucide-react';
import { createRoomServiceOrder } from '../../services/operationsApi';
import { createKioskSessionId } from '../../utils/kioskSessionId';
import { RoomPinModal } from './RoomPinModal';

export const INITIAL_MENU_CATEGORIES = [
  { id: 'appetizers', name: 'Khai vị & Ăn nhẹ', nameEn: 'Appetizers & Snacks', icon: '' },
  { id: 'soups_porridge', name: 'Súp & Cháo', nameEn: 'Soups & Porridge', icon: '' },
  { id: 'salads', name: 'Salad & Gỏi', nameEn: 'Salads', icon: '' },
  { id: 'mains', name: 'Món chính', nameEn: 'Main Dishes', icon: '' },
  { id: 'seafood', name: 'Hải sản', nameEn: 'Seafood', icon: '' },
  { id: 'noodles_rice', name: 'Mì – Cơm – Pasta', nameEn: 'Noodles, Rice & Pasta', icon: '' },
  { id: 'hotpot', name: 'Lẩu', nameEn: 'Hotpot', icon: '' },
  { id: 'sides_veggies', name: 'Rau & Món thêm', nameEn: 'Sides & Vegetables', icon: '' },
  { id: 'desserts', name: 'Trái cây & Tráng miệng', nameEn: 'Desserts & Fruits', icon: '' },
  { id: 'drinks', name: 'Đồ uống', nameEn: 'Beverages', icon: '' },
];

export const INITIAL_FOOD_ITEMS = [
  // 1. Khai vị & Ăn nhẹ (Menu 2)
  {
    id: 'APP-01',
    name: 'Sake chiên giòn',
    category: 'appetizers',
    price: 65000,
    portion: '1 đĩa',
    badge: 'Giòn rụm',
    prep_time: 10,
    description: 'Trái sake thái lát chiên vàng giòn rụm, bùi béo tự nhiên, chấm tương ớt hoặc sốt mayonnaise.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/54/Vegetable_Tempura_-_Siam_Siam_2024-07-31.jpg/500px-Vegetable_Tempura_-_Siam_Siam_2024-07-31.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'APP-02',
    name: 'Khoai tây chiên',
    category: 'appetizers',
    price: 55000,
    portion: '1 phần',
    badge: 'Phổ biến',
    prep_time: 8,
    description: 'Khoai tây cọng chiên vàng giòn thơm phức, rắc chút muối tiêu nhẹ bùi ngậy.',
    image_url: 'https://images.unsplash.com/photo-1541592106381-b31e9677c0e5?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'APP-03',
    name: 'Chả ram tôm thịt',
    category: 'appetizers',
    price: 85000,
    portion: 'Đĩa 8 cuốn',
    badge: 'Đặc sản',
    prep_time: 12,
    description: 'Chả ram giòn rụm cuộn tôm đất tươi và thịt băm đậm đà, ăn kèm rau sống và nước mắm chua ngọt.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/ce/DFC_2191_vietnamese_spring_rolls_on_a_cooling_rack_%2854849339806%29.jpg/500px-DFC_2191_vietnamese_spring_rolls_on_a_cooling_rack_%2854849339806%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'APP-04',
    name: 'Chả giò hải sản',
    category: 'appetizers',
    price: 89000,
    portion: 'Đĩa 6 cuốn',
    badge: 'Bán chạy',
    prep_time: 12,
    description: 'Vỏ rế giòn tan bọc nhân tôm mực hải sản tươi ngon quyện sốt béo thơm lừng.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/51/Vietnamese_fried_spring_rolls_in_Ho_Chi_Minh_City%2C_Vietnam.jpg/500px-Vietnamese_fried_spring_rolls_in_Ho_Chi_Minh_City%2C_Vietnam.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'APP-05',
    name: 'Đậu hũ các loại',
    category: 'appetizers',
    price: 59000,
    portion: '1 đĩa',
    badge: 'Thanh đạm',
    prep_time: 10,
    description: 'Đậu hũ non chiên giòn rắc chà bông hoặc mỡ hành, lớp vỏ giòn rụm nhân mềm mịn béo ngậy.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f3/Agedashi_tofu%2C_fried_tofu_with_broth.jpg/500px-Agedashi_tofu%2C_fried_tofu_with_broth.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },

  // 2. Súp & Cháo (Menu 2)
  {
    id: 'SOUP-01',
    name: 'Súp hải sản',
    category: 'soups_porridge',
    price: 69000,
    portion: '1 thố',
    badge: 'Bổ dưỡng',
    prep_time: 10,
    description: 'Nước súp thanh ngọt hầm từ tôm sú, mực tươi, trứng cút và nấm tuyết sánh mịn.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/1c/Seafood_chowder_with_pieces_of_fish.JPG/500px-Seafood_chowder_with_pieces_of_fish.JPG?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SOUP-02',
    name: 'Súp kem bí đỏ',
    category: 'soups_porridge',
    price: 59000,
    portion: '1 thố',
    badge: 'Béo mịn',
    prep_time: 10,
    description: 'Bí đỏ Nhật hấp chín xay nhuyễn cùng kem tươi béo ngậy, phủ hạt bí rang giòn thơm lừng.',
    image_url: 'https://images.unsplash.com/photo-1476718406336-bb5a9690ee2a?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SOUP-03',
    name: 'Súp bắp kem tôm',
    category: 'soups_porridge',
    price: 65000,
    portion: '1 thố',
    badge: 'Đặc sắc',
    prep_time: 10,
    description: 'Bắp ngọt Mỹ nấu cùng thịt tôm tươi cắt hạt lựu và kem sữa sánh mịn ấm bụng.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e1/Vegan_Garden_Corn_Chowder_with_Chives_%28cropped%29.jpg/500px-Vegan_Garden_Corn_Chowder_with_Chives_%28cropped%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SOUP-04',
    name: 'Súp bắp thanh cua',
    category: 'soups_porridge',
    price: 65000,
    portion: '1 thố',
    badge: 'Yêu thích',
    prep_time: 10,
    description: 'Súp trứng sánh vàng kết hợp bắp ngọt và thanh cua Nhật xé sợi thơm ngon dễ ăn.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/9b/She-Crab_Soup.jpg/500px-She-Crab_Soup.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'PORR-01',
    name: 'Cháo hải sản',
    category: 'soups_porridge',
    price: 79000,
    portion: '1 tô lớn',
    badge: 'Nóng hổi',
    prep_time: 15,
    description: 'Cháo trắng ninh nhừ sánh đặc nấu cùng tôm, mực, nghêu và hành ngò tiêu cay nồng.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/72/Cantonese_seafood_congee_at_home.jpg/500px-Cantonese_seafood_congee_at_home.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'PORR-02',
    name: 'Cháo bò bằm',
    category: 'soups_porridge',
    price: 69000,
    portion: '1 tô lớn',
    badge: 'Dinh dưỡng',
    prep_time: 12,
    description: 'Thịt bò tươi bằm nhuyễn xào thơm gừng tỏi nấu cùng gạo rang nở bung thơm bùi ấm bụng.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/19/Chicken_congee_at_Psar_Chaa_Market_in_Siem_Reap%2C_Cambodia.jpg/500px-Chicken_congee_at_Psar_Chaa_Market_in_Siem_Reap%2C_Cambodia.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },

  // 3. Salad & Gỏi (Menu 2)
  {
    id: 'SALAD-01',
    name: 'Gỏi hải sản',
    category: 'salads',
    price: 119000,
    portion: '1 đĩa',
    badge: 'Khai vị',
    prep_time: 12,
    description: 'Tôm sú, mực lá trộn cùng ngó sen, cà rốt chua ngọt, đậu phộng và bánh phồng tôm.',
    image_url: 'https://images.unsplash.com/photo-1540420773420-3366772f4999?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SALAD-02',
    name: 'Gỏi bò bóp thấu',
    category: 'salads',
    price: 129000,
    portion: '1 đĩa',
    badge: 'Đậm đà',
    prep_time: 12,
    description: 'Bắp bò tái chanh trộn khế chua, chuối chát, hành tây và mè rang thơm phức kích thích vị giác.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b0/Steak_salad_-_Massachusetts.jpg/500px-Steak_salad_-_Massachusetts.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SALAD-03',
    name: 'Gỏi sứa',
    category: 'salads',
    price: 99000,
    portion: '1 đĩa',
    badge: 'Giòn sần sật',
    prep_time: 10,
    description: 'Sứa biển giòn sần sật trộn dưa leo, rau răm, nước mắm gừng ớt chua ngọt đặc trưng miền biển.',
    image_url: 'https://images.unsplash.com/photo-1551248429-40975aa4de74?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SALAD-04',
    name: 'Salad cá ngừ',
    category: 'salads',
    price: 89000,
    portion: '1 đĩa',
    badge: 'Healthy',
    prep_time: 10,
    description: 'Cá ngừ sốt ngâm ô-liu trộn rau mầm, cà chua bi, xà lách giòn và sốt mè rang béo ngậy.',
    image_url: 'https://images.unsplash.com/photo-1512621776951-a57141f2eefd?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SALAD-05',
    name: 'Salad trứng',
    category: 'salads',
    price: 69000,
    portion: '1 đĩa',
    badge: 'Tươi mát',
    prep_time: 8,
    description: 'Trứng gà luộc lòng đào xếp trên nền xà lách xanh mướt, dưa leo và sốt mayonnaise thơm lừng.',
    image_url: 'https://upload.wikimedia.org/wikipedia/commons/4/4a/Power_protein_salad_bowl.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail_unscaled',
  },
  {
    id: 'SALAD-06',
    name: 'Salad phô mai Ý',
    category: 'salads',
    price: 109000,
    portion: '1 đĩa',
    badge: 'Chuẩn Âu',
    prep_time: 10,
    description: 'Cà chua bi tươi mọng kết hợp phô mai Mozzarella mềm béo, lá húng tây và dầu ô-liu nguyên chất.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/bf/Mozzarella_and_cheese_salad_in_the_savour_cafe.jpg/500px-Mozzarella_and_cheese_salad_in_the_savour_cafe.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },

  // 4. Món chính (Menu 2)
  {
    id: 'MAIN-01',
    name: 'Bò nướng sốt nấm / tiêu',
    category: 'mains',
    price: 189000,
    portion: 'Phần 200g',
    badge: 'Đặc trưng',
    prep_time: 18,
    description: 'Thăn bò Mỹ thượng hạng nướng xém cạnh mọng nước, quyện sốt tiêu đen Phú Quốc hoặc sốt nấm béo ngậy.',
    image_url: 'https://images.unsplash.com/photo-1558030006-450675393462?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'MAIN-02',
    name: 'Sườn cừu nướng',
    category: 'mains',
    price: 239000,
    portion: '3 dẻ sườn',
    badge: 'Cao cấp',
    prep_time: 20,
    description: 'Sườn cừu Úc ướp lá hương thảo và tỏi nướng vừa chín tới, mềm ngọt không ngấy ăn kèm khoai tây nghiền.',
    image_url: 'https://images.unsplash.com/photo-1544025162-d76694265947?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'MAIN-03',
    name: 'Thăn heo sốt maple',
    category: 'mains',
    price: 149000,
    portion: 'Phần 200g',
    badge: 'Mới',
    prep_time: 15,
    description: 'Thăn heo áp chảo mềm mại quyện sốt siro lá phong ngọt dịu và sốt mù tạt vàng tinh tế.',
    image_url: 'https://images.unsplash.com/photo-1432139555190-58524dae6a55?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'MAIN-04',
    name: 'Gà nướng muối ớt',
    category: 'mains',
    price: 159000,
    portion: 'Nửa con',
    badge: 'Cay nồng',
    prep_time: 20,
    description: 'Gà ta thả vườn ướp muối hột ớt hiểm nướng than hoa, da giòn thơm thịt săn chắc ngọt lịm.',
    image_url: 'https://images.unsplash.com/photo-1598515214211-89d3c73ae83b?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'MAIN-05',
    name: 'Gà chiên mắm',
    category: 'mains',
    price: 139000,
    portion: '1 đĩa',
    badge: 'Đậm vị',
    prep_time: 15,
    description: 'Cánh và đùi gà chiên vàng ươm đảo qua sốt nước mắm tỏi ớt kẹo ngọt bóng bẩy hao cơm.',
    image_url: 'https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'MAIN-06',
    name: 'Gà hấp / xóc muối',
    category: 'mains',
    price: 159000,
    portion: 'Nửa con',
    badge: 'Truyền thống',
    prep_time: 18,
    description: 'Gà hấp lá chanh thơm lừng xóc muối tiêu ớt sả, giữ trọn vị ngọt nguyên bản thịt gà quê.',
    image_url: 'https://images.unsplash.com/photo-1501200291289-c5a76c232e5f?w=500&auto=format&fit=crop&q=80',
  },

  // 5. Hải sản (Menu 2)
  {
    id: 'SEA-01',
    name: 'Tôm sú sốt trứng muối',
    category: 'seafood',
    price: 179000,
    portion: 'Phần 300g',
    badge: 'Bán chạy',
    prep_time: 15,
    description: 'Tôm sú tươi chiên giòn áo lớp sốt trứng muối béo bùi, vàng óng ánh thơm ngào ngạt.',
    image_url: 'https://images.unsplash.com/photo-1559742811-822873691df8?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SEA-02',
    name: 'Tôm sú nướng / hấp',
    category: 'seafood',
    price: 169000,
    portion: 'Phần 300g',
    badge: 'Tươi sống',
    prep_time: 12,
    description: 'Tôm sú biển nướng muối ớt hoặc hấp nước dừa ngọt thơm chắc nịch chấm muối tiêu chanh.',
    image_url: 'https://images.unsplash.com/photo-1565680018434-b513d5e5fd47?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SEA-03',
    name: 'Tôm đất cháy tỏi',
    category: 'seafood',
    price: 149000,
    portion: 'Đĩa 250g',
    badge: 'Thơm lừng',
    prep_time: 12,
    description: 'Tôm đất vỏ mỏng ngọt thịt đảo giòn rụm cùng tỏi phi vàng thơm nức mũi.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f4/Prawns_in_garlic_butter_-_Taupo%2C_New_Zealand.jpg/500px-Prawns_in_garlic_butter_-_Taupo%2C_New_Zealand.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SEA-04',
    name: 'Mực ống nướng / hấp',
    category: 'seafood',
    price: 169000,
    portion: 'Con lớn 350g',
    badge: 'Đậm đà',
    prep_time: 15,
    description: 'Mực ống tươi câu trong ngày nướng sa tế cay hoặc hấp hành gừng giòn sần sật.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/0/04/Grilled_calamari%2C_Jax_Inn%2C_Northern_Blvd.jpg/500px-Grilled_calamari%2C_Jax_Inn%2C_Northern_Blvd.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SEA-05',
    name: 'Mực lá nướng / hấp',
    category: 'seafood',
    price: 189000,
    portion: 'Con lớn 400g',
    badge: 'Tuyệt hảo',
    prep_time: 15,
    description: 'Mực lá dày cơm nướng muối ớt xanh hoặc hấp cuốn bánh tráng rau rừng.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7e/Seafood_in_Spain_-_Gran_Canaria_grilled_fish_and_seafood_plate.jpg/500px-Seafood_in_Spain_-_Gran_Canaria_grilled_fish_and_seafood_plate.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SEA-06',
    name: 'Mực cơm các món',
    category: 'seafood',
    price: 139000,
    portion: '1 đĩa',
    badge: 'Đặc sản biển',
    prep_time: 12,
    description: 'Mực cơm chiên mắm hoặc xào dưa chua, thịt mềm ngọt đầy ắp trứng béo bùi.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/95/Fried_squid_rings_calamari_served_with_lemon_wedges_and_dipping_sauce.jpg/500px-Fried_squid_rings_calamari_served_with_lemon_wedges_and_dipping_sauce.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SEA-07',
    name: 'Cá mú, cá bớp các món',
    category: 'seafood',
    price: 219000,
    portion: 'Thố / Đĩa',
    badge: 'Thượng hạng',
    prep_time: 18,
    description: 'Cá mú hấp xì dầu hành gừng hoặc cá bớp nướng muối ớt thịt trắng nõn béo ngọt.',
    image_url: 'https://images.unsplash.com/photo-1519708227418-c8fd9a32b7a2?w=500&auto=format&fit=crop&q=80',
  },

  // 6. Mì – Cơm – Pasta (Menu 2)
  {
    id: 'NOODLE-01',
    name: 'Mì Ý sốt thịt bò',
    category: 'noodles_rice',
    price: 119000,
    portion: '1 đĩa',
    badge: 'Bolognese',
    prep_time: 15,
    description: 'Sợi mì Ý dai ngon ngập tràn sốt Bolognese thịt bò bằm hầm cà chua và phô mai Parmesan.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/4/47/Liat_Portal_for_Foodie_Disorder_-_Spaghetti_Bolognese_with_peas_and_broccoli.jpg/500px-Liat_Portal_for_Foodie_Disorder_-_Spaghetti_Bolognese_with_peas_and_broccoli.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'NOODLE-02',
    name: 'Mì Ý hải sản',
    category: 'noodles_rice',
    price: 139000,
    portion: '1 đĩa',
    badge: 'Hải sản',
    prep_time: 15,
    description: 'Mì Ý kết hợp tôm sú, mực tươi sốt kem tỏi thơm lừng hoặc sốt cà chua thảo mộc.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/6/67/Liat_Portal_for_Foodie_Disorder_-_Seafood_pasta_with_calamari_and_shrimp_in_tomato_cream_sauce.jpg/500px-Liat_Portal_for_Foodie_Disorder_-_Seafood_pasta_with_calamari_and_shrimp_in_tomato_cream_sauce.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'NOODLE-03',
    name: 'Mì xào hải sản',
    category: 'noodles_rice',
    price: 109000,
    portion: '1 đĩa lớn',
    badge: 'Đậm đà',
    prep_time: 12,
    description: 'Mì trứng vàng óng xào tôm, mực, cải thìa giòn giòn cùng nước sốt dầu hào đậm đà.',
    image_url: 'https://images.unsplash.com/photo-1585032226651-759b368d7246?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'NOODLE-04',
    name: 'Mì xào bò',
    category: 'noodles_rice',
    price: 99000,
    portion: '1 đĩa lớn',
    badge: 'Quen thuộc',
    prep_time: 12,
    description: 'Bò bắp hoa mềm ngọt xào lửa lớn cùng mì trứng, giá đỗ, cần tây và ớt sừng thơm phức.',
    image_url: 'https://images.unsplash.com/photo-1551183053-bf91a1d81141?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'RICE-01',
    name: 'Cơm chiên hải sản',
    category: 'noodles_rice',
    price: 99000,
    portion: '1 thố',
    badge: 'Bán chạy',
    prep_time: 12,
    description: 'Hạt cơm tơi vàng óng chiên cùng tôm, mực, đậu Hà Lan và cà rốt giòn ngọt.',
    image_url: 'https://images.unsplash.com/photo-1603133872878-684f208fb84b?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'RICE-02',
    name: 'Cơm chiên Dương Châu',
    category: 'noodles_rice',
    price: 89000,
    portion: '1 thố',
    badge: 'Cổ điển',
    prep_time: 12,
    description: 'Cơm chiên xá xíu, lạp xưởng, tôm khô, trứng gà và đậu que sắc màu bắt mắt.',
    image_url: 'https://images.unsplash.com/photo-1512058564366-18510be2db19?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'RICE-03',
    name: 'Cơm chiên trứng, cá mặn',
    category: 'noodles_rice',
    price: 89000,
    portion: '1 thố',
    badge: 'Đặc sản',
    prep_time: 12,
    description: 'Cơm chiên khô giòn rụm hòa quyện vị mặn mòi đặc trưng của cá thu mặn và hành phi thơm lừng.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/30/Fried_rice_with_chicken_and_egg.jpg/500px-Fried_rice_with_chicken_and_egg.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },

  // 7. Lẩu (Menu 2 - Thay thế Lẩu 2 & 4 ngăn)
  {
    id: 'HOTPOT-01',
    name: 'Lẩu Thái',
    category: 'hotpot',
    price: 269000,
    portion: 'Nồi 2-3 người',
    badge: 'Bán chạy',
    prep_time: 15,
    description: 'Nước lẩu Tomyum chua thanh sả chanh, cay nồng lá chúc, kèm tôm mực và rau nấm tươi.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7c/Tom_Yum_with_Clear_Soup.jpg/500px-Tom_Yum_with_Clear_Soup.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'HOTPOT-02',
    name: 'Lẩu hải sản',
    category: 'hotpot',
    price: 289000,
    portion: 'Nồi 2-3 người',
    badge: 'Hải sản tươi',
    prep_time: 15,
    description: 'Nước dùng ngọt thanh từ xương hầm, đĩa hải sản ngập tràn tôm sú, mực lá, cá bớp, nghêu.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/8/81/Hot_pot_2.jpg/500px-Hot_pot_2.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'HOTPOT-03',
    name: 'Lẩu gà lá giang',
    category: 'hotpot',
    price: 249000,
    portion: 'Nồi 2-3 người',
    badge: 'Dân dã',
    prep_time: 15,
    description: 'Thịt gà ta săn chắc nấu cùng lá giang chua dịu thanh nhiệt, ớt xiêm xanh cay thơm.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7a/Chicken_Soup_with_Carrot_and_Fresh_Coriander.jpg/500px-Chicken_Soup_with_Carrot_and_Fresh_Coriander.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'HOTPOT-04',
    name: 'Lẩu nấm gà kiểu Pháp',
    category: 'hotpot',
    price: 279000,
    portion: 'Nồi 2-3 người',
    badge: 'Độc đáo',
    prep_time: 18,
    description: 'Gà thả vườn kết hợp các loại nấm quý, nước dùng rượu vang trắng và bơ tỏi thơm lừng kiểu Pháp.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d4/Wonton_chicken_with_pak_choi_and_mushrooms_tofu_soup_at_home.jpg/500px-Wonton_chicken_with_pak_choi_and_mushrooms_tofu_soup_at_home.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'HOTPOT-05',
    name: 'Lẩu chua cá mú',
    category: 'hotpot',
    price: 299000,
    portion: 'Nồi 2-3 người',
    badge: 'Thượng hạng',
    prep_time: 18,
    description: 'Cá mú tươi sống béo ngọt, nước dùng me chua cay, bạc hà, cà chua, đậu bắp tươi ngon.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6d/Canh_chua_%C4%90%C3%B4ng_H%C3%A0.jpg/500px-Canh_chua_%C4%90%C3%B4ng_H%C3%A0.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'HOTPOT-06',
    name: 'Lẩu bò nấu nấm',
    category: 'hotpot',
    price: 279000,
    portion: 'Nồi 2-3 người',
    badge: 'Bổ dưỡng',
    prep_time: 15,
    description: 'Bắp bò Mỹ và gân bò mềm giòn, hầm cùng nấm đông cô, nấm đùi gà ngọt thanh tự nhiên.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fb/Shabu_Shabu_photo_Don_Ramey_Logan.jpg/500px-Shabu_Shabu_photo_Don_Ramey_Logan.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },

  // 8. Rau & Món thêm (Menu 2)
  {
    id: 'SIDE-01',
    name: 'Rau thập cẩm luộc',
    category: 'sides_veggies',
    price: 49000,
    portion: '1 đĩa',
    badge: 'Thanh đạm',
    prep_time: 8,
    description: 'Bông cải xanh, bắp non, cà rốt, su su luộc giòn ngọt chấm kho quẹt đậm đà.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/d/db/Steamed_broccoli_and_red_cabbage_-_Col_roja_y_br%C3%A9col_al_vapor_%284817782946%29.jpg/500px-Steamed_broccoli_and_red_cabbage_-_Col_roja_y_br%C3%A9col_al_vapor_%284817782946%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SIDE-02',
    name: 'Rau xào tỏi các loại',
    category: 'sides_veggies',
    price: 45000,
    portion: '1 đĩa',
    badge: 'Xào tỏi',
    prep_time: 8,
    description: 'Rau muống hoặc cải thìa non xào tỏi hoa lửa lớn xanh mướt giòn sần sật.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/8/88/Stir_Fried_Morning_Glory_with_Salted_Bean_Curd_Sauce_in_Chilli_-_Good_Friends_2023-09-06.jpg/500px-Stir_Fried_Morning_Glory_with_Salted_Bean_Curd_Sauce_in_Chilli_-_Good_Friends_2023-09-06.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SIDE-03',
    name: 'Nấm các loại',
    category: 'sides_veggies',
    price: 55000,
    portion: 'Đĩa 200g',
    badge: 'Ăn kèm',
    prep_time: 5,
    description: 'Nấm kim châm, nấm đùi gà, nấm linh chi tươi mát nhúng lẩu hoặc ăn kèm.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/59/Baby_bella_mushrooms_being_saut%C3%A9ed.jpg/500px-Baby_bella_mushrooms_being_saut%C3%A9ed.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'SIDE-04',
    name: 'Cơm trắng',
    category: 'sides_veggies',
    price: 15000,
    portion: '1 tô / bát',
    badge: 'Cơm dẻo',
    prep_time: 3,
    description: 'Cơm gạo dẻo thơm ST25 nấu mới nóng hổi hạt tơi ngọt bùi.',
    image_url: 'https://images.unsplash.com/photo-1516684732162-798a0062be99?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SIDE-05',
    name: 'Bún, bánh mì, bánh tráng',
    category: 'sides_veggies',
    price: 20000,
    portion: '1 phần',
    badge: 'Tinh bột',
    prep_time: 3,
    description: 'Bún tươi sợi nhỏ, bánh mì giòn rụm hoặc bánh tráng dẻo ăn kèm lẩu và món nướng.',
    image_url: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'SIDE-06',
    name: 'Món gọi thêm khác',
    category: 'sides_veggies',
    price: 35000,
    portion: '1 phần',
    badge: 'Gọi thêm',
    prep_time: 5,
    description: 'Trứng gà ta, đậu hũ tươi hoặc nước lẩu châm thêm theo yêu cầu quý khách.',
    image_url: 'https://images.unsplash.com/photo-1496116218417-1a781b1c416c?w=500&auto=format&fit=crop&q=80',
  },

  // 9. Trái cây & Tráng miệng (Menu 2)
  {
    id: 'DESSERT-01',
    name: 'Trái cây tươi theo mùa',
    category: 'desserts',
    price: 65000,
    portion: 'Đĩa thập cẩm',
    badge: 'Tươi mát',
    prep_time: 5,
    description: 'Dưa hấu, thanh long, dứa, ổi mọng nước gọt sẵn ướp lạnh ngọt thanh giải nhiệt.',
    image_url: 'https://images.unsplash.com/photo-1619566636858-adf3ef46400b?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'DESSERT-02',
    name: 'Món tráng miệng hấp dẫn',
    category: 'desserts',
    price: 45000,
    portion: '1 chén / hũ',
    badge: 'Ngọt ngào',
    prep_time: 5,
    description: 'Chè hạt sen nhãn nhục thanh mát hoặc bánh flan caramel mềm mịn béo ngậy.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/19/Desserts_from_Sunshine_Seasons_-_Strawberry_Shortcake%2C_Chocolate_Mousse_Cake_and_Key_Lime_Pie.jpg/500px-Desserts_from_Sunshine_Seasons_-_Strawberry_Shortcake%2C_Chocolate_Mousse_Cake_and_Key_Lime_Pie.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'DESSERT-03',
    name: 'Bánh Tiramisu Ý Cổ Điển',
    category: 'desserts',
    price: 95000,
    portion: '1 phần',
    badge: 'Best Seller',
    prep_time: 5,
    description: 'Bánh quy Ladyfinger nhúng espresso đậm đặc, kem Mascarpone và bột cacao Valrhona.',
    image_url: 'https://images.unsplash.com/photo-1571877227200-a0d98ea607e9?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'DESSERT-04',
    name: 'Panna Cotta Sốt Dâu Rừng',
    category: 'desserts',
    price: 85000,
    portion: '1 hũ',
    badge: 'Tráng miệng',
    prep_time: 5,
    description: 'Thạch kem sữa mềm mịn béo ngậy ăn kèm sốt dâu rừng chua ngọt thanh mát.',
    image_url: 'https://images.unsplash.com/photo-1488477181946-6428a0291777?w=500&auto=format&fit=crop&q=80',
  },

  // 10. Đồ uống (Menu 2)
  {
    id: 'DRINK-01',
    name: 'Nước suối tinh khiết',
    category: 'drinks',
    price: 20000,
    portion: 'Chai 500ml',
    badge: 'Tinh khiết',
    prep_time: 2,
    description: 'Nước khoáng thiên nhiên ướp lạnh sảng khoái mát lành.',
    image_url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/9/94/Acqua_Panna_mineral_water_in_a_glass_bottle_-_20140408.jpg/500px-Acqua_Panna_mineral_water_in_a_glass_bottle_-_20140408.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail',
  },
  {
    id: 'DRINK-02',
    name: 'Nước ép trái cây tươi',
    category: 'drinks',
    price: 55000,
    portion: 'Ly 400ml',
    badge: 'Vitamin',
    prep_time: 5,
    description: 'Nước ép cam, dưa hấu, dứa hoặc cóc tươi nguyên chất 100% không thêm đường.',
    image_url: 'https://images.unsplash.com/photo-1613478223719-2ab802602423?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'DRINK-03',
    name: 'Nước ngọt các loại',
    category: 'drinks',
    price: 25000,
    portion: 'Lon 330ml',
    badge: 'Giải khát',
    prep_time: 2,
    description: 'Coca-Cola, 7Up, Pepsi, Mirinda, Soda chanh ướp lạnh kèm đá viên.',
    image_url: 'https://images.unsplash.com/photo-1622483767028-3f66f32aef97?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'DRINK-04',
    name: 'Bia, rượu (theo menu)',
    category: 'drinks',
    price: 40000,
    portion: 'Chai / Lon',
    badge: 'Ướp lạnh',
    prep_time: 2,
    description: 'Bia Tiger, Heineken, Sài Gòn Special hoặc vang tuyển chọn ướp đá lạnh sảng khoái.',
    image_url: 'https://images.unsplash.com/photo-1608270586620-248524c67de9?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'DRINK-05',
    name: 'Cà Phê Muối Cố Đô',
    category: 'drinks',
    price: 65000,
    portion: 'Ly 350ml',
    badge: 'Yêu thích',
    prep_time: 5,
    description: 'Cà phê pha phin truyền thống phủ lớp kem muối béo mặn thơm ngậy khó cưỡng.',
    image_url: 'https://images.unsplash.com/photo-1517701550927-30cf4ba1dba5?w=500&auto=format&fit=crop&q=80',
  },
  {
    id: 'DRINK-06',
    name: 'Cà Phê Sữa Đá Sài Gòn',
    category: 'drinks',
    price: 55000,
    portion: 'Ly 350ml',
    badge: 'Truyền thống',
    prep_time: 5,
    description: 'Robusta Buôn Ma Thuột rang mộc pha phin cùng sữa đặc đậm đà sảng khoái.',
    image_url: 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=500&auto=format&fit=crop&q=80',
  },
];

export const formatCurrency = (amount) => {
  return new Intl.NumberFormat('vi-VN').format(amount || 0);
};

const FOOD_ITEM_EN_BY_ID = {
  'APP-01': { nameEn: 'Crispy Fried Breadfruit', badgeEn: 'Crispy', descriptionEn: 'Golden fried breadfruit slices, naturally nutty and rich, served with chili sauce or mayonnaise.' },
  'APP-02': { nameEn: 'French Fries', badgeEn: 'Popular', descriptionEn: 'Crispy golden potato fries lightly seasoned with salt and black pepper.' },
  'APP-03': { nameEn: 'Shrimp & Pork Spring Rolls', badgeEn: 'Specialty', descriptionEn: 'Crispy rolls stuffed with fresh shrimp and minced pork, served with herbs and sweet-sour fish sauce.' },
  'APP-04': { nameEn: 'Crispy Seafood Net Rolls', badgeEn: 'Bestseller', descriptionEn: 'Delicate crispy net pastry filled with fresh shrimp, squid, and creamy savory sauce.' },
  'APP-05': { nameEn: 'Crispy Silken Tofu', badgeEn: 'Light', descriptionEn: 'Golden fried silken tofu topped with pork floss or scallion oil, crispy outside and tender inside.' },
  'SOUP-01': { nameEn: 'Seafood Soup', badgeEn: 'Nourishing', descriptionEn: 'Delicate broth simmered with tiger prawns, fresh squid, quail eggs, and snow fungus.' },
  'SOUP-02': { nameEn: 'Creamy Pumpkin Soup', badgeEn: 'Velvety', descriptionEn: 'Steamed Japanese pumpkin blended smooth with fresh cream and topped with roasted pumpkin seeds.' },
  'SOUP-03': { nameEn: 'Creamy Corn & Shrimp Soup', badgeEn: 'Signature', descriptionEn: 'Sweet corn cooked with diced fresh shrimp and rich creamy milk broth.' },
  'SOUP-04': { nameEn: 'Sweet Corn & Crab Stick Soup', badgeEn: 'Favorite', descriptionEn: 'Silky egg drop soup with sweet corn and shredded Japanese crab sticks.' },
  'PORR-01': { nameEn: 'Seafood Rice Porridge', badgeEn: 'Warm & Fresh', descriptionEn: 'Slow-simmered rice porridge with shrimp, squid, clams, scallions, and cracked black pepper.' },
  'PORR-02': { nameEn: 'Minced Beef Porridge', badgeEn: 'Hearty', descriptionEn: 'Tender minced beef sautéed with ginger and garlic in fragrant roasted-rice porridge.' },
  'SALAD-01': { nameEn: 'Lotus Stem & Seafood Salad', badgeEn: 'Appetizer', descriptionEn: 'Tiger prawns and squid tossed with crisp lotus stems, carrots, peanuts, and prawn crackers.' },
  'SALAD-02': { nameEn: 'Vietnamese Marinated Beef Salad', badgeEn: 'Savory', descriptionEn: 'Lime-cured beef shank tossed with starfruit, herbs, onions, and toasted sesame seeds.' },
  'SALAD-03': { nameEn: 'Crunchy Jellyfish Salad', badgeEn: 'Crisp', descriptionEn: 'Crisp sea jellyfish tossed with cucumber, Vietnamese herbs, and ginger-chili dressing.' },
  'SALAD-04': { nameEn: 'Tuna Garden Salad', badgeEn: 'Healthy', descriptionEn: 'Olive-marinated tuna with microgreens, cherry tomatoes, crisp lettuce, and roasted sesame dressing.' },
  'SALAD-05': { nameEn: 'Soft-Boiled Egg Salad', badgeEn: 'Fresh', descriptionEn: 'Soft-boiled farm eggs over crisp green lettuce, cucumber, and creamy mayonnaise.' },
  'SALAD-06': { nameEn: 'Italian Caprese Mozzarella Salad', badgeEn: 'Western', descriptionEn: 'Ripe cherry tomatoes paired with fresh mozzarella, sweet basil, and extra-virgin olive oil.' },
  'MAIN-01': { nameEn: 'Grilled Beef Steak (Mushroom / Pepper Sauce)', badgeEn: 'Signature', descriptionEn: 'Prime seared US beef tenderloin with Phu Quoc black pepper sauce or creamy mushroom sauce.' },
  'MAIN-02': { nameEn: 'Herb-Crusted Grilled Lamb Chops', badgeEn: 'Premium', descriptionEn: 'Australian lamb chops marinated with rosemary and garlic, served with mashed potatoes.' },
  'MAIN-03': { nameEn: 'Pan-Seared Pork Loin with Maple Glaze', badgeEn: 'New', descriptionEn: 'Tender pan-seared pork loin finished with sweet maple glaze and mild yellow mustard.' },
  'MAIN-04': { nameEn: 'Chili-Salt Charcoal Grilled Chicken', badgeEn: 'Spicy', descriptionEn: 'Free-range chicken marinated in sea salt and bird’s eye chili, charcoal-grilled with crispy skin.' },
  'MAIN-05': { nameEn: 'Caramelized Fish-Sauce Fried Chicken', badgeEn: 'Rich Flavor', descriptionEn: 'Crispy golden chicken wings and drumsticks glazed in savory garlic-chili fish sauce.' },
  'MAIN-06': { nameEn: 'Steamed Chicken with Lime Leaves', badgeEn: 'Traditional', descriptionEn: 'Steamed free-range chicken tossed with fragrant lime leaves, lemongrass, salt, and pepper.' },
  'SEA-01': { nameEn: 'Tiger Prawns in Salted Egg Yolk Sauce', badgeEn: 'Bestseller', descriptionEn: 'Crispy tiger prawns coated in rich, golden salted egg yolk sauce.' },
  'SEA-02': { nameEn: 'Grilled or Coconut-Steamed Tiger Prawns', badgeEn: 'Fresh Catch', descriptionEn: 'Sea tiger prawns grilled with chili salt or steamed in fresh coconut water.' },
  'SEA-03': { nameEn: 'Wok-Tossed Garlic Shrimp', badgeEn: 'Aromatic', descriptionEn: 'Sweet thin-shell river shrimp wok-tossed with crispy golden fried garlic.' },
  'SEA-04': { nameEn: 'Grilled or Ginger-Steamed Whole Squid', badgeEn: 'Savory', descriptionEn: 'Day-caught squid grilled with spicy satay or steamed with fresh ginger and scallions.' },
  'SEA-05': { nameEn: 'Grilled or Steamed Reef Squid', badgeEn: 'Chef’s Pick', descriptionEn: 'Thick, tender reef squid grilled with green chili salt or steamed with herbs.' },
  'SEA-06': { nameEn: 'Baby Squid Specialty', badgeEn: 'Coastal Dish', descriptionEn: 'Baby squid glazed in savory sauce or stir-fried with pickled greens.' },
  'SEA-07': { nameEn: 'Steamed Grouper or Grilled Cobia', badgeEn: 'Deluxe', descriptionEn: 'Soy-ginger steamed grouper or chili-salt grilled cobia with sweet, flaky white fillet.' },
  'NOODLE-01': { nameEn: 'Spaghetti Bolognese', badgeEn: 'Classic', descriptionEn: 'Al dente spaghetti topped with slow-simmered minced beef tomato sauce and Parmesan cheese.' },
  'NOODLE-02': { nameEn: 'Seafood Spaghetti', badgeEn: 'Seafood', descriptionEn: 'Spaghetti with tiger prawns and fresh squid in creamy garlic sauce or herb tomato sauce.' },
  'NOODLE-03': { nameEn: 'Wok-Fried Seafood Egg Noodles', badgeEn: 'Savory', descriptionEn: 'Golden egg noodles stir-fried with shrimp, squid, crisp bok choy, and oyster sauce.' },
  'NOODLE-04': { nameEn: 'Wok-Fried Beef Egg Noodles', badgeEn: 'Popular', descriptionEn: 'Tender beef shank stir-fried over high heat with egg noodles, bean sprouts, and celery.' },
  'RICE-01': { nameEn: 'Seafood Fried Rice', badgeEn: 'Bestseller', descriptionEn: 'Fluffy golden fried rice with shrimp, squid, green peas, and diced carrots.' },
  'RICE-02': { nameEn: 'Yangzhou Fried Rice', badgeEn: 'Classic', descriptionEn: 'Classic fried rice with char siu pork, sausage, dried shrimp, egg, and green beans.' },
  'RICE-03': { nameEn: 'Salted Fish & Egg Fried Rice', badgeEn: 'Specialty', descriptionEn: 'Crisp wok-fried rice infused with savory salted mackerel and crispy shallots.' },
  'HOTPOT-01': { nameEn: 'Thai Tom Yum Hotpot', badgeEn: 'Bestseller', descriptionEn: 'Tangy lemongrass and kaffir lime Tom Yum broth with shrimp, squid, and fresh mushrooms.' },
  'HOTPOT-02': { nameEn: 'Ocean Seafood Hotpot', badgeEn: 'Fresh Catch', descriptionEn: 'Sweet bone broth served with tiger prawns, squid, cobia fillet, clams, and greens.' },
  'HOTPOT-03': { nameEn: 'Chicken Hotpot with Sour Giang Leaves', badgeEn: 'Local Favorite', descriptionEn: 'Free-range chicken simmered with refreshing sour giang leaves and green chili.' },
  'HOTPOT-04': { nameEn: 'French-Style Chicken & Mushroom Hotpot', badgeEn: 'Chef’s Special', descriptionEn: 'Free-range chicken and gourmet mushrooms in a fragrant white-wine garlic butter broth.' },
  'HOTPOT-05': { nameEn: 'Sour Grouper Fish Hotpot', badgeEn: 'Deluxe', descriptionEn: 'Fresh grouper in tangy tamarind broth with tomatoes, okra, and herbs.' },
  'HOTPOT-06': { nameEn: 'Beef & Wild Mushroom Hotpot', badgeEn: 'Nourishing', descriptionEn: 'US beef shank and tendon simmered with shiitake and king oyster mushrooms.' },
  'SIDE-01': { nameEn: 'Boiled Mixed Vegetables', badgeEn: 'Light', descriptionEn: 'Broccoli, baby corn, carrots, and chayote served with caramelized dipping sauce.' },
  'SIDE-02': { nameEn: 'Garlic Stir-Fried Seasonal Greens', badgeEn: 'Garlic Wok', descriptionEn: 'Crisp morning glory or baby bok choy wok-tossed over high heat with fresh garlic.' },
  'SIDE-03': { nameEn: 'Assorted Fresh Mushrooms', badgeEn: 'Hotpot Side', descriptionEn: 'Enoki, king oyster, and shimeji mushrooms for hotpot or side pairing.' },
  'SIDE-04': { nameEn: 'Steamed Jasmine Rice', badgeEn: 'Fragrant ST25', descriptionEn: 'Freshly steamed premium ST25 fragrant white rice.' },
  'SIDE-05': { nameEn: 'Fresh Rice Vermicelli, Baguette, or Rice Paper', badgeEn: 'Side Staple', descriptionEn: 'Fresh vermicelli noodles, crispy baguette, or rice paper to pair with hotpot and grills.' },
  'SIDE-06': { nameEn: 'Extra Hotpot Add-Ons', badgeEn: 'Add-On', descriptionEn: 'Farm eggs, fresh tofu, or extra hotpot broth refill upon request.' },
  'DESSERT-01': { nameEn: 'Chilled Seasonal Fresh Fruit Platter', badgeEn: 'Refreshing', descriptionEn: 'Chilled sliced watermelon, dragon fruit, pineapple, and guava.' },
  'DESSERT-02': { nameEn: 'Lotus Seed Sweet Soup / Caramel Flan', badgeEn: 'Sweet', descriptionEn: 'Refreshing lotus seed & longan sweet soup or silky caramel flan.' },
  'DESSERT-03': { nameEn: 'Classic Italian Tiramisu', badgeEn: 'Bestseller', descriptionEn: 'Espresso-soaked ladyfingers layered with mascarpone cream and Valrhona cocoa.' },
  'DESSERT-04': { nameEn: 'Wild Berry Panna Cotta', badgeEn: 'Dessert', descriptionEn: 'Silky cream pudding topped with tangy-sweet wild berry compote.' },
  'DRINK-01': { nameEn: 'Chilled Mineral Water', badgeEn: 'Pure', descriptionEn: 'Crisp chilled natural mineral water (500ml bottle).' },
  'DRINK-02': { nameEn: 'Freshly Squeezed Fruit Juice', badgeEn: 'Vitamin Rich', descriptionEn: '100% pure fresh orange, watermelon, pineapple, or ambarella juice with no added sugar.' },
  'DRINK-03': { nameEn: 'Assorted Soft Drinks', badgeEn: 'Chilled', descriptionEn: 'Coca-Cola, 7Up, Pepsi, Mirinda, or lemon soda served chilled with ice.' },
  'DRINK-04': { nameEn: 'Chilled Beer & Selected Beverages', badgeEn: 'Chilled', descriptionEn: 'Tiger, Heineken, Saigon Special, or selected house beverages served cold.' },
  'DRINK-05': { nameEn: 'Hue Salted Cream Coffee', badgeEn: 'Signature', descriptionEn: 'Traditional phin-brewed Vietnamese coffee topped with savory-sweet salted cream foam.' },
  'DRINK-06': { nameEn: 'Saigon Iced Milk Coffee', badgeEn: 'Traditional', descriptionEn: 'Bold Buon Ma Thuot Robusta brewed with sweetened condensed milk over ice.' },
};

const getLocalizedFoodItem = (item, isEn = false) => {
  if (!item || !isEn) return item;
  const mapped = FOOD_ITEM_EN_BY_ID[item.id];
  return {
    ...item,
    name: item.nameEn || mapped?.nameEn || item.name,
    badge: item.badgeEn || mapped?.badgeEn || (item.badge === 'Đặc sản' || item.badge === 'Đặc trưng' ? 'Signature' : item.badge),
    description: item.descriptionEn || mapped?.descriptionEn || item.description,
  };
};

export const getFoodItemDisplayName = (item, isEn = false) => {
  if (!item) return '';
  return getLocalizedFoodItem(item, isEn)?.name || item.name || '';
};

export const RobotFoodMenuScreen = ({
  activeRoomNumber = '',
  authenticatedRoom = null,
  onClose = () => {},
  onOrderSuccess = () => {},
  onRoomChange = () => {},
  onNotCheckedIn = () => {},
  onPinVerifiedSuccess = () => {},
  onRoomSessionExpired = () => {},
  sessionId: parentSessionId = null,
  language = 'Tiếng Việt',
  speak = null,
  onStopSpeaking = null,
}) => {
  const isEn = language === 'English' || language === 'EN';
  const [standaloneSessionId] = useState(createKioskSessionId);
  const sessionId = parentSessionId || standaloneSessionId;
  const [selectedCategory, setSelectedCategory] = useState(INITIAL_MENU_CATEGORIES[0]?.id || 'appetizers');
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState({}); // { [itemId]: { item, qty } }
  const [orderError, setOrderError] = useState('');
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [orderNote, setOrderNote] = useState('');
  const [deliveryRoom, setDeliveryRoom] = useState(() => {
    if (activeRoomNumber && String(activeRoomNumber).trim()) {
      return String(activeRoomNumber).trim();
    }
    return '';
  });

  useEffect(() => {
    if (activeRoomNumber && String(activeRoomNumber).trim()) {
      setDeliveryRoom(String(activeRoomNumber).trim());
    }
  }, [activeRoomNumber]);
  const [isLocalPinVerified, setIsLocalPinVerified] = useState(false);
  const isRoomAuth = Boolean(
    (authenticatedRoom && deliveryRoom && String(authenticatedRoom).trim() === String(deliveryRoom).trim()) ||
    (isLocalPinVerified && deliveryRoom)
  );
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [isPinModalSelectingRoom, setIsPinModalSelectingRoom] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [orderSuccessData, setOrderSuccessData] = useState(null);

  const handleOpenRoomModal = () => {
    setIsPinModalSelectingRoom(true);
    setIsPinModalOpen(true);
  };

  const mainScrollRef = useRef(null);
  const sidebarNavRef = useRef(null);
  const isManualScrollingRef = useRef(false);
  const scrollTimeoutRef = useRef(null);

  // Dọn dẹp timer khi component unmount
  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
      }
    };
  }, []);

  // Khóa overscroll toàn màn hình để không bị kéo dãn lộ khoảng trắng trên PWA/mobile
  useEffect(() => {
    const originalOverscroll = document.body.style.overscrollBehavior;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overscrollBehavior = 'none';
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overscrollBehavior = originalOverscroll;
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  // Khi mở drawer "Xem lại menu", khóa tuyệt đối không cho chạm/cuộn xuyên màn hình menu bên dưới
  useEffect(() => {
    if (!isReviewModalOpen) return;

    const handleTouchMove = (e) => {
      // Chỉ cho phép cuộn ngón tay nếu chạm bên trong danh sách món của giỏ hàng
      const isInsideCartList = e.target.closest('.cart-drawer-scrollable');
      if (!isInsideCartList) {
        e.preventDefault();
      }
    };

    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    return () => {
      window.removeEventListener('touchmove', handleTouchMove);
    };
  }, [isReviewModalOpen]);

  // Gom nhóm tất cả món ăn theo danh mục & áp dụng lọc tìm kiếm
  const itemsByCategory = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return INITIAL_MENU_CATEGORIES.map((cat) => {
      const items = INITIAL_FOOD_ITEMS.filter((item) => {
        const matchCategory = item.category === cat.id;
        const enInfo = FOOD_ITEM_EN_BY_ID[item.id];
        const matchSearch =
          !query ||
          item.name.toLowerCase().includes(query) ||
          item.description.toLowerCase().includes(query) ||
          (enInfo?.nameEn && enInfo.nameEn.toLowerCase().includes(query)) ||
          (enInfo?.descriptionEn && enInfo.descriptionEn.toLowerCase().includes(query));
        return matchCategory && matchSearch;
      });
      return {
        category: cat,
        items,
      };
    });
  }, [searchQuery]);

  const totalVisibleItems = useMemo(() => {
    return itemsByCategory.reduce((sum, group) => sum + group.items.length, 0);
  }, [itemsByCategory]);

  // Điều hướng cuộn mượt đến danh mục món ăn khi nhấn ở thanh bên trái
  const handleCategoryClick = (catId) => {
    setSelectedCategory(catId);
    isManualScrollingRef.current = true;

    const container = mainScrollRef.current;
    const targetEl = document.getElementById(`cat-section-${catId}`);
    if (container && targetEl) {
      const containerRect = container.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const targetScrollTop = targetRect.top - containerRect.top + container.scrollTop;
      container.scrollTo({
        top: Math.max(0, targetScrollTop - 4),
        behavior: 'smooth',
      });
    }

    if (scrollTimeoutRef.current) {
      clearTimeout(scrollTimeoutRef.current);
    }
    scrollTimeoutRef.current = setTimeout(() => {
      isManualScrollingRef.current = false;
    }, 700);
  };

  // Tự động nhận diện danh mục đang xem khi lướt danh sách món (Scroll-Spy)
  const handleMainScroll = () => {
    if (isManualScrollingRef.current) return;
    const container = mainScrollRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const isAtBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 30;

    if (isAtBottom) {
      const activeGroups = itemsByCategory.filter((g) => g.items.length > 0);
      const lastGroup = activeGroups[activeGroups.length - 1];
      if (lastGroup && lastGroup.category.id !== selectedCategory) {
        setSelectedCategory(lastGroup.category.id);
        const sidebarBtn = document.getElementById(`sidebar-cat-${lastGroup.category.id}`);
        if (sidebarBtn) {
          sidebarBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
      return;
    }

    let activeCatId = null;
    for (const group of itemsByCategory) {
      if (group.items.length === 0) continue;
      const el = document.getElementById(`cat-section-${group.category.id}`);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.top - containerRect.top <= 100) {
          activeCatId = group.category.id;
        }
      }
    }

    if (activeCatId && activeCatId !== selectedCategory) {
      setSelectedCategory(activeCatId);
      const sidebarBtn = document.getElementById(`sidebar-cat-${activeCatId}`);
      if (sidebarBtn) {
        sidebarBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  };

  // Cart totals
  const totalItemsCount = useMemo(() => {
    return Object.values(cart).reduce((sum, entry) => sum + entry.qty, 0);
  }, [cart]);

  const totalPrice = useMemo(() => {
    return Object.values(cart).reduce((sum, entry) => sum + entry.item.price * entry.qty, 0);
  }, [cart]);

  const addToCart = (item) => {
    setCart((prev) => {
      const currentQty = prev[item.id]?.qty || 0;
      return {
        ...prev,
        [item.id]: {
          item,
          qty: currentQty + 1,
        },
      };
    });
  };

  const removeFromCart = (itemId) => {
    setCart((prev) => {
      const currentQty = prev[itemId]?.qty || 0;
      if (currentQty <= 1) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return {
        ...prev,
        [itemId]: {
          ...prev[itemId],
          qty: currentQty - 1,
        },
      };
    });
  };

  const deleteFromCart = (itemId) => {
    setCart((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  };

  const executePlaceOrder = async (targetRoom, guestNameOverride) => {
    setIsSubmitting(true);
    setOrderError('');
    const roomToUse = targetRoom || deliveryRoom;
    const orderItemsPayload = Object.values(cart).map((entry) => ({
      name: entry.item.name,
      qty: entry.qty,
      price: entry.item.price,
      notes: entry.item.portion || '',
    }));

    try {
      const res = await createRoomServiceOrder({
        room_number: roomToUse,
        room_session_id: sessionId,
        guest_name: guestNameOverride || undefined,
        special_instructions: orderNote || 'Đặt món qua màn hình Robot AI (Đã xác thực PIN)',
        items: orderItemsPayload,
        total_amount: totalPrice,
      });

      const isMerged = Boolean(res?.is_merged);
      setOrderSuccessData({
        orderCode: res?.ticket_code || res?.order_number || res?.id || `ORD-${Math.floor(100000 + Math.random() * 900000)}`,
        room: roomToUse,
        totalAmount: res?.total_amount || totalPrice,
        itemCount: totalItemsCount,
        isMerged,
      });

      setCart({});
      setOrderNote('');
      setDeliveryRoom(roomToUse);
      try { localStorage.removeItem('robot_delivery_room'); } catch {}
      setIsReviewModalOpen(false);
      onOrderSuccess(res);
    } catch (err) {
      if (err?.code === 'room_session_required') {
        setIsLocalPinVerified(false);
        onRoomSessionExpired(roomToUse);
        setIsPinModalSelectingRoom(false);
        setIsPinModalOpen(true);
        return;
      }
      setOrderError(
        err?.message ||
          (isEn
            ? 'Could not send your order to the Kitchen right now. Please try again.'
            : 'Chưa thể gửi đơn món tới Bếp lúc này. Quý khách vui lòng thử lại ạ.')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmOrder = () => {
    if (totalItemsCount === 0 || isSubmitting) return;
    const roomToUse = deliveryRoom || activeRoomNumber;
    const isCurrentlyAuth = Boolean(
      roomToUse &&
      ((authenticatedRoom && String(authenticatedRoom).trim() === String(roomToUse).trim()) ||
       isLocalPinVerified)
    );

    if (isCurrentlyAuth && roomToUse && String(roomToUse).trim()) {
      // Đã xác thực PIN trong session -> Đặt món ngay, không hỏi lại mã PIN
      setIsReviewModalOpen(false);
      executePlaceOrder(roomToUse);
    } else {
      // Chưa xác thực mã PIN phòng trong session -> Mở modal PIN
      setIsReviewModalOpen(false);
      if (roomToUse && String(roomToUse).trim()) {
        // Đã có số phòng (VD: 301) -> mở thẳng bàn phím nhập PIN cho phòng đó
        setIsPinModalSelectingRoom(false);
      } else {
        // Chưa có số phòng -> mở chọn số phòng trước
        setIsPinModalSelectingRoom(true);
      }
      setIsPinModalOpen(true);
    }
  };

  return (
    <div className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] bg-[#FAF6EB] text-[#252823] select-none flex overflow-hidden font-sans z-30 overscroll-none touch-none">
      {/* CẢNH BÁO XOAY NGANG MÀN HÌNH KHI Ở CHẾ ĐỘ DỌC (PORTRAIT GUARD - GIỐNG ẢNH 1) */}
      <div className="robot-portrait-guard fixed inset-0 z-50 bg-stone-950 text-white items-center justify-center text-center p-8">
        <div>
          <p className="text-xs font-bold tracking-[0.24em] uppercase text-stone-500">HCROBOT</p>
          <h2 className="mt-3 text-2xl font-black">{isEn ? 'Please rotate your phone' : 'Vui lòng xoay ngang điện thoại'}</h2>
          <p className="mt-2 text-sm text-stone-500">
            {isEn ? 'The robot display is optimized for landscape mode.' : 'Ứng dụng Robot được thiết kế để sử dụng ở chế độ ngang.'}
          </p>
        </div>
      </div>

      {/* CỘT BÊN TRÁI (LEFT SIDEBAR): Tối ưu safe-area tai thỏ & chiều rộng vừa vặn cho landscape */}
      <aside className="w-36 sm:w-40 shrink-0 bg-[#F7F3EA] border-r border-[#E0D0B4] flex flex-col h-full select-none overscroll-contain touch-none pl-[max(0.75rem,env(safe-area-inset-left,0px))]">
        {/* Tiêu đề Danh mục */}
        <div className="h-11 sm:h-12 shrink-0 px-2 sm:px-3 border-b border-[#E0D0B4] flex items-center bg-white/40 touch-none">
          <span className="text-[10px] sm:text-[11px] font-black uppercase text-stone-700 tracking-wider truncate">
            {isEn ? 'Food Categories' : 'Danh Mục Món Ăn'}
          </span>
        </div>

        {/* Danh mục thực đơn */}
        <nav
          ref={sidebarNavRef}
          className={`flex-1 min-h-0 p-1.5 space-y-1 ${
            isReviewModalOpen ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'
          } overscroll-contain touch-pan-y no-scrollbar`}
        >
          {INITIAL_MENU_CATEGORIES.map((cat) => {
            const isActive = selectedCategory === cat.id;

            return (
              <button
                key={cat.id}
                id={`sidebar-cat-${cat.id}`}
                type="button"
                onClick={() => handleCategoryClick(cat.id)}
                className={`w-full px-2.5 py-1.5 sm:py-2 rounded-xl text-left text-[11px] font-bold transition-all cursor-pointer active:scale-95 ${
                  isActive
                    ? 'bg-[#9E8055] text-white shadow-sm'
                    : 'text-stone-700 hover:bg-white/70 hover:text-stone-900'
                }`}
              >
                <span className="block truncate">{isEn && cat.nameEn ? cat.nameEn : cat.name}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* CỘT CHÍNH (MAIN AREA): HÀNG TRÊN (TIÊU ĐỀ) + LƯỚI MÓN ĂN + HÀNG DƯỚI (TỔNG CỘNG) */}
      <div className="flex-1 min-w-0 flex flex-col h-full bg-[#FAF6EB] overscroll-none touch-none">
        {/* HÀNG TRÊN: TIÊU ĐỀ + NÚT QUAY LẠI ROBOT */}
        <header className="h-11 sm:h-12 shrink-0 border-b border-[#E0D0B4] px-3 sm:px-4 pr-[max(0.75rem,env(safe-area-inset-right,0px))] flex items-center justify-between bg-white/80 backdrop-blur-md touch-none">
          <div className="flex items-center">
            <h1 className="text-xs sm:text-sm font-black text-stone-900 tracking-tight">
              {isEn ? 'Please choose your dishes' : 'Xin mời quý khách chọn món ăn'}
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Search Box */}
            <div className="relative hidden lg:block w-48">
              <Search className="w-3.5 h-3.5 text-stone-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isEn ? 'Search delicious dishes...' : 'Tìm món ngon...'}
                className="w-full h-8 pl-8 pr-3 rounded-full bg-stone-100 border border-[#D3BF9C] text-xs text-stone-800 placeholder-stone-400 focus:outline-none focus:border-stone-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-500 hover:text-stone-700 text-xs"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Room / Table badge - Bấm vào để sửa số phòng */}
            <button
              type="button"
              onClick={handleOpenRoomModal}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white hover:bg-stone-50 border border-[#E0D0B4] hover:border-stone-400 text-[11px] font-bold text-stone-800 shadow-sm transition-all cursor-pointer active:scale-95 group"
              title={isEn ? 'Click to change delivery room number' : 'Bấm để thay đổi số phòng nhận món'}
            >
              <span className="w-2 h-2 rounded-full bg-stone-400" />
              <span>{deliveryRoom ? (isEn ? `Room ${deliveryRoom}` : `Phòng ${deliveryRoom}`) : (isEn ? 'No room' : 'Chưa có phòng')}</span>
              <Edit3 className="w-3 h-3 text-stone-500 group-hover:text-stone-700 transition-colors ml-0.5" />
            </button>

            {/* Nút Quay lại màn hình Robot */}
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-sm"
              title={isEn ? 'Back to Robot screen' : 'Quay lại giao diện Robot'}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{isEn ? 'Back to Robot' : 'Quay lại Robot'}</span>
            </button>
          </div>
        </header>

        {/* LƯỚI DANH SÁCH MÓN ĂN (Hiển thị tất cả theo danh mục, cuộn và đồng bộ danh mục) */}
        <main
          ref={mainScrollRef}
          onScroll={handleMainScroll}
          className={`flex-1 min-h-0 p-4 ${
            isReviewModalOpen ? 'overflow-hidden pointer-events-none' : 'overflow-y-auto'
          } overscroll-contain touch-pan-y custom-scrollbar`}
        >
          {totalVisibleItems === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8">
              <ChefHat className="w-12 h-12 text-stone-300 mb-2" />
              <p className="text-sm font-bold text-stone-700">
                {isEn ? 'No matching dishes found' : 'Không tìm thấy món ăn phù hợp'}
              </p>
              <p className="text-xs text-stone-500 mt-1">
                {isEn ? 'Please try searching with a different keyword' : 'Vui lòng thử tìm với từ khóa khác'}
              </p>
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="mt-4 px-4 py-2 rounded-full bg-stone-900 text-white text-xs font-bold active:scale-95 transition-all"
                >
                  {isEn ? 'Clear search' : 'Xóa tìm kiếm'}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-6 pb-4">
              {itemsByCategory.map((group) => {
                if (group.items.length === 0) return null;

                return (
                  <section
                    key={group.category.id}
                    id={`cat-section-${group.category.id}`}
                    className="scroll-mt-2"
                  >
                    {/* Note phân cách danh mục (cuộn tự nhiên, không thanh ngang cố định che món ăn) */}
                    <div className="flex items-center gap-2 mb-2.5 pt-1">
                      <span className="text-stone-900 text-sm font-black leading-none select-none">•</span>
                      <h2 className="text-xs sm:text-sm font-black text-stone-900 uppercase tracking-wider">
                        {isEn && group.category.nameEn ? group.category.nameEn : group.category.name}
                      </h2>
                    </div>

                    {/* Danh sách món ăn 1 cột (1 món mỗi hàng, thẻ to rõ ràng, hình ảnh nổi bật chuẩn Kiosk) */}
                    <div className="flex flex-col gap-3 sm:gap-3.5">
                      {group.items.map((item) => {
                        const quantityInCart = cart[item.id]?.qty || 0;
                        const localizedDish = getLocalizedFoodItem(item, isEn);

                        return (
                          <div
                            key={item.id}
                            className="bg-white rounded-2xl sm:rounded-3xl border border-[#E0D0B4] p-3 sm:p-3.5 shadow-xs hover:shadow-md transition-all flex items-center gap-3.5 sm:gap-4 group hover:border-stone-400 min-h-[116px] sm:min-h-[124px]"
                          >
                            {/* Ảnh món ăn bên trái: To, rõ nét, bắt mắt */}
                            <div className="relative w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-2xl overflow-hidden bg-stone-100 shadow-xs">
                              <img
                                src={item.image_url}
                                alt={localizedDish.name}
                                loading="lazy"
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                onError={(e) => {
                                  e.currentTarget.src =
                                    'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=500&auto=format&fit=crop&q=80';
                                }}
                              />
                              {localizedDish.badge && (
                                <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 bg-black/70 backdrop-blur-xs text-white text-[9px] font-bold rounded-md">
                                  {localizedDish.badge}
                                </span>
                              )}
                            </div>

                            {/* Thông tin món ăn ở giữa: Tên món to đậm, mô tả chi tiết thoáng đãng */}
                            <div className="flex-1 min-w-0 flex flex-col justify-center pr-2">
                              <h3 className="text-sm sm:text-base font-black text-stone-900 truncate group-hover:text-black leading-snug">
                                {localizedDish.name}
                              </h3>
                              <p className="text-xs sm:text-[13px] text-stone-600 line-clamp-2 mt-1 sm:mt-1.5 leading-relaxed">
                                {localizedDish.description}
                              </p>
                            </div>

                            {/* Cột giá tiền & Thao tác chọn món bên phải: Nút to dễ bấm trên màn hình cảm ứng */}
                            <div className="flex flex-col items-end justify-between self-stretch py-1 shrink-0 pl-3 sm:pl-4 border-l border-[#E8DCC6] min-w-[105px] sm:min-w-[120px]">
                              <span className="text-sm sm:text-base font-black text-stone-900 whitespace-nowrap">
                                {formatCurrency(item.price)} đ
                              </span>

                              {quantityInCart === 0 ? (
                                <button
                                  type="button"
                                  onClick={() => addToCart(item)}
                                  className="h-8 sm:h-8.5 px-3.5 sm:px-4 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white flex items-center justify-center font-bold text-xs sm:text-sm shadow-xs active:scale-95 transition-all cursor-pointer"
                                  title={isEn ? 'Add to order' : 'Thêm vào danh sách chọn'}
                                >
                                  {isEn ? '+ Add' : '+ Thêm'}
                                </button>
                              ) : (
                                <div className="flex items-center gap-1 bg-stone-100 rounded-full p-1 border border-[#E0D0B4]">
                                  <button
                                    type="button"
                                    onClick={() => removeFromCart(item.id)}
                                    className="w-7 h-7 sm:w-7.5 sm:h-7.5 rounded-full bg-white hover:bg-stone-200 text-stone-800 font-bold text-sm flex items-center justify-center shadow-xs cursor-pointer active:scale-95"
                                    title={isEn ? 'Remove one' : 'Bớt 1 món'}
                                  >
                                    -
                                  </button>
                                  <span className="text-xs sm:text-sm font-black text-stone-900 min-w-5 text-center px-0.5">
                                    {quantityInCart}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => addToCart(item)}
                                    className="w-7 h-7 sm:w-7.5 sm:h-7.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white font-bold text-sm flex items-center justify-center shadow-xs cursor-pointer active:scale-95"
                                    title={isEn ? 'Add one more' : 'Thêm 1 món'}
                                  >
                                    +
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </main>

        {/* HÀNG CUỐI: TỔNG CỘNG: ... Đ & NÚT XEM LẠI MENU */}
        <footer className="h-11 sm:h-12 shrink-0 bg-white border-t border-[#E0D0B4] px-4 sm:px-6 pr-[max(1rem,env(safe-area-inset-right,0px))] flex items-center justify-between shadow-lg z-10 touch-none pb-[env(safe-area-inset-bottom,0px)]">
          <div className="flex items-baseline gap-2">
            <span className="text-[10px] sm:text-xs font-bold text-stone-500 uppercase tracking-wider">
              {isEn ? 'Total:' : 'Tổng cộng:'}
            </span>
            <span className="text-lg sm:text-xl font-black text-stone-900 tracking-tight">
              {formatCurrency(totalPrice)} đ
            </span>
          </div>

          <div className="flex items-center gap-3">
            {/* Nút Xem lại menu có hiển thị số lượng món đã chọn */}
            <button
              type="button"
              onClick={() => setIsReviewModalOpen(true)}
              disabled={totalItemsCount === 0}
              className={`h-8 sm:h-9 px-3.5 sm:px-4 rounded-full font-bold text-[11px] sm:text-xs flex items-center gap-2 shadow-md transition-all cursor-pointer active:scale-95 ${
                totalItemsCount > 0
                  ? 'bg-[#9E8055] hover:bg-[#86693F] text-white shadow-stone-950/20'
                  : 'bg-stone-200 text-stone-500 cursor-not-allowed'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>{isEn ? 'View Cart' : 'Xem lại menu'}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[9px] sm:text-[10px] font-black min-w-4 text-center ${
                  totalItemsCount > 0 ? 'bg-white text-stone-950' : 'bg-stone-300 text-stone-500'
                }`}
              >
                {totalItemsCount}
              </span>
            </button>
          </div>
        </footer>
      </div>

      {/* MODAL / DRAWER XEM LẠI MENU (CHI TIẾT MÓN ĐÃ CHỌN & XÁC NHẬN GỌI MÓN) */}
      {isReviewModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-end animate-fadeIn overscroll-none touch-none"
          onClick={() => setIsReviewModalOpen(false)}
        >
          <div
            className="w-full max-w-md h-full bg-[#FCFAF4] border-l border-[#E0D0B4] shadow-2xl flex flex-col justify-between animate-in slide-in-from-right duration-200 overscroll-contain touch-none"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header Modal */}
            <div className="h-14 shrink-0 px-5 border-b border-[#E0D0B4] bg-white flex items-center justify-between touch-none">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-stone-800" />
                <h3 className="text-sm font-black text-stone-900 uppercase tracking-tight">
                  {isEn ? `Selected Items (${totalItemsCount})` : `Món Đã Chọn (${totalItemsCount})`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsReviewModalOpen(false)}
                className="w-8 h-8 rounded-full hover:bg-stone-100 flex items-center justify-center text-stone-500 hover:text-stone-800 transition-colors cursor-pointer"
                title={isEn ? 'Close' : 'Đóng'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Danh sách các món trong giỏ (Chỉ lướt bên trong giỏ, không cuộn nền bên dưới) */}
            <div className="cart-drawer-scrollable flex-1 min-h-0 overflow-y-auto p-4 space-y-3 custom-scrollbar overscroll-contain touch-pan-y">
              {Object.values(cart).length === 0 ? (
                <div className="h-40 flex items-center justify-center text-xs text-stone-500">
                  {isEn ? 'No items selected yet.' : 'Chưa có món nào được chọn.'}
                </div>
              ) : (
                Object.values(cart).map(({ item, qty }) => {
                  const localizedCartDish = getLocalizedFoodItem(item, isEn);
                  return (
                    <div
                      key={item.id}
                      className="p-3 bg-white rounded-2xl border border-[#E0D0B4] flex items-center gap-3 shadow-xs"
                    >
                      <img
                        src={item.image_url}
                        alt={localizedCartDish.name}
                        className="w-14 h-14 rounded-xl object-cover shrink-0 bg-stone-100"
                      />

                      <div className="flex-1 min-w-0">
                        <h4 className="text-xs font-bold text-stone-900 truncate">{localizedCartDish.name}</h4>
                        <p className="text-[10px] text-stone-500">{formatCurrency(item.price)} đ</p>
                        <p className="text-[11px] font-black text-stone-900 mt-0.5">
                          {formatCurrency(item.price * qty)} đ
                        </p>
                      </div>

                      {/* Bộ điều khiển số lượng */}
                      <div className="flex items-center gap-1.5 bg-stone-100 rounded-full p-1 border border-[#E0D0B4]">
                        <button
                          type="button"
                          onClick={() => removeFromCart(item.id)}
                          className="w-6 h-6 rounded-full bg-white hover:bg-stone-200 text-stone-800 font-bold text-xs flex items-center justify-center cursor-pointer shadow-xs"
                        >
                          -
                        </button>
                        <span className="text-xs font-black text-stone-900 min-w-4 text-center">
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => addToCart(item)}
                          className="w-6 h-6 rounded-full bg-stone-900 text-white font-bold text-xs flex items-center justify-center cursor-pointer shadow-xs"
                        >
                          +
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => deleteFromCart(item.id)}
                        className="text-stone-500 hover:text-red-600 p-1 transition-colors cursor-pointer"
                        title={isEn ? 'Remove item' : 'Xóa món'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer Modal: Tổng cộng & Nút Đặt Món */}
            <div className="p-4 border-t border-[#E0D0B4] bg-white space-y-3 touch-none">
              {/* Phòng nhận món - Bấm vào để sửa */}
              <div className="flex items-center justify-between text-xs py-2 px-3 bg-stone-50 rounded-2xl border border-[#E0D0B4]">
                <span className="text-stone-500 font-semibold flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-stone-400" />
                  <span>{isEn ? 'Deliver to room:' : 'Giao đến phòng:'}</span>
                </span>
                <button
                  type="button"
                  onClick={handleOpenRoomModal}
                  className="font-black text-stone-900 hover:text-stone-700 flex items-center gap-1 cursor-pointer transition-colors px-2 py-0.5 rounded-lg hover:bg-stone-200/60"
                  title={isEn ? 'Click to change room number' : 'Bấm để thay đổi số phòng nhận món'}
                >
                  <span>{deliveryRoom ? (isEn ? `Room ${deliveryRoom}` : `Phòng ${deliveryRoom}`) : (isEn ? 'No room selected' : 'Chưa có phòng')}</span>
                  <Edit3 className="w-3 h-3 text-stone-500" />
                </button>
              </div>

              <div className="flex justify-between items-baseline text-xs">
                <span className="font-black text-stone-900 text-sm">{isEn ? 'Total:' : 'Tổng cộng:'}</span>
                <span className="font-black text-xl text-stone-900">
                  {formatCurrency(totalPrice)} đ
                </span>
              </div>

              {orderError && (
                <div className="p-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium">
                  {orderError}
                </div>
              )}

              <button
                type="button"
                onClick={handleConfirmOrder}
                disabled={totalItemsCount === 0 || isSubmitting}
                className="w-full py-3.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] disabled:opacity-50 text-white font-black text-xs uppercase tracking-wider shadow-lg active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {isSubmitting ? (
                  <span>{isEn ? 'Sending order...' : 'Đang gửi yêu cầu...'}</span>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-stone-300" />
                    <span>
                      {deliveryRoom || activeRoomNumber
                        ? (isEn ? `Place Order (Room ${deliveryRoom || activeRoomNumber})` : `Đặt Món (Phòng ${deliveryRoom || activeRoomNumber})`)
                        : (isEn ? `Confirm Order (${totalItemsCount})` : `Xác Nhận Đặt Món (${totalItemsCount})`)}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL XÁC THỰC MÃ PIN & CHỌN PHÒNG (TOUCH UI NUMPAD) */}
      <RoomPinModal
        isOpen={isPinModalOpen}
        language={language}
        speak={speak}
        onClose={(reason) => {
          if (reason === 'manual' && typeof onStopSpeaking === 'function') {
            onStopSpeaking();
          }
          setIsPinModalOpen(false);
          setIsPinModalSelectingRoom(false);
          if (totalItemsCount > 0) {
            setIsReviewModalOpen(true);
          }
        }}
        roomNumber={deliveryRoom || activeRoomNumber}
        isSelectingRoomInitial={isPinModalSelectingRoom}
        sessionId={sessionId}
        onRoomSelect={(room) => {
          setDeliveryRoom(room);
          onRoomChange(room);
        }}
        pendingAction="verify_only"
        skipTicketCreation={true}
        pendingItems={Object.values(cart).map((c) => `${c.qty}x ${c.item.name}`).join(', ')}
        initialTab="pin"
        onVerifiedSuccess={(res, verifiedRoom) => {
          const finalRoom = verifiedRoom || res?.room_number || deliveryRoom || activeRoomNumber;
          setDeliveryRoom(finalRoom);
          setIsLocalPinVerified(true);
          if (typeof onPinVerifiedSuccess === 'function') {
            onPinVerifiedSuccess(finalRoom);
          }
          onRoomChange(finalRoom);
          setIsPinModalOpen(false);
          setIsPinModalSelectingRoom(false);
          // ĐÃ XÁC THỰC MÃ PIN HỢP LỆ -> TIẾN HÀNH ĐẶT MÓN
          executePlaceOrder(finalRoom, res?.guest_name);
        }}
        onNotCheckedIn={(info) => {
          setIsPinModalOpen(false);
          setIsReviewModalOpen(false);
          onClose();
          onNotCheckedIn(info);
        }}
        onForgotPin={(info) => {
          setIsPinModalOpen(false);
          setIsReviewModalOpen(false);
          onClose();
          if (onNotCheckedIn) {
            onNotCheckedIn({
              destination_key: 'front_desk',
              message: isEn
                ? 'For your room security, the robot cannot provide or reset room PINs. Please visit the Front Desk in the main lobby for assistance.'
                : 'Dạ vì lý do an toàn và bảo mật thông tin phòng, Robot không thể cấp lại mã PIN phòng. Quý khách vui lòng đến quầy Lễ tân tại sảnh chính để được nhân viên hỗ trợ nhé ạ.',
              roomNumber: info?.roomNumber || deliveryRoom,
            });
          }
        }}
      />

      {/* POPUP THÔNG BÁO ĐẶT MÓN THÀNH CÔNG */}
      {orderSuccessData && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fadeIn overscroll-none touch-none"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="bg-white border border-[#E0D0B4] rounded-3xl p-6 max-w-sm w-full shadow-2xl text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto border border-emerald-200">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              {orderSuccessData.isMerged ? (
                <>
                  <span className="inline-block px-3 py-0.5 rounded-full bg-[#F7F3EA] text-stone-700 border border-[#E0D0B4] text-[11px] font-bold mb-1.5">
                    {isEn ? 'Merged Into Open Order' : 'Đã Tự Động Gộp Vào Đơn Hiện Tại'}
                  </span>
                  <h3 className="text-base font-black text-stone-900">
                    {isEn ? 'Order Updated!' : 'Gộp Món Thành Công!'}
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">
                    {isEn ? 'Order code:' : 'Mã đơn:'}{' '}
                    <span className="font-mono font-bold text-stone-800">{orderSuccessData.orderCode}</span>
                  </p>
                  <p className="text-xs text-stone-600 mt-2 leading-relaxed">
                    {isEn ? (
                      <>
                        Room <strong className="text-stone-900">{orderSuccessData.room}</strong> already has an active Kitchen order. Your newly added dishes have been combined into the same delivery trip.
                      </>
                    ) : (
                      <>
                        Phòng <strong className="text-stone-900">{orderSuccessData.room}</strong> đang có đơn món chờ Bếp nấu. Hệ thống đã tự động gộp các món mới đặt vào chung đơn này để Bếp chế biến và Robot giao cùng một chuyến duy nhất.
                      </>
                    )}
                  </p>
                </>
              ) : (
                <>
                  <h3 className="text-base font-black text-stone-900">
                    {isEn ? 'Order Sent Successfully!' : 'Đặt Món Thành Công!'}
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">
                    {isEn ? 'Order code:' : 'Mã đơn:'}{' '}
                    <span className="font-mono font-bold text-stone-800">{orderSuccessData.orderCode}</span>
                  </p>
                  <p className="text-xs text-stone-600 mt-2 leading-relaxed">
                    {isEn ? (
                      <>
                        Your order has been sent directly to our Kitchen. Our culinary team will prepare and deliver your dishes to{' '}
                        <strong className="text-stone-900">{orderSuccessData.room ? `Room ${orderSuccessData.room}` : 'your room'}</strong> as soon as they are ready.
                      </>
                    ) : (
                      <>
                        Đơn hàng đã được chuyển trực tiếp đến Bếp chế biến. Nhân viên bếp sẽ liên hệ với quý khách qua SĐT hoặc máy nhánh nếu cần trao đổi thêm. Món ăn sẽ được giao đến{' '}
                        <strong className="text-stone-900">{orderSuccessData.room ? `phòng ${orderSuccessData.room}` : 'phòng của quý khách'}</strong> ngay sau khi hoàn tất.
                      </>
                    )}
                  </p>
                </>
              )}
            </div>

            <div className="p-3.5 bg-[#FCFAF4] rounded-2xl border border-[#E0D0B4] text-xs flex flex-col gap-1.5 text-left">
              <div className="flex justify-between font-bold items-center">
                <span className="text-stone-500">{isEn ? 'Room folio charge:' : 'Ghi vào hóa đơn phòng:'}</span>
                <span className="text-stone-900 text-sm">{formatCurrency(orderSuccessData.totalAmount)} đ</span>
              </div>
              <p className="text-[11px] text-stone-500 leading-normal font-normal">
                {isEn
                  ? 'Your invoice has been recorded at Reception for settlement at check-out (no immediate payment needed).'
                  : 'Hóa đơn đã được chuyển về quầy Lễ tân. Quý khách thanh toán khi làm thủ tục trả phòng (không thanh toán tại chỗ).'}
              </p>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOrderSuccessData(null)}
                className="flex-1 py-2.5 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-bold transition-all cursor-pointer"
              >
                {isEn ? 'Browse Menu' : 'Tiếp tục xem menu'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOrderSuccessData(null);
                  onClose();
                }}
                className="flex-1 py-2.5 rounded-full bg-[#9E8055] hover:bg-[#86693F] text-white text-xs font-bold transition-all cursor-pointer"
              >
                {isEn ? 'Back to Robot' : 'Về Robot'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
