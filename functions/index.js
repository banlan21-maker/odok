/**
 * Firebase Cloud Functions for AI Book Generation
 * Functions v2 API 사용
 */

const admin = require("firebase-admin");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const logger = require("firebase-functions/logger");
const { GoogleGenerativeAI } = require("@google/generative-ai");

if (!admin.apps.length) admin.initializeApp();
const adminDb = admin.firestore();

// 관리자: 정확히 일치하는 이메일만 (부분 문자열 판정은 'banlan21xyz@...' 같은 계정도 통과시킴)
const ADMIN_EMAILS = ["admin@odok.app", "banlan21@gmail.com"];
function isAdminUser(email) {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email);
}

// Functions 리전 설정 (서울)
const REGION = "asia-northeast3";

// Gemini API 키
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;

// Gemini API 모델 설정 (장애 시 순서대로 폴백)
// 429/500/503/타임아웃 발생 시 다음 순위로 자동 전환
// 2026-12-10 실측(같은 지침·모델만 교체·블라인드 평가): Gemini 4 Neon(생각 low)이 3.8 Flash(생각 high)보다
// 로맨스·추리·에세이 모두 크게 우세(45~47점 vs 28~36점, 60점 만점)하고 3편 모두 실패 없이 생성 → 메인으로 교체.
const MODEL_FALLBACK_CHAIN = [
  "gemini-4-neon",      // 메인
  "gemini-3.8-flash",   // 폴백 1 (이전 메인)
  "gemini-3.7-flash",   // 폴백 2 (최종 안전망)
];

// 생각(thinking) 토큰 제어: 생각 토큰이 maxOutputTokens를 함께 소모해
// 본문 없이 MAX_TOKENS로 끝나는(빈 응답) 문제가 있음 → 생각량을 정하고 그만큼 한도를 늘린다.
const THINKING_LEVEL = "low"; // 기본값 (3.7/3.8 Flash는 minimal 미지원)
const THINKING_HEADROOM_3X = { low: 2048, medium: 8192, high: 32768 }; // 실측: high는 추리물에서 생각 1.5만 토큰까지 사용 (과금은 실사용량만)
// Gemini 4는 같은 수준에서도 훨씬 많이 생각한다 (실측: Neon low가 추리물에서 생각 8.7천 토큰, medium은 1.5만 토큰 넘어 한도 초과)
const THINKING_HEADROOM_4X = { low: 12288, medium: 24576, high: 40960 };
const THINKING_BUDGET_25 = { low: 512, medium: 1024, high: 2048 }; // 2.5 Pro 최소 128, Flash 0=끄기
// 본문 집필용 생각 수준은 모델 세대별로 다르게: Gemini 4는 low로 충분(high는 5분 넘게 생각해 연결이 끊김), 3.x는 high
const STORY_THINKING_BY_FAMILY = { 4: "low", 3: "high" };
function applyThinkingConfig(modelName, generationConfig, level = THINKING_LEVEL) {
  const family = /^gemini-4/.test(modelName) ? 4 : /^gemini-3/.test(modelName) ? 3 : null;
  if (level === "story") level = STORY_THINKING_BY_FAMILY[family] || "high";
  if (/^gemini-2\.5/.test(modelName)) {
    const budget = /flash-lite/.test(modelName) ? 0 : THINKING_BUDGET_25[level];
    generationConfig.thinkingConfig = { thinkingBudget: budget };
    if (generationConfig.maxOutputTokens) generationConfig.maxOutputTokens += budget;
  } else if (family) {
    generationConfig.thinkingConfig = { thinkingLevel: level };
    const headroom = family === 4 ? THINKING_HEADROOM_4X : THINKING_HEADROOM_3X;
    if (generationConfig.maxOutputTokens) generationConfig.maxOutputTokens += headroom[level];
    // Gemini 3 가이드: temperature/topP 조정은 루프·품질 저하 유발 → 기본값 사용
    delete generationConfig.temperature;
    delete generationConfig.topP;
  }
  return generationConfig;
}

// ── 로맨스 전개 아키타입 (오해→화해 수렴 방지: 갈등축이 서로 다른 12종 플롯 골격) ──
const ROMANCE_PLOT_ARCHETYPES = [
  { id: "contract",    name: "계약·정략연애", axis: "이해관계로 맺어진 '거래' 같은 관계가 진심으로 번져가는 이야기. 핵심 갈등축은 계약이 규정한 선과 그 선을 넘어버린 실제 감정 사이의 자기기만이다." },
  { id: "childhood",   name: "소꿉친구",       axis: "오래 곁을 지킨 친구를 이성으로 재발견하는 이야기. 핵심 갈등축은 잃으면 안 되는 '안전한 우정'과 위험을 감수하는 '연인으로의 도약' 사이, 익숙함이라는 장벽이다." },
  { id: "enemies",     name: "원수에서 연인",  axis: "서로를 진짜로 적대하던 둘이 끌림으로 전환되는 이야기. 핵심 갈등축은 실재하는 대립 목표·이해충돌과, 인정할 수 없는 매혹의 공존이다. 단순 오해가 아니라 둘은 정말로 반대편에 서 있다." },
  { id: "class_gap",   name: "신분·격차",      axis: "계급·재력·사회적 위치가 다른 둘의 결합. 핵심 갈등축은 개인의 감정과, 두 세계를 가르는 구조적 위계·주변의 압력이다. 사랑이 아니라 '세계 자체'가 장애물이다." },
  { id: "cohabit",     name: "한 지붕 동거",   axis: "상황상 한 공간을 공유하게 된 둘이 거리를 좁히는 이야기. 핵심 갈등축은 물리적 근접이 강제하는 친밀함과, 지키고 싶은 사적 경계·자존 사이의 마찰이다." },
  { id: "regression",  name: "회귀·시간루프",  axis: "시간을 되돌리거나 같은 구간을 반복하며 관계를 다시 쓰는 이야기. 핵심 갈등축은 이미 알아버린 (비극적) 미래·정해진 운명과, 그것을 바꾸려는 개입이다. 아는 것이 축복이자 저주가 된다." },
  { id: "fake_dating", name: "위장연애",       axis: "제3의 목적 때문에 연인 행세를 하다 진짜가 되는 이야기. 핵심 갈등축은 연기해야 하는 '가짜 역할'과 새어 나오는 진짜 감정이다. 어디까지가 연기인지 서로도, 자신도 모른다." },
  { id: "office",      name: "사내·직장연애",  axis: "같은 조직·업무 공간에서 피어나는 관계. 핵심 갈등축은 프로페셔널리즘·권력관계·규정과, 사적인 감정 사이의 이해충돌이다. 커리어와 사랑을 저울질한다." },
  { id: "healing",     name: "상처 치유",      axis: "과거의 트라우마·상실을 지닌 이가 관계를 통해 회복하는 이야기. 핵심 갈등축은 다시 상처받을 두려움(방어기제)과, 마음을 여는 위험 감수다. 적은 상대가 아니라 자기 안의 상처다." },
  { id: "reunion",     name: "재회물",         axis: "헤어졌던 둘이 시간이 흐른 뒤 다시 마주치는 이야기. 핵심 갈등축은 이미 실패했던 관계의 역사·상처와, 달라진 지금의 두 사람이다. 재결합의 조건은 '오해 해소'가 아니라 각자 실제로 변화·성장했음을 증명하는 것이다." },
  { id: "destiny",     name: "운명·시한부",    axis: "정해진 이별·죽음·기한이 관계 위에 드리운 이야기. 핵심 갈등축은 유한한 시간이라는 절대 제약과, 그럼에도 지금을 살아내려는 의지다. 외부의 오해가 아니라 시간 그 자체가 장애물이다." },
  { id: "second_lead", name: "짝사랑에서 메인", axis: "곁을 지키던 조력자·짝사랑하던 이가 마침내 주인공의 자리로 올라서는 이야기. 핵심 갈등축은 스스로 정한 '나는 안 될 사람'이라는 체념·자기검열과, 마침내 발화하는 욕망이다." }
];

const ROMANCE_GENRES = new Set(["로맨스", "로맨스 판타지"]);

// 로맨스 전개 유형 결정: 사용자 선택값(id/name) 우선, 미선택 시 무작위(자동 다양화)
function resolveRomancePlotArchetype(genre, plotType, allowRandom = true) {
  const g = (genre || "").toString().trim();
  if (!ROMANCE_GENRES.has(g)) return null; // 로맨스 계열에만 적용
  const requested = (plotType || "").toString().trim();
  if (requested && requested !== "random" && requested !== "auto") {
    const found = ROMANCE_PLOT_ARCHETYPES.find((a) => a.id === requested || a.name === requested);
    if (found) return found;
  }
  // 이어쓰기 등 랜덤 폴백을 원치 않는 경우(allowRandom=false)엔 확정값 없으면 null
  if (!allowRandom) return null;
  return ROMANCE_PLOT_ARCHETYPES[Math.floor(Math.random() * ROMANCE_PLOT_ARCHETYPES.length)];
}

function buildRomancePlotGuide(archetype) {
  if (!archetype) return null;
  return `이 이야기의 전개 유형은 '${archetype.name}'다. ${archetype.axis} 이 갈등축을 이야기 전체의 중심 엔진으로 삼아, 그 축이 어떻게 생겨나고(발단·전개) 심화되며(위기·절정) 해소되는지(결말)로 서사를 구성하라. 앞서 금지한 '오해→재결합' 골격으로 절대 회귀하지 마라.`;
}

// ─────────────────────────────────────────────────────────────
// 집필 프롬프트 (최소 지침 방식)
// 2026-10 전환: 세부 문체 규칙·5단계 분할·QC 재생성(하네스)을 걷어내고, 최신 모델에 핵심 조건만 준다.
// 동일 소재 A/B 실측에서 완성도·속도(약 4.5분 → 1분 내외)·비용 모두 우세했음.
// 남긴 것: 사용자 선택값, 전개·결말 다양화(무작위 배정), 시리즈 맥락, 출력 형식.
// ─────────────────────────────────────────────────────────────

// 본문을 파트로 나누는 구분 기호 (황금펜·지우개 등 아이템이 steps 단위로 동작하므로 파트 정보 유지)
const PART_MARKER = "⁂";
const NOVEL_PARTS = ["발단", "전개", "위기", "절정", "결말"];
const SERIES_FIRST_PARTS = ["시작", "사건과 훅"];
const NONFICTION_PARTS = ["서론", "본론 1", "본론 2", "결론"];

const OUTPUT_RULE = "출력은 독자가 읽을 본문뿐이다. 제목·소제목·마크다운·기호 장식·설명·메모를 넣지 말고, 한국어로만 써라(한자·외국 문자 금지).";
// 요약·설정 정리 등 보조 작업용 시스템 프롬프트
const EDITOR_SYSTEM = "너는 원고를 정리하는 편집자다. 한국어(한글, 공백, 기본 문장부호, 숫자)로만 쓴다.";

const POV_LABELS = {
  first_person: "1인칭 주인공 시점 ('나'가 직접 겪고 보는 것만 서술)",
  third_limited: "3인칭 관찰자 시점 (인물의 내면은 행동과 대사로만 드러냄)",
  omniscient: "전지적 작가 시점"
};

const SPEECH_TONE_LABELS = {
  friendly: "친근체 (-했어/-였지/-더라)",
  formal: "단정체 (-했다/-였다)",
  polite: "정중체 (-했습니다/-입니다)"
};

// 비소설 결말 유형 (매번 '여운 질문'으로 수렴하는 것 방지) — 서버가 자동 무작위 배정
const NONFICTION_CONCLUSION_TYPES = [
  { id: "lingering",   guide: "여운이 남는 질문이나 이미지로 열어두며 마무리하라. 독자가 곱씹을 여지를 남겨라." },
  { id: "action",      guide: "독자가 지금 당장 실천할 수 있는 구체적인 한 걸음을 제시하며 마무리하라. 추상적 다짐이 아니라 명확한 행동으로." },
  { id: "declaration", guide: "글 전체를 관통하는 핵심 통찰을 한 문장으로 단호하게 못박으며 마무리하라. 흐릿하게 끝내지 마라." },
  { id: "reframe",     guide: "서두에서 독자가 당연하게 여겼던 전제를 뒤집는, 반전된 시각으로 마무리하라." },
  { id: "circular",    guide: "서두에 등장한 장면·이미지·문장으로 되돌아와 수미상관으로 매듭지어라. 처음과 끝이 호응하게." },
  { id: "vista",       guide: "개인적·구체적 이야기에서 한 걸음 물러나 더 큰 그림·전망으로 시야를 확장하며 마무리하라." },
];

function pickNonfictionConclusion() {
  return NONFICTION_CONCLUSION_TYPES[Math.floor(Math.random() * NONFICTION_CONCLUSION_TYPES.length)];
}

function normalizeNovelTrack(category, subCategory) {
  if (category === "webnovel") return "webnovel";
  if (category === "novel") return "novel";
  if (category === "series") {
    return (subCategory || "").toString().trim().toLowerCase() === "webnovel"
      ? "webnovel"
      : "novel";
  }
  return null;
}

// Cliffhanger type selection system
const CLIFFHANGER_TYPES = ['crisis', 'twist', 'choice', 'timer'];
const CLIFFHANGER_TYPE_LABELS = {
  crisis: '위기 직면—주인공이 최악의 상황에 놓인 순간에서 끊기',
  twist:  '충격 반전—예상 못한 인물 등장이나 진실 폭로 직후 끊기',
  choice: '선택의 기로—두 갈래 중 하나를 골라야 하는 순간에서 끊기',
  timer:  '시한폭탄—제한 시간이 다가오는 긴박감 속에서 끊기',
};
const CLIFFHANGER_GENRE_WEIGHTS = {
  '판타지':        { crisis: 3, twist: 2, choice: 2, timer: 1 },
  '현대 판타지':   { crisis: 3, twist: 2, choice: 2, timer: 1 },
  '무협':          { crisis: 3, twist: 2, choice: 2, timer: 1 },
  '로맨스':        { crisis: 1, twist: 2, choice: 3, timer: 1 },
  '로맨스 판타지': { crisis: 1, twist: 2, choice: 3, timer: 1 },
  '미스터리/공포': { crisis: 2, twist: 4, choice: 1, timer: 1 },
  '미스터리/추리': { crisis: 1, twist: 4, choice: 2, timer: 1 },
  '드라마':        { crisis: 2, twist: 2, choice: 4, timer: 1 },
  'SF':            { crisis: 2, twist: 2, choice: 2, timer: 4 },
  '스릴러':        { crisis: 2, twist: 2, choice: 2, timer: 4 },
  '힐링':          { crisis: 1, twist: 2, choice: 4, timer: 1 },
};

function selectCliffhangerType(recentTypes = [], genre = '') {
  const recent2 = (recentTypes || []).slice(-2);
  const candidates = CLIFFHANGER_TYPES.filter(t => !recent2.includes(t));
  const pool = candidates.length > 0 ? candidates : CLIFFHANGER_TYPES;
  const weights = CLIFFHANGER_GENRE_WEIGHTS[genre] || { crisis: 1, twist: 1, choice: 1, timer: 1 };
  const weighted = pool.flatMap(t => Array(weights[t] || 1).fill(t));
  return weighted[Math.floor(Math.random() * weighted.length)];
}

// 비소설 선택 옵션 → 의미 설명 (라벨만으로는 모델이 의도를 알 수 없는 것들)
const ESSAY_NARRATOR_GUIDES = {
  "고백하는 나": "1인칭 '나'로, 감춰왔던 감정이나 인정하기 어려운 사실을 솔직하게 꺼내놓는 고백적 어조.",
  "인생 선배": "독자보다 인생을 더 살아본 1인칭 화자. 단정하지 않고 '내가 겪어보니 그렇더라' 식으로 경험을 나눈다.",
  "츤데레 아저씨": "투박한 말투('임마', '거 참', '뭐 그렇다는 거지')에 무뚝뚝하지만 속은 따뜻한 화자.",
  "또래 친구": "독자와 같은 눈높이의 1인칭 화자. 친한 친구에게 털어놓듯 편한 구어체.",
  "관찰자": "3인칭 관찰자. 인물과 장면을 거리를 두고 묘사하고, 판단은 절제해 독자가 스스로 느끼게 한다.",
  "전문가": "지식과 근거를 갖춘 전문가. 개념을 정의하고 구분해 설명하되 권위적이지 않게 안내한다."
};
const ESSAY_ANGLE_GUIDES = {
  "회고형": "지나간 경험을 되돌아보며, 그때는 몰랐지만 지금은 보이는 것들을 풀어낸다.",
  "분석형": "현상의 원인과 구조를 '왜'에서 '그래서'로 이어지는 인과로 풀어간다.",
  "위로형": "'당신만 그런 게 아니다'를 중심에 두고, 독자의 상처를 가볍게 다루지 않으며 곁에 머문다.",
  "질문형": "답을 주기보다 핵심 질문으로 밀고 가며 독자가 스스로 생각할 여백을 남긴다.",
  "수용형": "바꾸거나 해석하려 하지 않고 '그럴 수도 있다'는 자세로 현상을 받아들인다.",
  "경고형": "특정 행동·태도가 왜 위험한지 과장 없이 실제 결과로 보여준다."
};
const SELF_HELP_AUDIENCE_GUIDES = {
  "막 시작하는 사람": "개념부터 차근차근, 첫발에 필요한 최소한만 다룬다.",
  "이미 시도했지만 실패한 사람": "실패를 탓하지 않고 원인을 짚은 뒤 다시 시작할 구체적 방법을 준다.",
  "완전히 지쳐버린 사람": "멈춰도 된다는 허락부터 주고, 실천보다 회복을 우선한다."
};
const HUMANITIES_START_GUIDES = {
  "일상 장면에서": "평범한 일상의 한 장면에서 시작해 개념으로 확장한다.",
  "개념 정의에서": "당연하게 쓰는 핵심 용어를 해체하고 다시 정의하며 논리를 전개한다.",
  "역사적 사례에서": "과거의 사건·인물에서 출발해 지금을 비춘다.",
  "역설·모순에서": "직관에 반하는 명제로 시작해 독자의 예상을 뒤집는다."
};

