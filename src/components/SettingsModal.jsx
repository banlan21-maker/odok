// src/components/SettingsModal.jsx
import React, { useState } from 'react';
import { X, LogOut, Trash2, AlertTriangle } from 'lucide-react';

const NOTIF_TYPES = [
  { key: 'comment', emoji: '💬', labelKey: 'notif_setting_comment', defaultLabel: '댓글 알림' },
  { key: 'follow', emoji: '👤', labelKey: 'notif_setting_follow', defaultLabel: '팔로우 알림' },
  { key: 'new_book', emoji: '📚', labelKey: 'notif_setting_new_book', defaultLabel: '팔로우 작가 신작' },
  { key: 'new_episode', emoji: '📖', labelKey: 'notif_setting_new_episode', defaultLabel: '시리즈 새 에피소드' },
  { key: 'gift', emoji: '🎁', labelKey: 'notif_setting_gift', defaultLabel: '선물 알림' },
];

// 웹(Firebase Hosting)에 공개된 정책 페이지 — public/privacy.html, public/delete-account.html
const PRIVACY_URL = 'https://odok-odok-final.web.app/privacy.html';
const DELETE_ACCOUNT_URL = 'https://odok-odok-final.web.app/delete-account.html';

const SettingsModal = ({
  language,
  setLanguage,
  fontSize,
  setFontSize,
  darkMode,
  setDarkMode,
  t,
  user,
  handleLogout,
  handleDeleteAccount,
  saveProfile,
  onClose,
  onOpenHelp,
  onOpenNotice,
  notifSettings = {},
  setNotifSettings,
}) => {
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const allOn = NOTIF_TYPES.every(({ key }) => notifSettings[key] !== false);
  const toggleAll = (on) => {
    const next = {};
    NOTIF_TYPES.forEach(({ key }) => { next[key] = on; });
    setNotifSettings?.(next);
  };
  const toggleOne = (key) => {
    setNotifSettings?.({ ...notifSettings, [key]: notifSettings[key] === false ? true : false });
  };

  const handleSave = () => {
    saveProfile();
    onClose();
  };

  const handleLogoutAndClose = () => {
    handleLogout();
    onClose();
  };

  const fontSizeOptions = [
    { value: 'text-sm',   label: '작게',    textClass: 'text-sm'  },
    { value: 'text-base', label: '보통',    textClass: 'text-base' },
    { value: 'text-lg',   label: '크게',    textClass: 'text-lg'  },
    { value: 'text-xl',   label: '더 크게', textClass: 'text-xl'  },
  ];

  return (
    <>
      <style>{`
        @keyframes slide-up {
          from { transform: translateY(100%); opacity: 0; }
          to   { transform: translateY(0);    opacity: 1; }
        }
        .settings-modal {
          animation: slide-up 0.32s cubic-bezier(0.32, 0.72, 0, 1) both;
        }
      `}</style>

      <div
        className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm"
        onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      >
        <div className="settings-modal w-full max-w-sm bg-white dark:bg-slate-800 rounded-t-3xl shadow-2xl max-h-[80vh] flex flex-col">

          {/* Header */}
          <div className="flex items-center justify-between px-5 pt-5 pb-3 flex-none">
            <h2 className="text-base font-black text-slate-800 dark:text-slate-100">
              {t?.settings ?? '설정'}
            </h2>
            <button
              onClick={onClose}
              className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Scrollable body */}
          <div className="flex-1 overflow-y-auto px-5 pb-4 space-y-5">

            {/* Section: 공지사항 & 사용설명서 */}
            <div className="space-y-2">
              {onOpenNotice && (
                <button
                  onClick={onOpenNotice}
                  className="w-full py-3 rounded-2xl font-bold text-sm bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors flex items-center justify-center gap-2 active:scale-[0.98]"
                >
                  📢 {t?.notice_btn ?? '공지사항'}
                </button>
              )}
              {onOpenHelp && (
                <button
                  onClick={() => { onOpenHelp(); onClose(); }}
                  className="w-full py-3 rounded-2xl font-bold text-sm bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors flex items-center justify-center gap-2 active:scale-[0.98]"
                >
                  📖 {t?.help_btn ?? '사용 설명서'}
                </button>
              )}
            </div>

            {/* Section: 화면 설정 */}
            <div>
              <p className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wide mb-2">
                {t?.displaySettings ?? '화면 설정'}
              </p>
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-100 dark:border-slate-700 space-y-4">

                {/* 언어 */}
                <div>
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                    {t?.language ?? '언어'}
                  </p>
                  <div className="flex gap-2">
                    {[
                      { value: 'ko', label: '한국어' },
                      { value: 'en', label: 'English' },
                    ].map(({ value, label }) => (
                      <button
                        key={value}
                        onClick={() => setLanguage(value)}
                        className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all ${
                          language === value
                            ? 'bg-orange-500 text-white border-orange-500'
                            : 'bg-slate-50 dark:bg-slate-700 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-600'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 글자 크기 */}
                <div>
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                    {t?.fontSize ?? '글자 크기'}
                  </p>
                  <div className="flex gap-1.5">
                    {fontSizeOptions.map(({ value, label, textClass }) => (
                      <button
                        key={value}
                        onClick={() => setFontSize(value)}
                        className={`flex-1 py-2 rounded-xl font-bold border transition-all ${textClass} ${
                          fontSize === value
                            ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 border-slate-800 dark:border-slate-200'
                            : 'bg-slate-50 dark:bg-slate-700 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-600'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 테마 */}
                <div>
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                    {t?.theme ?? '테마'}
                  </p>
                  <div className="flex gap-2">
                    {[
                      { value: false, label: '🌞 라이트' },
                      { value: true,  label: '🌙 다크'   },
                    ].map(({ value, label }) => (
                      <button
                        key={String(value)}
                        onClick={() => setDarkMode(value)}
                        className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all ${
                          darkMode === value
                            ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 border-slate-800 dark:border-slate-200'
                            : 'bg-slate-50 dark:bg-slate-700 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-600'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

              </div>
            </div>

            {/* Section: 알림 설정 */}
            <div>
              <p className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wide mb-2">
                {t?.notif_settings_title ?? '알림 설정'}
              </p>
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-100 dark:border-slate-700 space-y-3">
                {/* 전체 토글 */}
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-700">
                  <span className="text-sm font-black text-slate-700 dark:text-slate-200">
                    {t?.notif_setting_all ?? '모든 알림'}
                  </span>
                  <button
                    onClick={() => toggleAll(!allOn)}
                    className={`w-11 h-6 rounded-full transition-colors relative ${allOn ? 'bg-orange-500' : 'bg-slate-300 dark:bg-slate-600'}`}
                  >
                    <div className={`w-5 h-5 bg-white rounded-full shadow absolute top-0.5 transition-transform ${allOn ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
                  </button>
                </div>
                {/* 개별 토글 */}
                {NOTIF_TYPES.map(({ key, emoji, labelKey, defaultLabel }) => {
                  const isOn = notifSettings[key] !== false;
                  return (
                    <div key={key} className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                        {emoji} {t?.[labelKey] ?? defaultLabel}
                      </span>
                      <button
                        onClick={() => toggleOne(key)}
                        className={`w-9 h-5 rounded-full transition-colors relative ${isOn ? 'bg-orange-400' : 'bg-slate-200 dark:bg-slate-600'}`}
                      >
                        <div className={`w-4 h-4 bg-white rounded-full shadow absolute top-0.5 transition-transform ${isOn ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Section: 계정 관리 (non-anonymous only) */}
            {!user?.isAnonymous && (
              <div>
                <p className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wide mb-2">
                  {t?.accountManagement ?? '계정 관리'}
                </p>
                <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-100 dark:border-slate-700 space-y-1">

                  {/* 로그아웃 */}
                  <button
                    onClick={handleLogoutAndClose}
                    className="w-full flex items-center gap-3 px-1 py-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                  >
                    <LogOut className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                    <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                      {t?.logout ?? '로그아웃'}
                    </span>
                  </button>

                  {/* 계정 탈퇴 */}
                  <button
                    onClick={() => setShowDeleteConfirm(true)}
                    className="w-full flex items-center gap-3 px-1 py-2.5 rounded-xl hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                  >
                    <Trash2 className="w-4 h-4 text-red-500 shrink-0" />
                    <span className="text-sm font-semibold text-red-500">
                      {t?.deleteAccount ?? '계정 탈퇴'}
                    </span>
                  </button>

                </div>
              </div>
            )}

          {/* 개인정보처리방침 · 계정 삭제 안내 (Google Play 요구 사항) */}
          <div className="flex items-center justify-center gap-3 text-[11px] text-slate-400 dark:text-slate-500">
            <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-slate-600 dark:hover:text-slate-300">
              {t?.privacy_policy ?? '개인정보처리방침'}
            </a>
            <span aria-hidden="true">·</span>
            <a href={DELETE_ACCOUNT_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-slate-600 dark:hover:text-slate-300">
              {t?.delete_account_help ?? '계정 삭제 안내'}
            </a>
          </div>

          {/* 사용설명서는 상단으로 이동 */}

          </div>

          {/* Footer: 저장 button */}
          <div className="px-5 pb-10 pt-3 flex-none border-t border-slate-100 dark:border-slate-700">
            <button
              onClick={handleSave}
              className="w-full py-3.5 rounded-xl text-sm font-black bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 active:scale-95 transition-all"
            >
              {t?.save ?? '저장'}
            </button>
          </div>

        </div>
      </div>

      {/* Delete account confirmation modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm px-6">
          <div className="w-full max-w-xs bg-white dark:bg-slate-800 rounded-2xl p-6 shadow-2xl border border-slate-100 dark:border-slate-700">
            <div className="flex flex-col items-center text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/40 flex items-center justify-center">
                <AlertTriangle className="w-6 h-6 text-red-500" />
              </div>
              <h3 className="text-base font-black text-slate-800 dark:text-slate-100">
                {t?.deleteAccountTitle ?? '정말 탈퇴하시겠어요?'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {t?.deleteAccountDesc ?? '잉크·아이템·레벨·팔로우·알림 등 내 정보는 모두 삭제되고 복구할 수 없어요. 이미 공개한 책과 댓글은 작가명이 "탈퇴한 작가"로 바뀌어 남아요.'}
              </p>
            </div>
            <div className="flex gap-2 mt-5">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
                className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-50"
              >
                {t?.cancel ?? '취소'}
              </button>
              <button
                onClick={async () => {
                  if (isDeleting) return;
                  setIsDeleting(true);
                  const ok = await handleDeleteAccount();
                  setIsDeleting(false);
                  if (ok) setShowDeleteConfirm(false);
                }}
                disabled={isDeleting}
                className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-red-500 text-white disabled:opacity-60"
              >
                {isDeleting ? '탈퇴 처리 중…' : (t?.deleteAccountConfirm ?? '탈퇴하기')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default SettingsModal;
