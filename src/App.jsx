import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import {
  BookOpen, Coffee, Lightbulb, ChevronLeft,
  RefreshCw, Book, Calendar, List, ArrowRight, User, PenTool, Save,
  Star, MessageCircle, Reply, Send, MoreHorizontal, Bookmark, Heart, Globe, Home, Edit2, Flag, X, Library, Vote, Trophy, CheckCircle, Smile, Zap, Brain, Sparkles, LogOut, Lock, Droplets, Video, ShoppingBag, Settings
} from 'lucide-react';

// Hooks
import { useAuth } from './hooks/useAuth';
import { useUserProfile } from './hooks/useUserProfile';
import { useNotices } from './hooks/useNotices';
import { useInkSystem } from './hooks/useInkSystem';
import { useBooks } from './hooks/useBooks';
import { useComments } from './hooks/useComments';
import { useStoryReader } from './hooks/useStoryReader';
import { useAchievements } from './hooks/useAchievements';
import { useFollows } from './hooks/useFollows';

// Utils & Data
import { T, genres } from './data';
import { getReadInkCost } from './utils/levelUtils';
import { getTodayDateKey } from './utils/dateUtils';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

// Components — 초기 로딩 필수
import HomeView from './components/HomeView';
import { formatInk } from './utils/numberFormat';

// Components — Lazy (조건부 렌더링, 코드 스플리팅)
const GenreSelectView = lazy(() => import('./components/GenreSelectView'));
const StoryListView = lazy(() => import('./components/StoryListView'));
const ReaderView = lazy(() => import('./components/ReaderView'));
const LibraryView = lazy(() => import('./components/LibraryView'));
const LibraryMainView = lazy(() => import('./components/LibraryMainView'));
const ProfileView = lazy(() => import('./components/ProfileView'));
const WriteView = lazy(() => import('./components/WriteView'));
const ArchiveView = lazy(() => import('./components/ArchiveView'));
const BookDetail = lazy(() => import('./components/BookDetail'));
const PremiumCoverModal = lazy(() => import('./components/PremiumCoverModal'));
const StoreView = lazy(() => import('./components/StoreView'));
const BagModal = lazy(() => import('./components/BagModal'));
const RainbowInkModal = lazy(() => import('./components/RainbowInkModal'));
const MagicEraserModal = lazy(() => import('./components/MagicEraserModal'));
const GoldenPenModal = lazy(() => import('./components/GoldenPenModal'));
const GiftModal = lazy(() => import('./components/GiftModal'));
const PaintbrushModal = lazy(() => import('./components/PaintbrushModal'));
const BookPreviewModal = lazy(() => import('./components/BookPreviewModal'));
const SettingsModal = lazy(() => import('./components/SettingsModal'));
const MegaphoneModal = lazy(() => import('./components/MegaphoneModal'));
const ChallengeResultModal = lazy(() => import('./components/ChallengeResultModal'));
const AuthorProfileModal = lazy(() => import('./components/AuthorProfileModal'));
import { useInventory } from './hooks/useInventory';
import { useHighlights } from './hooks/useHighlights';
import { usePushNotifications } from './hooks/usePushNotifications';
import { useMailbox } from './hooks/useMailbox';
// MailboxModal은 NotificationModal에 통합됨
import { useLastReadBook } from './hooks/useLastReadBook';
import { useNotificationHistory } from './hooks/useNotificationHistory';
import { useReadingStats } from './hooks/useReadingStats';
const NotificationModal = lazy(() => import('./components/NotificationModal'));
import ContinueReadingBar from './components/ContinueReadingBar';
import { db, functions } from './firebase';
import { httpsCallable } from 'firebase/functions';
import { doc, getDoc, setDoc } from 'firebase/firestore';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

// package.json 버전을 vite define으로 주입 → 실제 릴리스 버전과 자동 일치 (수동 관리 불필요)
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.2.4';

const STORE_URL = 'https://play.google.com/store/apps/details?id=com.banlan21.odok';
const DEFAULT_UPDATE_MSG = '새로운 버전이 출시되었습니다. 원활한 사용을 위해 업데이트를 진행해주세요.';