// 소설 서술 구조 (같은 키워드에서 같은 뼈대로 수렴하는 것 방지) — 단편에 서버가 무작위 배정
const NOVEL_STRUCTURES = [
  { id: "compressed", guide: "하루나 며칠의 짧은 시간 안에 벌어지는 이야기로 압축하라." },
  { id: "interleave", guide: "현재의 사건과 과거의 기억을 교차시키며 진행하라." },
  { id: "in_medias",  guide: "결말 직전의 긴박한 장면으로 시작한 뒤, 그 순간에 이르는 과정을 되짚어라." },
  { id: "time_leap",  guide: "여러 해에 걸친 시간 도약으로 인물이 변해가는 모습을 보여주라." },
  { id: "object",     guide: "하나의 사물을 따라가며 그것을 거쳐 간 사람들의 이야기를 엮어라." },
  { id: "linear",     guide: "시간 순서대로 사건의 인과를 촘촘히 쌓아 올려라." },
];
const AVOID_FIRST_IDEA = "키워드를 보고 가장 먼저 떠오르는 주인공의 직업·사연·갈등과 반전은 피하고, 한 번 더 비튼 설정을 택하라.";

function partMarkerRule(parts) {
  return `흐름이 크게 바뀌는 지점마다 '${PART_MARKER}' 한 글자만 있는 줄을 넣어 ${parts.length}부분(${parts.join("·")})으로 나눠라. 이 기호 외의 구분 표시는 하지 마라.`;
}

function buildNovelSystemPrompt({ category, subCategory, genre }) {
  const track = normalizeNovelTrack(category, subCategory);
  const trackLine = track === "webnovel"
    ? "웹소설 독자를 위한 글이다. 짧은 문단과 빠른 전개, 대사 중심으로 읽는 맛을 살려라."
    : "문학 단편이다. 장면과 행간으로 보여주는 밀도 있는 서술을 하라.";
  return [
    `당신은 ${genre || "소설"} 장르에서 인정받는 한국 소설가다. 독자가 끝까지 붙잡고 읽을 완성도 높은 이야기를 쓴다.`,
    trackLine,
    "이 장르의 뻔한 공식을 그대로 답습하지 말고, 이 작품만의 인물과 전개를 설계하라.",
    OUTPUT_RULE
  ].join("\n");
}

// 사용자 선택값 → 한 줄씩 (선택하지 않은 항목은 모델 재량)
function buildNovelOptionLines({ title, genre, keywords, selectedMood, selectedPOV, selectedSpeechTone, plotGuide }) {
  return [
    title ? `제목: ${title}` : null,
    `장르: ${genre || "자유"}`,
    keywords ? `키워드: ${keywords}` : null,
    selectedMood ? `분위기: ${selectedMood}` : null,
    POV_LABELS[selectedPOV] ? `시점: ${POV_LABELS[selectedPOV]}` : null,
    SPEECH_TONE_LABELS[selectedSpeechTone] ? `서술 문체: ${SPEECH_TONE_LABELS[selectedSpeechTone]} (대사는 인물에 맞게)` : null,
    plotGuide ? `전개 유형: ${plotGuide}` : null,
  ].filter(Boolean);
}

// 단편·시리즈 1화·비소설 집필 프롬프트
function buildBookPrompt({ isNovel, isSeries, category, subCategory, genre, keywords, title, endingStyle, selectedTone, selectedMood, selectedPOV, selectedSpeechTone, essayNarrator, essayAngle, selfHelpAudience, humanitiesStartingPoint, plotGuide, previousContext }) {
  if (isNovel) {
    const parts = isSeries ? SERIES_FIRST_PARTS : NOVEL_PARTS;
    const structure = isSeries ? null : NOVEL_STRUCTURES[Math.floor(Math.random() * NOVEL_STRUCTURES.length)];
    const shape = isSeries
      ? "연재 시리즈의 1화. 약 5,000자(공백 포함). 세계와 주인공을 보여준 뒤 이야기를 뒤흔드는 사건을 일으키고, 해결하지 않은 채 다음 화가 궁금해지는 순간에서 끊어라."
      : `약 6,000자(공백 포함)의 기승전결이 완결된 단편.${endingStyle ? ` 결말은 '${endingStyle}' 형태로.` : ""}`;
    const user = [
      ...buildNovelOptionLines({ title, genre, keywords, selectedMood, selectedPOV, selectedSpeechTone, plotGuide }),
      previousContext ? `이전 내용 요약:\n${previousContext}` : null,
      `분량·형태: ${shape}`,
      structure ? `서술 구조: ${structure.guide}` : null,
      AVOID_FIRST_IDEA,
      partMarkerRule(parts)
    ].filter(Boolean).join("\n");
    return { system: buildNovelSystemPrompt({ category, subCategory, genre }), user, parts, structureId: structure?.id };
  }

  const categoryName = category === "essay" ? "에세이"
    : category === "self-help" ? "자기계발"
    : "인문/철학";
  const conclusion = pickNonfictionConclusion();
  const system = [
    `당신은 ${categoryName} 분야에서 인정받는 한국 저자다. 독자가 공감하고 곱씹을 만한 깊이 있는 글을 쓴다.`,
    "추상적인 말 대신 구체적인 장면과 사례로 이야기하고, 목차식 나열('첫째, 둘째') 없이 한 흐름으로 써라.",
    OUTPUT_RULE
  ].join("\n");
  const user = [
    title ? `제목: ${title}` : null,
    keywords ? `주제·키워드: ${keywords}` : null,
    selectedTone ? `문체·톤: ${selectedTone}` : null,
    ESSAY_NARRATOR_GUIDES[essayNarrator] ? `화자: ${ESSAY_NARRATOR_GUIDES[essayNarrator]}` : null,
    ESSAY_ANGLE_GUIDES[essayAngle] ? `접근: ${ESSAY_ANGLE_GUIDES[essayAngle]}` : null,
    SELF_HELP_AUDIENCE_GUIDES[selfHelpAudience] ? `독자 상황: ${SELF_HELP_AUDIENCE_GUIDES[selfHelpAudience]}` : null,
    HUMANITIES_START_GUIDES[humanitiesStartingPoint] ? `사유의 출발점: ${HUMANITIES_START_GUIDES[humanitiesStartingPoint]}` : null,
    `마무리: ${conclusion.guide}`,
    "분량: 약 3,500자(공백 포함).",
    partMarkerRule(NONFICTION_PARTS)
  ].filter(Boolean).join("\n");
  return { system, user, parts: NONFICTION_PARTS, conclusionId: conclusion.id };
}

// 시리즈 이어쓰기·완결 프롬프트
function buildEpisodePrompt({ category, subCategory, genre, keywords, title, synopsis, characterSheet, settingSheet, storySummary, lastScene, isFinalize, endingStyle, cliffhangerType, selectedMood, selectedPOV, selectedSpeechTone, plotGuide }) {
  const task = isFinalize
    ? `이번 화는 완결 화다. 약 5,000자(공백 포함). 쌓아온 갈등과 복선을 회수하고, 인물들의 변화와 후일담을 충분히 보여주며 끝맺어라.${endingStyle ? ` 결말은 '${endingStyle}' 형태로.` : ""}`
    : `이번 화는 연재 중인 다음 화다. 약 5,000자(공백 포함). 직전 장면에서 바로 이어가되 앞 내용을 되풀이하거나 인물·배경을 다시 소개하지 마라. 이야기를 의미 있게 진전시키고, 마지막은 '${CLIFFHANGER_TYPE_LABELS[cliffhangerType] || "다음 화가 궁금해지는 순간"}' 방식으로 끊어라.`;
  const user = [
    ...buildNovelOptionLines({ title, genre, keywords, selectedMood, selectedPOV, selectedSpeechTone, plotGuide }),
    synopsis ? `\n[시놉시스]\n${synopsis}` : null,
    characterSheet ? `\n[인물]\n${characterSheet}` : null,
    settingSheet ? `\n[배경]\n${settingSheet}` : null,
    storySummary ? `\n[지금까지의 줄거리]\n${storySummary}` : null,
    lastScene ? `\n[직전 화의 마지막 장면]\n${lastScene}` : null,
    `\n${task}`
  ].filter(Boolean).join("\n");
  return { system: buildNovelSystemPrompt({ category, subCategory, genre }), user };
}

/** 언어 오염 검사: 한글/공백/문장부호/숫자 외 문자(러시아어, 한자 등) 감지 시 false */
function validateOutput(content, language = "ko") {
  const text = (content || "").trim();
  if (!text) return { valid: true };

  const POLLUTION_PATTERNS = {
    ko: [
      /[\u0400-\u04FF]/,           // 러시아어 (키릴 문자)
      /[\u4E00-\u9FFF]/,           // 한자 (CJK)
      /[\u3000-\u303F]/,           // CJK 기호·구두점
      /[\u30A0-\u30FF]/,           // 가타카나
      /[\u3040-\u309F]/,           // 히라가나
      /[\u0600-\u06FF]/,           // 아랍어
      /[\u0E00-\u0E7F]/,           // 태국어
      /[\u0E80-\u0EFF]/,           // 라오스어
      /[\u1F00-\u1FFF]/,           // 그리스어 확장
    ],
    en: [
      /[\u0400-\u04FF]/,           // 러시아어
      /[\u4E00-\u9FFF]/,           // 한자
      /[\u3000-\u303F]/,           // CJK
      /[\u30A0-\u30FF]/,           // 가타카나
      /[\u3040-\u309F]/,           // 히라가나
      /[\uAC00-\uD7A3]/,           // 한글 (영어 모드에서는 불허)
      /[\u0600-\u06FF]/,           // 아랍어
      /[\u0E00-\u0E7F]/,           // 태국어
    ],
  };

  const patterns = POLLUTION_PATTERNS[language] || POLLUTION_PATTERNS.ko;
  for (const re of patterns) {
    const match = text.match(re);
    if (match) {
      const sample = match[0].length > 20 ? match[0].slice(0, 20) + "…" : match[0];
      return { valid: false, reason: `언어 오염 감지: ${sample} (${re.source})` };
    }
  }
  return { valid: true };
}

/** 문자열 간 2-gram Jaccard 유사도 (한국어 음절 기준) */
function ngramSimilarity(a, b, n = 2) {
  if (!a || !b) return 0;
  const sa = a.replace(/\s+/g, "");
  const sb = b.replace(/\s+/g, "");
  if (sa === sb) return 1;
  if (sa.length < n || sb.length < n) return 0;
  const getNgrams = (s) => {
    const set = new Set();
    for (let i = 0; i <= s.length - n; i++) set.add(s.slice(i, i + n));
    return set;
  };
  const setA = getNgrams(sa);
  const setB = getNgrams(sb);
  let intersection = 0;
  for (const ng of setA) if (setB.has(ng)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/** 반복 검출 및 제거 (v1.1.1 강화 2 패턴 A·B) */
function detectAndFixRepetition(content) {
  if (!content) return content;

  // Pattern A: 1~5글자 단독 라인 + 다음 줄이 같은 글자로 시작하면 제거
  let text = content.replace(/^(.{1,5})\n(.+)$/gm, (match, line, nextLine) => {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.length > 5) return match;
    if (/[.!?。…]$/.test(trimmed)) return match;
    if (nextLine.trim().startsWith(trimmed)) {
      logger.info(`[repetition] Pattern A removed lone line: "${trimmed}"`);
      return nextLine;
    }
    return match;
  });

  // Pattern B: 인접 단락 유사도 검사
  const paragraphs = text.split(/\n\n+/);
  const result = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const para = paragraphs[i].trim();
    if (!para) continue;
    if (i === 0) { result.push(para); continue; }

    const prevPara = result[result.length - 1] || "";

    // B-2: 이전 단락 끝 500자 vs 현재 단락 전체 ≥ 70% → 현재 단락 통째 제거
    const prevTail = prevPara.slice(-500);
    const sim2 = ngramSimilarity(prevTail, para);
    if (sim2 >= 0.70) {
      logger.warn(`[repetition] Pattern B-2 removed paragraph (sim: ${sim2.toFixed(2)})`);
      continue;
    }

    // B-1: 이전 단락 마지막 문장 vs 현재 단락 첫 문장 ≥ 80% → 현재 단락 첫 문장만 제거
    const prevSentences = prevPara.split(/(?<=[.!?…])\s+/).filter(Boolean);
    const currSentences = para.split(/(?<=[.!?…])\s+/).filter(Boolean);
    const lastSentPrev = prevSentences[prevSentences.length - 1] || "";
    const firstSentCurr = currSentences[0] || "";
    const sim1 = ngramSimilarity(lastSentPrev, firstSentCurr);
    if (sim1 >= 0.80 && currSentences.length > 1) {
      logger.warn(`[repetition] Pattern B-1 removed duplicate first sentence (sim: ${sim1.toFixed(2)})`);
      result.push(currSentences.slice(1).join(" "));
      continue;
    }
    // B-1b: 이전 단락 마지막 문장이 현재 단락 첫 문장을 suffix로 포함하는 경우
    // (긴 문장의 끝부분 = 다음 단락 시작 문장인 반복 패턴)
    const normLast  = lastSentPrev.replace(/[\s.!?…]+/g, "");
    const normFirst = firstSentCurr.replace(/[\s.!?…]+/g, "");
    if (normFirst.length >= 8 && normLast.endsWith(normFirst) && currSentences.length > 1) {
      logger.warn(`[repetition] Pattern B-1b removed suffix-duplicated first sentence: "${firstSentCurr.slice(0, 30)}..."`);
      result.push(currSentences.slice(1).join(" "));
      continue;
    }

    // B-3: 꼬리 문장 단위 직접 비교 (tail-to-tail 반복 제거)
    // - window 기반 pre-check 없이 바로 탐색 (unique 도입부에 의한 희석 방지)
    // - overlapCount == currSentences.length 이고 단락이 minSentencesForFullDelete 이상이면 전체 삭제
    //   (미만이면 의도적 강조·수미상관 가능성 → 꼬리 trim만 적용)
    if (currSentences.length > 1) {
      const { tailSimilarity, maxTailSentences, minSentencesForFullDelete } = QC_THRESHOLDS.repetition;
      let overlapCount = 0;
      const maxK = Math.min(currSentences.length, prevSentences.length, maxTailSentences);
      for (let k = 1; k <= maxK; k++) {
        const simK = ngramSimilarity(currSentences.slice(-k).join(" "), prevSentences.slice(-k).join(" "));
        if (simK >= tailSimilarity) {
          overlapCount = k;
        } else {
          break;
        }
      }
      if (overlapCount === currSentences.length && currSentences.length >= minSentencesForFullDelete) {
        logger.warn(`[repetition] Pattern B-3 removed entire duplicate paragraph (${currSentences.length}문장)`);
        continue;
      } else if (overlapCount > 0) {
        logger.warn(`[repetition] Pattern B-3 trimmed tail ${overlapCount}개 문장`);
        result.push(currSentences.slice(0, currSentences.length - overlapCount).join(" "));
        continue;
      }
    }

    // B-4: 현재 단락 머리 vs 이전 단락 꼬리 (head-of-curr = tail-of-prev 패턴)
    // 이전 단락 끝 k문장이 현재 단락 첫 k문장과 동일하고, 현재 단락에 새 문장이 추가된 경우
    // k를 maxK→minSentencesForFullDelete 순으로 탐색해 가장 긴 overlap을 찾음
    if (currSentences.length > 1) {
      const { tailSimilarity, maxTailSentences, minSentencesForFullDelete } = QC_THRESHOLDS.repetition;
      let headOverlapCount = 0;
      const maxK = Math.min(currSentences.length, prevSentences.length, maxTailSentences);
      for (let k = maxK; k >= minSentencesForFullDelete; k--) {
        const simK = ngramSimilarity(
          currSentences.slice(0, k).join(" "),
          prevSentences.slice(-k).join(" ")
        );
        if (simK >= tailSimilarity) {
          headOverlapCount = k;
          break;
        }
      }
      if (headOverlapCount === currSentences.length && currSentences.length >= minSentencesForFullDelete) {
        logger.warn(`[repetition] Pattern B-4 removed entire duplicate paragraph (head=tail, ${currSentences.length}문장)`);
        continue;
      } else if (headOverlapCount > 0) {
        logger.warn(`[repetition] Pattern B-4 trimmed head ${headOverlapCount}개 문장 (head-overlap-extension)`);
        result.push(currSentences.slice(headOverlapCount).join(" "));
        continue;
      }
    }

    // B-5: 비인접 단락 전체 중복 검사 (직전 단락 이외 최근 단락과의 exact duplicate)
    // B-2가 커버하지 못하는 cross-step 중복 단락 제거
    {
      const { nonAdjacentSimilarity, nonAdjacentLookback, minSentencesForFullDelete } = QC_THRESHOLDS.repetition;
      if (currSentences.length >= minSentencesForFullDelete && result.length >= 2) {
        const lookback = Math.min(result.length - 1, nonAdjacentLookback);
        let removedByB5 = false;
        for (let back = 2; back <= lookback + 1; back++) {
          const olderPara = result[result.length - back];
          if (!olderPara) break;
          const simOlder = ngramSimilarity(para, olderPara);
          if (simOlder >= nonAdjacentSimilarity) {
            logger.warn(`[repetition] Pattern B-5 removed non-adjacent duplicate (sim: ${simOlder.toFixed(2)}, ${back}단락 전)`);
            removedByB5 = true;
            break;
          }
        }
        if (removedByB5) continue;
      }
    }

    result.push(para);
  }

  return result.join("\n\n");
}

