import { useState, useEffect, useRef } from 'react';
import {
  doc, setDoc, getDoc, updateDoc, onSnapshot, serverTimestamp, increment, deleteDoc, getDocs, collection, runTransaction
} from 'firebase/firestore';
import { normalizeNickname, isReservedNickname } from '../utils/nicknameUtils';
import { signOut } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { auth, db, functions } from '../firebase';
import { clearPushToken } from '../utils/pushCleanup';
import { rolloverChallengeIfNeeded, getChallengeMonthKey, CHALLENGE_START } from '../utils/challengeUtils';
import { getTodayDateKey } from '../utils/dateUtils';
import { getLevelFromXp, getGradeInfo, getAttendanceInk, getXpToNextLevel, getLevelProgressPercent, DAILY_WRITE_LIMIT, addInkTo } from '../utils/levelUtils';
import { checkAndUnlockAchievements } from '../utils/achievementUtils';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

const INITIAL_INK = 10;

export const useUserProfile = ({ user, setView, setError, viewRef }) => {
  const [userProfile, setUserProfile] = useState(null);
  const [tempNickname, setTempNickname] = useState("");
  const [tempBio, setTempBio] = useState("");
  const [language, setLanguage] = useState('ko');
  const [fontSize, setFontSize] = useState('text-base');
  const [darkMode, setDarkMode] = useState(false);
  const [notifSettings, setNotifSettings] = useState({});
  const [showAttendanceModal, setShowAttendanceModal] = useState(false);
  const [lastAttendanceInk, setLastAttendanceInk] = useState(1);
  const [showSaveSuccessModal, setShowSaveSuccessModal] = useState(false);

  // 출석을 확인한 날짜 (true/false가 아니라 날짜로 기억해야 앱을 켠 채 자정을 넘겨도 다음 날 출석이 처리됨)
  const attendanceCheckedRef = useRef(null);
  // 마지막으로 서버에서 받아 화면에 반영한 값 — 서버 값이 바뀐 필드만 다시 반영해 편집 중인 입력을 지킨다
  const lastSyncedRef = useRef({});
  const syncFromServer = (key, value, setter) => {
    const serialized = JSON.stringify(value ?? null);
    if (lastSyncedRef.current[key] === serialized) return;
    lastSyncedRef.current[key] = serialized;
    if (value !== undefined && value !== null) setter(value);
  };

  const checkAttendance = async (profileRef, today) => {
    if (attendanceCheckedRef.current === today) return;
    attendanceCheckedRef.current = today;
    try {
      await rolloverChallengeIfNeeded(profileRef);
      const challengeMonthKey = getChallengeMonthKey();
      const attendanceInk = await runTransaction(db, async (tx) => {
        const snap = await tx.get(profileRef);
        const data = snap.exists() ? snap.data() : {};
        if (data.lastAttendanceDate === today) return null;
        const currentInk = data.ink || 0;
        const level = getLevelFromXp(data.xp ?? 0);
        const attendanceInk = getAttendanceInk(level);
        const nextInk = addInkTo(currentInk, attendanceInk);

        // attendanceStreak 계산
        let newStreak = 1;
        if (data.lastAttendanceDate) {
          const lastDate = new Date(data.lastAttendanceDate);
          const todayDate = new Date(today);
          const diffDays = Math.round((todayDate - lastDate) / (1000 * 60 * 60 * 24));
          if (diffDays === 1) {
            newStreak = (data.attendanceStreak || 0) + 1;
          }
        }

        const updatePayload = { lastAttendanceDate: today, ink: nextInk, attendanceStreak: newStreak };

        // 월간 챌린지: 출석 카운터 증가 (월 전환·결산은 위 rolloverChallengeIfNeeded가 먼저 처리)
        if (challengeMonthKey >= CHALLENGE_START && data.challenge_month === challengeMonthKey) {
          updatePayload.challenge_attendance = (data.challenge_attendance || 0) + 1;
        }

        tx.update(profileRef, updatePayload);
        return attendanceInk;
      });
      if (attendanceInk === null) return;
      setLastAttendanceInk(attendanceInk);
      setShowAttendanceModal(true);
    } catch (e) {
      console.error('출석 체크 오류:', e);
      attendanceCheckedRef.current = null;
    }
  };

  useEffect(() => {
    if (!user) return;
    const current = { language, fontSize, darkMode, notifSettings };
    const changed = Object.entries(current).filter(([k, v]) =>
      v !== undefined && lastSyncedRef.current[k] !== undefined && lastSyncedRef.current[k] !== JSON.stringify(v ?? null));
    if (changed.length === 0) return;
    const timer = setTimeout(() => {
      const update = Object.fromEntries(changed);
      changed.forEach(([k, v]) => { lastSyncedRef.current[k] = JSON.stringify(v ?? null); });
      updateDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info'), update)
        .catch((e) => console.warn('[설정] 자동 저장 실패', e));
    }, 600);
    return () => clearTimeout(timer);
  }, [user, language, fontSize, darkMode, notifSettings]);

  // 앱을 켠 채 자정을 넘기거나, 백그라운드에서 다음 날 돌아왔을 때 출석 처리
  useEffect(() => {
    if (!user) return;
    const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
    const checkIfNewDay = () => {
      const today = getTodayDateKey();
      // 오늘 아직 확인 안 했으면 확인 (이미 출석했다면 트랜잭션이 아무것도 하지 않고 오늘 날짜만 기억)
      if (attendanceCheckedRef.current !== today) checkAttendance(profileRef, today);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') checkIfNewDay(); };
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(checkIfNewDay, 60 * 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  // 프로필 구독 및 초기화
  useEffect(() => {
    if (!user) {
      setUserProfile(null);
      setTempNickname('');
      return;
    }
    attendanceCheckedRef.current = null;
    lastSyncedRef.current = {};
    const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');

    const initProfile = async () => {
      try {
        const profileSnap = await getDoc(profileRef);

        if (!profileSnap.exists()) {
          console.log('신규 유저 감지, 프로필 문서 생성:', user.uid);
          const initialProfileData = {
            nickname: '',
            language: 'ko',
            fontSize: 'text-base',
            points: 0,
            xp: 0,
            level: 1,
            total_ink_spent: 0,
            ink: INITIAL_INK,
            bookCount: 0,
            dailyGenerationCount: 0,
            dailyFreeReadUsed: false,
            lastGeneratedDate: '',
            lastSeriesGeneratedDate: '',
            lastReadDate: '',
            lastAttendanceDate: '',
            dailyWriteCount: 0,
            lastBookCreatedDate: null,
            lastNicknameChangeDate: null,
            achievements: [],
            totalReadCount: 0,
            totalCommentCount: 0,
            attendanceStreak: 0,
            darkMode: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          };

          await setDoc(profileRef, initialProfileData);
          console.log('✅ 프로필 문서 생성 완료');

          setUserProfile(initialProfileData);
          setTempNickname('');
          setLanguage('ko');
          setFontSize('text-base');

          console.log('📍 프로필 설정 화면으로 이동 (신규 유저)');
          setView('profile_setup');
          return;
        }

        const data = profileSnap.data();

        const needsUpdate = {};
        if (data.ink === undefined || data.ink === null) {
          needsUpdate.ink = INITIAL_INK;
        }
        if (data.level === undefined || data.level === null) {
          needsUpdate.level = 1;
        }
        if (data.xp === undefined || data.xp === null) {
          needsUpdate.xp = 0;
        }
        if (data.total_ink_spent === undefined || data.total_ink_spent === null) {
          needsUpdate.total_ink_spent = 0;
        }
        if (data.dailyWriteCount === undefined || data.dailyWriteCount === null) {
          needsUpdate.dailyWriteCount = 0;
        }
        if (data.lastBookCreatedDate === undefined) {
          needsUpdate.lastBookCreatedDate = null;
        }
        if (data.lastNicknameChangeDate === undefined) {
          needsUpdate.lastNicknameChangeDate = null;
        }
        if (data.achievements === undefined) {
          needsUpdate.achievements = [];
        }
        if (data.totalReadCount === undefined || data.totalReadCount === null) {
          needsUpdate.totalReadCount = 0;
        }
        if (data.totalCommentCount === undefined || data.totalCommentCount === null) {
          needsUpdate.totalCommentCount = 0;
        }
        if (data.attendanceStreak === undefined || data.attendanceStreak === null) {
          needsUpdate.attendanceStreak = 0;
        }
        if (data.darkMode === undefined) {
          needsUpdate.darkMode = false;
        }

        if (Object.keys(needsUpdate).length > 0) {
          try {
            await updateDoc(profileRef, needsUpdate);
            return;
          } catch (err) {
            console.error('프로필 초기화 오류:', err);
          }
        }

        setUserProfile(data);
        setTempNickname(data.nickname || '');
        setTempBio(data.bio || '');

        if (data.language) setLanguage(data.language);
        if (data.fontSize) setFontSize(data.fontSize);
        if (data.darkMode !== undefined) setDarkMode(data.darkMode);
        if (data.notifSettings) setNotifSettings(data.notifSettings);

        const today = getTodayDateKey();
        if (data.lastAttendanceDate !== today) checkAttendance(profileRef, today);

        if (!data.nickname || data.nickname.trim() === '') {
          console.log('📍 프로필 설정 화면으로 이동 (닉네임 없음)');
          setView('profile_setup');
        } else {
          console.log('🏠 홈 화면으로 이동 (닉네임 있음:', data.nickname, ')');
          if (viewRef.current === 'login' || viewRef.current === 'profile_setup' || !viewRef.current) {
            setView('home');
          }
        }
      } catch (err) {
        console.error('프로필 초기화 오류:', err);
        setError('프로필을 불러오는데 실패했습니다.');
      }
    };

    initProfile();

    const unsubscribe = onSnapshot(profileRef, (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        console.log('📊 프로필 스냅샷 업데이트:', {
          hasNickname: !!data.nickname,
          nickname: data.nickname || '(없음)'
        });

        checkAndUnlockAchievements(user.uid, data);
        setUserProfile(data);
        syncFromServer('nickname', data.nickname || null, setTempNickname);
        syncFromServer('bio', data.bio ?? '', setTempBio);
        syncFromServer('language', data.language, setLanguage);
        syncFromServer('fontSize', data.fontSize, setFontSize);
        syncFromServer('darkMode', data.darkMode, setDarkMode);
        syncFromServer('notifSettings', data.notifSettings, setNotifSettings);

        const today = getTodayDateKey();
        if (data.lastAttendanceDate !== today) checkAttendance(profileRef, today);

        if (!data.nickname || data.nickname.trim() === '') {
          if (viewRef.current === 'home' || viewRef.current === 'profile' || viewRef.current === 'login') {
            console.log('📍 프로필 설정 화면으로 이동 (snapshot: 닉네임 없음)');
            setView('profile_setup');
          }
        } else {
          if (viewRef.current === 'profile_setup' || viewRef.current === 'login') {
            console.log('🏠 홈 화면으로 이동 (snapshot: 닉네임 있음:', data.nickname, ')');
            setView('home');
          }
        }
      } else {
        console.warn('⚠️ 프로필 문서가 존재하지 않습니다.');
        if (viewRef.current !== 'profile_setup' && viewRef.current !== 'login') {
          setView('profile_setup');
        }
      }
    }, (err) => {
      console.error("❌ Profile snapshot error:", err);
      setError('프로필을 불러오는데 실패했습니다. 페이지를 새로고침해주세요.');
    });

    return () => unsubscribe();
  }, [user]);

  // 닉네임 변경 제한 로직 포함한 saveProfile 함수
  const saveProfile = async () => {
    if (!tempNickname.trim()) return;
    if (!user) {
      setError('로그인이 필요합니다.');
      return;
    }

    try {
      const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
      const profileSnap = await getDoc(profileRef);
      const currentProfile = profileSnap.exists() ? profileSnap.data() : null;

      const newNickname = tempNickname.trim();
      const isNicknameChanged = currentProfile?.nickname && currentProfile.nickname !== newNickname;

      if (isNicknameChanged && currentProfile?.lastNicknameChangeDate) {
        const lastChangeDate = currentProfile.lastNicknameChangeDate?.toDate?.()
          || (currentProfile.lastNicknameChangeDate?.seconds
            ? new Date(currentProfile.lastNicknameChangeDate.seconds * 1000)
            : null);

        if (lastChangeDate) {
          const now = new Date();
          const daysSinceLastChange = Math.floor((now - lastChangeDate) / (1000 * 60 * 60 * 24));

          if (daysSinceLastChange < 30) {
            const remainingDays = 30 - daysSinceLastChange;
            setError(`닉네임은 한 달에 한 번만 변경 가능합니다. (${remainingDays}일 후 변경 가능)`);
            return;
          }
        }
      }

      if (newNickname.length > 6) {
        setError('닉네임은 최대 6글자까지 입력 가능합니다.');
        return;
      }

      const nicknamePattern = /^[가-힣a-zA-Z0-9\s]+$/;
      if (!nicknamePattern.test(newNickname)) {
        setError('닉네임은 완성된 한글, 영어, 숫자, 공백만 사용할 수 있습니다. (ㅋㅋ 같은 자음·모음만은 안 돼요)');
        return;
      }
      if (isReservedNickname(newNickname)) {
        setError('운영자로 오해할 수 있는 닉네임은 쓸 수 없어요.');
        return;
      }

      const isFirstTimeUser = !currentProfile?.lastNicknameChangeDate && !currentProfile?.nickname;
      const isOnlySettingsChange = !isNicknameChanged && currentProfile?.nickname === newNickname;

      const updateData = {
        language: language,
        fontSize: fontSize,
        darkMode: darkMode,
        notifSettings: notifSettings,
        bio: tempBio.trim().slice(0, 100),
        updatedAt: serverTimestamp()
      };

      if (!currentProfile?.nickname || isNicknameChanged) {
        updateData.nickname = newNickname;
        if (isNicknameChanged && !isFirstTimeUser) {
          updateData.lastNicknameChangeDate = serverTimestamp();
        }
      }

      // 닉네임을 새로 정하거나 바꿀 때: 예약 문서로 중복 방지 (규칙상 남이 가진 이름은 만들 수 없음)
      if (updateData.nickname) {
        const newKey = normalizeNickname(newNickname);
        const oldKey = currentProfile?.nickname ? normalizeNickname(currentProfile.nickname) : null;
        try {
          await runTransaction(db, async (tx) => {
            const newRef = doc(db, 'artifacts', appId, 'nicknames', newKey);
            const snap = await tx.get(newRef);
            if (snap.exists() && snap.data().uid !== user.uid) throw new Error('NICKNAME_TAKEN');
            const oldRef = oldKey && oldKey !== newKey ? doc(db, 'artifacts', appId, 'nicknames', oldKey) : null;
            const oldSnap = oldRef ? await tx.get(oldRef) : null;
            if (!snap.exists()) tx.set(newRef, { uid: user.uid, nickname: newNickname, createdAt: serverTimestamp() });
            if (oldSnap?.exists() && oldSnap.data().uid === user.uid) tx.delete(oldRef);
          });
        } catch (e) {
          if (e.message === 'NICKNAME_TAKEN') {
            setError('이미 다른 작가가 쓰고 있는 닉네임이에요.');
            return;
          }
          throw e;
        }
      }

      await setDoc(profileRef, updateData, { merge: true });

      console.log('✅ 프로필 저장 완료:', {
        ...updateData,
        isFirstTimeUser,
        isOnlySettingsChange,
        isNicknameChanged
      });

      setUserProfile((prev) => ({
        ...prev,
        ...updateData,
        nickname: newNickname
      }));

      if (viewRef.current === 'profile_setup') {
        setView('home');
      }

      if (isFirstTimeUser) {
        setShowSaveSuccessModal(true);
      } else if (isOnlySettingsChange) {
        alert('설정이 저장되었습니다.');
      } else if (isNicknameChanged) {
        alert(`닉네임이 "${newNickname}"으로 변경되었습니다.`);
      }
    } catch (e) {
      console.error("Save failed", e);
      setError("저장에 실패했습니다. 다시 시도해주세요.");
    }
  };

  // 개발용 리셋
  // 개발용 리셋 (집필 횟수 및 슬롯 초기화)
  const handleDevReset = async () => {
    if (!user) {
      alert('로그인이 필요합니다.');
      return;
    }

    const confirmMessage = '⚠️ 집필 리셋 기능입니다.\n\n다음 작업이 수행됩니다:\n1. 오늘 시리즈 집필 슬롯 초기화 (잠김 해제)\n2. 내 하루 집필 횟수 초기화 (다시 쓰기 가능)\n\n※ 잉크, 레벨, 닉네임 등은 그대로 유지됩니다.\n\n계속하시겠습니까?';
    if (!window.confirm(confirmMessage)) {
      return;
    }

    try {
      console.log('🔄 집필 리셋 시작...');

      // 1. 시리즈 집필 슬롯 초기화
      const dailySeriesRef = collection(db, 'artifacts', appId, 'public', 'data', 'daily_series_slot');
      const dailySeriesSnapshot = await getDocs(dailySeriesRef);
      const dailySeriesDeletePromises = dailySeriesSnapshot.docs.map((slotDoc) => deleteDoc(slotDoc.ref));
      await Promise.all(dailySeriesDeletePromises);
      console.log(`✅ 시리즈 집필 슬롯 ${dailySeriesSnapshot.docs.length}개 초기화 완료`);

      // 2. 내 집필 횟수 초기화
      const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
      await updateDoc(profileRef, {
        dailyWriteCount: 0,
        lastBookCreatedDate: null, // 날짜도 초기화하여 확실하게 다시 쓰기 가능하도록
        updatedAt: serverTimestamp()
      });

      console.log('✅ 내 집필 횟수 초기화 완료');

      alert('집필 리셋이 완료되었습니다. 페이지를 새로고침합니다.');
      window.location.reload();

    } catch (error) {
      console.error('❌ 리셋 실패:', error);
      alert(`리셋에 실패했습니다: ${error.message}`);
    }
  };

  // 포인트 획득
  const earnPoints = async (amount) => {
    try {
      const profileRef = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info');
      await updateDoc(profileRef, { points: increment(amount) });
    } catch (e) {
      console.error("Points update failed", e);
    }
  };

  // 계정 탈퇴
  // 계정 탈퇴: 서버(deleteAccount)가 공개 책·댓글을 '탈퇴한 작가'로 바꾸고 개인 데이터를 지운 뒤 마지막에 계정을 삭제한다.
  // (예전엔 앱이 프로필을 먼저 지우고 계정 삭제를 시도해서, '최근 로그인 필요' 오류가 나면 데이터만 사라지고 계정이 남았음)
  const handleDeleteAccount = async () => {
    if (!user) {
      setError('로그인이 필요합니다.');
      return false;
    }
    try {
      await clearPushToken(user.uid);
      const deleteAccountFn = httpsCallable(functions, 'deleteAccount', { timeout: 300000 });
      await deleteAccountFn({});
      if (Capacitor.isNativePlatform()) {
        await FirebaseAuthentication.signOut().catch(() => {});
      }
      await signOut(auth).catch(() => {});
      setUserProfile(null);
      setView('login');
      setError(null);
      return true;
    } catch (err) {
      console.error('계정 탈퇴 오류:', err);
      alert(err?.message || '탈퇴 처리 중 문제가 생겼어요. 잠시 후 다시 시도해주세요.');
      return false;
    }
  };

  return {
    userProfile,
    setUserProfile,
    tempNickname,
    setTempNickname,
    tempBio,
    setTempBio,
    language,
    setLanguage,
    fontSize,
    setFontSize,
    darkMode,
    setDarkMode,
    notifSettings,
    setNotifSettings,
    showAttendanceModal,
    setShowAttendanceModal,
    lastAttendanceInk,
    showSaveSuccessModal,
    setShowSaveSuccessModal,
    saveProfile,
    handleDevReset,
    handleDeleteAccount,
    getTodayDateKey,
    appId,
    INITIAL_INK,
    earnPoints,
    levelInfo: userProfile ? (() => {
      const xp = userProfile.xp ?? 0;
      const level = getLevelFromXp(xp);
      const grade = getGradeInfo(level);
      return {
        level,
        nextLevelXp: getXpToNextLevel(xp),
        progress: getLevelProgressPercent(xp),
        currentExp: xp,
        remainingExp: getXpToNextLevel(xp),
        gradeIcon: grade.icon,
        title: grade.gradeName,
        titleKey: grade.gradeKey,
        badge: grade.badge,
        badgeStyle: grade.badgeStyle
      };
    })() : { level: 1, nextLevelXp: 100, progress: 0, currentExp: 0, remainingExp: 100, gradeIcon: '🌱', title: '새싹', titleKey: 'sprout', badge: null, badgeStyle: 'bg-green-500' },
    remainingDailyWrites: userProfile ? Math.max(0, DAILY_WRITE_LIMIT - (userProfile.lastBookCreatedDate === getTodayDateKey() ? (userProfile.dailyWriteCount || 0) : 0)) : 2,
    dailyWriteCount: userProfile && userProfile.lastBookCreatedDate === getTodayDateKey() ? (userProfile.dailyWriteCount || 0) : 0,
    lastBookCreatedDate: userProfile?.lastBookCreatedDate || null,
    isNoticeAdmin: user?.email === 'admin@odok.app' || user?.email === 'banlan21@gmail.com', // 관리자 권한 부여 (정확한 이메일만)
    isAdmin: user?.email === 'banlan21@gmail.com',
  };
};
