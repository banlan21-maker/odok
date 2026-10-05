// src/hooks/useInventory.js
import { useState } from 'react';
import { doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

export const STORE_ITEMS = [
  {
    id: 'golden_pen',
    name: '황금만년필',
    emoji: '🖋️',
    description: '묘사 강화·명문장 삽입·윤문 중 하나를 골라 내 책을 다듬어요. 미리보기 후 내 책에 바로 적용돼요. (시리즈 제외)',
    price: 15,
    color: 'from-amber-50 to-yellow-50',
    border: 'border-amber-200',
    badge: 'bg-amber-100 text-amber-700',
  },
  {
    id: 'rainbow_ink',
    name: '무지개 잉크',
    emoji: '🌈',
    description: '내 책을 다른 문체로 바꿔요. 사투리·정통 사극·고전 명작·트렌디 MZ·사이버네틱 등. (시리즈 제외)',
    price: 10,
    color: 'from-violet-50 to-pink-50',
    border: 'border-violet-200',
    badge: 'bg-violet-100 text-violet-700',
  },
  {
    id: 'magic_eraser',
    name: '결말의 수정구',
    emoji: '🔮',
    description: '내 단편 소설의 결말을 원하는 분위기로 바꿔요. 해피·새드·충격 반전·열린·수미상관.',
    price: 10,
    color: 'from-indigo-50 to-violet-50',
    border: 'border-indigo-200',
    badge: 'bg-indigo-100 text-indigo-700',
  },
  {
    id: 'paint_brush',
    name: '페인트붓',
    emoji: '🖌️',
    description: '내 책 내용에 맞는 AI 표지를 새로 그려요. 그림 스타일·대상·색감·한 줄 요청을 고를 수 있어요.',
    price: 50,
    color: 'from-pink-50 to-rose-50',
    border: 'border-pink-200',
    badge: 'bg-pink-100 text-pink-700',
  },
  {
    id: 'sharp',
    name: '샤프',
    emoji: '✏️',
    description: '독자의 시선을 사로잡는 매력적인 소개글을 AI가 작성해 드립니다.',
    price: 10,
    color: 'from-sky-50 to-cyan-50',
    border: 'border-sky-200',
    badge: 'bg-sky-100 text-sky-700',
  },
  {
    id: 'megaphone',
    name: '확성기',
    emoji: '📢',
    description: '내 책을 홈 화면 홍보 보드에 24시간 노출해요. (익명으로 쓴 책은 제외)',
    price: 10,
    color: 'from-violet-50 to-purple-50',
    border: 'border-violet-200',
    badge: 'bg-violet-100 text-violet-700',
  },
  {
    id: 'drawing_paper',
    name: '도화지',
    emoji: '🎨',
    description: '내가 집필한 책을 PDF 파일로 저장합니다. (저장할 때마다 1개 소비)',
    price: 50,
    color: 'from-sky-50 to-indigo-50',
    border: 'border-indigo-200',
    badge: 'bg-indigo-100 text-indigo-700',
  },
];

export const useInventory = ({ user, userProfile }) => {
  const [isPurchasing, setIsPurchasing] = useState(false);

  const purchaseItem = async (itemId, quantity) => {
    if (!user || !userProfile) return { success: false, error: '로그인이 필요합니다.' };

    const item = STORE_ITEMS.find(i => i.id === itemId);
    if (!item) return { success: false, error: '아이템을 찾을 수 없습니다.' };

    const totalCost = item.price * quantity;
    const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');

    setIsPurchasing(true);
    try {
      await runTransaction(db, async (transaction) => {
        const profileSnap = await transaction.get(profileRef);
        if (!profileSnap.exists()) throw new Error('프로필을 찾을 수 없습니다.');

        const data = profileSnap.data();
        const currentInk = data.ink ?? 0;

        if (currentInk < totalCost) throw new Error('잉크가 부족합니다.');

        const currentQty = data.inventory?.[itemId] ?? 0;
        transaction.update(profileRef, {
          ink: currentInk - totalCost,
          [`inventory.${itemId}`]: currentQty + quantity,
        });
      });

      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    } finally {
      setIsPurchasing(false);
    }
  };

  const useItem = async (itemId, quantity = 1) => {
    if (!user || !userProfile) return { success: false, error: '로그인이 필요합니다.' };

    const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
    try {
      await runTransaction(db, async (transaction) => {
        const profileSnap = await transaction.get(profileRef);
        if (!profileSnap.exists()) throw new Error('프로필을 찾을 수 없습니다.');

        const data = profileSnap.data();
        const currentQty = data.inventory?.[itemId] ?? 0;
        if (currentQty < quantity) throw new Error('아이템이 부족합니다.');

        transaction.update(profileRef, {
          [`inventory.${itemId}`]: currentQty - quantity,
        });
      });
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  const getInventory = () => userProfile?.inventory ?? {};

  const getItemQuantity = (itemId) => userProfile?.inventory?.[itemId] ?? 0;

  const getTotalItems = () => {
    const inv = userProfile?.inventory ?? {};
    return Object.values(inv).reduce((sum, qty) => sum + (qty || 0), 0);
  };

  return {
    purchaseItem,
    isPurchasing,
    useItem,
    getInventory,
    getItemQuantity,
    getTotalItems,
  };
};