// 문단 통째 중복 제거 (이음새/비인접 반복 안전망). 정규화 후 앞에 나온 문단과 같으면 뒤엣것 삭제.
// detectAndFixRepetition(인접 문단 n-gram)이 놓치는 '멀리 떨어진 verbatim 반복'을 잡는다.
function removeDuplicateParagraphs(text) {
  const norm = (s) => (s || "").replace(/\s+/g, "").replace(/["'“”.,!?…·~\-]/g, "");
  const paras = (text || "").split(/\n{2,}/);
  const seen = new Set();
  const out = [];
  for (const p of paras) {
    const key = norm(p);
    if (key.length >= 12 && seen.has(key)) {
      logger.warn(`[dedup] 중복 문단 제거: "${p.slice(0, 30)}..."`);
      continue;
    }
    if (key.length >= 12) seen.add(key);
    out.push(p);
  }
  return out.join("\n\n");
}

/** 후처리: 본문에 혼입된 메타 태그/마크다운 헤더 제거 */
function stripMetaTags(content, { repair = true } = {}) {
  if (!content) return content;
  let cleaned = content;

  // 마크다운 헤더 제거 (우선 처리): ## 제목, ### 발단 등
  cleaned = cleaned.replace(/^#{1,6}\s+.+$/gm, "");

  // 대괄호 메타 태그 제거 (확장 목록)
  cleaned = cleaned.replace(/\[(?:제목|줄거리|요약|브릿지|전개|결말|설정|캐릭터|서론|본론|결론|주제|발단|위기|절정|시작|사건과 훅|다음 화|완결|장르 지침|Style Guideline|POV Guideline|Genre Guideline|시리즈 연속성 지침|출력 형식|CRITICAL RULE)[^\]]*\]/g, "");

  // 볼드 메타 태그 제거: **[전개]**, **발단** 등
  cleaned = cleaned.replace(/\*\*\[?(?:제목|줄거리|요약|브릿지|전개|결말|설정|캐릭터|서론|본론|결론|주제|발단|위기|절정|시작|사건과 훅|다음 화|완결)[^\]]*\]?\*\*/g, "");

  // 내부 작업용 라벨 라인 제거 (줄 시작 위치 포함)
  cleaned = cleaned.replace(/(?:^|\n)\s*물리적\s*상태\s*:.*$/gim, "");
  cleaned = cleaned.replace(/(?:^|\n)\s*심리적\s*상태\s*:.*$/gim, "");
  cleaned = cleaned.replace(/(?:^|\n)\s*미해결\s*정보\s*:.*$/gim, "");

  // 구조 정보 헤더 제거 (본문 혼입 시)
  cleaned = cleaned.replace(/(?:^|\n)\s*(?:Story Summary|Character Sheet|Setting Sheet|Synopsis|Title)\s*[:：].*$/gim, "");

  // 장르 지침 / 스타일 지침 라인 제거
  cleaned = cleaned.replace(/(?:^|\n)\s*\[(?:장르|Style|POV|말투|대화)[^\]]*\][^\n]*/gim, "");

  // 반복 검출 및 제거 (단락 통째 반복, 첫 문장 중복, 단어 단독 라인) — 이음새가 없는 단일 집필 본문엔 생략
  if (repair) cleaned = detectAndFixRepetition(cleaned);

  // 연속 빈 줄 정리 (3줄 이상 → 2줄)
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n");

  return cleaned.trim();
}

