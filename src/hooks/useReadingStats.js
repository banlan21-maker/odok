// src/hooks/useReadingStats.js
// 독서 통계: 책 완독 기록(public/data/book_completions) + 예전 AI 스토리 완독(read_history) + 읽는 중인 책 진행률
// (예전엔 쓰이지 않는 read_history만 읽어서 책을 완독해도 0으로 나왔음)
import { useState, useEffect } from 'react';
import { collection, query, orderBy, where, getDocs, limit } from 'firebase/firestore';
import { db } from '../firebase';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

// 한국 시간 기준 'YYYY-MM-DD'
const kstDateKey = (date) => new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
const toDate = (v) => (v?.toDate ? v.toDate() : (v ? new Date(v) : null));

/**
 * @param {object} params
 * @param {object} params.user
 * @param {any} params.refreshKey 값이 바뀌면 다시 계산 (프로필 탭에 들어올 때 등)
 */
export const useReadingStats = ({ user, refreshKey }) => {
  const [stats, setStats] = useState({
    totalReads: 0,
    thisMonthReads: 0,
    streak: 0,
    recentBooks: [],
    completedBookIds: [],
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) { setLoading(false); return; }

    const load = async () => {
      try {
        const [completionSnap, historySnap, progressSnap] = await Promise.all([
          getDocs(query(collection(db, 'artifacts', appId, 'public', 'data', 'book_completions'), where('userId', '==', user.uid))),
          getDocs(collection(db, 'artifacts', appId, 'users', user.uid, 'read_history')),
          getDocs(query(collection(db, 'artifacts', appId, 'users', user.uid, 'reading_progress'), orderBy('updatedAt', 'desc'), limit(20))),
        ]);

        const completedBookIds = completionSnap.docs.map(d => d.data().bookId).filter(Boolean);
        const readDates = [
          ...completionSnap.docs.map(d => toDate(d.data().createdAt)),
          ...historySnap.docs.map(d => toDate(d.data().readAt)),
        ].filter(d => d && !isNaN(d));

        const todayKey = kstDateKey(new Date());
        const monthPrefix = todayKey.slice(0, 7);
        const dayKeys = new Set(readDates.map(kstDateKey));
        const thisMonthReads = readDates.filter(d => kstDateKey(d).startsWith(monthPrefix)).length;

        // 연속 완독 일수 (오늘 아직 안 읽었으면 어제부터 이어서 셈)
        let streak = 0;
        for (let i = 0; i < 365; i++) {
          const key = kstDateKey(new Date(Date.now() - i * 24 * 60 * 60 * 1000));
          if (dayKeys.has(key)) streak++;
          else if (i > 0) break;
        }

        const completedSet = new Set(completedBookIds);
        const recentBooks = progressSnap.docs
          .map(d => ({ bookId: d.id, ...d.data() }))
          .filter(p => p.ratio > 0.02 && p.ratio < 0.9 && !completedSet.has(p.bookId));

        setStats({
          totalReads: readDates.length,
          thisMonthReads,
          streak,
          recentBooks,
          completedBookIds,
        });
      } catch (err) {
        console.error('독서 통계 조회 실패:', err);
      } finally {
        setLoading(false);
      }
    };

    load();
  }, [user, refreshKey]);

  return { stats, loading };
};
