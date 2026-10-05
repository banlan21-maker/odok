import { useState, useEffect, useRef } from 'react';
import {
  doc, setDoc, getDoc, updateDoc, increment, runTransaction
} from 'firebase/firestore';
import { db } from '../firebase';
import { showRewardVideoAd } from '../utils/admobService';
import { getLevelFromXp, getXpPerInk, getLevelUpInkBonus, getReadInkCost, addInkCapped } from '../utils/levelUtils';
import { rolloverChallengeIfNeeded } from '../utils/challengeUtils';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

export const useInkSystem = ({ user, userProfile, setView, setError, setSelectedBook }) => {
  const [showInkConfirmModal, setShowInkConfirmModal] = useState(false);
  const [pendingBook, setPendingBook] = useState(null);
  const [pendingBookData, setPendingBookData] = useState(null);
  const [showLevelUpModal, setShowLevelUpModal] = useState(false);
  const [newLevel, setNewLevel] = useState(null);

  // 월간 챌린지 결산 state
  const [challengeResult, setChallengeResult] = useState(null); // null | { result: 'success'|'fail', monthKey, reads, goal }

  // 월이 바뀌었으면 지난달 챌린지 결산 → 아직 확인하지 않은 결산 결과가 있으면 한 번 표시
  useEffect(() => {
    if (!user?.uid) return;

    const settle = async () => {
      try {
        const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
        await rolloverChallengeIfNeeded(profileRef);
        const snap = await getDoc(profileRef);
        const last = snap.exists() ? snap.data().challenge_last_result : null;
        if (last && !last.seen) {
          await updateDoc(profileRef, { 'challenge_last_result.seen': true });
          setChallengeResult({ result: last.result, monthKey: last.monthKey, reads: last.reads, goal: last.goal });
        }
      } catch (err) {
        console.error('챌린지 결산 오류:', err);
      }
    };

    settle();
  // user.uid가 확정된 후 1회만 실행 (로그인 시)
  }, [user?.uid]); // eslint-disable-line react-hooks/exhaustive-deps

  // 잉크 차감 (XP: 1잉크=10XP, total_ink_spent 누적, 레벨업 시 잉크 보너스)
  // 트랜잭션으로 최신 잔액·XP를 읽어 계산 → 연타·동시 쓰기에도 이중 차감·마이너스·XP 덮어쓰기 없음
  const deductInk = async (amount) => {
    if (!user) return false;
    const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
    try {
      const leveled = await runTransaction(db, async (tx) => {
        const snap = await tx.get(profileRef);
        if (!snap.exists()) throw new Error('NO_PROFILE');
        const data = snap.data();
        const currentInk = data.ink || 0;
        if (currentInk < amount) throw new Error('INSUFFICIENT_INK');
        const currentXp = data.xp ?? 0;
        const newXp = currentXp + amount * getXpPerInk();
        const oldLevel = getLevelFromXp(currentXp);
        const nextLevel = getLevelFromXp(newXp);
        const levelUpBonus = nextLevel > oldLevel ? getLevelUpInkBonus() : 0;
        tx.update(profileRef, {
          ink: addInkCapped(currentInk - amount, levelUpBonus),
          xp: newXp,
          total_ink_spent: (data.total_ink_spent || 0) + amount,
          level: nextLevel,
        });
        return nextLevel > oldLevel ? nextLevel : null;
      });

      if (leveled) {
        setNewLevel(leveled);
        setShowLevelUpModal(true);
      }
      return true;
    } catch (err) {
      if (err.message !== 'INSUFFICIENT_INK') console.error('잉크 차감 오류:', err);
      return false;
    }
  };

  // 차감 취소 (작업 실패 시): 잉크·XP·누적 사용량을 되돌리고, 그 차감으로 받은 레벨업 보너스도 회수
  const refundInkSpend = async (amount) => {
    if (!user) return false;
    const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(profileRef);
        if (!snap.exists()) return;
        const data = snap.data();
        const currentXp = data.xp ?? 0;
        const newXp = Math.max(0, currentXp - amount * getXpPerInk());
        const revokedBonus = getLevelFromXp(newXp) < getLevelFromXp(currentXp) ? getLevelUpInkBonus() : 0;
        const ink = data.ink || 0;
        tx.update(profileRef, {
          ink: Math.max(0, ink + amount - revokedBonus),
          xp: newXp,
          total_ink_spent: Math.max(0, (data.total_ink_spent || 0) - amount),
          level: getLevelFromXp(newXp),
        });
      });
      return true;
    } catch (err) {
      console.error('잉크 환불 오류:', err);
      return false;
    }
  };

  // 잉크 충전 (상한까지만, 이미 상한을 넘은 잔액은 유지)
  const addInk = async (amount) => {
    if (!user) return false;
    const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(profileRef);
        if (!snap.exists()) throw new Error('NO_PROFILE');
        tx.update(profileRef, { ink: addInkCapped(snap.data().ink, amount) });
      });
      return true;
    } catch (err) {
      console.error('잉크 충전 오류:', err);
      return false;
    }
  };

  // 잉크 확인 후 책 열기 (24시간 이내 재방문은 무료)
  const UNLOCK_DURATION_MS = 24 * 60 * 60 * 1000; // 24시간

  const openBookWithInkCheck = async (book) => {
    // 본인 책은 무조건 무료
    if (book.authorId === user?.uid) {
      setSelectedBook(book);
      setView('book_detail');
      return;
    }

    // 이미 해금된 책인지 확인 (24시간 이내)
    try {
      const unlockedRef = doc(db, 'artifacts', appId, 'users', user.uid, 'unlocked_stories', book.id);
      const unlockedSnap = await getDoc(unlockedRef);
      if (unlockedSnap.exists()) {
        const { unlockedAt } = unlockedSnap.data();
        const elapsed = Date.now() - new Date(unlockedAt).getTime();
        if (elapsed < UNLOCK_DURATION_MS) {
          // 24시간 이내 → 무료로 열기
          setSelectedBook(book);
          setView('book_detail');
          return;
        }
      }
    } catch (e) { /* 조회 실패 시 기존 흐름 진행 */ }

    const requiredInk = getReadInkCost(getLevelFromXp(userProfile?.xp ?? 0));
    if (requiredInk === 0) {
      setSelectedBook(book);
      setView('book_detail');
      if (book.authorId !== user?.uid) {
        try {
          await updateDoc(doc(db, 'artifacts', appId, 'books', book.id), { views: increment(1) });
        } catch (e) { }
      }
      return;
    }
    const currentInk = userProfile?.ink || 0;
    setPendingBook(book);
    setShowInkConfirmModal(true);
    if (currentInk < requiredInk) {
      setError('잉크가 부족합니다! 💧 잉크를 충전해주세요.');
    } else {
      setError(null);
    }
  };

  // 책 열기 (잉크 차감 후)
  const openingRef = useRef(false); // 연타로 두 번 차감되는 것 방지
  const confirmOpenBook = async (isAdReward = false) => {
    if (!pendingBook || openingRef.current) return;
    openingRef.current = true;
    try {
      await doConfirmOpenBook(isAdReward);
    } finally {
      openingRef.current = false;
    }
  };

  const doConfirmOpenBook = async (isAdReward) => {
    const requiredInk = getReadInkCost(getLevelFromXp(userProfile?.xp ?? 0));

    if (!isAdReward) {
      if ((userProfile?.ink || 0) < requiredInk) {
        alert("보유 잉크가 없어요\n잉크 충전 또는 광고를 보고 잉크를 모아보세요");
        return;
      }

      const success = await deductInk(requiredInk);
      if (!success) {
        setError('잉크가 부족하거나 차감에 실패했습니다. 다시 시도해주세요.');
        return;
      }
    }

    const unlockedRef = doc(db, 'artifacts', appId, 'users', user.uid, 'unlocked_stories', pendingBook.id);
    try {
      await setDoc(unlockedRef, {
        unlockedAt: new Date().toISOString()
      }, { merge: true });
    } catch (unlockErr) {
      console.error('열람 기록 실패:', unlockErr);
      if (!isAdReward) await refundInkSpend(requiredInk);
      setError('책을 여는 데 실패했습니다. 잉크는 돌려드렸어요. 다시 시도해주세요.');
      return;
    }

    if (pendingBook.authorId !== user?.uid) {
      try {
        await updateDoc(doc(db, 'artifacts', appId, 'books', pendingBook.id), {
          views: increment(1)
        });
        const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
        await updateDoc(profileRef, {
          totalReadCount: increment(1),
        });
      } catch (viewErr) {
        console.error('조회수 증가 실패:', viewErr);
      }
    }

    setPendingBook(null);
    setShowInkConfirmModal(false);
    setError(null);

    setSelectedBook(pendingBook);
    setView('book_detail');
  };

  // 광고 보고 책 읽기 핸들러
  const handleWatchAdForRead = async () => {
    showRewardVideoAd(
      async () => {
        await confirmOpenBook(true);
      },
      (errMsg) => {
        setError(errMsg);
      }
    );
  };

  const handleBookClick = (book) => {
    openBookWithInkCheck(book);
  };

  return {
    showInkConfirmModal,
    setShowInkConfirmModal,
    pendingBook,
    setPendingBook,
    pendingBookData,
    setPendingBookData,
    showLevelUpModal,
    setShowLevelUpModal,
    newLevel,
    setNewLevel,
    deductInk,
    refundInkSpend,
    addInk,
    openBookWithInkCheck,
    confirmOpenBook,
    handleWatchAdForRead,
    handleBookClick,
    challengeResult,
    setChallengeResult,
  };
};