function extractLastSentences(content, maxSentences = 5) {
  const cleaned = (content || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  const sentences = cleaned.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const take = Math.min(maxSentences, sentences.length);
  return sentences.slice(Math.max(0, sentences.length - take)).join(" ");
}

/** 스텝 경계 미완성 문장 트림
 * 가드 1: 마지막 구두점이 전체의 앞 절반에 있으면 트림 생략 (내용 대부분이 날아가는 케이스)
 * 가드 2: 잘릴 조각이 전체의 20% 이상이면 트림 생략, 경고 로그만 (재생성이 맞는 케이스)
 */
function trimToLastSentence(content) {
  if (!content) return content;
  const trimmed = content.trimEnd();
  // 닫는 따옴표: 곧은 따옴표("')뿐 아니라 모델이 자주 쓰는 둥근 따옴표(”’)도 포함해야 끝 따옴표가 잘리지 않는다
  if (/[.!?…]["'”’」』]?\s*$/.test(trimmed)) return content; // 이미 완성된 문장으로 끝남

  const lastPunct = Math.max(
    trimmed.lastIndexOf('.'),
    trimmed.lastIndexOf('!'),
    trimmed.lastIndexOf('?'),
    trimmed.lastIndexOf('…'),
  );

  // 가드 1: 구두점이 전체의 앞 절반 이하에 있으면 트림 생략
  if (lastPunct <= trimmed.length * 0.5) return content;

  // 닫는 따옴표가 구두점 바로 뒤에 오는 경우 포함
  const charAfter = trimmed[lastPunct + 1];
  const endPos = /["'”’」』]/.test(charAfter) ? lastPunct + 2 : lastPunct + 1;

  const fragment = trimmed.slice(endPos).trim();
  const fragmentRatio = fragment.length / trimmed.length;

  // 가드 2: 잘릴 조각이 전체의 20% 이상이면 트림하지 않고 경고만
  if (fragmentRatio > 0.20) {
    logger.warn(`[step-boundary] 미완성 조각 ${Math.round(fragmentRatio * 100)}% — 트림 생략 원본 유지: "${fragment.slice(0, 50)}"`);
    return content;
  }

  logger.warn(`[step-boundary] 미완성 문장 트림 (${Math.round(fragmentRatio * 100)}%): "${fragment.slice(0, 50)}"`);
  return trimmed.slice(0, endPos);
}

// 누적 요약이 너무 길어지면 전체를 재압축 (장기 연재 대응)
const MAX_SUMMARY_LENGTH = 2000; // 약 10화분
async function compressCumulativeSummary(summary, systemPrompt, isNovel) {
  if (!summary || summary.length <= MAX_SUMMARY_LENGTH) return summary;
  logger.info(`[compressSummary] 누적 요약 압축: ${summary.length}자 → 목표 ${MAX_SUMMARY_LENGTH}자 이내`);
  const prompt = [
    "다음은 시리즈 소설의 누적 줄거리 요약이다. 이것을 핵심 사건, 인물 관계 변화, 미해결 복선 중심으로 10줄 이내로 압축하라.",
    "초반 에피소드의 세부 사항은 생략해도 되지만, 핵심 갈등과 인물 변화는 반드시 유지하라.",
    "한글, 공백, 기본 문장부호만 사용하라.",
    "",
    summary
  ].join("\n");
  const result = await callGemini(systemPrompt, prompt, 0.2, isNovel);
  const compressed = (result.content || "").trim();
  return compressed || summary;
}

async function summarizeStepContent(content, systemPrompt, isNovel) {
  const prompt = [
    "다음 글을 한국어로 정확히 5줄로 요약해라. 한글, 공백, 기본 문장부호만 사용하라.",
    "각 줄은 1~2문장으로 간결하게 작성하라.",
    "불릿/번호/특수기호 없이 줄바꿈만 사용하라.",
    "요약문에 새 정보를 추가하지 마라.",
    "본문:",
    content || ""
  ].join("\n");
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await callGemini(systemPrompt, prompt, 0.2 - attempt * 0.1, isNovel);
    const text = (result.content || "").trim();
    if (validateOutput(text, "ko").valid) return text;
  }
  const result = await callGemini(systemPrompt, prompt, 0.1, isNovel);
  return (result.content || "").trim();
}


function parseStaticContext(text) {
  const titleMatch = text.match(/Title:\s*[-·]?\s*["「]?([^"「\n」"]+)["」"]?/i);
  const synopsisMatch = text.match(/Synopsis:\s*([\s\S]*?)(?=\n\s*Character Sheet:|\n\s*Characters:|$)/i);
  const characterMatch = text.match(/Character Sheet:\s*([\s\S]*?)(?=\n\s*Setting Sheet:|\n\s*배경시트:|$)/i) || text.match(/Characters:\s*([\s\S]*?)(?=\n\s*Setting Sheet:|\n\s*배경시트:|$)/i);
  const settingMatch = text.match(/Setting Sheet:\s*([\s\S]*)/i) || text.match(/배경시트:\s*([\s\S]*)/i);

  const parsed = {
    title: (titleMatch?.[1] || "").replace(/^[-·\s]+/, "").trim(),
    synopsis: (synopsisMatch?.[1] || "").trim(),
    characterSheet: (characterMatch?.[1] || "").trim(),
    settingSheet: (settingMatch?.[1] || "").trim()
  };

  // fallback: 파싱 실패 시 전체 텍스트를 synopsis로 사용
  if (!parsed.synopsis && !parsed.characterSheet) {
    logger.warn("[parseStaticContext] 파싱 실패 — 전체 텍스트를 synopsis로 fallback");
    parsed.synopsis = text.trim();
  }

  return parsed;
}

function getErrorStatus(error) {
  return (
    error?.status ||
    error?.code ||
    error?.response?.status ||
    error?.details?.status ||
    null
  );
}

function isRetryableWithFallback(error) {
  const status = getErrorStatus(error);
  // 500/503: 서버 오류, 429: Rate Limit(리소스 소진) → 대체 모델로 재시도
  if (status === 500 || status === 503 || status === 429) {
    return true;
  }
  // status 추출 실패 시 에러 메시지에서 확인
  const msg = (error?.message || "").toString();
  return (
    msg.includes("429") ||
    msg.includes("Resource exhausted") ||
    msg.includes("Too Many Requests") ||
    msg.includes("fetch failed") ||  // 네트워크/타임아웃 등 일시적 오류
    msg.includes("ECONNRESET") ||
    msg.includes("ETIMEDOUT")
  );
}

// Gemini 오류를 사용자에게 보여줄 한국어 안내로 바꾼다 (영어 원문·URL이 앱 화면에 그대로 뜨지 않게)
function friendlyAiError(error, fallback) {
  const status = getErrorStatus(error);
  const msg = (error?.message || "").toString();
  if (status === 402 || /\b402\b|Payment Required|prepayment credits/i.test(msg)) {
    logger.error("[결제] Gemini 선불 크레딧 소진 — AI Studio에서 충전 필요 (ai.studio/projects)");
    return "지금 AI 집필 서비스를 점검하고 있어요. 잠시 후 다시 시도해주세요.";
  }
  if (status === 429 || /\b429\b|Resource exhausted|Too Many Requests/i.test(msg)) {
    return "지금 이용자가 많아 AI가 바빠요. 잠시 후 다시 시도해주세요.";
  }
  if (status === 500 || status === 503 || /fetch failed|ECONNRESET|ETIMEDOUT|overloaded|Service Unavailable/i.test(msg)) {
    return "AI 서버 연결이 불안정해요. 잠시 후 다시 시도해주세요.";
  }
  // 서버가 직접 만든 한국어 안내(안전 정책 제한 등)는 그대로 보여준다
  if (/[가-힣]/.test(msg) && !/GoogleGenerativeAI|https?:\/\//.test(msg)) return msg;
  return fallback;
}

// Gemini API 호출 함수 (폴백 체인 지원)
async function callGemini(systemPrompt, userPrompt, temperature = 0.75, isNovel = false, modelIndex = 0, maxTokens = null, opts = {}) {
  if (!GEMINI_API_KEY) {
    throw new Error("Gemini API 키가 설정되지 않았습니다.");
  }

  const modelName = MODEL_FALLBACK_CHAIN[modelIndex];
  const hasNext = modelIndex + 1 < MODEL_FALLBACK_CHAIN.length;

  // 동일 모델 재시도(index 1)는 일시적 장애 회복을 위해 1초 대기
  if (modelIndex > 0 && MODEL_FALLBACK_CHAIN[modelIndex] === MODEL_FALLBACK_CHAIN[modelIndex - 1]) {
    await new Promise(r => setTimeout(r, 1000));
  }

  try {
    logger.info(`[Gemini API] 모델 사용: ${modelName} (${modelIndex + 1}/${MODEL_FALLBACK_CHAIN.length})`);
    const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({ model: modelName });

    const safetySettings = [
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_ONLY_HIGH" },
      { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_ONLY_HIGH" },
      { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_ONLY_HIGH" },
      { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_ONLY_HIGH" }
    ];

    const generationConfig = {
      temperature: temperature,
      maxOutputTokens: maxTokens || (isNovel ? 12288 : 10240)
    };

    if (isNovel) {
      generationConfig.topP = 0.85;
    }
    applyThinkingConfig(modelName, generationConfig, opts.thinkingLevel);

    const result = await model.generateContent({
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      systemInstruction: systemPrompt,
      generationConfig: generationConfig,
      safetySettings: safetySettings
    });

    const response = result.response;
    const text = response.text();

    if (!text || !text.trim()) {
      const finishReason = response.candidates?.[0]?.finishReason;
      logger.warn(`[Gemini API] 빈 응답 수신 (모델: ${modelName}, finishReason: ${finishReason})`);

      if (finishReason === 'SAFETY') {
        throw new Error('입력하신 주제나 키워드가 안전 정책에 의해 제한되었습니다. 표현을 조금 바꿔서 다시 시도해주세요.');
      }

      if (hasNext) {
        logger.warn(`[Gemini API] 빈 응답 → 대체 모델로 재시도: ${MODEL_FALLBACK_CHAIN[modelIndex + 1]}`);
        return callGemini(systemPrompt, userPrompt, temperature, isNovel, modelIndex + 1, maxTokens, opts);
      }

      throw new Error('생성된 내용이 없습니다. 주제나 키워드를 바꿔서 다시 시도해주세요.');
    }

    const finishReason = response.candidates?.[0]?.finishReason;
    const usage = response.usageMetadata || {};
    logger.info(`[Gemini API] ✅ 성공! 사용 모델: ${modelName} (응답 길이: ${text.length}자, 종료: ${finishReason}, 생각/출력 토큰: ${usage.thoughtsTokenCount || 0}/${usage.candidatesTokenCount || 0})`);

    return { content: text, finishReason };
  } catch (error) {
    const status = getErrorStatus(error);
    logger.error(`[Gemini API] 호출 실패 (모델: ${modelName}):`, error.message);

    if (hasNext && isRetryableWithFallback(error)) {
      const nextModel = MODEL_FALLBACK_CHAIN[modelIndex + 1];
      logger.warn(`[Gemini API] 대체 모델로 재시도: ${nextModel} (status: ${status})`);
      return callGemini(systemPrompt, userPrompt, temperature, isNovel, modelIndex + 1, maxTokens, opts);
    }

    throw error;
  }
}

// 반복 검출 임계값 (detectAndFixRepetition)
const QC_THRESHOLDS = {
  repetition: {
    tailSimilarity:           0.75,  // B-3/B-4: 문장 단위 유사도 임계값
    maxTailSentences:            8,  // B-3/B-4: 탐색 최대 문장 수 (성능 상한)
    minSentencesForFullDelete:   3,  // B-3/B-4: 전체 단락 삭제 허용 최소 문장 수
    nonAdjacentSimilarity:    0.90,  // B-5: 비인접 단락 중복 판정 임계값 (높게 설정)
    nonAdjacentLookback:         8,  // B-5: 뒤로 탐색할 최대 단락 수
  },
};

// 본문 집필 사고 수준: 모델 세대별로 정함 (Gemini 4는 low, 3.x는 high — applyThinkingConfig 참고)
// 실측(2026-12-10): Neon low가 high와 품질 차이 작고, high는 300초 시간 초과 위험
const STORY_THINKING_LEVEL = "story";

// 한 번의 호출로 본문 전체 집필. 언어 오염(한자·외국 문자)이나 한도 초과로 잘리면 1회 재시도.
async function writeStory(system, user, maxTokens) {
  let text = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let result;
    try {
      result = await callGemini(system, user, undefined, true, 0, maxTokens, { thinkingLevel: STORY_THINKING_LEVEL });
    } catch (error) {
      // 재시도가 실패해도 이미 받은 본문이 있으면 그것을 쓴다 (전부 버리고 실패 처리하지 않음)
      if (text) {
        logger.warn(`[writeStory] 재시도 실패, 앞선 본문(${text.length}자) 사용: ${error.message}`);
        break;
      }
      throw error;
    }
    // '소지(素地)'처럼 괄호 안에 병기한 한자는 지우고 검사
    const candidate = (result.content || "").replace(/\s*\([一-鿿]+\)/g, "").trim();
    // 잘린 본문보다는 직전의 온전한 본문이 낫다 (재시도도 잘리면 더 긴 쪽 사용)
    if (candidate.length > text.length || result.finishReason !== "MAX_TOKENS") text = candidate;
    if (result.finishReason === "MAX_TOKENS") {
      logger.warn(`[writeStory] 출력 한도 초과로 잘림 (${candidate.length}자) → 재시도 ${attempt + 1}`);
      continue;
    }
    const validation = validateOutput(text, "ko");
    if (validation.valid) break;
    logger.warn(`[writeStory] 언어 오염 감지 (${validation.reason}) → 재시도 ${attempt + 1}`);
  }
  return text;
}

function cleanPart(text) {
  return removeDuplicateParagraphs(stripMetaTags(text, { repair: false }));
}

// 구분 기호로 파트를 나눈다. 개수가 어긋나면 분량 비율로 문단을 배분 (마지막 파트가 결말이 되도록).
function splitIntoParts(text, partNames) {
  const chunks = text.split(new RegExp(`\\s*\\n\\s*${PART_MARKER}\\s*\\n\\s*`))
    .map((s) => cleanPart(s.split(PART_MARKER).join("")))
    .filter(Boolean);
  if (chunks.length === partNames.length) {
    return chunks.map((content, i) => ({ name: partNames[i], content }));
  }
  logger.warn(`[splitIntoParts] 구분 ${chunks.length}개 ≠ ${partNames.length}개 — 분량 비율로 배분`);
  const paras = chunks.join("\n\n").split(/\n{2,}/).filter((p) => p.trim());
  const total = paras.reduce((n, p) => n + p.length, 0) || 1;
  const buckets = partNames.map((name) => ({ name, paras: [] }));
  let acc = 0;
  for (const p of paras) {
    const idx = Math.min(partNames.length - 1, Math.floor((acc / total) * partNames.length));
    buckets[idx].paras.push(p);
    acc += p.length;
  }
  return buckets
    .filter((b) => b.paras.length > 0)
    .map((b) => ({ name: b.name, content: b.paras.join("\n\n") }));
}

// 완성된 본문에서 이어쓰기·결말 다시 쓰기용 고정 정보(시놉시스·인물·배경)를 뽑는다
async function extractStoryMemory(content, { title, isSeries }) {
  const prompt = [
    "아래 소설 본문을 읽고, 이어쓰기와 결말 다시 쓰기에 참고할 고정 정보를 정리하라.",
    "형식을 반드시 지켜라 (항목 이름은 영어, 내용은 한국어):",
    "",
    title ? null : "Title:\n- 본문에 어울리는 제목 (15자 이내)\n",
    "Synopsis:",
    isSeries
      ? "- 지금까지의 전개와 앞으로 이어질 갈등의 방향 (5~7문장, 결말을 확정하지 말 것)"
      : "- 전체 줄거리 (5~7문장)",
    "",
    "Character Sheet:",
    "- 인물별로 이름, 성격, 말투·버릇, 다른 인물과의 관계",
    "",
    "Setting Sheet:",
    "- 시대, 장소, (있다면) 세계관 규칙",
    "",
    "본문에 없는 내용을 지어내지 마라.",
    "",
    "본문:",
    content
  ].filter((l) => l !== null).join("\n");
  const result = await callGemini(EDITOR_SYSTEM, prompt, undefined, true, 0, 3000);
  return parseStaticContext((result.content || "").trim());
}

// 책 생성 함수
exports.generateBookAI = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 900
  },
  async (request) => {
    let progressRef = null;
    try {
      if (!request.auth) {
        throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
      }

      if (!GEMINI_API_KEY) {
        throw new HttpsError("failed-precondition", "Gemini API 키가 설정되지 않았습니다.");
      }

      const { category, subCategory, genre, keywords, isSeries, previousContext, endingStyle, title, selectedTone, selectedMood, selectedPOV, selectedSpeechTone, appId, essayNarrator, essayAngle, selfHelpAudience, humanitiesStartingPoint, plotType } = request.data;

      const uid = request.auth.uid;
      progressRef = (appId && uid)
        ? adminDb.doc(`artifacts/${appId}/users/${uid}/generationProgress/current`)
        : null;
      const setProgress = (stepName, stepIndex, totalSteps) => {
        if (progressRef) progressRef.set({ status: "writing", stepName, stepIndex, totalSteps, updatedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
      };

      // 소설류 여부 확인
      const isNovel = category === "webnovel" || category === "novel" || category === "series";

      // 로맨스 전개 유형: 선택값 or 미선택 시 무작위(자동 다양화) → 오해→화해 골격 수렴 방지.
      const romancePlotArchetype = isNovel ? resolveRomancePlotArchetype(genre, plotType) : null;
      const plotGuide = buildRomancePlotGuide(romancePlotArchetype);
      if (romancePlotArchetype) {
        logger.info(`[generateBookAI] 로맨스 전개유형: ${romancePlotArchetype.id} (${plotType ? "선택" : "랜덤"})`);
      }

      const requestedTitle = (title || "").toString().trim().slice(0, 15);
      const prevSummary = (previousContext || "").toString().trim();
      const { system, user, parts, conclusionId, structureId } = buildBookPrompt({
        isNovel,
        isSeries: !!isSeries,
        category,
        subCategory,
        genre,
        keywords,
        title: requestedTitle,
        endingStyle,
        selectedTone,
        selectedMood,
        selectedPOV,
        selectedSpeechTone,
        essayNarrator,
        essayAngle,
        selfHelpAudience,
        humanitiesStartingPoint,
        plotGuide,
        previousContext: prevSummary
      });
      if (conclusionId) logger.info(`[generateBookAI] 비소설 결말 유형: ${conclusionId}`);
      if (structureId) logger.info(`[generateBookAI] 서술 구조: ${structureId}`);

      setProgress("본문 집필", 1, 2);
      const raw = await writeStory(system, user, isNovel ? 12000 : 8000);
      if (!raw) {
        throw new Error("빈 응답이 반환되었습니다.");
      }

      const stepResults = splitIntoParts(raw, parts);
      const last = stepResults[stepResults.length - 1];
      if (last) last.content = trimToLastSentence(last.content);
      const fullContent = stepResults.map((s) => s.content).join("\n\n");

      setProgress("마무리", 2, 2);
      const [stepSummary, memory] = await Promise.all([
        summarizeStepContent(fullContent, EDITOR_SYSTEM, isNovel),
        isNovel
          ? extractStoryMemory(fullContent, { title: requestedTitle, isSeries: !!isSeries })
          : Promise.resolve({ title: "", synopsis: "", characterSheet: "", settingSheet: "" })
      ]);
      const storySummary = [prevSummary, stepSummary].filter(Boolean).join("\n");

      // 제목 결정: 사용자 입력 > AI 생성 > 키워드 기반 fallback
      const finalTitle = requestedTitle || memory.title || `${keywords || "작품"} - ${genre || category}`;

      return {
        title: finalTitle,
        content: fullContent,
        summary: fullContent.substring(0, 200) + "...",
        steps: stepResults,
        storySummary,
        synopsis: memory.synopsis,
        characterSheet: memory.characterSheet,
        settingSheet: memory.settingSheet,
        plotType: romancePlotArchetype ? romancePlotArchetype.id : null
      };
    } catch (error) {
      logger.error("[generateBookAI] 에러:", {
        message: error?.message,
        stack: error?.stack
      });

      if (error instanceof HttpsError) {
        throw error;
      }

      throw new HttpsError("internal", friendlyAiError(error, "책을 쓰는 중 문제가 생겼어요. 잠시 후 다시 시도해주세요."));
    } finally {
      if (progressRef) progressRef.delete().catch(() => {});
    }
  }
);

// 시리즈 이어쓰기 함수
exports.generateSeriesEpisode = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 900
  },
  async (request) => {
    try {
      if (!request.auth) {
        throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
      }

      if (!GEMINI_API_KEY) {
        throw new HttpsError("failed-precondition", "Gemini API 키가 설정되지 않았습니다.");
      }

      const {
        seriesId,
        category,
        subCategory,
        genre,
        keywords,
        title,
        cumulativeSummary,
        lastEpisodeContent,
        synopsis,
        characterSheet,
        settingSheet,
        continuationType,
        selectedMood,
        selectedPOV,
        selectedSpeechTone,
        endingStyle,
        recentCliffhangerTypes,
        plotType
      } = request.data;

      if (!seriesId || !continuationType) {
        throw new HttpsError("invalid-argument", "필수 파라미터가 누락되었습니다.");
      }

      const isFinalize = continuationType === 'finalize';

      // 1화에서 확정된 전개 유형을 이어쓰기에도 유지 (로맨스 계열). 확정값 없으면 null → 미적용(랜덤 폴백 안 함).
      const seriesPlotGuide = buildRomancePlotGuide(resolveRomancePlotArchetype(genre, plotType, false));

      // Cliffhanger 유형 자동 선택 (이어쓰기 화에만 적용)
      const chosenCliffhangerType = (!isFinalize)
        ? selectCliffhangerType(recentCliffhangerTypes || [], genre || '')
        : null;

      // 장기 연재 시 누적 요약이 너무 길면 압축
      const previousStorySummary = await compressCumulativeSummary(cumulativeSummary || "", EDITOR_SYSTEM, true);

      const { system, user } = buildEpisodePrompt({
        category,
        subCategory,
        genre,
        keywords,
        title: (title || "").toString().trim(),
        synopsis,
        characterSheet,
        settingSheet,
        storySummary: previousStorySummary,
        lastScene: extractLastSentences(lastEpisodeContent || "", 10),
        isFinalize,
        endingStyle: isFinalize ? (endingStyle || null) : null,
        cliffhangerType: chosenCliffhangerType,
        selectedMood,
        selectedPOV,
        selectedSpeechTone,
        plotGuide: seriesPlotGuide
      });

      const raw = await writeStory(system, user, 10000);
      if (!raw) {
        throw new Error("빈 응답이 반환되었습니다.");
      }
      const stepContent = trimToLastSentence(cleanPart(raw.split(PART_MARKER).join("")));

      const stepSummary = await summarizeStepContent(stepContent, EDITOR_SYSTEM, true);
      const updatedSummary = previousStorySummary
        ? `${previousStorySummary}\n${stepSummary}`
        : stepSummary;

      return {
        content: stepContent,
        summary: stepSummary,
        cumulativeSummary: updatedSummary,
        isFinale: isFinalize,
        cliffhangerType: chosenCliffhangerType
      };
    } catch (error) {
      logger.error("[generateSeriesEpisode] 에러:", {
        message: error?.message,
        stack: error?.stack
      });

      if (error instanceof HttpsError) {
        throw error;
      }

      throw new HttpsError("internal", friendlyAiError(error, "다음 화를 쓰는 중 문제가 생겼어요. 잠시 후 다시 시도해주세요."));
    }
  }
);

/** 책 삭제 (본문 + 댓글·좋아요·즐겨찾기·완독 데이터 함께 삭제)
 * - 운영자: 모든 책 삭제 가능
 * - 일반 사용자: 본인이 생성한 책만 삭제 가능 */
const BATCH_LIMIT = 500;

exports.deleteBookAdmin = onCall(
  { region: REGION },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }
    const { appId, bookId } = request.data || {};
    if (!appId || !bookId) {
      throw new HttpsError("invalid-argument", "appId와 bookId가 필요합니다.");
    }

    const rawAppId = (appId || "").toString().replace(/\//g, "_");
    const bookRef = adminDb.collection("artifacts").doc(rawAppId).collection("books").doc(bookId);
    const bookSnap = await bookRef.get();
    if (!bookSnap.exists) {
      throw new HttpsError("not-found", "해당 책을 찾을 수 없습니다.");
    }
    const bookData = bookSnap.data();
    const bookAuthorId = bookData?.authorId || null;
    const uid = request.auth.uid;
    const email = request.auth.token?.email;
    const isAdmin = isAdminUser(email);
    if (!isAdmin && bookAuthorId !== uid) {
      throw new HttpsError("permission-denied", "본인이 작성한 책만 삭제할 수 있습니다.");
    }

    const baseRef = adminDb.collection("artifacts").doc(rawAppId);
    const publicDataRef = baseRef.collection("public").doc("data");

    const runBatch = async (ops) => {
      for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
        const batch = adminDb.batch();
        const chunk = ops.slice(i, i + BATCH_LIMIT);
        chunk.forEach((ref) => batch.delete(ref));
        await batch.commit();
      }
    };

    try {
      const toDelete = [];

      const collectFromSubcollection = async (collName) => {
        const snap = await publicDataRef.collection(collName).where("bookId", "==", bookId).get();
        snap.docs.forEach((d) => toDelete.push(d.ref));
      };

      await collectFromSubcollection("book_comments");
      await collectFromSubcollection("book_likes");
      await collectFromSubcollection("book_favorites");
      await collectFromSubcollection("book_completions");

      toDelete.push(baseRef.collection("books").doc(bookId));

      await runBatch(toDelete);
      logger.info(`[deleteBookAdmin] 책 삭제 완료: ${bookId} (${toDelete.length}개 문서)`);
      return { success: true };
    } catch (err) {
      logger.error("[deleteBookAdmin] 에러:", err);
      throw new HttpsError("internal", `삭제 실패: ${err.message}`);
    }
  }
);

// 이야기 번역 함수
exports.translateStoryAI = onCall(
  {
    region: REGION,
    maxInstances: 5,
    timeoutSeconds: 120
  },
  async (request) => {
    try {
      if (!GEMINI_API_KEY) {
        throw new HttpsError("failed-precondition", "Gemini API 키가 설정되지 않았습니다.");
      }
      if (!request.auth) {
        throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
      }

      const { content, targetLanguage } = request.data || {};
      if (!content || !targetLanguage) {
        throw new HttpsError("invalid-argument", "content와 targetLanguage가 필요합니다.");
      }

      const langNames = {
        ko: "한국어", en: "English", ja: "日本語", zh: "中文",
        es: "Español", fr: "Français", de: "Deutsch"
      };
      const langName = langNames[targetLanguage] || targetLanguage;

      const systemPrompt = "당신은 전문 문학 번역가입니다. 원문의 분위기와 문체를 최대한 살려서 자연스럽게 번역하세요. 순수 번역 텍스트만 출력하세요.";
      const userPrompt = `다음 글을 ${langName}(으)로 번역하세요. 원문의 감성과 뉘앙스를 유지하세요.\n\n${content}`;

      const result = await callGemini(systemPrompt, userPrompt, 0.3, false);

      return {
        translatedContent: (result.content || "").trim(),
        targetLanguage
      };
    } catch (error) {
      logger.error("[translateStoryAI] 에러:", error.message);
      if (error instanceof HttpsError) throw error;
      throw new HttpsError("internal", friendlyAiError(error, "번역 중 문제가 생겼어요. 잠시 후 다시 시도해주세요."));
    }
  }
);

// 오류 신고 분석 함수
exports.analyzeReportAI = onCall(
  {
    region: REGION,
    maxInstances: 5,
    timeoutSeconds: 60
  },
  async (request) => {
    try {
      if (!GEMINI_API_KEY) {
        throw new HttpsError("failed-precondition", "Gemini API 키가 설정되지 않았습니다.");
      }
      if (!request.auth) {
        throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
      }

      const { reportText, originalContent, reportType } = request.data || {};
      if (!reportText) {
        throw new HttpsError("invalid-argument", "reportText가 필요합니다.");
      }

      const systemPrompt = "당신은 콘텐츠 품질 분석 전문가입니다. 사용자의 신고 내용을 분석하고 타당성을 판단하세요.";
      const userPrompt = [
        `신고 유형: ${reportType || "기타"}`,
        `신고 내용: ${reportText}`,
        originalContent ? `원문 일부: ${originalContent.substring(0, 500)}` : "",
        "",
        "다음 형식으로 응답하세요:",
        "판정: 승인 또는 거절",
        "이유: (한 줄 설명)",
        "심각도: 높음/보통/낮음"
      ].filter(Boolean).join("\n");

      const result = await callGemini(systemPrompt, userPrompt, 0.2, false);
      const text = (result.content || "").trim();

      const isApproved = text.includes("승인");
      const severityMatch = text.match(/심각도:\s*(높음|보통|낮음)/);

      return {
        approved: isApproved,
        analysis: text,
        severity: severityMatch ? severityMatch[1] : "보통"
      };
    } catch (error) {
      logger.error("[analyzeReportAI] 에러:", error.message);
      if (error instanceof HttpsError) throw error;
      throw new HttpsError("internal", friendlyAiError(error, "신고 분석 중 문제가 생겼어요. 잠시 후 다시 시도해주세요."));
    }
  }
);

// ─────────────────────────────────────────────────────────────────
// generateBookCover: 프리미엄 AI 표지 생성
// 1) Gemini 텍스트 → 영문 이미지 프롬프트 생성
// 2) Gemini 이미지 모델 → base64 이미지 생성
// 3) Firebase Storage 업로드 → cover_url Firestore 업데이트
// ─────────────────────────────────────────────────────────────────
// 본인 책 여부: 일반 책은 authorId, 익명책은 authorId가 null이므로 비공개 소유 기록(my_anonymous_books)으로 확인
async function ownsBook(safeAppId, uid, bookId, book) {
  if (book?.authorId && book.authorId === uid) return true;
  const anonSnap = await adminDb.doc(`artifacts/${safeAppId}/users/${uid}/my_anonymous_books/${bookId}`).get();
  return anonSnap.exists;
}

// 표지 이미지 모델 — 3.1 Flash(품질·지시 이행) → 3.1 Flash Lite(빠르고 저렴한 예비). 2026-10 실측 비교:
// 3 Pro는 표지 대신 '책 목업'을 그리고 2배 비싸서 제외, 2.5 Flash Image는 지원 종료 대상이라 제외.
const COVER_IMAGE_MODELS = [
  "gemini-3.1-flash-image",
  "gemini-3.1-flash-lite-image",
];
// 앱은 표지를 3:4 칸에 꽉 채워 보여준다 (비율 미지정 시 가로형이 나와 양옆이 잘렸음)
const COVER_ASPECT_RATIO = "3:4";

// 사용자가 고를 수 있는 표지 옵션 (앱 src/components/CoverOptionsPicker.jsx 와 id를 맞출 것)
const COVER_STYLES = {
  auto: "Choose the art style that best fits this genre's cover conventions (web novels: striking character illustration with vivid color; literary fiction: restrained, symbolic painting).",
  webtoon: "Korean webtoon / web-novel cover digital illustration: clean line art, vivid cel shading, dramatic lighting.",
  oil: "Rich oil painting with visible brush strokes and deep, layered color.",
  watercolor: "Soft watercolor painting with gentle washes of color, painted edge to edge.",
  ink: "East Asian ink-wash painting (sumukhwa) with expressive brushwork and restrained color accents.",
  photo: "Cinematic photorealistic photograph with natural lighting and shallow depth of field.",
  minimal: "Minimal flat illustration with bold simple shapes, generous negative space and a limited palette.",
  vintage: "Vintage woodcut / linocut print style with textured ink and a limited palette.",
};
const COVER_SUBJECTS = {
  auto: "Depict the single most symbolic image of the WHOLE story (its central scene, object, place or relationship) so the title's meaning is visible. Do not just illustrate the opening scene.",
  protagonist: "Make the protagonist the clear focal point, as a character portrait that shows who they are.",
  relationship: "Depict the two central characters together, showing the tension or bond between them.",
  landscape: "Depict the story's key place or landscape as the main subject; characters small or absent.",
  object: "Depict one symbolic object that embodies the story's theme, as a still-life composition.",
};
const COVER_MOODS = {
  auto: null,
  warm: "Warm color palette: golden light, amber and soft reds.",
  cool: "Cool color palette: blues, teals and silvery light.",
  dark: "Dark, moody palette with deep shadows and a single strong light source.",
  dreamy: "Dreamy, ethereal palette: soft pastels, haze and glowing light.",
  vivid: "Vivid, high-saturation palette with strong contrast.",
};

function sanitizeCoverOptions(options) {
  const o = options && typeof options === "object" ? options : {};
  const pick = (table, v) => (Object.prototype.hasOwnProperty.call(table, v) ? v : "auto");
  const request = typeof o.request === "string"
    ? o.request.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80)
    : "";
  return { style: pick(COVER_STYLES, o.style), subject: pick(COVER_SUBJECTS, o.subject), mood: pick(COVER_MOODS, o.mood), request };
}

// 책 문서 → 표지 프롬프트용 정보 (본문 앞부분이 아니라 이야기 전체를 대표하는 정보 우선)
function describeBookForCover(book) {
  const episodesText = Array.isArray(book.episodes) ? book.episodes.map((e) => e?.content || "").join("\n\n") : "";
  const stepsText = Array.isArray(book.steps) ? book.steps.map((s) => s?.content || "").join("\n\n") : "";
  const body = book.content || stepsText || episodesText || "";
  const story = book.synopsis || book.storySummary || book.summary || "";
  return {
    title: book.title || "Untitled",
    kind: book.category === "webnovel" || book.seriesSubType === "webnovel" ? "Korean web novel"
      : ["essay", "self-help", "humanities"].includes(book.category) ? "Korean non-fiction book"
      : book.category === "fairytale" || book.isFairytale ? "Korean children's picture book"
      : "Korean novel",
    genre: book.genre || book.category || "",
    mood: book.selectedMood || book.selectedTone || "",
    story: story || body.slice(0, 1500),
    // 시놉시스가 있어도 결말 쪽 분위기를 알 수 있게 본문 끝부분을 조금 덧붙인다
    ending: story && body ? body.slice(-600) : "",
    characters: (book.characterSheet || "").slice(0, 900),
    setting: (book.settingSheet || "").slice(0, 500),
  };
}

// 책 정보 + 사용자 옵션 → 영문 이미지 프롬프트 → 3:4 표지 이미지 (base64)
async function generateCoverImage(book, options, tag) {
  const info = describeBookForCover(book);
  const opt = sanitizeCoverOptions(options);
  logger.info(`[${tag}] Step1: 이미지 프롬프트 생성 (옵션 ${JSON.stringify(opt)})`);

  const promptGenRequest = [
    `You are an art director designing the cover of a ${info.kind}. Read the book information and write ONE English prompt for an image model.`,
    "",
    `Title: ${info.title}`,
    info.genre ? `Genre: ${info.genre}` : null,
    info.mood ? `Mood chosen by the author: ${info.mood}` : null,
    `Story: ${info.story}`,
    info.ending ? `Closing passage: ${info.ending}` : null,
    info.characters ? `Characters: ${info.characters}` : null,
    info.setting ? `Setting: ${info.setting}` : null,
    "",
    "Art direction:",
    `- Subject: ${COVER_SUBJECTS[opt.subject]}`,
    `- Style: ${COVER_STYLES[opt.style]}`,
    COVER_MOODS[opt.mood] ? `- Color: ${COVER_MOODS[opt.mood]}` : "- Color: derive the palette from the story's mood.",
    opt.request ? `- Author's request (follow it unless it conflicts with the rules below): ${opt.request}` : null,
    "",
    "Rules for the prompt you write:",
    "- Portrait book-cover composition (3:4). Keep the upper area naturally open (sky, wall, soft background) so a title can be overlaid later. Do not add a separate blurred band or empty strip.",
    "- Full-bleed artwork filling the whole canvas edge to edge: no borders, frames, margins, visible paper or deckled edges, mockups, or photos of a physical book. Even for watercolor or ink styles, the painting itself reaches every edge.",
    "- Absolutely no text, letters, numbers, signs, labels, logos, brand names or watermarks. Never mention handwriting, captions, inscriptions, dates or printed words in your prompt.",
    "- Objects that normally carry writing (albums, letters, books, ID cards, name tags, signboards, neon signs, posters, screens, packaging): if one is central to the story, show it closed, turned away, or as blank pages/plain surfaces, and say so explicitly in the prompt.",
    "- No real brands, store chains or trademarks; uniforms and products must be generic.",
    "- Describe subject, setting, lighting, color palette and art style in 3-5 sentences.",
    "- Output only the prompt.",
  ].filter((l) => l !== null).join("\n");

  let imagePrompt;
  try {
    const result = await callGemini("You are a book cover art director.", promptGenRequest, undefined, false, 0, 1500);
    imagePrompt = (result.content || "").trim();
    if (!imagePrompt) throw new Error("빈 프롬프트");
    logger.info(`[${tag}] 프롬프트:`, imagePrompt);
  } catch (err) {
    logger.error(`[${tag}] 프롬프트 생성 실패:`, err.message);
    throw new HttpsError("internal", friendlyAiError(err, "AI 표지 생성에 실패했습니다. 잠시 후 다시 시도해주세요."));
  }
  imagePrompt += " No text, letters, numbers, logos or watermarks anywhere; any paper, page, card or sign is blank. Full-bleed artwork reaching every edge, no border or paper margin.";

  logger.info(`[${tag}] Step2: 이미지 생성`);
  const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
  for (const modelName of COVER_IMAGE_MODELS) {
    try {
      const imageModel = genAI.getGenerativeModel({ model: modelName });
      const imageResult = await imageModel.generateContent({
        contents: [{ role: "user", parts: [{ text: imagePrompt }] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: COVER_ASPECT_RATIO } },
      });
      const parts = imageResult.response.candidates?.[0]?.content?.parts || [];
      const inlinePart = parts.find((p) => p.inlineData?.data);
      if (inlinePart) {
        logger.info(`[${tag}] 이미지 생성 성공 (model: ${modelName})`);
        return { imageBase64: inlinePart.inlineData.data, imageMimeType: inlinePart.inlineData.mimeType || "image/png" };
      }
    } catch (err) {
      logger.warn(`[${tag}] ${modelName} 실패:`, err.message);
    }
  }
  throw new HttpsError("internal", "AI 이미지 생성에 실패했습니다. 잠시 후 다시 시도해주세요.");
}

exports.generateBookCover = onCall(
  {
    region: REGION,
    maxInstances: 5,
    timeoutSeconds: 120,
    memory: "512MiB",
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    // (구버전 앱은 bookTitle·bookContent도 보내지만, 이제 서버가 책 문서를 직접 읽어 시놉시스·인물·배경까지 반영)
    const { bookId, options, appId: clientAppId } = request.data || {};
    const userId = request.auth.uid;

    if (!bookId) {
      throw new HttpsError("invalid-argument", "bookId가 필요합니다.");
    }

    const safeAppId = (clientAppId || "odok-app-default").replace(/\//g, "_");

    if (!GEMINI_API_KEY) {
      throw new HttpsError("internal", "Gemini API 키가 설정되지 않았습니다.");
    }

    // 본인 책만 표지 생성 가능 (다른 사람 책 표지 덮어쓰기 방지)
    const bookRef = adminDb.collection("artifacts").doc(safeAppId).collection("books").doc(bookId);
    const bookSnap = await bookRef.get();
    if (!bookSnap.exists) throw new HttpsError("not-found", "책을 찾을 수 없습니다.");
    if (!(await ownsBook(safeAppId, userId, bookId, bookSnap.data()))) {
      throw new HttpsError("permission-denied", "본인의 책만 표지를 만들 수 있습니다.");
    }

    const { imageBase64, imageMimeType } = await generateCoverImage(bookSnap.data(), options, "generateBookCover");

    // ── Step 3: Firebase Storage 업로드 ───────────────────────────
    logger.info("[generateBookCover] Step3: Storage 업로드 시작");
    const imageBuffer = Buffer.from(imageBase64, "base64");
    const ext = imageMimeType.includes("jpeg") ? "jpg" : "png";
    const storagePath = `covers/${userId}/${bookId}.${ext}`;

    const bucket = admin.storage().bucket();
    const file = bucket.file(storagePath);
    await file.save(imageBuffer, {
      metadata: { contentType: imageMimeType },
    });
    await file.makePublic();
    const coverUrl = `https://storage.googleapis.com/${bucket.name}/${storagePath}`;

    // ── Step 4: Firestore cover_url 업데이트 ──────────────────────
    logger.info("[generateBookCover] Step4: Firestore 업데이트");
    await bookRef.update({ cover_url: coverUrl, cover_generated_at: admin.firestore.FieldValue.serverTimestamp() });

    logger.info("[generateBookCover] 완료:", coverUrl);
    return { coverUrl };
  }
);

// 잉크 지급 (상한 없음 — 앱 src/utils/levelUtils.js addInkTo와 같은 규칙)
function addInkTo(current, amount) {
  return (Number(current) || 0) + amount;
}

// 월간 챌린지 — 앱 src/utils/challengeUtils.js 와 같은 규칙 (바꾸면 두 곳 함께)
const CHALLENGE_START = "2026_04";
function getChallengeMonthKey(date = new Date()) {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000); // 한국 시간 기준
  return `${kst.getUTCFullYear()}_${String(kst.getUTCMonth() + 1).padStart(2, "0")}`;
}
// 트랜잭션 안에서 호출: 달이 지났으면 지난달 완독 챌린지 결산 + 초기화 필드를 돌려준다 (전환 불필요 시 null)
function buildChallengeRollover(data, monthKey) {
  if (data.challenge_month === monthKey) return null;
  const update = {
    challenge_month: monthKey,
    challenge_reads: 0,
    challenge_writes: 0,
    challenge_likes: 0,
    challenge_attendance: 0,
    challenge_claimed_map: {},
    challenge_claimed: false,
  };
  const prev = data.challenge_month;
  if (prev && prev >= CHALLENGE_START && data.challenge_settled_month !== prev) {
    const reads = data.challenge_reads || 0;
    const success = reads >= 5;
    const alreadyClaimed = !!data.challenge_claimed_map?.reads || data.challenge_claimed === true;
    const rewarded = success && !alreadyClaimed;
    if (rewarded) update.ink = addInkTo(data.ink, 10);
    update.challenge_settled_month = prev;
    update.challenge_last_result = { monthKey: prev, reads, goal: 5, result: success ? "success" : "fail", rewarded, seen: false };
  }
  return update;
}

// 선물 정책 (앱 src/utils/levelUtils.js canDonate·getLevelFromXp와 같은 기준)
const GIFT_MIN_LEVEL = 11;
const GIFT_INK_XP_DAILY_CAP = 100; // 잉크 선물로 얻는 XP는 하루 100까지 (부계정끼리 주고받아 XP를 쌓는 것 방지)
function levelFromXp(xp) {
  return Math.max(1, Math.min(99, Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 10))));
}
function kstDateKey(date = new Date()) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// 아이템 AI 함수 입력 상한 (클라이언트는 파트 단위로 보냄 — 파트 하나는 보통 3천 자 이내)
const MAX_ITEM_INPUT_CHARS = 20000;

// 서버 측 아이템 가격 (클라이언트 조작 방지)
const STORE_ITEMS_SERVER = {
  golden_pen:   { price: 15, name: '황금만년필' },
  rainbow_ink:  { price: 10, name: '무지개 잉크' },
  magic_eraser: { price: 10, name: '결말의 수정구' },
  paint_brush:  { price: 50, name: '페인트붓' },
  sharp:        { price: 10, name: '샤프' },
  drawing_paper:{ price: 50, name: '도화지' },
  megaphone:    { price: 10, name: '확성기' },
};

// ── 페인트붓: AI 표지 재생성 (미리보기용 — Firestore 업데이트 없음) ──
exports.regenerateCover = onCall(
  {
    region: REGION,
    maxInstances: 5,
    timeoutSeconds: 180,
    memory: "512MiB",
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { bookId, options, appId: clientAppId } = request.data || {};
    const userId = request.auth.uid;

    if (!bookId) throw new HttpsError("invalid-argument", "bookId가 필요합니다.");

    const safeAppId = (clientAppId || "odok-app-default").replace(/\//g, "_");

    // 책 데이터 조회
    const bookSnap = await adminDb
      .collection("artifacts").doc(safeAppId)
      .collection("books").doc(bookId).get();

    if (!bookSnap.exists) throw new HttpsError("not-found", "책을 찾을 수 없습니다.");

    const book = bookSnap.data();
    if (!(await ownsBook(safeAppId, userId, bookId, book))) {
      throw new HttpsError("permission-denied", "본인의 책만 수정할 수 있습니다.");
    }


    if (!GEMINI_API_KEY) throw new HttpsError("internal", "Gemini API 키가 설정되지 않았습니다.");

    const { imageBase64, imageMimeType } = await generateCoverImage(book, options, "regenerateCover");

    // ── Step 3: 미리보기 경로에 업로드 (원본 표지 보존) ─────────────
    logger.info("[regenerateCover] Step3: Storage 업로드");
    const imageBuffer = Buffer.from(imageBase64, "base64");
    const ext = imageMimeType.includes("jpeg") ? "jpg" : "png";
    // 미리보기마다 고유 경로 — 고정 경로면 두 번째 사용부터 확정 전에 현재 표지 파일이 덮어써짐
    const storagePath = `covers/${userId}/${bookId}_brush_${Date.now()}.${ext}`;

    const bucket = admin.storage().bucket();
    const file = bucket.file(storagePath);
    await file.save(imageBuffer, { metadata: { contentType: imageMimeType } });
    await file.makePublic();
    const previewUrl = `https://storage.googleapis.com/${bucket.name}/${storagePath}`;

    logger.info("[regenerateCover] 미리보기 생성 완료:", previewUrl);
    // Firestore는 클라이언트가 확정 시 직접 업데이트
    return { previewUrl };
  }
);

// ── 아이템 선물하기 (우편함으로 전달) ─────────────────────────────────
exports.giftItem = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 30,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { recipientUid, itemId, quantity, appId: rawAppId } = request.data;
    const senderUid = request.auth.uid;

    if (!recipientUid || !itemId) {
      throw new HttpsError("invalid-argument", "필수 파라미터가 누락되었습니다.");
    }
    if (senderUid === recipientUid) {
      throw new HttpsError("invalid-argument", "자신에게는 선물할 수 없습니다.");
    }

    const item = STORE_ITEMS_SERVER[itemId];
    if (!item) throw new HttpsError("invalid-argument", "유효하지 않은 아이템입니다.");

    const qty = Math.min(Math.max(1, parseInt(quantity) || 1), 10);
    const totalCost = item.price * qty;
    const safeAppId = (rawAppId || "odok-app-default").replace(/\//g, "_");

    const senderRef = adminDb
      .collection("artifacts").doc(safeAppId)
      .collection("users").doc(senderUid)
      .collection("profile").doc("info");

    const recipientRef = adminDb
      .collection("artifacts").doc(safeAppId)
      .collection("users").doc(recipientUid)
      .collection("profile").doc("info");

    try {
      let senderName = "누군가";
      await adminDb.runTransaction(async (transaction) => {
        const senderSnap = await transaction.get(senderRef);
        if (!senderSnap.exists) throw new Error("보내는 사람 프로필을 찾을 수 없습니다.");
        const recipientSnap = await transaction.get(recipientRef);
        if (!recipientSnap.exists) throw new Error("받는 사람을 찾을 수 없습니다.");

        const senderData = senderSnap.data();
        senderName = senderData.nickname || "누군가";
        if (levelFromXp(senderData.xp) < GIFT_MIN_LEVEL) {
          throw new Error(`선물하기는 Lv.${GIFT_MIN_LEVEL} 작가부터 할 수 있어요.`);
        }
        const currentInk = senderData.ink ?? 0;
        if (currentInk < totalCost) {
          throw new Error(`잉크가 부족해요! (보유: ${currentInk}개, 필요: ${totalCost}개)`);
        }

        // 잉크 차감
        transaction.update(senderRef, { ink: currentInk - totalCost });

        // 우편함에 선물 추가
        const mailboxRef = adminDb
          .collection("artifacts").doc(safeAppId)
          .collection("users").doc(recipientUid)
          .collection("mailbox").doc();
        transaction.set(mailboxRef, {
          type: "item",
          itemId,
          itemName: item.name,
          quantity: qty,
          senderUid,
          senderName,
          claimed: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });

      // 푸시 알림
      await sendPushToUser(recipientUid, {
        title: "🎁 선물이 도착했어요!",
        body: `${senderName}님이 ${item.name} ${qty}개를 선물했습니다. 우편함을 확인하세요!`,
        data: { type: "gift", giftType: "item", itemId, senderName },
      });

      logger.info(`[giftItem] ${senderUid} → ${recipientUid}: ${itemId} x${qty}`);
      return { success: true };
    } catch (err) {
      throw new HttpsError("internal", err.message || "선물 전송에 실패했습니다.");
    }
  }
);

// ── 잉크 선물하기 (우편함으로 전달) ──────────────────────────────────
exports.giftInk = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 30,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { recipientUid, amount, appId: rawAppId } = request.data;
    const senderUid = request.auth.uid;

    if (!recipientUid || !amount) {
      throw new HttpsError("invalid-argument", "필수 파라미터가 누락되었습니다.");
    }
    if (senderUid === recipientUid) {
      throw new HttpsError("invalid-argument", "자신에게는 선물할 수 없습니다.");
    }

    const qty = Math.min(Math.max(1, parseInt(amount) || 1), 100);
    const safeAppId = (rawAppId || "odok-app-default").replace(/\//g, "_");

    const senderRef = adminDb
      .collection("artifacts").doc(safeAppId)
      .collection("users").doc(senderUid)
      .collection("profile").doc("info");

    const recipientRef = adminDb
      .collection("artifacts").doc(safeAppId)
      .collection("users").doc(recipientUid)
      .collection("profile").doc("info");

    try {
      let senderName = "누군가";
      await adminDb.runTransaction(async (transaction) => {
        const senderSnap = await transaction.get(senderRef);
        if (!senderSnap.exists) throw new Error("보내는 사람 프로필을 찾을 수 없습니다.");
        const recipientSnap = await transaction.get(recipientRef);
        if (!recipientSnap.exists) throw new Error("받는 사람을 찾을 수 없습니다.");

        const senderData = senderSnap.data();
        senderName = senderData.nickname || "누군가";
        if (levelFromXp(senderData.xp) < GIFT_MIN_LEVEL) {
          throw new Error(`선물하기는 Lv.${GIFT_MIN_LEVEL} 작가부터 할 수 있어요.`);
        }
        const currentInk = senderData.ink ?? 0;
        if (currentInk < qty) {
          throw new Error(`잉크가 부족해요! (보유: ${currentInk}개, 필요: ${qty}개)`);
        }

        // 잉크 차감 + XP 부여 (하루 상한까지만)
        const currentXp = senderData.xp ?? 0;
        const today = kstDateKey();
        const usedToday = senderData.giftXpDate === today ? (senderData.giftXpToday || 0) : 0;
        const xpGain = Math.min(qty * 10, Math.max(0, GIFT_INK_XP_DAILY_CAP - usedToday));
        const newXp = currentXp + xpGain;
        const leveledUp = levelFromXp(newXp) > levelFromXp(currentXp);
        transaction.update(senderRef, {
          ink: currentInk - qty + (leveledUp ? 5 : 0), // 레벨업 보너스 (앱 getLevelUpInkBonus와 동일)
          xp: newXp,
          level: levelFromXp(newXp),
          total_ink_spent: admin.firestore.FieldValue.increment(qty),
          giftXpDate: today,
          giftXpToday: usedToday + xpGain,
        });

        // 우편함에 잉크 추가
        const mailboxRef = adminDb
          .collection("artifacts").doc(safeAppId)
          .collection("users").doc(recipientUid)
          .collection("mailbox").doc();
        transaction.set(mailboxRef, {
          type: "ink",
          quantity: qty,
          senderUid,
          senderName,
          claimed: false,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });

      // 푸시 알림
      await sendPushToUser(recipientUid, {
        title: "💧 잉크가 도착했어요!",
        body: `${senderName}님이 잉크 ${qty}개를 선물했습니다. 우편함을 확인하세요!`,
        data: { type: "gift", giftType: "ink", senderName },
      });

      logger.info(`[giftInk] ${senderUid} → ${recipientUid}: ink x${qty}`);
      return { success: true };
    } catch (err) {
      throw new HttpsError("internal", err.message || "잉크 선물 전송에 실패했습니다.");
    }
  }
);

// ── 우편함 수령 (단건 or 전체) ────────────────────────────────────────
exports.claimMailbox = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 30,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { mailboxId, appId: rawAppId } = request.data; // mailboxId = null이면 전체 수령
    const uid = request.auth.uid;
    const safeAppId = (rawAppId || "odok-app-default").replace(/\//g, "_");

    const mailboxCol = adminDb
      .collection("artifacts").doc(safeAppId)
      .collection("users").doc(uid)
      .collection("mailbox");

    const profileRef = adminDb
      .collection("artifacts").doc(safeAppId)
      .collection("users").doc(uid)
      .collection("profile").doc("info");

    try {
      // 수령할 아이템 조회
      let docsToProcess;
      if (mailboxId) {
        const single = await mailboxCol.doc(mailboxId).get();
        if (!single.exists || single.data().claimed) {
          throw new Error("이미 수령했거나 존재하지 않는 선물입니다.");
        }
        docsToProcess = [single];
      } else {
        const snap = await mailboxCol.where("claimed", "==", false).get();
        docsToProcess = snap.docs;
      }

      if (docsToProcess.length === 0) {
        return { success: true, claimed: 0 };
      }

      // 트랜잭션으로 수령 처리
      await adminDb.runTransaction(async (transaction) => {
        const profileSnap = await transaction.get(profileRef);
        const profileData = profileSnap.exists ? profileSnap.data() : {};
        // 트랜잭션 안에서 다시 읽어 claimed 재확인 (동시 호출로 같은 선물을 두 번 받는 것 방지)
        const freshDocs = await Promise.all(docsToProcess.map((d) => transaction.get(mailboxCol.doc(d.id))));

        let inkDelta = 0;
        const itemDeltas = {};

        for (const mailDoc of freshDocs) {
          if (!mailDoc.exists || mailDoc.data().claimed) continue;
          const gift = mailDoc.data();
          const qty = Number.isInteger(gift.quantity) && gift.quantity > 0 ? gift.quantity : 0;
          if (gift.type === "ink") {
            inkDelta += qty;
          } else if (gift.type === "item" && STORE_ITEMS_SERVER[gift.itemId]) {
            itemDeltas[gift.itemId] = (itemDeltas[gift.itemId] || 0) + qty;
          }
          transaction.update(mailboxCol.doc(mailDoc.id), { claimed: true });
        }

        const updates = {};
        if (inkDelta > 0) {
          updates.ink = addInkTo(profileData.ink, inkDelta);
        }
        for (const [itemId, qty] of Object.entries(itemDeltas)) {
          const current = profileData.inventory?.[itemId] ?? 0;
          updates[`inventory.${itemId}`] = current + qty;
        }

        if (Object.keys(updates).length > 0) {
          if (profileSnap.exists) {
            transaction.update(profileRef, updates);
          } else {
            transaction.set(profileRef, updates, { merge: true });
          }
        }
      });

      return { success: true, claimed: docsToProcess.length };
    } catch (err) {
      throw new HttpsError("internal", err.message || "수령에 실패했습니다.");
    }
  }
);

// ── 황금만년필: 문장 품격 강화 ───────────────────────────────────────
exports.enhanceBook = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 120,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { content, feature } = request.data;
    if (!content || typeof content !== "string") {
      throw new HttpsError("invalid-argument", "content가 필요합니다.");
    }
    if (content.length > MAX_ITEM_INPUT_CHARS) {
      throw new HttpsError("invalid-argument", "처리할 수 있는 분량을 넘었습니다.");
    }

    const featureGuides = {
      describe: {
        system: "너는 문학적 묘사의 대가다. 줄거리는 절대 바꾸지 말고, 건조한 문장에 오감(시각·청각·촉각·후각·미각)을 자극하는 생생하고 풍부한 묘사를 덧입혀라. 감정·공간·분위기의 질감이 독자에게 생생하게 전달되어야 한다. 분량은 원문의 1.3배를 넘기지 마라. 마크다운 없이 본문만 출력하라. 반드시 한국어만 사용하라.",
        prompt: "위 텍스트의 묘사를 강화하되 줄거리는 절대 바꾸지 말고 본문만 출력하라:"
      },
      quotes: {
        system: "너는 기억에 남는 명문장을 창조하는 작가다. 줄거리와 흐름은 절대 바꾸지 말고, 소설의 주제를 관통하는 철학적이고 멋진 명대사·명문장을 이 부분에서 가장 어울리는 자리에 1개(많아야 2개)만 자연스럽게 삽입하라. 이 텍스트는 책의 일부이므로 남발하지 마라. 독자가 밑줄을 긋고 싶은 깊이 있는 문장이어야 한다. 마크다운 없이 본문만 출력하라. 반드시 한국어만 사용하라.",
        prompt: "위 텍스트에 명문장을 삽입하되 줄거리는 절대 바꾸지 말고 본문만 출력하라:"
      },
      polish: {
        system: "너는 10년 경력의 전문 문학 편집자다. 줄거리는 절대 바꾸지 말고, 전체를 꼼꼼히 윤문·퇴고하라. 비문 수정, 문장 호흡 조절, 반복 표현 제거, 세련된 문체로 완성하라. 가독성을 최우선으로 고려하라. 마크다운 없이 본문만 출력하라. 반드시 한국어만 사용하라.",
        prompt: "위 텍스트를 프로 수준으로 윤문·퇴고하되 줄거리는 절대 바꾸지 말고 본문만 출력하라:"
      },
    };

    const feat = featureGuides[feature];
    if (!feat) {
      throw new HttpsError("invalid-argument", "유효하지 않은 기능입니다.");
    }

    const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
    const prompt = `[원본 텍스트]\n${content}\n\n${feat.prompt}`;

    let enhancedContent = null;
    for (const modelName of MODEL_FALLBACK_CHAIN) {
      try {
        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: feat.system,
          generationConfig: applyThinkingConfig(modelName, { temperature: 0.7, maxOutputTokens: 8192 }),
        });
        const result = await model.generateContent(prompt);
        const text = result.response.text().trim();
        if (text) { enhancedContent = text; break; }
      } catch (err) {
        logger.warn(`[enhanceBook] ${modelName} 실패:`, err.message);
      }
    }

    if (!enhancedContent) {
      throw new HttpsError("internal", "텍스트 개선에 실패했습니다. 잠시 후 다시 시도해주세요.");
    }

    return { enhancedContent: stripMetaTags(enhancedContent, { repair: false }) };
  }
);