const compareVersions = (v1, v2) => {
  const p1 = v1.split('.').map(Number);
  const p2 = v2.split('.').map(Number);
  for (let i = 0; i < Math.max(p1.length, p2.length); i++) {
    const a = p1[i] || 0;
    const b = p2[i] || 0;
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return 0;
};

const App = () => {

  // Shared State
  const [view, setView] = useState('profile_setup');
  const viewRef = useRef(view);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  // 앱 시작 시 버전 체크
  useEffect(() => {
    const checkVersion = async () => {
      try {
        const versionRef = doc(db, 'app_settings', 'version_info');
        const snap = await getDoc(versionRef);
        if (!snap.exists()) {
          await setDoc(versionRef, {
            latest_version: APP_VERSION,
            store_url: STORE_URL,
            update_msg: DEFAULT_UPDATE_MSG,
          });
          return;
        }
        const settings = snap.data();
        const latestVer = settings.latest_version || settings.min_version || APP_VERSION;
        // 업데이트 모달은 네이티브(스토어 설치본)에서만 — 웹은 호스팅으로 자동 갱신됨
        if (compareVersions(APP_VERSION, latestVer) < 0 && Capacitor.isNativePlatform()) {
          setForceUpdate({
            storeUrl: settings.store_url || STORE_URL,
            updateMsg: settings.update_msg || DEFAULT_UPDATE_MSG,
          });
        }
      } catch (err) {
        console.warn('[버전 체크] 오류:', err);
      }
    };

    checkVersion();
  }, []);

  const [error, setError] = useState(null);
  const [selectedBook, setSelectedBook] = useState(null);
  const [showExitModal, setShowExitModal] = useState(false);

  // 1. Auth Hook
  const {
    user,
    handleGoogleLogin,
    handleLogout,
    showInAppBrowserWarning
  } = useAuth({ setView, viewRef });

  // 2. User Profile Hook
  const {
    userProfile, setUserProfile,
    tempNickname, setTempNickname, tempBio, setTempBio,
    language, setLanguage,
    fontSize, setFontSize,
    darkMode, setDarkMode,
    notifSettings, setNotifSettings,
    isNoticeAdmin, saveProfile,
    showSaveSuccessModal, setShowSaveSuccessModal,
    showAttendanceModal, setShowAttendanceModal,
    lastAttendanceInk,
    handleDevReset, handleDeleteAccount,
    earnPoints,
    levelInfo, remainingDailyWrites
  } = useUserProfile({ user, setView, setError, viewRef });

  // 관리자 자동 버전 동기화: 관리자가 새 버전 APK로 앱을 열면 Firestore latest_version 자동 업데이트
  useEffect(() => {
    if (!user?.email) return;
    const isAdmin = user.email === 'banlan21@gmail.com';
    if (!isAdmin) return;

    const syncAdminVersion = async () => {
      try {
        const versionRef = doc(db, 'app_settings', 'version_info');
        const snap = await getDoc(versionRef);
        const currentLatest = snap.exists()
          ? (snap.data().latest_version || snap.data().min_version || '1.0.0')
          : '1.0.0';
        if (compareVersions(APP_VERSION, currentLatest) > 0) {
          await setDoc(versionRef, { latest_version: APP_VERSION, min_version: APP_VERSION }, { merge: true });
          console.log(`[버전 동기화] ${currentLatest} → ${APP_VERSION}`);
        }
      } catch (err) {
        console.warn('[버전 동기화] 오류:', err);
      }
    };

    syncAdminVersion();
  }, [user]);

  // 3. Ink System Hook
  const {
    showInkConfirmModal, setShowInkConfirmModal,
    pendingBook, setPendingBook,
    pendingBookData, setPendingBookData,
    showLevelUpModal, setShowLevelUpModal,
    newLevel, setNewLevel,
    deductInk, addInk, refundInkSpend,
    confirmOpenBook,
    handleWatchAdForRead, handleBookClick,
    challengeResult, setChallengeResult,
  } = useInkSystem({
    user,
    userProfile,
    setView,
    setError,
    setSelectedBook
  });

  // 4. Books Hook
  const {
    books,
    libraryFilter, setLibraryFilter,
    slotStatus,
    todayBooks, weeklyBestBooks, allTimeBestBooks, topWriters,
    isLoadingHomeData,
    isWritingInProgress, setIsWritingInProgress,
    showWritingCompleteModal, setShowWritingCompleteModal,
    authorProfiles,
    promotions,
    createPromotion,
    handleBookGenerated,
    myAnonymousBookIds,
    saveFairytale
  } = useBooks({
    user,
    userProfile,
    setError,
    deductInk,
    addInk,
    setShowInkConfirmModal,
    setPendingBookData
  });

  // 5. Notices Hook
  const {
    notices,
    selectedNotice, setSelectedNotice,
    isNoticeEditorOpen, setIsNoticeEditorOpen,
    noticeTitle, setNoticeTitle,
    noticeContent, setNoticeContent,
    isSavingNotice,
    openNoticeEditor,
    saveNotice,
    deleteNotice
  } = useNotices({ user, isNoticeAdmin });

  // 6. Story Reader Hook
  const storyReaderHook = useStoryReader({
    user,
    userProfile,
    view,
    setView,
    setError,
    earnPoints
  });

  // 7. Comments Hook
  const commentsHook = useComments({
    user,
    userProfile,
    currentStory: storyReaderHook.currentStory,
    view,
    setError,
    earnPoints
  });

  const submitRatingWrapper = async (stars) => {
    await storyReaderHook.submitRating(stars);
    await commentsHook.checkAndGiveReward(storyReaderHook.currentStory.id);
  };

  // 8. Achievements Hook
  const {
    achievementToShow,
    showAchievementModal,
    setShowAchievementModal
  } = useAchievements({ userProfile });

  // 9. Follows Hook
  const {
    follows,
    followAuthor,
    unfollowAuthor,
    isFollowing
  } = useFollows({ user, books });

  // 10. Inventory Hook
  const {
    purchaseItem,
    isPurchasing,
    useItem,
    getInventory,
    getItemQuantity,
    getTotalItems,
  } = useInventory({ user, userProfile });

  const [showBagModal, setShowBagModal] = useState(false);
  const [showRainbowInkModal, setShowRainbowInkModal] = useState(false);
  const [showMagicEraserModal, setShowMagicEraserModal] = useState(false);
  const [showGoldenPenModal, setShowGoldenPenModal] = useState(false);
  const [giftTargetItem, setGiftTargetItem] = useState(null);
  const [showPaintbrushModal, setShowPaintbrushModal] = useState(false);
  const [previewBook, setPreviewBook] = useState(null);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showMegaphoneModal, setShowMegaphoneModal] = useState(false);
  const [authorProfileUserId, setAuthorProfileUserId] = useState(null);
  const [profileSubTab, setProfileSubTab] = useState('profile'); // 'profile' | 'store'
  const [forceUpdate, setForceUpdate] = useState(null); // null | { storeUrl, updateMsg }

  const { highlights, addHighlight, deleteHighlight } = useHighlights({ user });
  usePushNotifications({ user });
  const { mailboxItems, unclaimedCount } = useMailbox({ user });
  const { notifications, unreadCount } = useNotificationHistory({ user });
  const [showNotifications, setShowNotifications] = useState(false);
  const { stats: readingStats } = useReadingStats({ user, refreshKey: view === 'profile' });

  const [lastReadRefresh, setLastReadRefresh] = useState(0);
  const { lastReadBook, lastReadRatio, dismiss: dismissLastRead, clearLastRead } = useLastReadBook({ user, books, refreshTrigger: lastReadRefresh });

  // 책 클릭 시 미리보기 모달 먼저 열기
  const handleBookClickWithPreview = (book) => {
    setPreviewBook(book);
  };

  // profile 탭 이탈 시 서브탭 초기화
  useEffect(() => {
    if (view !== 'profile') setProfileSubTab('profile');
  }, [view]);

  const t = T[language] || T.ko;

  // Android 뒤로가기 버튼 처리
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const handler = CapApp.addListener('backButton', () => {
      const v = viewRef.current;
      if (v === 'reader') {
        setView('home');
      } else if (v === 'book_detail') {
        setSelectedBook(null);
        setView('home');
        setLastReadRefresh(prev => prev + 1);
      } else if (v === 'write') {
        if (!confirm('작성 중인 내용이 사라집니다. 나가시겠습니까?')) return;
        setView('home');
      } else if (v === 'genre_select' || v === 'story_list') {
        setView('home');
      } else if (v !== 'home' && v !== 'login' && v !== 'profile_setup') {
        setView('home');
      } else if (v === 'home') {
        setShowExitModal(true);
      }
    });
    return () => { handler.then(h => h.remove()); };
  }, []);

  const filteredStories = storyReaderHook.stories.filter(s => {
    if (s.genreId !== storyReaderHook.selectedGenre?.id) return false;
    if (storyReaderHook.selectedSubGenre && s.subGenre !== storyReaderHook.selectedSubGenre.id) return false;
    if (!storyReaderHook.selectedSubGenre && s.subGenre) return false;
    return true;
  }).sort((a, b) => b.date.localeCompare(a.date));

  const hasTodayStory = filteredStories.some(s => s.date === getTodayDateKey());
  const isSeriesLimitReached = (userProfile?.lastSeriesGeneratedDate === getTodayDateKey());

  return (
    <div className={`${darkMode ? 'dark' : ''} bg-gray-100 dark:bg-slate-950 min-h-screen flex justify-center items-center`}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Jua&family=Noto+Serif+KR:wght@400;700&family=Nanum+Myeongjo:wght@400;700;800&family=Noto+Sans+KR:wght@400;700&family=Gaegu:wght@400;700&family=Song+Myung&display=swap'); .font-jua { font-family: 'Jua', sans-serif; } .scrollbar-hide::-webkit-scrollbar { display: none; }`}</style>
      <div className="w-full max-w-md bg-slate-50 dark:bg-slate-900 h-[100dvh] flex flex-col shadow-2xl relative overflow-hidden text-slate-900 dark:text-slate-50 font-sans selection:bg-orange-200" style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>

        {/* In-App Browser Warning */}
        {showInAppBrowserWarning && (
          <div className="fixed inset-0 z-[9999] bg-black/90 backdrop-blur-sm flex items-center justify-center p-6">
            <div className="bg-white rounded-3xl p-8 max-w-sm w-full shadow-2xl space-y-6">
              <div className="text-center space-y-2">
                <h2 className="text-2xl font-black text-slate-800">{t.in_app_browser_title}</h2>
                <p className="text-sm text-slate-600">{t.in_app_browser_desc}</p>
              </div>
            </div>
          </div>
        )}

        {/* Header */}
        <header className="flex-none bg-white/90 dark:bg-slate-800/90 backdrop-blur-md border-b border-slate-100 dark:border-slate-700 z-40 px-4 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {(view === 'write' || view === 'library' || view === 'archive' || view === 'profile' || view === 'book_detail') ? (
              <button onClick={() => {
                if (view === 'book_detail') {
                  const isMyBook = selectedBook?.authorId === user?.uid || myAnonymousBookIds.includes(selectedBook?.id);
                  setSelectedBook(null);
                  setView(isMyBook ? 'archive' : 'library');
                  setLastReadRefresh(prev => prev + 1);
                } else if (view === 'write') {
                  if (!confirm(t.write_exit_confirm || '작성 중인 내용이 사라집니다. 나가시겠습니까?')) return;
                  setView('home');
                } else {
                  setView('home');
                }
              }} className="p-2 -ml-2 rounded-full hover:bg-slate-50 dark:hover:bg-slate-700"><ChevronLeft className="w-6 h-6 text-slate-600 dark:text-slate-300" /></button>
            ) : view !== 'home' && view !== 'profile_setup' ? (
              <button onClick={() => {
                if (view === 'reader') setView('list');
                else if (view === 'list') {
                  if (storyReaderHook.selectedGenre?.hasSubGenre) setView('genre_select');
                  else setView('library_main');
                }
                else if (view === 'genre_select') setView('library_main');
                else if (view === 'notice_list') setView('home');
                else setView('home');
              }} className="p-2 -ml-2 rounded-full hover:bg-slate-50 dark:hover:bg-slate-700"><ChevronLeft className="w-6 h-6 text-slate-600 dark:text-slate-300" /></button>
            ) : <Book className="w-6 h-6 text-orange-600" />}
            <h1 className="text-sm font-jua text-slate-800 dark:text-slate-100 leading-3 whitespace-pre-line text-center pt-1">{t.app_name}</h1>
          </div>
          <div className="flex items-center gap-3">
            {userProfile && (
              <div className="flex items-center gap-1.5">
                <div className="flex items-center gap-1 bg-orange-50 dark:bg-orange-950/30 px-2 py-1 rounded-lg">
                  <span className="text-xs">✏️</span>
                  <span className="text-xs font-black text-orange-600 dark:text-orange-400">{remainingDailyWrites}</span>
                </div>
                <div className="flex items-center gap-1 bg-sky-50 dark:bg-sky-950/30 px-2 py-1 rounded-lg">
                  <span className="text-xs">💧</span>
                  <span className="text-xs font-black text-sky-600 dark:text-sky-400">{formatInk(userProfile.ink)}</span>
                </div>
                {/* 소식함 버튼 */}
                <button
                  onClick={() => setShowNotifications(true)}
                  className="relative flex items-center justify-center w-8 h-8 rounded-lg bg-purple-50 dark:bg-purple-950/30 hover:bg-purple-100 dark:hover:bg-purple-900 transition-colors"
                >
                  <span className="text-sm">📬</span>
                  {(unreadCount + unclaimedCount) > 0 && (
                    <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-red-500 text-white text-[9px] font-black flex items-center justify-center leading-none">
                      {(unreadCount + unclaimedCount) > 9 ? '9+' : (unreadCount + unclaimedCount)}
                    </span>
                  )}
                </button>
                <button
                  onClick={() => setShowBagModal(true)}
                  className="relative flex items-center justify-center w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-900 transition-colors"
                >
                  <span className="text-sm">🎒</span>
                  {getTotalItems() > 0 && (
                    <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-orange-500 text-white text-[9px] font-black flex items-center justify-center leading-none">
                      {getTotalItems() > 9 ? '9+' : getTotalItems()}
                    </span>
                  )}
                </button>
                <button
                  onClick={() => setShowSettingsModal(true)}
                  className="flex items-center justify-center w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors"
                >
                  <span className="text-sm">⚙️</span>
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Main Content */}
        <main id="main-content" className="flex-1 overflow-y-auto scrollbar-hide pb-20 px-5 relative">
        <Suspense fallback={<div className="flex items-center justify-center py-20"><div className="w-8 h-8 border-4 border-slate-200 border-t-orange-500 rounded-full animate-spin" /></div>}>

          {storyReaderHook.isHelpModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-md shadow-xl">
                <div className="flex justify-between items-center mb-4"><h3 className="font-bold text-lg dark:text-slate-100">{t.help_title}</h3><button onClick={() => storyReaderHook.setIsHelpModalOpen(false)}><X className="w-5 h-5 text-slate-400" /></button></div>
                <div className="text-sm text-slate-600 dark:text-slate-300 space-y-4 max-h-[60vh] overflow-y-auto pr-2">
                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_write}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li><strong>1일 2회 집필:</strong> 매일 최대 2번 쓸 수 있어요. 첫 번째는 무료, 두 번째는 광고를 보면 무료로 쓸 수 있어요.</li>
                      <li><strong>선착순 발행:</strong> 장르별로 <strong>하루에 단 한 권</strong>만 발행됩니다. 서둘러 집필해보세요!</li>
                      <li><strong>집필 시간:</strong> 책 한 권은 보통 1~3분이면 완성돼요.</li>
                      <li><strong>익명 집필:</strong> 다른 사람에게만 익명이고, 내 서재·아이템에서는 내 책으로 그대로 쓸 수 있어요.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_ink}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li><strong>획득:</strong> 출석(하루 1개), 광고 시청(10개), 레벨업 보너스(5개), 월간 챌린지 달성(3~10개), 선물 받기.</li>
                      <li><strong>사용:</strong> 책 읽기(2개, Lv.41부터 1개·한 번 연 책은 24시간 무료), 키워드 변경(1개, Lv.21부터 무료), 동화책(50개), AI 표지(50개 또는 광고), AI 평론(2개), 작가 후원, 문방구 아이템 구매, 선물하기.</li>
                      <li><strong>XP:</strong> 책 읽기·키워드 변경·동화책·AI 표지·작가 후원에 잉크를 쓰면 1개당 10XP가 쌓여요. 작가 후원으로 얻는 XP는 하루 100까지예요.</li>
                      <li><strong>보유 한도:</strong> 잉크는 제한 없이 모을 수 있어요. 1,000개부터는 1.2k처럼 줄여서 보여드려요.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_level}</h4>
                    <p className="text-xs mb-1 text-slate-500 dark:text-slate-400">잉크 사용 시 XP 적립 → 레벨 상승 → 칭호·아이콘이 책 표지 등에 표시됩니다.</p>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li>🌱 새싹 → ✏️ 작가 → 🪶 숙련 작가 → 🖊️ 베스트 작가 → ✒️ 스타 작가 → 🖋️ 거장 → 🌈 마스터</li>
                      <li>Lv.11 작가 후원(잉크쏘기)·아이템 선물 개방 · Lv.21 키워드 변경 무료 · Lv.41 책 읽기 1잉크로 할인.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_store}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li><strong>🖋️ 황금 만년필:</strong> 내 책의 문장을 다듬고 묘사·명대사를 더해줘요.</li>
                      <li><strong>🌈 무지개 잉크:</strong> 내 책을 다른 문체(사투리·사극·고전 명작·트렌디 MZ·사이버네틱)로 AI 변환.</li>
                      <li><strong>🔮 결말의 수정구:</strong> 내 단편 소설의 결말을 원하는 분위기(해피·새드·반전·열린·수미상관)로 바꿔줘요.</li>
                      <li><strong>🖌️ 페인트붓:</strong> 소설 분위기에 딱 맞는 AI 표지 이미지를 생성.</li>
                      <li><strong>✏️ 샤프:</strong> 독자의 시선을 사로잡는 AI 소개글을 작성.</li>
                      <li><strong>📢 확성기:</strong> 내 작품을 홈 화면에 24시간 노출.</li>
                      <li><strong>🎨 도화지:</strong> 내가 집필한 책을 PDF 파일로 저장.</li>
                      <li>구매한 아이템은 <strong>내 가방(🎒)</strong>에서 확인·사용 가능.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_megaphone}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li>가방(🎒)에서 확성기 아이템 사용 → 홍보할 책 선택 → 홍보 문구 입력.</li>
                      <li>등록 후 <strong>24시간 동안</strong> 홈 화면 상단 캐러셀에 노출됩니다.</li>
                      <li>샤프(✏️) 1개로 AI 책 소개글을 자동 생성할 수 있습니다.</li>
                      <li>한 사람당 1개 작품만 홍보할 수 있고, 홈 화면 홍보 자리는 최대 5개예요 (꽉 차면 자리가 날 때까지 대기).</li>
                      <li>익명으로 쓴 책은 작가가 드러나지 않도록 홍보할 수 없어요.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_highlight}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li>책 뷰어에서 원하는 문장을 <strong>길게 누르고 드래그</strong>하면 팝업이 나타납니다.</li>
                      <li><strong>🎨 하이라이트 저장:</strong> 마음에 드는 문장을 내 프로필에 저장.</li>
                      <li><strong>📢 공유하기:</strong> 5가지 배경 이미지 중 선택해 감성 이미지 카드 생성 → 카카오/인스타/다운로드.</li>
                      <li>저장된 하이라이트는 프로필 탭에서 확인·삭제 가능.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_challenge}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li>매달 1일(한국 시간) 새로 시작해요. 4가지 챌린지가 있어요.</li>
                      <li>📚 완독 5권(잉크 10개) · ✏️ 집필 5권(5개) · ❤️ 좋아요 10개 받기(3개) · 📅 출석 10일(5개)</li>
                      <li>완독은 책 뷰어에서 3분 이상 읽은 뒤 완독 버튼을 눌러야 집계되고, 좋아요는 다른 사람이 누른 것만 집계돼요.</li>
                      <li>달성하면 프로필 탭에서 바로 받을 수 있어요. 완독 챌린지를 깜빡 안 받았다면 다음 달 첫 접속 때 자동으로 지급돼요.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_author_profile}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li>홈 집필왕 목록, 책 상세 작가 이름, 댓글 닉네임을 탭하면 작가 프로필 모달이 열립니다.</li>
                      <li>대표작(점수 최고 작품), 집필 목록, 팔로우/언팔로우 기능 제공.</li>
                      <li>팔로우한 작가가 신작을 등록하면 <strong>푸시 알림</strong>을 받을 수 있습니다.</li>
                    </ul>
                  </section>

                  <section>
                    <h4 className="font-bold text-slate-800 dark:text-slate-100 mb-1">{t.help_section_series}</h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      <li><strong>이어쓰기:</strong> 시리즈는 <strong>누구나</strong> 다음 화를 이어 쓸 수 있는 릴레이 소설입니다.</li>
                      <li><strong>연재/완결:</strong> 2화부터 독자 투표로 「연재」 또는 「완결」을 선택할 수 있습니다.</li>
                      <li><strong>통합 슬롯:</strong> 시리즈 신작·이어쓰기 포함 <strong>하루에 단 한 번</strong> 발행 가능합니다.</li>
                    </ul>
                  </section>
                </div>
                <div className="pt-4 mt-2 border-t border-slate-100 dark:border-slate-700 text-right text-xs text-slate-400">Ver {APP_VERSION}</div>
              </div>
            </div>
          )}

          {storyReaderHook.isUnlockModalOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"><div className="bg-white dark:bg-slate-800 p-6 rounded-2xl w-full max-w-sm"><h3 className="font-bold mb-3 dark:text-slate-100">{t.unlock_title}</h3><div className="space-y-2"><button onClick={() => storyReaderHook.processUnlock('free', t)} className="w-full bg-orange-500 text-white py-3 rounded-xl font-bold">{t.unlock_btn_free}</button><button onClick={() => storyReaderHook.processUnlock('point', t)} className="w-full bg-slate-800 text-white py-3 rounded-xl font-bold">{t.unlock_btn_paid}</button><button onClick={() => storyReaderHook.setIsUnlockModalOpen(false)} className="w-full bg-slate-100 py-3 rounded-xl font-bold">{t.cancel}</button></div></div></div>
          )}

          {selectedNotice && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
              <div className="bg-white dark:bg-slate-800 rounded-2xl w-full max-w-md shadow-xl flex flex-col" style={{ maxHeight: '80vh' }}>
                {/* 헤더 - 고정 */}
                <div className="flex items-center justify-between px-6 pt-5 pb-3 flex-none border-b border-slate-100 dark:border-slate-700">
                  <div className="text-lg font-black text-slate-800 dark:text-slate-100">{t.notice_title}</div>
                  <button onClick={() => setSelectedNotice(null)} className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-500"><X className="w-4 h-4" /></button>
                </div>
                {/* 내용 - 스크롤 */}
                <div className="overflow-y-auto flex-1 px-6 py-4 space-y-2">
                  <div className="text-base font-black text-slate-800 dark:text-slate-100">{selectedNotice.title}</div>
                  <div className="text-sm text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed">{selectedNotice.content}</div>
                </div>
                {/* 하단 버튼 - 고정 */}
                {isNoticeAdmin && (
                  <div className="flex gap-2 px-6 py-4 flex-none border-t border-slate-100 dark:border-slate-700">
                    <button onClick={() => { openNoticeEditor(selectedNotice); setSelectedNotice(null); }} className="flex-1 py-2 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl font-bold text-xs">{t.edit}</button>
                    <button onClick={() => deleteNotice(selectedNotice.id)} className="flex-1 py-2 bg-red-50 text-red-600 rounded-xl font-bold text-xs">{t.delete || "삭제"}</button>
                  </div>
                )}
              </div>
            </div>
          )}

          {isNoticeEditorOpen && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-md shadow-xl space-y-4">
                <div className="flex items-center justify-between"><div className="text-lg font-black text-slate-800 dark:text-slate-100">{t.notice_write_title}</div><button onClick={() => setIsNoticeEditorOpen(false)} className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-500"><X className="w-4 h-4" /></button></div>
                <div className="space-y-3">
                  <input
                    type="text"
                    value={noticeTitle}
                    onChange={(e) => setNoticeTitle(e.target.value)}
                    placeholder={t.notice_title_ph}
                    className="w-full p-3 border border-slate-200 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100 rounded-xl font-bold outline-none focus:border-orange-500"
                  />
                  <textarea
                    value={noticeContent}
                    onChange={(e) => setNoticeContent(e.target.value)}
                    placeholder={t.content_placeholder}
                    className="w-full p-3 border border-slate-200 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-100 rounded-xl text-sm h-40 resize-none outline-none focus:border-orange-500"
                  />
                  <button
                    onClick={saveNotice}
                    disabled={isSavingNotice}
                    className="w-full py-3 bg-orange-500 text-white rounded-xl font-black hover:bg-orange-600 disabled:opacity-50"
                  >
                    {isSavingNotice ? t.saving : t.write_complete}
                  </button>
                </div>
              </div>
            </div>
          )}

          {showInkConfirmModal && pendingBook && !pendingBookData && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-sm shadow-xl space-y-4">
                <div className="text-center space-y-2"><h3 className="text-lg font-black text-slate-800 dark:text-slate-100">{t.ink_confirm_title}</h3><p className="text-sm text-slate-600 dark:text-slate-300">{(t.ink_confirm_desc || "").replace('{amount}', getReadInkCost(levelInfo.level))}</p></div>
                <div className="space-y-3"><button onClick={handleWatchAdForRead} className="w-full bg-blue-500 text-white py-3 rounded-xl font-black flex items-center justify-center gap-2"><Video className="w-5 h-5" />{t.watch_ad_read}</button><button onClick={() => confirmOpenBook(false)} className="w-full bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 py-3 rounded-xl font-bold">{t.use_my_ink}</button><button onClick={() => { setShowInkConfirmModal(false); setPendingBook(null); }} className="w-full text-slate-400 py-2 text-xs font-bold underline">{t.close}</button></div>
              </div>
            </div>
          )}

          {showAttendanceModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
              <div className="bg-gradient-to-br from-sky-50 to-sky-100 rounded-2xl p-8 w-full max-w-sm shadow-xl space-y-4 text-center">
                <div className="text-5xl mb-2">💧</div>
                <h2 className="text-2xl font-black text-slate-800">{t.attendance_check}</h2>
                <p className="text-lg font-bold text-sky-600">+{lastAttendanceInk} {t.ink || '잉크'}</p>
                <p className="text-xs text-slate-500">{t.attendance_daily_desc}</p>
                <button onClick={() => setShowAttendanceModal(false)} className="w-full bg-slate-900 text-white py-3 rounded-xl font-black mt-4">{t.confirm}</button>
              </div>
            </div>
          )}

          {showLevelUpModal && newLevel && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
              <div className="bg-gradient-to-br from-orange-100 to-orange-200 rounded-2xl p-8 w-full max-w-sm shadow-xl space-y-4 text-center">
                <h2 className="text-3xl font-black text-slate-800">{t.level_up_title}</h2><p className="text-xl font-black text-orange-600">{(t.level_up_desc || "").replace('{level}', newLevel)}</p><button onClick={() => { setShowLevelUpModal(false); setNewLevel(null); }} className="w-full bg-slate-900 text-white py-3 rounded-xl font-black mt-4">{t.confirm}</button>
              </div>
            </div>
          )}

          {showAchievementModal && achievementToShow && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
              <div className="bg-gradient-to-br from-amber-50 to-amber-100 rounded-2xl p-8 w-full max-w-sm shadow-xl space-y-4 text-center">
                <div className="text-6xl mb-2">{achievementToShow.emoji}</div>
                <h2 className="text-xl font-black text-amber-700">{t.achievement_unlocked || '업적 해제!'}</h2>
                <p className="text-2xl font-black text-slate-800">
                  {t[`ach_${achievementToShow.id}_title`] || achievementToShow.title_ko}
                </p>
                <p className="text-sm text-slate-600">
                  {t[`ach_${achievementToShow.id}_desc`] || achievementToShow.desc_ko}
                </p>
                <button
                  onClick={() => setShowAchievementModal(false)}
                  className="w-full bg-slate-900 text-white py-3 rounded-xl font-black mt-4"
                >{t.confirm || '확인'}</button>
              </div>
            </div>
          )}

          {!user && (
            <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-8 animate-in fade-in">
              <div className="text-center space-y-4"><img src="/logo.png" alt="오독오독" className="w-32 h-32 mx-auto mb-2" /><h1 className="text-3xl font-black text-slate-800 mb-2">오독오독</h1><p className="text-slate-600 font-bold">{t.app_slogan}</p></div>
              <div className="w-full max-w-sm space-y-4"><button onClick={handleGoogleLogin} className="w-full bg-white border-2 border-slate-200 text-slate-700 py-4 rounded-2xl font-black flex items-center justify-center gap-3"><Globe className="w-6 h-6 text-slate-400" />{t.google_start}</button>{error && <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-center"><p className="text-red-600 text-xs font-bold">{error}</p></div>}</div>
            </div>
          )}

          {user && (!userProfile || !userProfile.nickname) && (
            <ProfileView
              user={user} userProfile={userProfile} t={t} levelInfo={levelInfo}
              tempNickname={tempNickname} setTempNickname={setTempNickname}
              tempBio={tempBio} setTempBio={setTempBio}

              handleGoogleLogin={handleGoogleLogin} saveProfile={saveProfile}
              addInk={addInk}
              error={error} setError={setError} appId={appId}
              onOpenHelp={() => storyReaderHook.setIsHelpModalOpen(true)}
            />
          )}

          {user && userProfile && userProfile.nickname && (
            <>
              {view === 'home' && (
                <>
                  <HomeView
                    userProfile={userProfile} t={t} levelInfo={levelInfo} notices={notices}
                    setView={setView} todayBooks={todayBooks} weeklyBestBooks={weeklyBestBooks} allTimeBestBooks={allTimeBestBooks}
                    topWriters={topWriters} isLoadingHomeData={isLoadingHomeData}
                    handleBookClick={handleBookClickWithPreview} authorProfiles={authorProfiles}
                    promotions={promotions} books={books}
                    onAuthorClick={(uid) => setAuthorProfileUserId(uid)}
                  />
                  {lastReadBook && (
                    <ContinueReadingBar
                      book={lastReadBook}
                      ratio={lastReadRatio}
                      t={t}
                      onContinue={() => {
                        clearLastRead();
                        setSelectedBook(lastReadBook);
                        setView('book_detail');
                      }}
                      onDismiss={dismissLastRead}
                    />
                  )}
                </>
              )}

              {view === 'notice_list' && (
                <div className="space-y-4 p-4">
                  <div className="flex items-center justify-between"><h2 className="text-xl font-black text-slate-800 dark:text-slate-100">{t.notice_title}</h2><span className="text-xs text-slate-400">{(t.items_count || "").replace('{count}', notices.length)}</span></div>
                  {notices.map(notice => (
                    <button key={notice.id} onClick={() => setSelectedNotice(notice)} className="w-full text-left p-4 bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm mb-2">
                      <div className="font-bold text-slate-800 dark:text-slate-100">{notice.title}</div>
                    </button>
                  ))}
                  {isNoticeAdmin && (
                    <div className="fixed bottom-24 right-5 flex flex-col gap-2">
                      <button onClick={handleDevReset} className="w-14 h-14 rounded-full bg-slate-800 text-white shadow-lg flex items-center justify-center font-black text-xs">{t.reset_btn}</button>
                      <button onClick={openNoticeEditor} className="w-14 h-14 rounded-full bg-orange-500 text-white shadow-lg flex items-center justify-center font-black">{t.notice_write_title}</button>
                      <button
                        onClick={async () => {
                          if (!confirm('기존 익명책의 공개 작성자 정보(authorId/writer)를 일괄 제거하고 비공개 소유권으로 이전할까요? (1회 실행)')) return;
                          try {
                            const res = await httpsCallable(functions, 'migrateAnonymousBooks')();
                            const d = res.data || {};
                            alert(`익명책 정리 완료\n총 ${d.total} · 정리 ${d.scrubbed} · 매핑 ${d.mapped} · 건너뜀 ${d.skipped}`);
                          } catch (e) {
                            alert('마이그레이션 실패: ' + (e?.message || e));
                          }
                        }}
                        className="w-14 h-14 rounded-full bg-rose-600 text-white shadow-lg flex flex-col items-center justify-center font-black text-[9px] leading-tight"
                        title="기존 익명책 작성자 정보 정리 (1회)"
                      >익명<br/>정리</button>
                    </div>
                  )}
                </div>
              )}

              {view === 'library_main' && <LibraryMainView t={t} setIsRecommendModalOpen={storyReaderHook.setIsRecommendModalOpen} genres={genres} handleGenreClick={storyReaderHook.handleGenreClick} />}

              {view === 'genre_select' && storyReaderHook.selectedGenre && <GenreSelectView t={t} selectedGenre={storyReaderHook.selectedGenre} handleSubGenreClick={storyReaderHook.handleSubGenreClick} stories={storyReaderHook.stories} />}

              {view === 'list' && (
                <StoryListView
                  t={t} user={user}
                  selectedGenre={storyReaderHook.selectedGenre} selectedSubGenre={storyReaderHook.selectedSubGenre}
                  filteredStories={filteredStories}
                  hasTodayStory={hasTodayStory} dailyCount={userProfile.dailyGenerationCount || 0} isSeriesLimitReached={isSeriesLimitReached}
                  generateTodayStory={() => storyReaderHook.generateTodayStory(t)} isGenerating={storyReaderHook.isGenerating}
                  error={error} handleStoryClick={(s) => storyReaderHook.handleStoryClick(s, t)}
                  unlockedStories={storyReaderHook.unlockedStories} getStoryStats={storyReaderHook.getStoryStats} getFavoriteCount={storyReaderHook.getFavoriteCount}
                />
              )}

              {view === 'reader' && storyReaderHook.currentStory && (
                <ReaderView
                  t={t} user={user} currentStory={storyReaderHook.currentStory}
                  readerLang={storyReaderHook.readerLang} isTranslating={storyReaderHook.isTranslating}
                  displayTitle={storyReaderHook.currentStory.title} displayBody={storyReaderHook.currentStory.body}
                  fontSize={fontSize} translateStory={storyReaderHook.translateStory}
                  toggleFavorite={storyReaderHook.toggleFavorite} isFavorited={storyReaderHook.isFavorited(storyReaderHook.currentStory.id)}
                  handleShare={storyReaderHook.handleShare} setIsReportModalOpen={storyReaderHook.setIsReportModalOpen}
                  currentStoryStats={storyReaderHook.getStoryStats(storyReaderHook.currentStory.id)}
                  getFavoriteCount={storyReaderHook.getFavoriteCount} canFinishRead={storyReaderHook.canFinishRead}
                  finishReading={() => storyReaderHook.finishReading(t)} submitSeriesVote={storyReaderHook.submitSeriesVote}
                  myVote={null} voteCounts={{ continue: 0, end: 0 }} getTodayString={getTodayDateKey}
                  ratings={storyReaderHook.ratings} submitRating={submitRatingWrapper}
                  comments={commentsHook.comments} commentInput={commentsHook.commentInput} setCommentInput={commentsHook.setCommentInput}
                  editingCommentId={commentsHook.editingCommentId} replyTo={commentsHook.replyTo} setReplyTo={commentsHook.setReplyTo}
                  setEditingCommentId={commentsHook.setEditingCommentId} submitComment={commentsHook.submitComment}
                  startEditComment={commentsHook.startEditComment} error={error} isSubmittingComment={commentsHook.isSubmittingComment}
                />
              )}

              {(view === 'write' || isWritingInProgress) && (
                <div className={view === 'write' ? '' : 'hidden'}>
                  <WriteView
                    user={user} userProfile={userProfile} t={t} onBookGenerated={handleBookGenerated}
                    slotStatus={slotStatus} setView={setView} setSelectedBook={setSelectedBook}
                    error={error} setError={setError} deductInk={deductInk} addInk={addInk} refundInkSpend={refundInkSpend}
                    onGeneratingChange={setIsWritingInProgress} onGenerationComplete={() => { }}
                    authorProfiles={authorProfiles} appId={appId}
                    onSaveFairytale={saveFairytale}
                  />
                </div>
              )}

              {view === 'library' && <LibraryView t={t} books={books} onBookClick={handleBookClickWithPreview} filter={libraryFilter} onFilterChange={setLibraryFilter} authorProfiles={authorProfiles} />}

              {view === 'archive' && <ArchiveView t={t} books={books} user={user} favoriteBookIds={storyReaderHook.bookFavorites.map(f => f.bookId)} onBookClick={handleBookClickWithPreview} authorProfiles={authorProfiles} myAnonymousBookIds={myAnonymousBookIds} />}

              {view === 'store' && (
                <StoreView
                  userProfile={userProfile}
                  purchaseItem={purchaseItem}
                  isPurchasing={isPurchasing}
                  getItemQuantity={getItemQuantity}
                  onGiftItem={(item) => setGiftTargetItem(item)}
                  addInk={addInk}
                  t={t}
                />
              )}

              {view === 'book_detail' && selectedBook && (
                <BookDetail
                  book={selectedBook} onBookUpdate={setSelectedBook} user={user} userProfile={userProfile}
                  appId={appId} fontSize={fontSize} slotStatus={slotStatus} deductInk={deductInk} t={t}
                  isAdmin={isNoticeAdmin} authorProfiles={authorProfiles}
                  promotions={promotions} createPromotion={createPromotion}
                  followAuthor={followAuthor} unfollowAuthor={unfollowAuthor} isFollowing={isFollowing}
                  onAuthorClick={(uid) => setAuthorProfileUserId(uid)}
                  addHighlight={addHighlight}
                  useItem={useItem}
                  myAnonymousBookIds={myAnonymousBookIds}
                  onClose={() => {
                    const isMyBook = selectedBook.authorId === user?.uid || myAnonymousBookIds.includes(selectedBook.id);
                    setSelectedBook(null);
                    setView(isMyBook ? 'archive' : 'library');
                    setLastReadRefresh(prev => prev + 1);
                  }}
                />
              )}

              {view === 'profile' && (
                <div className="-mx-5">
                  {/* 프로필 / 문방구 서브탭 */}
                  <div className="flex border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 sticky top-0 z-10">
                    <button
                      onClick={() => setProfileSubTab('profile')}
                      className={`flex-1 py-3 text-sm font-bold transition-colors ${profileSubTab === 'profile' ? 'text-orange-600 border-b-2 border-orange-500' : 'text-slate-400'}`}
                    >
                      {t.profile_subtab_profile}
                    </button>
                    <button
                      onClick={() => setProfileSubTab('store')}
                      className={`flex-1 py-3 text-sm font-bold transition-colors ${profileSubTab === 'store' ? 'text-amber-600 border-b-2 border-amber-500' : 'text-slate-400'}`}
                    >
                      {t.profile_subtab_store}
                    </button>
                  </div>

                  {profileSubTab === 'profile' && (
                    <div className="px-5">
                      <ProfileView
                        user={user} userProfile={userProfile} t={t} levelInfo={levelInfo}
                        books={books} authorProfiles={authorProfiles}
                        tempNickname={tempNickname} setTempNickname={setTempNickname}
                        tempBio={tempBio} setTempBio={setTempBio}

                        handleGoogleLogin={handleGoogleLogin} saveProfile={saveProfile}
                        addInk={addInk} error={error} setError={setError} appId={appId}
                        onOpenHelp={() => storyReaderHook.setIsHelpModalOpen(true)}
                        follows={follows} unfollowAuthor={unfollowAuthor}
                        highlights={highlights} deleteHighlight={deleteHighlight}
                        readingStats={readingStats}
                        onAuthorClick={(authorId) => setAuthorProfileUserId(authorId)}
                      />
                    </div>
                  )}

                  {profileSubTab === 'store' && (
                    <StoreView
                      userProfile={userProfile}
                      purchaseItem={purchaseItem}
                      isPurchasing={isPurchasing}
                      getItemQuantity={getItemQuantity}
                      onGiftItem={(item) => setGiftTargetItem(item)}
                      addInk={addInk}
                      t={t}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </Suspense>
        </main>

        <Suspense fallback={null}>
        {showWritingCompleteModal && (
          <PremiumCoverModal
            book={books.find(b => b.id === showWritingCompleteModal.book.id) || showWritingCompleteModal.book}
            userProfile={userProfile}
            appId={appId}
            deductInk={deductInk}
            refundInkSpend={refundInkSpend}
            onCoverGenerated={(coverUrl) => {
              // Firestore에서 최신 book을 가져와 selectedBook 업데이트
              const updatedBook = books.find(b => b.id === showWritingCompleteModal.book.id);
              if (updatedBook) setSelectedBook({ ...updatedBook, cover_url: coverUrl });
            }}
            onViewBook={() => {
              const book = books.find(b => b.id === showWritingCompleteModal.book.id) || showWritingCompleteModal.book;
              setSelectedBook(book);
              setView('book_detail');
              setShowWritingCompleteModal(null);
            }}
            onSkip={() => setShowWritingCompleteModal(null)}
          />
        )}

        {showBagModal && (
          <BagModal
            inventory={getInventory()}
            t={t}
            onClose={() => setShowBagModal(false)}
            onUseItem={(itemId) => {
              if (itemId === 'rainbow_ink') setShowRainbowInkModal(true);
              if (itemId === 'magic_eraser') setShowMagicEraserModal(true);
              if (itemId === 'golden_pen') setShowGoldenPenModal(true);
              if (itemId === 'paint_brush') setShowPaintbrushModal(true);
              if (itemId === 'megaphone') setShowMegaphoneModal(true);
            }}
          />
        )}

        {showRainbowInkModal && (
          <RainbowInkModal
            user={user}
            books={books}
            useItem={useItem}
            myAnonymousBookIds={myAnonymousBookIds}
            t={t}
            onClose={() => setShowRainbowInkModal(false)}
          />
        )}

        {showMagicEraserModal && (
          <MagicEraserModal
            user={user}
            books={books}
            useItem={useItem}
            myAnonymousBookIds={myAnonymousBookIds}
            t={t}
            onClose={() => setShowMagicEraserModal(false)}
          />
        )}

        {showGoldenPenModal && (
          <GoldenPenModal
            user={user}
            books={books}
            useItem={useItem}
            myAnonymousBookIds={myAnonymousBookIds}
            t={t}
            onClose={() => setShowGoldenPenModal(false)}
          />
        )}

        {showPaintbrushModal && (
          <PaintbrushModal
            user={user}
            userProfile={userProfile}
            books={books}
            useItem={useItem}
            myAnonymousBookIds={myAnonymousBookIds}
            t={t}
            onClose={() => setShowPaintbrushModal(false)}
          />
        )}

        {giftTargetItem && (
          <GiftModal
            item={giftTargetItem}
            follows={follows}
            userProfile={userProfile}
            t={t}
            onClose={() => setGiftTargetItem(null)}
          />
        )}

        {showSettingsModal && (
          <SettingsModal
            language={language} setLanguage={setLanguage}
            fontSize={fontSize} setFontSize={setFontSize}
            darkMode={darkMode} setDarkMode={setDarkMode}
            notifSettings={notifSettings} setNotifSettings={setNotifSettings}
            t={t}
            user={user}
            handleLogout={handleLogout}
            handleDeleteAccount={handleDeleteAccount}
            saveProfile={saveProfile}
            onClose={() => setShowSettingsModal(false)}
            onOpenHelp={() => storyReaderHook.setIsHelpModalOpen(true)}
            onOpenNotice={() => { setShowSettingsModal(false); setView('notice_list'); }}
          />
        )}

        {showMegaphoneModal && (
          <MegaphoneModal
            user={user}
            userProfile={userProfile}
            books={books}
            createPromotion={createPromotion}
            useItem={useItem}
            onClose={() => setShowMegaphoneModal(false)}
          />
        )}

        {challengeResult && (
          <ChallengeResultModal
            result={challengeResult.result}
            monthKey={challengeResult.monthKey}
            reads={challengeResult.reads}
            goal={challengeResult.goal}
            t={t}
            onClose={() => setChallengeResult(null)}
          />
        )}

        {authorProfileUserId && (
          <AuthorProfileModal
            targetUserId={authorProfileUserId}
            books={books}
            currentUser={user}
            followAuthor={followAuthor}
            unfollowAuthor={unfollowAuthor}
            isFollowing={isFollowing}
            onBookClick={handleBookClick}
            t={t}
            onClose={() => setAuthorProfileUserId(null)}
          />
        )}

        {previewBook && (
          <BookPreviewModal
            book={previewBook}
            user={user}
            userProfile={userProfile}
            useItem={useItem}
            myAnonymousBookIds={myAnonymousBookIds}
            authorProfiles={authorProfiles}
            t={t}
            onRead={(book) => { setPreviewBook(null); handleBookClick(book); }}
            onClose={() => setPreviewBook(null)}
            onGoToStore={() => { setProfileSubTab('store'); setView('profile'); }}
          />
        )}

        {/* 소식함 모달 (알림 + 우편함 통합) */}
        {showNotifications && (
          <NotificationModal
            notifications={notifications}
            userId={user?.uid}
            mailboxItems={mailboxItems}
            onClose={() => setShowNotifications(false)}
            t={t}
          />
        )}

        {/* 강제 업데이트 모달 - 가장 높은 우선순위, 닫기 불가 */}
        {forceUpdate && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 backdrop-blur-md p-6">
            <div className="w-full max-w-sm bg-white rounded-3xl shadow-2xl overflow-hidden">
              {/* 상단 그래픽 */}
              <div className="bg-gradient-to-br from-orange-400 to-orange-600 px-6 pt-8 pb-6 text-center">
                <div className="text-5xl mb-3">🚀</div>
                <h2 className="text-xl font-black text-white">{t.force_update_title}</h2>
                <p className="text-orange-100 text-xs mt-1">{t.force_update_subtitle}</p>
              </div>
              {/* 내용 */}
              <div className="px-6 py-5 space-y-4">
                <p className="text-sm text-slate-600 leading-relaxed text-center">
                  {forceUpdate.updateMsg}
                </p>
                <div className="bg-orange-50 rounded-2xl px-4 py-3 text-center">
                  <p className="text-xs text-orange-500 font-bold">{(t.force_update_version || '').replace('{version}', APP_VERSION)}</p>
                </div>
                <button
                  onClick={() => {
                    if (Capacitor.isNativePlatform()) {
                      // Android: market:// 가 Play 스토어 앱을 직접 연다 (in-app webview로 열리던 문제 해결)
                      window.location.href = 'market://details?id=com.banlan21.odok';
                    } else {
                      window.open(forceUpdate.storeUrl || STORE_URL, '_blank');
                    }
                  }}
                  className="w-full py-4 bg-orange-500 hover:bg-orange-600 active:scale-95 text-white font-black text-base rounded-2xl transition-all shadow-lg shadow-orange-200"
                >
                  {t.force_update_btn}
                </button>
              </div>
            </div>
          </div>
        )}

        {showExitModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-6">
            <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-sm shadow-xl space-y-4 text-center">
              <h3 className="text-lg font-black text-slate-800 dark:text-slate-100">{t.exit_modal_title}</h3>
              <div className="flex gap-3">
                <button onClick={() => setShowExitModal(false)} className="flex-1 bg-orange-500 text-white py-3 rounded-xl font-black">{t.exit_modal_stay}</button>
                <button onClick={() => CapApp.exitApp()} className="flex-1 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-200 py-3 rounded-xl font-bold">{t.exit_modal_leave}</button>
              </div>
            </div>
          </div>
        )}
        </Suspense>

        {user && userProfile && userProfile.nickname && view !== 'reader' && view !== 'book_detail' && (
          <nav className="flex-none bg-white dark:bg-slate-800 border-t border-slate-100 dark:border-slate-700 flex items-center px-1 pt-1 z-40" style={{ paddingBottom: 'calc(8px + env(safe-area-inset-bottom, 0px))' }}>
            <button onClick={() => setView('home')} className={`flex flex-col items-center justify-center flex-1 h-full space-y-0.5 transition-colors ${view === 'home' ? 'text-orange-600' : 'text-slate-400'}`}>
              <Home className={`w-6 h-6 ${view === 'home' ? 'fill-orange-100' : ''}`} /><span className="text-[10px] font-bold">{t.tab_home}</span>
            </button>
            <button onClick={() => setView('library')} className={`flex flex-col items-center justify-center flex-1 h-full space-y-0.5 transition-colors ${view === 'library' ? 'text-orange-600' : 'text-slate-400'}`}>
              <Library className={`w-6 h-6 ${view === 'library' ? 'fill-orange-100' : ''}`} /><span className="text-[10px] font-bold">{t.tab_library}</span>
            </button>
            <button onClick={() => setView('write')} className={`flex flex-col items-center justify-center flex-1 h-full space-y-0.5 transition-colors relative ${view === 'write' ? 'text-orange-600' : 'text-slate-400'}`}>
              <div className={`w-12 h-12 rounded-full flex items-center justify-center transition-all ${view === 'write' ? 'bg-orange-500 text-white shadow-lg shadow-orange-200' : 'bg-slate-100 text-slate-400'}`}><PenTool className="w-6 h-6" /></div><span className="text-[10px] font-bold mt-0.5">{t.tab_write}</span>
            </button>
            <button onClick={() => setView('archive')} className={`flex flex-col items-center justify-center flex-1 h-full space-y-0.5 transition-colors ${view === 'archive' ? 'text-orange-600' : 'text-slate-400'}`}>
              <Bookmark className={`w-6 h-6 ${view === 'archive' ? 'fill-orange-100' : ''}`} /><span className="text-[10px] font-bold">{t.tab_bookmarks}</span>
            </button>
            <button onClick={() => setView('profile')} className={`flex flex-col items-center justify-center flex-1 h-full space-y-0.5 transition-colors ${view === 'profile' ? 'text-orange-600' : 'text-slate-400'}`}>
              <User className={`w-6 h-6 ${view === 'profile' ? 'fill-orange-100' : ''}`} /><span className="text-[10px] font-bold">{t.tab_profile}</span>
            </button>
          </nav>
        )}
      </div>
    </div>
  );
};

export default App;