// src/utils/challengeUtils.js
// 월간 챌린지 월 전환 (결산 + 초기화)
// - 출석·완독·집필·좋아요(서버) 중 무엇이 먼저 실행되든 이 함수 하나로만 달을 넘긴다.
//   예전엔 네 곳이 각자 카운터를 초기화해서, 결산보다 초기화가 먼저 일어나면 지난달 보상이 사라졌다.
// - 서버 onBookLiked(functions/index.js)도 같은 규칙으로 전환한다. 규칙을 바꾸면 두 곳을 함께 바꿀 것.
import { runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { addInkCapped } from './levelUtils';

export const CHALLENGE_START = '2026_04';
// 월말 자동 결산 대상: 완독 챌린지 (수동으로 받지 않았으면 자동 지급)
const SETTLE_GOAL = 5;
const SETTLE_REWARD = 10;

// 한국 시간 기준 'YYYY_MM' (서버와 기기 시간대가 달라도 같은 달로 계산)
export const getChallengeMonthKey = (date = new Date()) => {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return `${kst.getUTCFullYear()}_${String(kst.getUTCMonth() + 1).padStart(2, '0')}`;
};

/**
 * 프로필의 챌린지 달이 지났으면 지난달을 결산하고 이번 달로 초기화한다 (트랜잭션).
 * @returns 이번 호출이 결산한 결과 (challenge_last_result) 또는 null
 */
export const rolloverChallengeIfNeeded = async (profileRef) => {
  const monthKey = getChallengeMonthKey();
  if (monthKey < CHALLENGE_START) return null;
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(profileRef);
    if (!snap.exists()) return null;
    const d = snap.data();
    if (d.challenge_month === monthKey) return null;

    const update = {
      challenge_month: monthKey,
      challenge_reads: 0,
      challenge_writes: 0,
      challenge_likes: 0,
      challenge_attendance: 0,
      challenge_claimed_map: {},
      challenge_claimed: false,
    };
    const prev = d.challenge_month;
    let result = null;
    if (prev && prev >= CHALLENGE_START && d.challenge_settled_month !== prev) {
      const reads = d.challenge_reads || 0;
      const success = reads >= SETTLE_GOAL;
      // 완독 챌린지를 이미 손으로 받았으면 중복 지급하지 않음
      const alreadyClaimed = !!d.challenge_claimed_map?.reads || d.challenge_claimed === true;
      const rewarded = success && !alreadyClaimed;
      if (rewarded) update.ink = addInkCapped(d.ink, SETTLE_REWARD);
      result = { monthKey: prev, reads, goal: SETTLE_GOAL, result: success ? 'success' : 'fail', rewarded, seen: false };
      update.challenge_settled_month = prev;
      update.challenge_last_result = result;
    }
    tx.update(profileRef, update);
    return result;
  });
};