// ── 무지개 잉크 스타일 변환 ──────────────────────────────────────────
exports.transformBookStyle = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 120,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { content, style } = request.data;
    if (!content || typeof content !== "string") {
      throw new HttpsError("invalid-argument", "content가 필요합니다.");
    }
    if (content.length > MAX_ITEM_INPUT_CHARS) {
      throw new HttpsError("invalid-argument", "처리할 수 있는 분량을 넘었습니다.");
    }

    const styleGuides = {
      dialect: "주어진 텍스트를 경상도 사투리로 변환하라. '~카이', '~데이', '~라카이', '~가', '~아이가', '마', '와', '니', '우야꼬', '아이고' 등 경상도 특유의 방언과 어투를 자연스럽게 섞어라. 투박하지만 정감 넘치는 분위기를 살려라.",
      historical: "주어진 텍스트를 조선시대 사극 문체로 변환하라. '~하오', '~이옵니다', '~하셨나이까', '~하리이다', '소인', '전하', '마마' 등 고풍스러운 어휘와 존댓말을 사용하라. 운율감 있고 격조 높은 문체로 다듬어라.",
      literary: "주어진 텍스트를 순수문학 고전 명작 스타일로 변환하라. 유려하고 깊이 있는 문학적 문체로 다듬어라. 감각적인 묘사, 섬세한 심리 표현, 은유와 상징을 풍부하게 사용하라.",
      trendy: "주어진 텍스트를 MZ세대 감성으로 변환하라. 유행어를 적절히 섞되 전체의 20% 이내로 제한하라. 기본은 깔끔하고 위트 있는 현대 구어체를 유지하면서 가끔 트렌디한 표현을 자연스럽게 녹여라. 이모지는 문단당 1~2개 이내로 절제하라. 읽기 불편할 정도로 과하면 안 된다.",
      cyber: "주어진 텍스트를 근미래 SF 보고서 느낌으로 변환하라. 냉철하고 건조한 관찰자 문체를 기본으로 하되, 감정이나 상황을 데이터처럼 표현하라. 예: '심박수 상승 감지', '위협도 78%'. 'SYSTEM:'이나 '[LOG]' 같은 태그는 최소한으로만 사용하고, 소설로서 읽히는 것을 최우선으로 하라.",
    };

    const guide = styleGuides[style];
    if (!guide) {
      throw new HttpsError("invalid-argument", "유효하지 않은 스타일입니다.");
    }

    const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
    const systemInstruction = "너는 텍스트 스타일 변환 전문가다. 원본의 내용과 의미는 유지하면서 문체·어투만 변환하라. 마크다운 헤더, 라벨, 메타 정보 없이 오직 변환된 본문만 출력하라. 반드시 한국어로만 출력하라.";
    const prompt = `[변환 지시]\n${guide}\n\n[원본 텍스트]\n${content}\n\n[변환된 텍스트]`;

    let transformedContent = null;
    for (const modelName of MODEL_FALLBACK_CHAIN) {
      try {
        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction,
          generationConfig: applyThinkingConfig(modelName, { temperature: 0.8, maxOutputTokens: 8192 }),
        });
        const result = await model.generateContent(prompt);
        const text = result.response.text().trim();
        if (text) {
          transformedContent = text;
          break;
        }
      } catch (err) {
        logger.warn(`[transformBookStyle] ${modelName} 실패:`, err.message);
      }
    }

    if (!transformedContent) {
      throw new HttpsError("internal", "텍스트 변환에 실패했습니다. 잠시 후 다시 시도해주세요.");
    }

    return { transformedContent: stripMetaTags(transformedContent, { repair: false }) };
  }
);

