export const formatCount = (value) => {
  const num = Number(value) || 0;
  if (num < 1000) return `${num}`;
  if (num < 10000) return `${(num / 1000).toFixed(1)}k`;
  if (num < 100000) return `${Math.floor(num / 1000)}k`;
  if (num < 1000000) return `${(num / 10000).toFixed(1)}만`;
  if (num < 10000000) return `${Math.floor(num / 10000)}만`;
  return `${(num / 100000000).toFixed(1)}억`;
};

/**
 * 잉크 표시용 (상한이 없으므로 큰 수는 줄여서): 999 → "999", 1234 → "1.2k", 12345 → "12k", 1234567 → "1.2M"
 */
export const formatInk = (value) => {
  const num = Math.floor(Number(value) || 0);
  const trim = (x) => x.toFixed(1).replace(/\.0$/, '');
  if (num < 1000) return `${num}`;
  if (num < 10000) return `${trim(num / 1000)}k`;
  if (num < 1000000) return `${Math.floor(num / 1000)}k`;
  if (num < 10000000) return `${trim(num / 1000000)}M`;
  return `${Math.floor(num / 1000000)}M`;
};
