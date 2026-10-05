// src/components/MagicEraserModal.jsx
import React, { useState, useRef } from 'react';
import { X, ChevronRight, CheckCircle, RotateCcw } from 'lucide-react';
import { formatGenreTag } from '../utils/formatGenre';
import { httpsCallable } from 'firebase/functions';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { db, functions } from '../firebase';

const rawAppId = typeof __app_id !== 'undefined' ? __app_id : 'odok-app-default';
const appId = rawAppId.replace(/\//g, '_');

const getEndingStyles = (t) => [
  { id: 'happy',    emoji: '😊', name: t.magic_ending_happy    || '행복한 결말',  desc: t.magic_ending_happy_desc    || '따뜻하고 희망찬 해피엔딩' },
  { id: 'sad',      emoji: '😭', name: t.magic_ending_sad      || '슬픈 결말',    desc: t.magic_ending_sad_desc      || '눈물 자극하는 비극적 여운' },
  { id: 'twist',    emoji: '😱', name: t.magic_ending_twist    || '충격적 반전',  desc: t.magic_ending_twist_desc    || '아무도 예상 못한 전율의 반전' },
  { id: 'open',     emoji: '🎞️', name: t.magic_ending_open     || '열린 결말',    desc: t.magic_ending_open_desc     || '독자가 상상하는 여백의 미' },
  { id: 'circular', emoji: '🔄', name: t.magic_ending_circular || '수미상관',     desc: t.magic_ending_circular_desc || '첫 장면과 호응하는 구조적 마무리' },
];

// 저장 전 미리보기 생성 횟수 상한 (무료 미리보기 남용 방지)
const MAX_PREVIEW_GENERATIONS = 3;

const MagicEraserModal = ({ user, books, useItem, onClose, t = {} }) => {
  const [phase, setPhase] = useState('books'); // 'books' | 'style' | 'generating' | 'preview' | 'done'
  const [selectedBook, setSelectedBook] = useState(null);
  const [selectedStyle, setSelectedStyle] = useState(null);
  const [generatedEnding, setGeneratedEnding] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [genCount, setGenCount] = useState(0);
  const paidRef = useRef(false); // 차감 후 저장이 실패해 다시 저장할 때 이중 차감 방지

  // 결말 교체는 파트(발단~결말)가 나뉜 단편 소설만 가능.
  // 시리즈(회차는 episodes에 있음)·비소설·파트 없는 책(동화 등)은 본문 손실·빈 책 위험이 있어 제외.
  const myBooks = (books || []).filter(b =>
    b.authorId === user?.uid &&
    !b.isSeries && b.category !== 'series' &&
    ['webnovel', 'novel'].includes(b.category) &&
    (b.steps?.length || 0) >= 2
  );
  const ENDING_STYLES = getEndingStyles(t);

  const handleGenerate = async (style = selectedStyle) => {
    if (!selectedBook || !style) return;
    if (genCount >= MAX_PREVIEW_GENERATIONS) {
      setError(t.magic_regen_limit || '미리보기는 한 번에 최대 3번까지 만들 수 있어요.');
      return;
    }
    setGenCount(c => c + 1);
    setPhase('generating');
    setError(null);
    setGeneratedEnding(null);

    const regenerateFn = httpsCallable(functions, 'regenerateEnding');

    const steps = selectedBook.steps || [];
    const lastStep = steps[steps.length - 1];
    const nonLastSteps = steps.slice(0, -1);
    // 결말 직전까지의 본문을 그대로 전달 (너무 길면 앞부분 일부 + 결말 직전 부분)
    const fullPrev = nonLastSteps.map(s => s.content || '').filter(Boolean).join('\n\n');
    const previousContent = fullPrev.length <= 12000
      ? fullPrev
      : `${fullPrev.slice(0, 3000)}\n\n(중략)\n\n${fullPrev.slice(-8000)}`;

    try {
      const result = await regenerateFn({
        title: selectedBook.title,
        genre: selectedBook.genre || '',
        synopsis: selectedBook.synopsis || '',
        characterSheet: selectedBook.characterSheet || '',
        settingSheet: selectedBook.settingSheet || '',
        previousContent,
        lastChapterName: lastStep?.name || t.magic_last_chapter || '결말',
        style: style.id,
      });

      setGeneratedEnding(result.data.newEnding);
      setPhase('preview');
    } catch (err) {
      setError(err.message || t.magic_gen_fail || '결말 생성에 실패했습니다. 다시 시도해주세요.');
      setPhase('style');
    }
  };

  const handleConfirm = async () => {
    if (!selectedBook || !selectedStyle || !generatedEnding || saving) return;
    setError(null);
    setSaving(true);

    if (!paidRef.current) {
      const deductResult = await useItem('magic_eraser', 1);
      if (!deductResult.success) {
        setError(deductResult.error || t.item_deduct_fail || '아이템 차감에 실패했습니다.');
        setSaving(false);
        return;
      }
      paidRef.current = true;
    }

    const steps = selectedBook.steps || [];
    const lastStep = steps[steps.length - 1] || { name: t.magic_last_chapter || '결말' };
    const newSteps = [
      ...steps.slice(0, -1),
      { ...lastStep, content: generatedEnding },
    ];
    const newContent = newSteps.map(s => s.content).join('\n\n');

    const bookData = {
      title: `${selectedBook.title} - ${selectedStyle.name} ${t.edition_suffix || '에디션'}`,
      content: newContent,
      steps: newSteps,
      synopsis: selectedBook.synopsis || '',
      characterSheet: selectedBook.characterSheet || '',
      settingSheet: selectedBook.settingSheet || '',
      authorId: user.uid,
      authorNickname: selectedBook.authorNickname || '',
      authorLevel: selectedBook.authorLevel || null,
      category: selectedBook.category || '',
      subCategory: selectedBook.subCategory || '',
      genre: selectedBook.genre || '',
      keywords: selectedBook.keywords || '',
      isEndingVariant: true,
      originalBookId: selectedBook.id,
      endingStyle: selectedStyle.id,
      createdAt: serverTimestamp(),
      hearts: 0,
      views: 0,
      commentsCount: 0,
      isPublic: false,
    };

    try {
      await addDoc(collection(db, 'artifacts', appId, 'books'), bookData);
      setPhase('done');
    } catch (err) {
      setError(t.save_fail || '저장에 실패했습니다. 다시 시도해주세요.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm">
      <div className="w-full max-w-sm bg-white dark:bg-slate-800 rounded-t-3xl shadow-2xl max-h-[85vh] flex flex-col">

        {/* 헤더 */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-700 flex-none">
          <div className="flex items-center gap-2">
            <span className="text-lg">🔮</span>
            <p className="font-black text-slate-800 dark:text-slate-100">{t.magic_eraser_title || '결말의 수정구'}</p>
            {phase === 'books' && <span className="text-[10px] font-bold text-slate-400">{t.magic_select_book || '책 선택'}</span>}
            {phase === 'style' && <span className="text-[10px] font-bold text-slate-400">{t.magic_select_style || '결말 스타일 선택'}</span>}
            {phase === 'generating' && <span className="text-[10px] font-bold text-emerald-500">{t.magic_generating || '생성 중...'}</span>}
            {phase === 'preview' && <span className="text-[10px] font-bold text-slate-400">{t.magic_preview || '미리보기'}</span>}
            {phase === 'done' && <span className="text-[10px] font-bold text-emerald-500">{t.magic_done || '완료!'}</span>}
          </div>
          <button
            onClick={onClose}
            disabled={phase === 'generating'}
            className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 본문 */}
        <div className="flex-1 overflow-y-auto">

          {/* 책 선택 */}
          {phase === 'books' && (
            <div className="px-5 py-4 space-y-2">
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mb-3">{t.magic_select_book_desc || '결말을 바꿀 내 작품을 선택하세요'}</p>
              {myBooks.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <p className="text-4xl">📚</p>
                  <p className="text-sm font-bold text-slate-600 dark:text-slate-300">{t.magic_no_books || '결말을 바꿀 수 있는 작품이 없어요.'}</p>
                  <p className="text-xs text-slate-400">{t.magic_no_books_desc || '단편 소설(웹소설·소설)만 결말을 바꿀 수 있어요. 시리즈·에세이·동화는 지원하지 않아요.'}</p>
                </div>
              ) : (
                myBooks.map(book => (
                  <button
                    key={book.id}
                    onClick={() => {
                      setSelectedBook(book);
                      setSelectedStyle(null);
                      setGeneratedEnding(null);
                      setError(null);
                      setPhase('style');
                    }}
                    className="w-full flex items-center gap-3 bg-slate-50 dark:bg-slate-700 rounded-xl px-4 py-3 hover:bg-orange-50 dark:hover:bg-orange-950/30 transition-colors text-left"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-black text-slate-800 dark:text-slate-100 truncate">{book.title}</p>
                      <p className="text-[11px] text-slate-400 dark:text-slate-500">
                        {formatGenreTag(book.genre)} · {book.steps?.length || 1}{t.chapter_unit || '챕터'}
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  </button>
                ))
              )}
            </div>
          )}

          {/* 스타일 선택 */}
          {phase === 'style' && (
            <div className="px-5 py-4 space-y-3">
              <div className="bg-slate-50 dark:bg-slate-700 rounded-xl px-4 py-2.5 flex items-center gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">{t.rainbow_selected_book || '선택된 작품:'}</span>
                <span className="text-[11px] font-black text-slate-700 dark:text-slate-200 truncate">{selectedBook?.title}</span>
              </div>
              <p className="text-xs font-bold text-slate-500 dark:text-slate-400">{t.magic_select_style_desc || '새 결말 스타일을 선택하세요'}</p>
              {ENDING_STYLES.map(style => (
                <button
                  key={style.id}
                  onClick={() => setSelectedStyle(style)}
                  className={`w-full flex items-center gap-3 rounded-xl px-4 py-3 border-2 transition-all text-left ${
                    selectedStyle?.id === style.id
                      ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30'
                      : 'border-slate-100 dark:border-slate-700 bg-white dark:bg-slate-700/50 hover:border-slate-200 dark:hover:border-slate-600'
                  }`}
                >
                  <span className="text-2xl">{style.emoji}</span>
                  <div className="flex-1">
                    <p className="text-sm font-black text-slate-800 dark:text-slate-100">{style.name}</p>
                    <p className="text-[11px] text-slate-400 dark:text-slate-500">{style.desc}</p>
                  </div>
                  {selectedStyle?.id === style.id && <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0" />}
                </button>
              ))}
              {error && <p className="text-xs text-red-500 font-bold text-center pt-1">{error}</p>}
            </div>
          )}

          {/* 생성 중 */}
          {phase === 'generating' && (
            <div className="px-5 py-16 text-center space-y-6">
              <span className="text-6xl animate-bounce inline-block">🔮</span>
              <div className="space-y-2">
                <p className="text-sm font-black text-slate-700 dark:text-slate-200">{t.magic_in_progress || '새로운 결말을 작성 중...'}</p>
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  {selectedStyle?.emoji} {(t.magic_in_progress_style || '{style} 스타일로 집필 중입니다').replace('{style}', selectedStyle?.name || '')}
                </p>
              </div>
              <p className="text-[11px] text-slate-400 dark:text-slate-500">{t.magic_no_close || '화면을 닫지 마세요.'}</p>
            </div>
          )}

          {/* 미리보기 */}
          {phase === 'preview' && (
            <div className="px-5 py-4 space-y-3">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-base">{selectedStyle?.emoji}</span>
                <p className="text-sm font-black text-slate-700 dark:text-slate-200">{(t.magic_preview_title || '{style} 결말 미리보기').replace('{style}', selectedStyle?.name || '')}</p>
              </div>
              <div className="bg-slate-50 dark:bg-slate-700 rounded-xl px-4 py-4 max-h-72 overflow-y-auto">
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                  {generatedEnding}
                </p>
              </div>
              <p className="text-[11px] text-slate-400 dark:text-slate-500 text-center">
                {t.magic_confirm_desc || '마음에 드시면 저장하세요. 결말의 수정구 1개가 차감됩니다.'}
              </p>
              {error && <p className="text-xs text-red-500 font-bold text-center">{error}</p>}
            </div>
          )}

          {/* 완료 */}
          {phase === 'done' && (
            <div className="px-5 py-10 text-center space-y-4">
              <CheckCircle className="w-16 h-16 text-emerald-500 mx-auto" />
              <div className="space-y-1.5">
                <p className="text-base font-black text-slate-800 dark:text-slate-100">{t.magic_complete || '새 결말 저장 완료!'}</p>
                <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                  <span className="font-bold text-emerald-600 dark:text-emerald-400">
                    {selectedBook?.title} - {selectedStyle?.name} {t.edition_suffix || '에디션'}
                  </span>{t.saved_subject_suffix || '이'}<br />
                  {t.magic_saved || '내 서재에 저장되었습니다.'}
                </p>
              </div>
              <div className="bg-emerald-50 dark:bg-emerald-950/30 rounded-xl px-4 py-3">
                <p className="text-xs text-emerald-600 dark:text-emerald-400">
                  {t.magic_used || '🔮 결말의 수정구 1개가 사용되었습니다'}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* 하단 버튼 */}
        <div className="px-5 pb-10 pt-3 flex-none border-t border-slate-100 dark:border-slate-700">
          {phase === 'books' && myBooks.length === 0 && (
            <button
              onClick={onClose}
              className="w-full py-3 rounded-xl text-sm font-bold bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300"
            >
              {t.close || '닫기'}
            </button>
          )}
          {phase === 'style' && (
            <div className="space-y-2">
              <button
                onClick={() => handleGenerate()}
                disabled={!selectedStyle}
                className="w-full py-3.5 rounded-xl text-sm font-black bg-gradient-to-r from-emerald-500 to-teal-500 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-all"
              >
                {selectedStyle ? `${selectedStyle.emoji} ${(t.magic_gen_btn || '{style}으로 생성하기').replace('{style}', selectedStyle.name)}` : (t.magic_select_style_plz || '스타일을 선택해 주세요')}
              </button>
              <button
                onClick={() => { setPhase('books'); setSelectedStyle(null); }}
                className="w-full py-2.5 rounded-xl text-sm font-bold text-slate-400 dark:text-slate-500"
              >
                {t.magic_back_to_books || '← 책 다시 선택'}
              </button>
            </div>
          )}
          {phase === 'preview' && (
            <div className="space-y-2">
              <button
                onClick={handleConfirm}
                disabled={saving}
                className="w-full py-3.5 rounded-xl text-sm font-black bg-emerald-500 hover:bg-emerald-600 active:scale-95 text-white transition-all disabled:opacity-50"
              >
                {t.magic_save_btn || '🔮 이 결말로 저장하기'}
              </button>
              <button
                onClick={() => handleGenerate()}
                disabled={saving || genCount >= MAX_PREVIEW_GENERATIONS}
                className="w-full py-2.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-40"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t.magic_regen_btn || '다시 생성하기'}
              </button>
            </div>
          )}
          {phase === 'done' && (
            <button
              onClick={onClose}
              className="w-full py-3.5 rounded-xl text-sm font-black bg-orange-500 text-white"
            >
              {t.confirm || '확인'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default MagicEraserModal;