// ── 마법 지우개: 결말 재창조 ─────────────────────────────────────────
exports.regenerateEnding = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 120,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { title, genre, synopsis, characterSheet, settingSheet, previousContent, lastChapterName, style } = request.data;
    const totalLen = [title, genre, synopsis, characterSheet, settingSheet, previousContent, lastChapterName]
      .reduce((n, v) => n + (typeof v === "string" ? v.length : 0), 0);
    if (totalLen > MAX_ITEM_INPUT_CHARS) {
      throw new HttpsError("invalid-argument", "처리할 수 있는 분량을 넘었습니다.");
    }

    const styleGuides = {
      happy:    "갈등이 완전히 해소되고 주요 인물들이 따뜻하고 희망찬 미래를 맞이하는 행복한 결말을 써라. 독자가 미소 짓고 마음이 따뜻해지는 마무리여야 한다.",
      sad:      "독자의 눈물을 자극하는 비극적인 결말을 써라. 가슴 절절한 상실감이나 회한이 느껴지는 여운이 남아야 한다. 억지스럽지 않고 자연스럽게 슬픔이 스며들어야 한다.",
      twist:    "누구도 예상하지 못한 충격적인 반전이 드러나는 결말을 써라. 복선을 활용하거나 완전히 새로운 사실을 밝혀내어 독자를 전율하게 만들어야 한다.",
      open:     "명확한 결론을 내리지 않고 독자가 스스로 상상할 수 있는 여지를 남기는 열린 결말을 써라. 암시적이고 여운이 깊게 남아야 한다.",
      circular: "소설의 첫 장면이나 도입부의 핵심 설정·분위기를 다시 불러와 구조적 완결성을 높이는 수미상관 결말을 써라. 이야기가 원점으로 돌아오면서도 성장이나 변화가 느껴져야 한다.",
    };

    const guide = styleGuides[style];
    if (!guide) {
      throw new HttpsError("invalid-argument", "유효하지 않은 스타일입니다.");
    }

    const systemInstruction = [
      "너는 베스트셀러 소설가다. 기존 소설의 마지막 챕터만 새롭게 다시 쓰는 것이 임무다.",
      "[절대 규칙] 인물·배경·앞부분의 사건은 그대로 유지하라. 단, Synopsis에 적힌 원래 결말은 무시하고 지정된 결말 스타일로 새로 써라.",
      "[절대 규칙] 마지막 챕터만 완전히 새롭게 써라. 이전 내용과 자연스럽게 이어져야 한다.",
      "[절대 규칙] 마크다운 헤더, 라벨, 메타 정보 없이 오직 본문만 출력하라.",
      "[절대 규칙] 반드시 한국어만 사용하라.",
      "공백 포함 약 1,500~2,000자 분량으로 충분히 써라. 서두르지 말고 감정과 장면을 깊이 있게 묘사하라.",
    ].join(" ");

    const prompt = `[작품 정보]
제목: ${title || ""}
장르: ${genre || ""}

[Synopsis]
${synopsis || "없음"}

[Character Sheet]
${characterSheet || "없음"}

[Setting Sheet]
${settingSheet || "없음"}

[이전 내용]
${previousContent || "없음"}

[새로 쓸 챕터명]
${lastChapterName || "결말"}

[결말 스타일 지침]
${guide}

위 소설의 마지막 챕터를 위 스타일에 맞게 새로 써라. 본문만 출력:`;

    const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
    let newEnding = null;

    for (const modelName of MODEL_FALLBACK_CHAIN) {
      try {
        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction,
          generationConfig: applyThinkingConfig(modelName, { temperature: 0.75, maxOutputTokens: 8192 }),
        });
        const result = await model.generateContent(prompt);
        const text = result.response.text().trim();
        if (text) { newEnding = text; break; }
      } catch (err) {
        logger.warn(`[regenerateEnding] ${modelName} 실패:`, err.message);
      }
    }

    if (!newEnding) {
      throw new HttpsError("internal", "결말 생성에 실패했습니다. 잠시 후 다시 시도해주세요.");
    }

    return { newEnding: stripMetaTags(newEnding, { repair: false }) };
  }
);

// 호환성 유지용 함수
exports.generateStoryAI = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 900
  },
  async (request) => {
    return exports.generateBookAI(request);
  }
);

