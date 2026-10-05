// src/utils/aiCoverService.js
// 프리미엄 AI 표지 생성 클라이언트 서비스

import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase';

// 표지 옵션 기본값 (모두 '자동') — CoverOptionsPicker와 공유
export const DEFAULT_COVER_OPTIONS = { style: 'auto', subject: 'auto', mood: 'auto', request: '' };

/**
 * AI 프리미엄 표지 생성
 * Firebase Cloud Function(generateBookCover)을 호출하여
 * Gemini로 이미지를 생성하고 Storage에 저장한 뒤 cover_url을 반환한다.
 *
 * @param {string} bookId
 * @param {string} appId
 * @param {{style?: string, subject?: string, mood?: string, request?: string}} options 표지 옵션 (CoverOptionsPicker)
 * @returns {Promise<string>} coverUrl
 */
export const generatePremiumCover = async (bookId, appId, options = {}) => {
  const generateBookCoverFn = httpsCallable(functions, 'generateBookCover', {
    timeout: 180000, // 이미지 모델을 순서대로 시도할 수 있어 서버 제한(120초)보다 넉넉히
  });

  // 서버가 책 문서(시놉시스·인물·배경·장르)를 직접 읽어 표지를 만든다
  const result = await generateBookCoverFn({ bookId, appId, options });

  if (!result.data?.coverUrl) {
    throw new Error('표지 URL을 받지 못했습니다.');
  }

  return result.data.coverUrl;
};
