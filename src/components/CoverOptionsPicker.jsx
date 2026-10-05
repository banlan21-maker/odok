// src/components/CoverOptionsPicker.jsx
// AI 표지 옵션 선택 (그림 스타일 · 무엇을 그릴지 · 색감 · 한 줄 요청)
// id는 서버 functions/index.js 의 COVER_STYLES / COVER_SUBJECTS / COVER_MOODS 와 맞춰야 한다.
import React from 'react';
import { DEFAULT_COVER_OPTIONS } from '../utils/aiCoverService';

const COVER_STYLE_OPTIONS = [
  { id: 'auto', label: '자동' },
  { id: 'webtoon', label: '웹툰' },
  { id: 'oil', label: '유화' },
  { id: 'watercolor', label: '수채화' },
  { id: 'ink', label: '수묵화' },
  { id: 'photo', label: '실사풍' },
  { id: 'minimal', label: '미니멀' },
  { id: 'vintage', label: '빈티지 판화' },
];

const COVER_SUBJECT_OPTIONS = [
  { id: 'auto', label: '자동 (핵심 장면)' },
  { id: 'protagonist', label: '주인공' },
  { id: 'relationship', label: '두 인물의 관계' },
  { id: 'landscape', label: '배경 풍경' },
  { id: 'object', label: '상징하는 사물' },
];

const COVER_MOOD_OPTIONS = [
  { id: 'auto', label: '자동' },
  { id: 'warm', label: '따뜻한' },
  { id: 'cool', label: '차가운' },
  { id: 'dark', label: '어두운' },
  { id: 'dreamy', label: '몽환적' },
  { id: 'vivid', label: '선명한' },
];

const REQUEST_MAX = 80;

const ChipRow = ({ label, options, value, onSelect, disabled }) => (
  <div className="space-y-1.5">
    <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">{label}</p>
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const selected = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onSelect(o.id)}
            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors disabled:opacity-50 ${
              selected
                ? 'bg-orange-500 border-orange-500 text-white'
                : 'bg-white dark:bg-slate-700 border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:border-orange-300'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  </div>
);

const CoverOptionsPicker = ({ value = DEFAULT_COVER_OPTIONS, onChange, disabled = false }) => {
  const set = (key, v) => onChange({ ...value, [key]: v });
  return (
    <div className="space-y-3 text-left">
      <ChipRow label="그림 스타일" options={COVER_STYLE_OPTIONS} value={value.style} onSelect={(v) => set('style', v)} disabled={disabled} />
      <ChipRow label="무엇을 그릴까요" options={COVER_SUBJECT_OPTIONS} value={value.subject} onSelect={(v) => set('subject', v)} disabled={disabled} />
      <ChipRow label="색감" options={COVER_MOOD_OPTIONS} value={value.mood} onSelect={(v) => set('mood', v)} disabled={disabled} />
      <div className="space-y-1.5">
        <label htmlFor="cover-request" className="text-[11px] font-bold text-slate-500 dark:text-slate-400">한 줄 요청 (선택)</label>
        <input
          id="cover-request"
          type="text"
          value={value.request}
          maxLength={REQUEST_MAX}
          disabled={disabled}
          onChange={(e) => set('request', e.target.value.slice(0, REQUEST_MAX))}
          placeholder="예: 비 오는 버스정류장에 혼자 선 주인공"
          className="w-full px-3 py-2 rounded-lg text-xs bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-300"
        />
        <p className="text-[10px] text-slate-400">표지에는 글자를 넣지 않아요. 제목은 앱이 표지 위에 표시해요.</p>
      </div>
    </div>
  );
};

export default CoverOptionsPicker;