// ─── generateBookSummary ─────────────────────────────────────────────────────
// 책 소개글 생성 (basic: 2줄 무료 요약 / premium: 3~5줄 유료 홍보 문구)
exports.generateBookSummary = onCall({ region: REGION, maxInstances: 10, timeoutSeconds: 60 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");

  const { bookId, appId: rawAppId, type } = request.data; // type: 'basic' | 'premium'
  if (!bookId || !rawAppId) throw new HttpsError("invalid-argument", "bookId와 appId가 필요합니다.");
  if (type !== 'basic' && type !== 'premium') throw new HttpsError("invalid-argument", "type은 'basic' 또는 'premium'이어야 합니다.");

  const safeAppId = rawAppId.replace(/\//g, '_');
  const uid = request.auth.uid;

  // 책 정보 조회
  const bookRef = adminDb.collection('artifacts').doc(safeAppId).collection('books').doc(bookId);
  const bookSnap = await bookRef.get();
  if (!bookSnap.exists) throw new HttpsError("not-found", "책을 찾을 수 없습니다.");

  const book = bookSnap.data();
  if (!(await ownsBook(safeAppId, uid, bookId, book))) throw new HttpsError("permission-denied", "내 작품만 소개글을 생성할 수 있습니다.");

  const title = book.title || '제목 없음';
  const genre = book.genre || '';
  const synopsis = book.synopsis || '';
  const content = (book.steps || []).map(s => s.content || '').join('\n').slice(0, 800);

  const context = [
    `제목: ${title}`,
    genre ? `장르: ${genre}` : '',
    synopsis ? `시놉시스: ${synopsis}` : '',
    content ? `본문 일부:\n${content}` : '',
  ].filter(Boolean).join('\n');

  let systemPrompt, userPrompt;

  if (type === 'basic') {
    systemPrompt = '너는 소설 편집자야. 주어진 소설 정보를 바탕으로 간결하고 정확한 줄거리 요약을 작성해.';
    userPrompt = `다음 소설을 2줄 이내(60자 이하)로 담백하게 요약해줘. 반드시 완성된 문장으로 끝내.\n\n${context}`;
  } else {
    systemPrompt = '너는 출판사 마케터야. 독자의 호기심을 강렬하게 자극하는 매력적인 소설 홍보 문구를 작성해. 문학적 수식어와 감성적 언어를 활용해.';
    userPrompt = `다음 소설의 홍보 소개글을 3~5줄로 작성해줘. 독자가 당장 읽고 싶어지도록 강렬하고 매혹적으로 써줘. 문학적인 수식어를 활용해.\n\n${context}`;
  }

  const summaryResult = await callGemini(systemPrompt, userPrompt, 0.8, false);
  const summary = (summaryResult.content || '').trim();

  // Firestore 업데이트
  await bookRef.update({
    book_summary: summary,
    summary_type: type === 'basic' ? 'BASIC' : 'PREMIUM',
  });

  return { summary: summary, summary_type: type === 'basic' ? 'BASIC' : 'PREMIUM' };
});

// ─── AI 평론가: 책 짧은 평론 생성 (잉크 2개 소비) ────────────────────────────
const REVIEWER_CHARACTERS = [
  { id: 'critic',    name: '까칠한 평론가',  emoji: '😤', personality: '냉정하고 직설적이며, 작품의 단점을 날카롭게 짚어낸다. 칭찬할 때도 인색하다.' },
  { id: 'emotional', name: '감성 평론가',    emoji: '🥺', personality: '감정에 충실하고 여운을 중시한다. 작품의 분위기와 감정선을 풍부하게 표현한다.' },
  { id: 'mz',        name: 'MZ 평론가',      emoji: '🤓', personality: '트렌디하고 유머러스하며, 신조어와 밈을 자유롭게 사용한다. 솔직하고 가볍다.' },
  { id: 'literary',  name: '문학 평론가',    emoji: '📖', personality: '정통 문학 평론의 시각으로 서사 구조와 문체를 분석한다. 격조 있는 어휘를 쓴다.' },
  { id: 'reader',    name: '평범한 독자',    emoji: '👤', personality: '꾸밈없이 솔직한 일반 독자의 시각이다. 일상적인 언어로 감상을 표현한다.' },
];

const REVIEW_TONES = [
  { id: 'positive',  label: '긍정',   guide: '작품의 매력과 장점을 강조하며 호평한다.', minRating: 4, maxRating: 5 },
  { id: 'negative',  label: '부정',   guide: '작품의 약점과 아쉬운 점을 지적하며 혹평한다.', minRating: 1, maxRating: 2 },
  { id: 'neutral',   label: '중립',   guide: '장단점을 균형 있게 짚으며 객관적으로 평가한다.', minRating: 3, maxRating: 3 },
  { id: 'humor',     label: '유머',   guide: '재치 있고 위트 넘치는 톤으로 가볍게 평한다.', minRating: 2, maxRating: 4 },
  { id: 'emotional', label: '감성',   guide: '감정과 여운을 중심으로 서정적으로 평한다.', minRating: 3, maxRating: 5 },
];

exports.generateBookReview = onCall(
  {
    region: REGION,
    maxInstances: 10,
    timeoutSeconds: 60,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    }

    const { bookId, appId } = request.data;
    if (!bookId || !appId) {
      throw new HttpsError("invalid-argument", "bookId와 appId가 필요합니다.");
    }

    const userId = request.auth.uid;
    const INK_COST = 2;

    // 1. 잉크 차감 (트랜잭션)
    const profileRef = adminDb.collection("artifacts").doc(appId)
      .collection("users").doc(userId)
      .collection("profile").doc("info");

    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(profileRef);
      if (!snap.exists) throw new HttpsError("not-found", "프로필을 찾을 수 없습니다.");
      const currentInk = snap.data().ink || 0;
      if (currentInk < INK_COST) {
        throw new HttpsError("failed-precondition", `잉크가 부족합니다. (${INK_COST}개 필요)`);
      }
      tx.update(profileRef, { ink: currentInk - INK_COST });
    });

    // 2. 책 정보 조회
    const bookRef = adminDb.collection("artifacts").doc(appId).collection("books").doc(bookId);
    const bookSnap = await bookRef.get();
    if (!bookSnap.exists) {
      // 잉크 환불
      await profileRef.update({ ink: admin.firestore.FieldValue.increment(INK_COST) });
      throw new HttpsError("not-found", "책을 찾을 수 없습니다.");
    }
    const book = bookSnap.data();
    const bookContent = (book.content || (book.episodes?.map(e => e.content).join("\n\n")) || "").slice(0, 4000);
    const bookTitle = book.title || "제목 없음";
    const bookGenre = book.genre || book.subCategory || "";

    // 3. 캐릭터 + 톤 랜덤 선택
    const character = REVIEWER_CHARACTERS[Math.floor(Math.random() * REVIEWER_CHARACTERS.length)];
    const tone = REVIEW_TONES[Math.floor(Math.random() * REVIEW_TONES.length)];
    const rating = tone.minRating === tone.maxRating
      ? tone.minRating
      : Math.floor(Math.random() * (tone.maxRating - tone.minRating + 1)) + tone.minRating;

    // 4. Gemini 프롬프트
    const systemInstruction = [
      `당신은 "${character.name}"라는 캐릭터다.`,
      `성격: ${character.personality}`,
      "지금 한 권의 책을 읽고 짧은 평론을 남기려 한다.",
      `[톤 지침] ${tone.guide}`,
      "[분량] 공백 포함 100~200자로, 댓글처럼 짧고 임팩트 있게 작성하라.",
      "[형식] 마크다운, 별표, 헤더 없이 평론 본문만 출력하라.",
      "[언어] 반드시 한국어만 사용하라.",
      "[금지] '★', '⭐' 별점 표시를 본문에 넣지 마라. (별점은 별도로 표시됨)",
      "[금지] '저는', '제가' 같은 인사말 없이 바로 평론으로 시작하라.",
    ].join(" ");

    const prompt = [
      `[책 제목] ${bookTitle}`,
      bookGenre ? `[장르] ${bookGenre}` : "",
      "",
      "[책 내용 일부]",
      bookContent,
      "",
      `위 책에 대한 ${character.name}의 짧은 평론을 작성하라.`,
    ].filter(Boolean).join("\n");

    // 5. Gemini 호출
    let reviewText = null;
    try {
      const result = await callGemini(systemInstruction, prompt, 0.85, true);
      reviewText = stripMetaTags((result.content || "").trim());
    } catch (err) {
      logger.error("[generateBookReview] Gemini 오류:", err.message);
      // 실패 시 잉크 환불
      await profileRef.update({ ink: admin.firestore.FieldValue.increment(INK_COST) });
      throw new HttpsError("internal", "AI 평론 생성에 실패했습니다. 잉크가 환불되었습니다.");
    }

    if (!reviewText || reviewText.length < 20) {
      await profileRef.update({ ink: admin.firestore.FieldValue.increment(INK_COST) });
      throw new HttpsError("internal", "AI 평론이 정상적으로 생성되지 않았습니다.");
    }

    // 6. Firestore 저장
    const reviewData = {
      bookId,
      reviewerCharacterId: character.id,
      reviewerName: character.name,
      reviewerEmoji: character.emoji,
      tone: tone.id,
      toneLabel: tone.label,
      rating,
      content: reviewText,
      triggeredBy: userId,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    const reviewRef = await adminDb.collection("artifacts").doc(appId)
      .collection("public").doc("data")
      .collection("book_reviews").add(reviewData);

    logger.info(`[generateBookReview] 생성 완료: ${character.name} (${tone.id}/${rating}★)`);

    return {
      id: reviewRef.id,
      ...reviewData,
      createdAt: new Date().toISOString(),
    };
  }
);

// ─── 푸시 알림 헬퍼 ────────────────────────────────────────────────────────
const APP_ID = "odok-app-default";

/**
 * 특정 유저에게 FCM 푸시 알림 전송
 */
async function sendPushToUser(targetUid, { title, body, data = {} }) {
  // 0) 사용자 알림 설정 확인 — 해당 타입이 꺼져있으면 인앱 저장만 하고 푸시 안 보냄
  let pushDisabled = false;
  try {
    const profileDoc = await adminDb
      .collection("artifacts").doc(APP_ID)
      .collection("users").doc(targetUid)
      .collection("profile").doc("info")
      .get();
    if (profileDoc.exists) {
      const ns = profileDoc.data()?.notifSettings;
      if (ns && data.type && ns[data.type] === false) {
        pushDisabled = true;
      }
    }
  } catch (e) { /* 설정 조회 실패 시 기본값(켜짐) */ }

  // 1) 인앱 알림 내역 저장 (설정 꺼져있어도 내역은 저장)
  try {
    await adminDb
      .collection("artifacts").doc(APP_ID)
      .collection("users").doc(targetUid)
      .collection("notifications").add({
        type: data.type || "general",
        senderName: data.senderName || null,
        bookTitle: data.bookTitle || null,
        message: body,
        read: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        data,
      });
  } catch (err) {
    logger.warn(`[Notification] 저장 실패 uid:${targetUid}`, err.message);
  }

  // 2) FCM 푸시 전송 (사용자가 해당 알림을 끈 경우 건너뜀)
  if (pushDisabled) {
    logger.info(`[Push] 알림 설정 OFF → uid:${targetUid}, type:${data.type}`);
    return;
  }

  try {
    const tokenDoc = await adminDb
      .collection("artifacts").doc(APP_ID)
      .collection("users").doc(targetUid)
      .collection("fcm_tokens").doc("device")
      .get();

    if (!tokenDoc.exists) return;
    const { token } = tokenDoc.data();
    if (!token) return;

    await admin.messaging().send({
      token,
      notification: { title, body },
      data: { ...data },
      android: {
        notification: {
          sound: "default",
          channelId: "odok_default",
        },
      },
    });

    logger.info(`[Push] 전송 완료 → uid:${targetUid}`);
  } catch (err) {
    logger.warn(`[Push] 전송 실패 uid:${targetUid}`, err.message);
    if (["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(err.code)) {
      await adminDb.doc(`artifacts/${APP_ID}/users/${targetUid}/fcm_tokens/device`).delete().catch(() => {});
    }
  }
}

// ─── 회원 탈퇴 ─────────────────────────────────────────────────────────
// 정책: 공개된 책·댓글은 남기되 작가명을 "탈퇴한 작가"로 바꾸고, 그 외 개인 데이터와 계정은 삭제한다.
// 순서: 공개 콘텐츠 익명화 → 개인 데이터(users/{uid} 전체)·프로필 사진 삭제 → 마지막에 로그인 계정 삭제.
// 중간에 실패해도 계정이 남아 있으므로 다시 시도하면 이어서 정리된다.
const DELETED_AUTHOR_NAME = "탈퇴한 작가";

async function updateInBatches(query, buildUpdate) {
  let count = 0;
  let snap = await query.limit(400).get();
  while (!snap.empty) {
    const batch = adminDb.batch();
    snap.docs.forEach((d) => {
      const upd = buildUpdate(d);
      if (upd === null) batch.delete(d.ref);
      else batch.update(d.ref, upd);
    });
    await batch.commit();
    count += snap.size;
    if (snap.size < 400) break;
    snap = await query.startAfter(snap.docs[snap.docs.length - 1]).limit(400).get();
  }
  return count;
}

exports.deleteAccount = onCall(
  { region: REGION, maxInstances: 5, timeoutSeconds: 300 },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    const uid = request.auth.uid;
    const appRef = adminDb.collection("artifacts").doc(APP_ID);
    const userRef = appRef.collection("users").doc(uid);
    const publicData = appRef.collection("public").doc("data");

    try {
      // 1) 공개된 책: 작가명만 '탈퇴한 작가'로 (작가 연결은 끊음)
      const books = await updateInBatches(
        appRef.collection("books").where("authorId", "==", uid),
        () => ({ authorId: null, authorName: DELETED_AUTHOR_NAME, authorDeleted: true })
      );
      // 익명으로 쓴 책: 원래 '익명' 표시라 이름은 그대로, 탈퇴 표시만
      const anonSnap = await userRef.collection("my_anonymous_books").get();
      for (const d of anonSnap.docs) {
        await appRef.collection("books").doc(d.id).update({ authorDeleted: true }).catch(() => {});
      }

      // 2) 댓글: 내용은 남기고 작성자 표시만 바꿈
      const comments = await updateInBatches(
        publicData.collection("book_comments").where("userId", "==", uid),
        () => ({ authorName: DELETED_AUTHOR_NAME, userId: "deleted" })
      );
      await updateInBatches(
        publicData.collection("comments").where("userId", "==", uid),
        () => ({ nickname: DELETED_AUTHOR_NAME, userId: "deleted" })
      );

      // 3) 진행 중인 홍보는 내림
      await updateInBatches(publicData.collection("promotions").where("authorId", "==", uid), () => null);

      // 3-1) 닉네임 예약 해제 (다른 사람이 그 닉네임을 쓸 수 있게)
      await updateInBatches(appRef.collection("nicknames").where("uid", "==", uid), () => null);

      // 4) 개인 데이터 전체 (프로필·팔로우·선물함·알림·푸시 토큰·익명책 소유 기록 등)
      await adminDb.recursiveDelete(userRef);

      // 5) 프로필 사진 (책 표지는 남아 있는 책이 쓰므로 유지)
      await admin.storage().bucket().deleteFiles({ prefix: `users/${uid}/` }).catch((e) => logger.warn("[deleteAccount] 사진 삭제 실패", e.message));

      // 6) 마지막에 로그인 계정 삭제
      await admin.auth().deleteUser(uid);

      logger.info(`[deleteAccount] ${uid} 탈퇴 완료 (책 ${books}권, 댓글 ${comments}개 익명화)`);
      return { success: true };
    } catch (err) {
      logger.error(`[deleteAccount] ${uid} 실패:`, err);
      throw new HttpsError("internal", "탈퇴 처리 중 문제가 생겼어요. 잠시 후 다시 시도해주세요.");
    }
  }
);

// ─── 트리거 1: 댓글 작성 → 책 작가에게 알림 ────────────────────────────────
exports.onCommentCreated = onDocumentCreated(
  {
    document: "artifacts/{appId}/public/data/book_comments/{commentId}",
    region: REGION,
  },
  async (event) => {
    const comment = event.data?.data();
    if (!comment) return;

    const { bookId, authorName, text, userId: commenterId } = comment;
    if (!bookId) return;

    // 책 정보 조회 (작가 uid 필요)
    const bookDoc = await adminDb
      .collection("artifacts").doc(event.params.appId)
      .collection("public").doc("data")
      .collection("books").doc(bookId)
      .get();

    if (!bookDoc.exists) return;
    const book = bookDoc.data();
    const authorUid = book.authorId;

    // 자기 책에 자기가 댓글 달면 알림 안 보냄
    if (!authorUid || authorUid === commenterId) return;
    // 익명 댓글이면 작성자명 마스킹
    const displayName = comment.isAnonymous ? "익명" : (authorName || "누군가");
    const shortText = text?.length > 30 ? text.slice(0, 30) + "…" : text;

    await sendPushToUser(authorUid, {
      title: `📖 "${book.title}"에 새 댓글`,
      body: `${displayName}: ${shortText}`,
      data: { type: "comment", bookId, senderName: displayName, bookTitle: book.title },
    });
  }
);

// ─── 트리거 2: 팔로우/언팔로우 → 작가 쪽 팔로워 목록 동기화 + 새 팔로워 알림 ────────
// 앱은 내 쪽(users/{나}/follows/{작가})에만 쓴다. 예전 트리거는 아무도 쓰지 않는 작가 쪽 followers를
// 기다려서 팔로우 알림·신작 알림이 서버에서 발송되지 않았다. 여기서 작가 쪽 목록을 대신 맞춘다.
exports.onFollowWritten = onDocumentWritten(
  {
    document: "artifacts/{appId}/users/{followerUid}/follows/{targetUid}",
    region: REGION,
  },
  async (event) => {
    const { appId, followerUid, targetUid } = event.params;
    if (targetUid === followerUid) return;
    const mirrorRef = adminDb.doc(`artifacts/${appId}/users/${targetUid}/followers/${followerUid}`);
    const existed = event.data?.before?.exists;
    const exists = event.data?.after?.exists;

    if (!exists) {
      await mirrorRef.delete().catch(() => {});
      return;
    }
    if (existed) return; // 닉네임 갱신 등 단순 수정

    await mirrorRef.set({ followedAt: admin.firestore.FieldValue.serverTimestamp() });

    const followerProfile = await adminDb.doc(`artifacts/${appId}/users/${followerUid}/profile/info`).get();
    const followerName = followerProfile.exists ? (followerProfile.data()?.nickname || "누군가") : "누군가";
    await sendPushToUser(targetUid, {
      title: "✨ 새 팔로워",
      body: `${followerName}님이 팔로우했습니다`,
      data: { type: "follow", followerUid, senderName: followerName },
    });
  }
);

// 작가 쪽 followers 목록이 비어 있으면(동기화 트리거 이전의 팔로우) 한 번 채워 넣는다
async function backfillFollowers(appId, authorId) {
  const snap = await adminDb.collectionGroup("follows").get();
  const followerUids = snap.docs
    .filter((d) => d.id === authorId && d.ref.path.startsWith(`artifacts/${appId}/users/`))
    .map((d) => d.ref.parent.parent.id)
    .filter((uid) => uid !== authorId);
  for (const uid of followerUids) {
    await adminDb.doc(`artifacts/${appId}/users/${authorId}/followers/${uid}`)
      .set({ followedAt: admin.firestore.FieldValue.serverTimestamp(), backfilled: true }, { merge: true });
  }
  return followerUids;
}

// ─── 트리거 3: 새 책 발행 → 팔로워들에게 알림 ─────────────────────────────
exports.onBookCreated = onDocumentCreated(
  {
    document: "artifacts/{appId}/books/{bookId}",
    region: REGION,
  },
  async (event) => {
    const book = event.data?.data();
    if (!book) return;

    const { authorId, title, isAnonymous, authorName: bookAuthorName } = book;
    if (!authorId) return;

    // 익명 책은 팔로워에게 알림 보내지 않음 (익명성 보호)
    if (isAnonymous) {
      logger.info(`[NewBook] 익명 책 "${title}" — 팔로워 알림 생략`);
      return;
    }

    // 작가의 팔로워 목록 조회
    const followersSnap = await adminDb
      .collection("artifacts").doc(event.params.appId)
      .collection("users").doc(authorId)
      .collection("followers")
      .get();

    let followerUids = followersSnap.docs.map((d) => d.id);
    if (followerUids.length === 0) followerUids = await backfillFollowers(event.params.appId, authorId);
    if (followerUids.length === 0) return;

    const authorName = isAnonymous ? "익명" : (bookAuthorName || "누군가");
    const shortTitle = title?.length > 20 ? title.slice(0, 20) + "…" : (title || "새 책");

    // 팔로워 각각에게 알림 (최대 50명)
    const followers = followerUids.slice(0, 50);
    const promises = followers.map((uid) =>
      sendPushToUser(uid, {
        title: `📚 ${authorName}님의 새 책`,
        body: `"${shortTitle}" — 지금 읽어보세요!`,
        data: { type: "new_book", bookId: event.params.bookId, senderName: authorName, bookTitle: shortTitle },
      })
    );
    await Promise.allSettled(promises);

    logger.info(`[NewBook] ${authorName}의 "${shortTitle}" → ${followers.length}명에게 알림`);
  }
);

