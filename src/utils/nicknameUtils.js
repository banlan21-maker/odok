// src/utils/nicknameUtils.js
// 닉네임 중복 확인용 키와 사칭 방지

// 대소문자·공백 차이만 있는 닉네임은 같은 이름으로 본다 (예약 문서 ID로 사용)
export const normalizeNickname = (name) => (name || '').trim().replace(/\s+/g, ' ').toLowerCase().replace(/ /g, '_');

// 운영자·공식 계정으로 오해할 수 있는 이름
const RESERVED_WORDS = ['운영자', '관리자', '운영진', '공식', '오독오독', '오독', 'admin', 'odok', 'official', 'manager', 'gm'];

export const isReservedNickname = (name) => {
  const compact = (name || '').replace(/\s+/g, '').toLowerCase();
  return RESERVED_WORDS.some((w) => compact.includes(w));
};