// ─── 트리거 4: 책 좋아요 → 작가 challenge_likes 증가 ─────────────────────────
exports.onBookLiked = onDocumentCreated(
  {
    document: "artifacts/{appId}/public/data/book_likes/{likeId}",
    region: REGION,
  },
  async (event) => {
    const like = event.data?.data();
    if (!like?.bookId) return;

    const appId = event.params.appId;
    const challengeMonthKey = getChallengeMonthKey();
    if (challengeMonthKey < CHALLENGE_START) return;

    try {
      // 책 정보 조회
      const bookRef = adminDb.collection("artifacts").doc(appId).collection("books").doc(like.bookId);
      const bookSnap = await bookRef.get();
      if (!bookSnap.exists) return;
      const authorId = bookSnap.data().authorId;
      if (!authorId) return;

      // 본인 책 좋아요는 카운트 안 함 (좋아요 문서 ID = '{좋아요한 uid}_{bookId}')
      const likeDocId = event.params.likeId;
      const likerUid = likeDocId.split("_")[0];
      if (!likerUid || likerUid === authorId) return;

      const userRoot = adminDb.collection("artifacts").doc(appId).collection("users").doc(authorId);
      const profileRef = userRoot.collection("profile").doc("info");
      // 같은 사람의 같은 책 좋아요는 한 달에 한 번만 (취소 후 다시 눌러 진행도를 올리는 것 방지)
      const markRef = userRoot.collection("challenge_like_marks").doc(`${challengeMonthKey}_${likeDocId}`);

      const counted = await adminDb.runTransaction(async (tx) => {
        const [profileSnap, markSnap] = await Promise.all([tx.get(profileRef), tx.get(markRef)]);
        if (!profileSnap.exists || markSnap.exists) return false;
        const profile = profileSnap.data();
        const rollover = buildChallengeRollover(profile, challengeMonthKey);
        const update = rollover || {};
        update.challenge_likes = (rollover ? 0 : (profile.challenge_likes || 0)) + 1;
        tx.update(profileRef, update);
        tx.set(markRef, { likerUid, bookId: like.bookId, at: admin.firestore.FieldValue.serverTimestamp() });
        return true;
      });
      if (counted) logger.info(`[onBookLiked] ${authorId} challenge_likes +1`);
    } catch (err) {
      logger.error("[onBookLiked] 오류:", err);
    }
  }
);

// ─── 시리즈 새 에피소드 → 즐겨찾기 유저들에게 알림 ──────────────────────────
exports.notifySeriesEpisode = onCall(
  { region: REGION, maxInstances: 10 },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");

    const { bookId, bookTitle, episodeNumber, isFinale } = request.data;
    if (!bookId || !bookTitle) throw new HttpsError("invalid-argument", "필수 파라미터 누락");

    const callerUid = request.auth.uid;

    // 이 책을 즐겨찾기한 유저 목록 조회
    const favSnap = await adminDb
      .collection("artifacts").doc(APP_ID)
      .collection("public").doc("data")
      .collection("book_favorites")
      .where("bookId", "==", bookId)
      .get();

    if (favSnap.empty) return { notified: 0 };

    // 익명 시리즈는 작가명을 노출하지 않는다 (익명이면 프로필 조회 자체를 생략)
    const bookDoc = await adminDb
      .collection("artifacts").doc(APP_ID)
      .collection("books").doc(bookId)
      .get();
    const isAnon = bookDoc.exists && bookDoc.data()?.isAnonymous === true;

    let authorName = "익명";
    if (!isAnon) {
      const profileDoc = await adminDb
        .collection("artifacts").doc(APP_ID)
        .collection("users").doc(callerUid)
        .collection("profile").doc("info")
        .get();
      authorName = profileDoc.exists ? (profileDoc.data()?.nickname || "작가") : "작가";
    }

    const shortTitle = bookTitle.length > 20 ? bookTitle.slice(0, 20) + "…" : bookTitle;
    const epLabel = isFinale ? "[완결]" : `${episodeNumber}화`;

    // 즐겨찾기한 유저에게 알림 (본인 제외, 최대 100명)
    const targets = favSnap.docs
      .map(d => d.data().userId)
      .filter(uid => uid && uid !== callerUid);

    const unique = [...new Set(targets)].slice(0, 100);
    const promises = unique.map(uid =>
      sendPushToUser(uid, {
        title: `📖 "${shortTitle}" ${epLabel} 업데이트`,
        body: `${authorName}님이 새 에피소드를 올렸어요!`,
        data: { type: "new_episode", bookId, senderName: authorName, bookTitle: shortTitle },
      })
    );
    await Promise.allSettled(promises);

    logger.info(`[SeriesEpisode] "${shortTitle}" ${epLabel} → ${unique.length}명 알림`);
    return { notified: unique.length };
  }
);

// ── 기존 익명책 마이그레이션 (관리자 1회 실행) ──────────────────────
// 공개(world-readable) books 문서에서 실제 uid(authorId, episodes[].writer)를 제거하고,
// 소유권은 본인만 읽는 비공개 경로 users/{uid}/my_anonymous_books/{bookId} 로 옮긴다.
// 멱등(idempotent): authorId가 이미 null인 책은 건너뛴다.
exports.migrateAnonymousBooks = onCall(
  { region: REGION, maxInstances: 1, timeoutSeconds: 540 },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
    const email = request.auth.token?.email || "";
    const isAdmin = isAdminUser(email);
    if (!isAdmin) throw new HttpsError("permission-denied", "관리자만 실행할 수 있습니다.");

    const booksRef = adminDb
      .collection("artifacts").doc(APP_ID)
      .collection("books");
    const snap = await booksRef.where("isAnonymous", "==", true).get();

    let scrubbed = 0, mapped = 0, skipped = 0;
    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      const realUid = data.authorId;
      if (!realUid) { skipped++; continue; } // 이미 정리됨

      // 1) 소유권을 비공개 경로에 기록 (보관함 유지)
      await adminDb
        .collection("artifacts").doc(APP_ID)
        .collection("users").doc(realUid)
        .collection("my_anonymous_books").doc(docSnap.id)
        .set({
          bookId: docSnap.id,
          createdAt: data.createdAt || admin.firestore.FieldValue.serverTimestamp(),
          migrated: true,
        }, { merge: true });
      mapped++;

      // 2) 공개 문서에서 실제 uid 제거 (authorId + episodes[].writer)
      const update = { authorId: null };
      if (Array.isArray(data.episodes)) {
        update.episodes = data.episodes.map((ep) => ({ ...ep, writer: null }));
      }
      await docSnap.ref.update(update);
      scrubbed++;
    }

    logger.info(`[migrateAnonymousBooks] total=${snap.size} scrubbed=${scrubbed} mapped=${mapped} skipped=${skipped}`);
    return { total: snap.size, scrubbed, mapped, skipped };
  }
);

// ── 동화공방: 아이가 주인공인 동화 생성 (연령별 다단계 + 진행표시) ──────
// 안전: callGemini 기본 BLOCK_ONLY_HIGH 사용. 소설 QC 미적용(isNovel=false).
//       언어오염 검증(validateOutput) + 메타태그 제거(stripMetaTags)만 적용.
const FAIRY_STEPS = {
  // 유아(3~5세): 800~1,200자, 도입→사건→해결 (3단계)
  toddler: [
    { name: "도입", instruction: "주인공 ${name}을(를) 따뜻하고 사랑스럽게 소개하세요. 어디서 무엇을 하며 지내는지 짧은 문장으로 그려주세요. 의성어·의태어를 넣어 소리내어 읽기 즐겁게.", targetChars: 280, maxTokens: 900 },
    { name: "사건", instruction: "${name}에게 작고 귀여운 사건이 생깁니다(예: 무언가를 잃어버리거나, 새 친구를 만나거나). 아주 약한 갈등이면 충분합니다. 반복되는 리듬으로 아이가 다음을 예측하게 하세요.", targetChars: 400, maxTokens: 1100 },
    { name: "따뜻한 해결", instruction: "${name}이(가) 사건을 따뜻하게 해결하고 포근하게 마무리합니다. 마지막에 아주 단순하고 명확한 교훈 한 줄을 남기세요. 잠들기 전에 읽어도 안심되는 결말로.", targetChars: 400, maxTokens: 1100 },
  ],
  // 저학년(6~8세): 1,500~2,500자, 도입→문제→시도→해결 (4단계)
  lower: [
    { name: "도입", instruction: "주인공 ${name}과(와) 배경을 생생하게 소개하세요. ${name}이(가) 어떤 아이이고 무엇을 좋아하는지 보여주세요.", targetChars: 420, maxTokens: 1200 },
    { name: "문제 발생", instruction: "${name}에게 해결하고 싶은 문제나 도전이 생깁니다. 인과관계가 분명한 문장('~해서 ~했어요')으로 상황을 전개하세요.", targetChars: 560, maxTokens: 1500 },
    { name: "시도", instruction: "${name}이(가) 문제를 해결하려 여러 번 노력합니다. 친구의 도움이나 작은 모험, 약간의 놀라움을 넣어도 좋아요.", targetChars: 560, maxTokens: 1500 },
    { name: "해결", instruction: "${name}이(가) 마침내 문제를 해결하고 한 뼘 성장합니다. 따뜻하고 포근하게 마무리하고 자연스러운 교훈을 남기세요.", targetChars: 520, maxTokens: 1400 },
  ],
};

function buildFairySystemPrompt({ age, gender, storyType, theme, setting, wantQuestions, name }) {
  const ageGuide = age === "lower"
    ? "대상은 초등 저학년(6~8세)입니다. 인과관계가 분명한 문장('~해서 ~했어요')을 쓰고, 단순한 갈등과 해결 구조, 모험·우정 같은 테마, 약간의 놀라움이나 반전을 넣어도 좋습니다."
    : "대상은 유아(3~5세)입니다. 한 문장은 아주 짧게, 한 장면에 한두 문장만 씁니다. 의성어·의태어(폴짝폴짝, 데굴데굴, 살금살금)를 풍부하게 써서 소리내어 읽을 때 재미있게. 갈등은 아주 약하게(잃어버린 인형 찾기 수준), 반복되는 리듬으로 아이가 다음을 예측하며 참여하게. 교훈은 단순하고 명확하게.";
  const genderGuide = gender === "boy"
    ? `${name}은(는) 남자아이입니다.`
    : gender === "girl"
      ? `${name}은(는) 여자아이입니다.`
      : `${name}의 성별은 드러내지 말고, '소년/소녀' 같은 표현 대신 이름 위주로 중립적으로 서술하세요.`;
  const storyTypeGuide = storyType
    ? `이야기의 유형은 "${storyType}" 형태입니다. 그 구조와 결에 맞춰 이야기를 전개하세요.`
    : "이야기 유형은 입력된 주제·배경·연령에 가장 잘 어울리도록 자유롭게 정하세요.";
  const themeGuide = theme
    ? `이 동화의 교훈·테마는 "${theme}"입니다. 설교하듯 말하지 말고 이야기 속에 자연스럽게 녹여내세요.`
    : "특정 교훈을 강요하지 말고, 따뜻하고 포근한 일상 이야기로 만드세요.";
  const settingGuide = setting
    ? `이야기의 배경(무대)은 "${setting}"입니다. 그 배경의 분위기와 특징을 살려 생생하게 그려주세요.`
    : "배경(무대)은 이야기에 가장 잘 어울리도록 자유롭게 정하세요.";
  const questionGuide = wantQuestions
    ? `이야기의 장면 전환 지점에 아이에게 묻는 질문을 전체에서 2~3회만 자연스럽게 넣으세요(예: "${name}는 어떻게 했을까요?", "다음엔 무슨 일이 일어날까요?"). 너무 자주 넣어 몰입을 깨지 마세요.`
    : "독자에게 묻는 질문은 넣지 말고, 매끄럽게 흐르는 이야기로 만드세요.";
  return [
    "당신은 부모가 아이에게 읽어주는 한국어 동화를 쓰는 따뜻한 동화 작가입니다.",
    ageGuide,
    genderGuide,
    storyTypeGuide,
    themeGuide,
    settingGuide,
    questionGuide,
    "공통 규칙: 소리내어 읽기 좋은 리듬과 운율을 살립니다. 너무 긴 문장은 금지(읽어주다 숨차지 않게). 무섭거나 자극적인 내용은 금지(잠들기 전에도 안전하게). 안심되는 따뜻하고 포근한 결말로 끝냅니다.",
    `주인공의 이름은 "${name}"이며, 이야기 내내 이 이름을 자연스럽게 사용합니다.`,
    "한글, 공백, 기본 문장부호만 사용하고 다른 언어(한자·영어·일본어 등)는 쓰지 마세요.",
    "장면 제목·단계 이름·별표·머리표는 출력하지 말고 동화 본문만 쓰세요.",
  ].join("\n");
}

function buildFairyStepPrompt({ name, step, storySoFar, isLast }) {
  const inst = step.instruction.replace(/\$\{name\}/g, name);
  return [
    storySoFar ? `[지금까지의 이야기]\n${storySoFar}\n` : "",
    `이번 장면을 이어서 쓰세요.`,
    inst,
    `분량: 한국어 약 ${step.targetChars}자.`,
    isLast ? "이 장면에서 이야기를 따뜻하게 완결하세요." : "다음 장면으로 자연스럽게 이어지도록 쓰세요.",
    "장면 제목 없이 본문만 출력하세요.",
  ].filter(Boolean).join("\n");
}

exports.generateFairytale = onCall(
  { region: REGION, maxInstances: 10, timeoutSeconds: 540 },
  async (request) => {
    let progressRef = null;
    try {
      if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
      if (!GEMINI_API_KEY) throw new HttpsError("failed-precondition", "Gemini API 키가 설정되지 않았습니다.");

      const { childName, age, gender, storyType, theme, setting, interaction, appId } = request.data || {};
      const name = String(childName || "").trim().replace(/[<>]/g, "").slice(0, 12);
      if (!name) throw new HttpsError("invalid-argument", "자녀 이름이 필요합니다.");
      const ageKey = age === "lower" ? "lower" : "toddler";
      const genderKey = gender === "boy" ? "boy" : gender === "girl" ? "girl" : "neutral";
      const cleanStoryType = String(storyType || "").trim().slice(0, 40);
      const cleanTheme = String(theme || "").trim().slice(0, 30);
      const cleanSetting = String(setting || "").trim().slice(0, 40);
      const wantQuestions = interaction === "questions";
      const uid = request.auth.uid;

      progressRef = (appId && uid)
        ? adminDb.doc(`artifacts/${appId}/users/${uid}/generationProgress/current`)
        : null;

      const systemPrompt = buildFairySystemPrompt({ age: ageKey, gender: genderKey, storyType: cleanStoryType, theme: cleanTheme, setting: cleanSetting, wantQuestions, name });
      const steps = FAIRY_STEPS[ageKey];

      if (progressRef) progressRef.set({ status: "preparing", stepName: null, stepIndex: 0, totalSteps: steps.length, updatedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});

      let storySoFar = "";
      const parts = [];
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        if (progressRef) progressRef.set({ status: "writing", stepName: step.name, stepIndex: i + 1, totalSteps: steps.length, updatedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});

        const userPrompt = buildFairyStepPrompt({ name, step, storySoFar, isLast: i === steps.length - 1 });

        // 언어 오염 시 temperature 낮춰 재시도 (메타태그 제거 + 검증). 소설 QC는 적용하지 않음.
        let content = "";
        for (let attempt = 0; attempt < 3; attempt++) {
          const temp = 0.8 - attempt * 0.15;
          const result = await callGemini(systemPrompt, userPrompt, temp, false, 0, step.maxTokens);
          content = stripMetaTags((result.content || "").trim());
          if (content && validateOutput(content, "ko").valid) break;
        }
        content = trimToLastSentence(content);
        if (content) {
          parts.push(content);
          storySoFar = storySoFar ? `${storySoFar}\n\n${content}` : content;
        }
      }

      const fullContent = parts.join("\n\n").trim();
      if (!fullContent) throw new HttpsError("internal", "동화 생성 결과가 비어 있습니다.");

      // 제목 생성 (가벼운 1회, flash). 실패 시 폴백.
      let title = cleanTheme ? `${name}와 ${cleanTheme}` : `${name}의 동화`;
      try {
        const titlePrompt = `다음 동화에 어울리는 한국어 제목을 15자 이내로 하나만 지어줘. 설명·따옴표 없이 제목만.\n\n${fullContent.slice(0, 800)}`;
        const tr = await callGemini("너는 동화 제목을 짓는 작가다. 한글만 사용한다.", titlePrompt, 0.7, false, 2, 100);
        const tt = stripMetaTags((tr.content || "").trim()).split("\n")[0].replace(/^["'“”]|["'“”]$/g, "").trim().slice(0, 20);
        if (tt) title = tt;
      } catch (e) { logger.warn("[Fairytale] 제목 생성 실패, 폴백 사용"); }

      if (progressRef) progressRef.set({ status: "done", updatedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});

      logger.info(`[Fairytale] "${title}" (${fullContent.length}자, age=${ageKey}, ${steps.length}단계, q=${wantQuestions})`);
      return { title, content: fullContent };
    } catch (err) {
      if (progressRef) progressRef.set({ status: "error", updatedAt: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
      logger.error("[Fairytale] 오류:", err?.message || err);
      if (err instanceof HttpsError) throw err;
      throw new HttpsError("internal", "동화 생성에 실패했습니다.");
    }
  }
);
