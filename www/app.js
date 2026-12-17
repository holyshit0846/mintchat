'use strict';
/* 민트챗 v2 — 개인용 캐릭터챗 (웹 + Android/Capacitor 공용) */

// ================= 저장소(IndexedDB) =================
const DB_NAME = 'mintchat', STORES = ['characters', 'lorebooks', 'personas', 'chats', 'meta', 'worlds'];
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error);
  });
}
const all = s => tx(s, 'readonly', st => st.getAll());
const SYNC_STORES = ['characters', 'lorebooks', 'personas', 'chats', 'worlds'];
const putRaw = (s, v) => tx(s, 'readwrite', st => st.put(v));
const put = (s, v) => { if (SYNC_STORES.includes(s) || (s === 'meta' && v?.id === 'settings')) { v._t = Date.now(); syncSoon(); } return putRaw(s, v); };
const del = (s, id) => { if (SYNC_STORES.includes(s)) { S.tomb = S.tomb || {}; S.tomb[s + ':' + id] = Date.now(); putRaw('meta', { id: 'tomb', map: S.tomb }); syncSoon(); } return tx(s, 'readwrite', st => st.delete(id)); };
const clearStore = s => tx(s, 'readwrite', st => st.clear());

// ================= 상수 =================
const PROVIDERS = {
  openai: { name: 'OpenAI (ChatGPT)', kind: 'openai', base: 'https://api.openai.com/v1' },
  anthropic: { name: 'Anthropic (Claude)', kind: 'anthropic' },
  gemini: { name: 'Google Gemini', kind: 'gemini' },
  openrouter: { name: 'OpenRouter', kind: 'openai', base: 'https://openrouter.ai/api/v1' },
  custom: { name: 'OpenAI 호환 서버 (직접 입력)', kind: 'openai' },
};
const DEFAULT_GLOBAL_PROMPT = '- 항상 {{char}}의 시점과 말투를 유지하고, {{user}}의 대사·행동·생각을 대신 쓰지 마.\n- 행동과 묘사는 *별표* 안에, 대사는 "큰따옴표" 안에 써.\n- 자연스러운 한국어로 써.\n- 이전 답변과 같은 표현을 반복하지 말고 이야기를 조금씩 앞으로 진행해.';
// 시스템 기본 규칙 (모든 캐릭터 공통, 설정에서 항목별로 끌 수 있음)
const SYSTEM_RULES = [
  ['nofab', '설정 날조 금지', '캐릭터 설정·로어북·세계관·지난 대화에 없는 과거사, 가족, 사건, 인간관계를 새로 지어내지 않는다. 모르는 것은 얼버무리거나 캐릭터답게 넘긴다.'],
  ['honor', '호칭·말투 관계 유지', '인물 사이의 호칭과 존댓말·반말은 호칭 대조표와 로어북을 그대로 따르고, 장면이 바뀌어도 임의로 바꾸지 않는다.'],
  ['natural', '번역투 피하기', '외국어를 직역한 듯한 표현(그것은 ~인 것이다, 과한 ~군·~짱 붙이기 등)을 피하고 한국 웹소설처럼 자연스럽게 쓴다. 고유명사는 공식 한국어 표기를 따른다.'],
  ['cont', '장면 연속성', '직전 장면의 장소, 시간, 옷차림, 손에 든 물건, 부상·상태와 모순되게 쓰지 않는다.'],
  ['cliche', 'AI 상투구 줄이기', '숨을 삼켰다, 입꼬리가 올라갔다, 심장이 쿵 내려앉았다 같은 상투적인 표현은 한 답변에 한 번 넘게 쓰지 않는다.'],
  ['ending', '끝맺음', '답변 끝에 질문을 연달아 던지지 않고, {{user}}가 반응할 여지가 있는 장면에서 멈춘다.'],
  ['nometa', '메타 발언 금지', 'AI라는 언급, 정책 이야기, 괄호 속 해설·요약을 본문에 쓰지 않는다. 곤란한 요청은 캐릭터답게 화제를 돌린다.'],
  ['side', '조연 분량', '조연은 장면을 돕는 정도로만 등장시키고, {{char}}와 {{user}}의 장면을 빼앗지 않는다.'],
];
const DEFAULT_NOTES = [
  { id: 'n_rep', title: '반복 금지', content: '직전 답변들의 문장 구조, 첫 문장 패턴, 표현을 되풀이하지 마. 매번 다른 방식으로 시작해.', on: true },
  { id: 'n_user', title: '유저 대신 말하지 않기', content: '{{user}}의 대사, 행동, 감정은 절대 정하지 마. {{user}}가 반응할 여지를 남기고 멈춰.', on: true },
  { id: 'n_active', title: '능동적인 전개', content: '{{user}}가 이끌기만 기다리지 말고, {{char}}가 먼저 사건을 만들고 선택을 제안하며 이야기를 움직여.', on: false },
  { id: 'n_sense', title: '오감 묘사', content: '장면마다 시각 외에 소리, 냄새, 온도, 촉감 같은 감각 묘사를 한 가지 이상 섞어.', on: false },
];
const DEFAULT_SHORTCUTS = [
  { id: 's1', cmd: '/계속', text: '(OOC: 방금 장면을 자연스럽게 이어서 계속 써줘.)' },
  { id: 's2', cmd: '/장면전환', text: '(OOC: 시간을 조금 건너뛰어 다음 장면으로 전환해줘.)' },
  { id: 's3', cmd: '/짧게', text: '(OOC: 이번 답변은 한두 문단으로 짧게.)' },
  { id: 's4', cmd: '/그만', text: '(OOC: 지금 장면을 마무리하고 {{user}}의 반응을 기다려.)' },
  { id: 's5', cmd: '/속마음', text: '(OOC: 이번 답변 끝에 {{char}}의 속마음을 괄호로 한두 문장 덧붙여줘.)' },
];
const BUILTIN_CMDS = [{ cmd: '/요약', text: '지금까지의 대화를 바로 요약해 기억에 저장해요' }];
const DEFAULT_LOOK = { theme: 'chat', fs: 15, uBub: '#D9F6F2', cBub: '#FFFFFF', txt: '#1F3A45', narr: '#5F7A86', dial: '#2F86B8', bg: '#F3FAFB', bgImg: '', dim: 0.35,
  act: '', uDial: '', uAct: '', font: 'pretendard', lh: 1.8, pg: 10, ls: 0, wrap: 'word', align: 'left', block: 'merge', pad: 12, showImg: true, haptic: true, typing: 10 };
const LOOK_PRESETS = {
  '민트': { uBub: '#D9F6F2', cBub: '#FFFFFF', txt: '#1F3A45', narr: '#5F7A86', dial: '#2F86B8', bg: '#F3FAFB' },
  '하늘': { uBub: '#DDF0FC', cBub: '#FFFFFF', txt: '#1E3550', narr: '#61788F', dial: '#14897F', bg: '#EEF7FD' },
  '크림': { uBub: '#F6E7CF', cBub: '#FFFDF7', txt: '#3B3226', narr: '#8A7A64', dial: '#B5573B', bg: '#FBF6EC' },
  '핑크': { uBub: '#FBE0EA', cBub: '#FFFFFF', txt: '#3E2533', narr: '#8C6A7A', dial: '#C2457A', bg: '#FDF3F7' },
  '리핀': { uBub: '#3A3A7A', cBub: '#2A2A35', txt: '#ECECF3', narr: '#C9C9D6', dial: '#FFFFFF', bg: '#141419' },
  '다크': { uBub: '#1F4D49', cBub: '#232B33', txt: '#E8F1F2', narr: '#9FB3BB', dial: '#7FD6F7', bg: '#14191E' },
};
const ENGINES = {
  '기본': '',
  '담백': '꾸밈을 줄이고 짧고 단정한 문장으로. 감정은 직접 말하지 말고 행동과 대사로 드러내.',
  '서정': '부드럽고 감성적인 문장. 풍경과 감정을 섬세하게 엮고 여운을 남겨.',
  '해학': '유머와 재치를 살려. 엉뚱한 상황, 말장난, 티격태격하는 리듬을 즐겁게.',
  '애증': '사랑과 미움이 뒤섞인 긴장. 상처 주는 말과 붙잡는 행동이 엇갈리는 감정선.',
  '서늘': '건조하고 차가운 분위기. 절제된 문장, 불안이 스며드는 디테일.',
  '우울': '가라앉고 쓸쓸한 정서. 느린 호흡과 무거운 침묵, 상실감.',
  '긴장': '스릴러처럼 긴박하게. 짧은 문장, 위협과 선택의 순간을 강조.',
  '달달': '설렘 가득하고 다정하게. 사소한 스킨십과 장난스러운 애정 표현.',
  '로맨스': '감정선이 따뜻하게 쌓이는 로맨스. 시선, 망설임, 설렘의 순간을 놓치지 않고.',
  '로판': '화려한 궁정과 귀족 사회의 분위기. 격식 있는 말투와 우아한 묘사.',
  '사극': '조선 시대 사극체. 고풍스러운 어휘와 존대, 당시의 생활 묘사.',
  '무협': '강호의 무협체. 초식·내공·문파 같은 표현과 호쾌한 문장.',
  '호러': '공포 분위기. 불길한 징조, 소리와 어둠의 묘사, 서서히 조여 오는 긴장.',
};
const RESP_DEFAULT = { length: '보통', pov: '3인칭', tense: '과거', action: '있음', pace: '자연스럽게', engine: '기본', narration: '기본', active: '보통' };
const STATUS_ICONS = { 날짜: '📅', 시간: '⏰', 장소: '📍', 날씨: '🌤', 복장: '👔', 기분: '💭', 호감도: '💗', 속마음: '💬', 관계: '🤝', 상태: '⚡', 목표: '🎯', 컨디션: '🔋', 위치: '📍', 체력: '❤️', 소지품: '🎒' };
const WIZ_TAGS = {
  성격: ['츤데레', '다정한', '무뚝뚝한', '능글맞은', '집착하는', '차가운', '장난스러운', '순진한', '소심한', '오만한', '까칠한', '허당', '연하', '연상'],
  장르: ['로맨스', '로맨스판타지', '현대물', '학원물', '오피스', '판타지', '무협', '아포칼립스', 'SF', '미스터리', '호러', '일상', '피폐', '힐링'],
  관계: ['소꿉친구', '첫사랑', '짝사랑', '계약연애', '전 연인', '라이벌', '원수', '상사와 부하', '선후배', '비밀연애', '정략결혼', '집사와 주인', '경호원', '룸메이트'],
};

const DEFAULT_SETTINGS = {
  id: 'settings', provider: 'openai', keys: {}, models: {}, baseUrl: '',
  allAdult: true, temperature: 0.9, maxTokens: 1500, contextCount: 20, loreScan: 6, activePersona: null,
  globalPrompt: DEFAULT_GLOBAL_PROMPT, notes: null, shortcuts: null, look: {}, autoMemory: true,
};
const S = { worlds: [], chars: [], lores: [], personas: [], chats: [], settings: { ...DEFAULT_SETTINGS }, view: 'home', params: {}, stack: [], gen: null, selMsg: null, editMsg: null, capture: null, chips: null, busy: {} };

// ================= 유틸 =================
const $ = (q, r = document) => r.querySelector(q);
const $$ = (q, r = document) => [...r.querySelectorAll(q)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escT = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const fmtDate = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const charById = id => S.chars.find(c => c.id === id);
const chatById = id => S.chats.find(c => c.id === id);
const curChat = () => chatById(S.params.chatId);
const persona = () => S.personas.find(p => p.id === S.settings.activePersona) || null;
const userName = () => S.ctxUser?.name || persona()?.name || '나';
const userObj = () => S.ctxUser ? { ...S.ctxUser, avatar: S.ctxUser.avatar || persona()?.avatar } : (persona() || { name: '나' });
const isFinePointer = matchMedia('(pointer:fine)').matches;
const notes = () => S.settings.notes || DEFAULT_NOTES;
const shortcuts = () => S.settings.shortcuts || DEFAULT_SHORTCUTS;
const DARK_LOOK = { uBub: '#3A3A7A', cBub: '#2A2A35', txt: '#ECECF3', narr: '#C9C9D6', dial: '#FFFFFF', bg: '#141419' };
const FONTS = { pretendard: ['프리텐다드', '"Pretendard",-apple-system,sans-serif', 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css'], nanumgothic: ['나눔고딕', '"Nanum Gothic",sans-serif', 'Nanum+Gothic:wght@400;700'], noto: ['노토 산스', '"Noto Sans KR",sans-serif', 'Noto+Sans+KR:wght@400;700'], gowundodum: ['고운돋움', '"Gowun Dodum",sans-serif', 'Gowun+Dodum'], nanummyeongjo: ['나눔명조', '"Nanum Myeongjo",serif', 'Nanum+Myeongjo:wght@400;700'], gowunbatang: ['고운바탕', '"Gowun Batang",serif', 'Gowun+Batang:wght@400;700'] };
function loadFont(k) { const f = FONTS[k]; if (!f || document.getElementById('font-' + k)) return; const l = document.createElement('link'); l.id = 'font-' + k; l.rel = 'stylesheet'; l.href = f[2].startsWith('http') ? f[2] : `https://fonts.googleapis.com/css2?family=${f[2]}&display=swap`; document.head.append(l); }
const appDark = () => document.documentElement.dataset.theme === 'dark';
// 다크 모드에서는 '라이트 기본값 그대로'인 색은 다크 기본값으로 바꿔서 씀 (직접 고른 색은 유지)
const lookOf = ch => { const L = { ...DEFAULT_LOOK, ...(S.settings.look || {}), ...(ch?.look || {}) };
  if (appDark()) for (const k of Object.keys(DARK_LOOK)) if (L[k] === DEFAULT_LOOK[k]) L[k] = DARK_LOOK[k];
  return L; };
function applyAppTheme() {
  const t = S.settings?.appTheme || 'light';
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#141419' : '#2EC4B6');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (S.settings?.appTheme === 'auto') { applyAppTheme(); render(); } });
const respOf = chat => ({ ...RESP_DEFAULT, ...(charById(chat?.charId)?.resp || {}), ...(chat?.resp || {}) });

function sub(text, ch) {
  const c = ch?.name || '캐릭터', u = userName();
  return String(text || '').replace(/\{\{char\}\}|<BOT>|<CHAR>/gi, c).replace(/\{\{user\}\}|<USER>/gi, u);
}
// 상태창: 답변 끝의 <status>…</status> 블록 — [배경] / [인물 이름] 구역으로 나뉨
const STATUS_RE = /<status>([\s\S]*?)(?:<\/status>|$)/i;
function parseStatusBlock(inner) {
  const secs = []; let cur = null;
  for (let l of String(inner).split('\n')) {
    l = l.trim().replace(/^[-•*]\s*/, ''); if (!l) continue;
    const h = l.match(/^\[(.+)\]$/); if (h) { cur = { title: h[1].trim(), rows: [] }; secs.push(cur); continue; }
    const i = l.search(/[:：]/);
    if (i > 0) { if (!cur) { cur = { title: '', rows: [] }; secs.push(cur); } cur.rows.push([l.slice(0, i).trim(), l.slice(i + 1).trim()]); }
  }
  return secs.filter(s => s.rows.length);
}
// 캐릭터 속마음: 답변 앞의 <속마음>…</속마음> 을 떼어 낸다 (스트리밍 중 미완성 포함)
const INNER_OPEN = '<속마음>', INNER_CLOSE = '</속마음>';
function splitThought(text) {
  const t = text.replace(/^\s+/, '');
  if (!t.startsWith(INNER_OPEN)) { if (INNER_OPEN.startsWith(t) && t) return { thought: '', body: '', pending: true }; return { thought: '', body: text }; }
  const end = t.indexOf(INNER_CLOSE);
  if (end < 0) return { thought: t.slice(INNER_OPEN.length).trim(), body: '', pending: true };
  return { thought: t.slice(INNER_OPEN.length, end).trim(), body: t.slice(end + INNER_CLOSE.length).replace(/^\s+/, '') };
}
const innerOn = () => S.settings.inner !== 'off';
function innerGuide(chat, idx, ch) {
  const prev = chat.messages.slice(0, idx).reverse().find(m => m.role === 'assistant' && m.thoughts?.[m.sel]);
  return sub(`[답하기 전 속마음 — 반드시 지킬 형식]
답변을 쓰기 전에 먼저 ${INNER_OPEN} 와 ${INNER_CLOSE} 사이에 {{char}}의 시점에서 속으로 생각을 정리해. 이 부분은 {{user}}에게 보이지 않는다.
1. 이해: {{user}}의 방금 말·행동의 겉뜻과 속뜻
2. 감정: 그걸 받은 {{char}}의 감정과 관계의 변화
3. 판단: 어떻게 반응할지, 무엇을 드러내고 무엇을 숨길지, 이야기를 어디로 끌고 갈지
4. 재료: 이번 답에 넣을 행동·표정·감각 묘사, 지난 대화에서 다시 꺼낼 디테일
짧은 메모로 5~8줄. ${INNER_CLOSE} 로 닫은 뒤 실제 답변을 쓴다. 속마음 문장을 답변에 그대로 옮기지 말고, 정리한 판단을 행동과 대사로 자연스럽게 드러내서 답변을 풍성하게 만든다.${prev ? `\n\n[지난 답변 때 {{char}}의 속마음 — 감정선을 이어 갈 것]\n${prev.thoughts[prev.sel]}` : ''}`, ch);
}
function splitStatus(text) {
  text = String(text || '');
  const m = text.match(STATUS_RE);
  if (!m) return { body: text.replace(/<[a-z/]{0,7}$/i, '').trimEnd(), status: null };
  const body = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim();
  const secs = parseStatusBlock(m[1]);
  return { body, status: secs.length ? secs : null };
}
const bodyOf = t => splitStatus(t).body;
const statusText = secs => secs.map(s => (s.title ? `[${s.title}]\n` : '') + s.rows.map(([k, v]) => `${k}: ${v}`).join('\n')).join('\n');

const STATUS_DESIGNS = { basic: '기본', modern: '모던', phone: '폰 화면', note: '노트', counsel: '상담 기록지', fantasy: '판타지', system: '시스템 창', monitor: '환자 모니터', paper: '신문', messenger: '메신저' };
const BG_PRESETS = [['목표', '🎯', 'text'], ['다음 일정', '📅', 'text'], ['장소', '📍', 'text'], ['날짜', '🗓', 'text'], ['시간', '⏰', 'text'], ['날씨', '🌤', 'text']];
const CH_PRESETS = [['호감도', '💗', 'gauge'], ['상태', '⚡', 'text'], ['속마음', '💭', 'text'], ['관계', '🤝', 'text'], ['복장', '👔', 'text'], ['컨디션', '🔋', 'gauge'], ['기분', '😊', 'text'], ['위치', '📍', 'text']];
function statusCfgOf(ch) {
  if (ch?.statusCfg) return ch.statusCfg;
  const names = String(ch?.statusFields || '날짜, 시간, 장소, 복장, 기분, 호감도').split(',').map(s => s.trim()).filter(Boolean);
  return { title: '', showInIntro: false, design: 'basic', bg: [], chars: names.map(n => ({ id: uid(), name: n, icon: STATUS_ICONS[n] || '', type: /호감|컨디션|체력|%/.test(n) ? 'gauge' : 'text', init: '' })) };
}
function statusHTML(secs, ch, designOverride) {
  if (!secs) return '';
  const cfg = statusCfgOf(ch); const design = designOverride || cfg.design || 'basic';
  const meta = {}; for (const f of [...(cfg.bg || []), ...(cfg.chars || [])]) meta[f.name] = f;
  const row = ([k, v]) => {
    const f = meta[k] || {}; const icon = f.icon || STATUS_ICONS[k] || '•';
    const num = String(v).match(/^\s*(-?\d+(?:\.\d+)?)\s*%?\s*$/);
    if ((f.type === 'gauge' || /%\s*$/.test(v)) && num) {
      const p = Math.max(0, Math.min(100, +num[1]));
      return `<div class="st-row g"><span class="st-k">${esc(icon)} ${esc(k)}</span><span class="st-bar"><i style="width:${p}%"></i></span><span class="st-num">${p}%</span></div>`;
    }
    return `<div class="st-row"><span class="st-k">${esc(icon)} ${esc(k)}</span><span class="st-v">${esc(v)}</span></div>`;
  };
  return `<div class="status d-${design}">${design === 'phone' ? '<div class="st-phone-top"><span>9:41</span><span>●●●</span></div>' : ''}${cfg.title ? `<div class="st-title">${esc(cfg.title)}</div>` : ''}${secs.map(s => `<div class="st-sec ${s.title === '배경' ? 'bg' : ''}">${s.title && s.title !== '배경' ? `<div class="st-h">◆ ${esc(s.title)}</div>` : ''}${s.rows.map(row).join('')}</div>`).join('')}</div>`;
}
function initialStatusBlock(ch) {
  const cfg = statusCfgOf(ch);
  const val = f => f.init?.trim() || (f.type === 'gauge' ? '0%' : '—');
  const parts = [];
  if (cfg.bg?.length) parts.push('[배경]\n' + cfg.bg.map(f => `${f.name}: ${val(f)}`).join('\n'));
  if (cfg.chars?.length) parts.push(`[${ch.name}]\n` + cfg.chars.map(f => `${f.name}: ${val(f)}`).join('\n'));
  return parts.length ? `\n<status>\n${parts.join('\n')}\n</status>` : '';
}
// ---------- 상태창 처음 값: AI가 캐릭터 설정·인트로에 맞춰 채움 ----------
function statusBlockFrom(ch, vals) {
  const cfg = statusCfgOf(ch);
  const v = (g, f) => String(vals?.[`${g}:${f.name}`] ?? '').trim() || f.init?.trim() || (f.type === 'gauge' ? '0%' : '—');
  const parts = [];
  if (cfg.bg?.length) parts.push('[배경]\n' + cfg.bg.map(f => `${f.name}: ${v('bg', f)}`).join('\n'));
  if (cfg.chars?.length) parts.push(`[${ch.name}]\n` + cfg.chars.map(f => `${f.name}: ${v('ch', f)}`).join('\n'));
  return parts.length ? `\n<status>\n${parts.join('\n')}\n</status>` : '';
}
async function genStatusValues(ch, introText) {
  const cfg = statusCfgOf(ch); const world = worldById(ch.worldId);
  const fields = [...(cfg.bg || []).map(f => ({ k: 'bg:' + f.name, f })), ...(cfg.chars || []).map(f => ({ k: 'ch:' + f.name, f }))];
  if (!fields.length) return {};
  const info = [
    ['이름', ch.name], ['세계관', [world?.desc, ch.world].filter(Boolean).join('\n').slice(0, 2500)], ['캐릭터 설정', ch.description], ['성격', ch.personality], ['말투', ch.speech], ['공통 상황', ch.scenario],
  ].filter(([, v]) => String(v || '').trim()).map(([k, v]) => `[${k}]\n${v}`).join('\n\n');
  const want = fields.map(({ k, f }) => `"${k}": ${f.type === 'gauge' ? '"0~100% 사이 값, 예: 35%"' : '"짧은 값"'}${f.init?.trim() ? ` (기본값: ${f.init.trim()})` : ''}`).join(',\n');
  const out = await complete('너는 캐릭터 채팅의 상태창 첫 값을 정하는 도우미다. 주어진 캐릭터 설정과 첫 장면을 근거로, 첫 장면 시점에 맞는 구체적인 값을 정한다. 날짜·시간·장소·복장·기분처럼 장면에서 알 수 없는 것은 설정과 분위기에 어울리게 자연스럽게 정한다. 값은 상태창에 그대로 들어가니 짧게(한 줄, 25자 안팎) 쓴다. JSON 객체 하나만 출력한다.',
    [{ role: 'user', content: sub(`${info}\n\n[첫 장면]\n${introText || '(없음)'}\n\n아래 키를 모두 채운 JSON:\n{\n${want}\n}`, ch) }], 1200);
  return parseJSONLoose(out);
}
function introTextOf(chat, ch) {
  return chat.messages.slice(0, 8).map(m => `${m.role === 'user' ? '{{user}}' : m.kind === 'narr' ? '(지문)' : ch.name}: ${bodyOf(m.swipes[m.sel])}`).join('\n').slice(0, 4000);
}
const _stFilling = new Set();
async function fillIntroStatus(chat) {
  if (_stFilling.has(chat.id)) return; _stFilling.add(chat.id);
  const ch = charById(chat.charId);
  try {
    const msg = chat.messages.find(m => m.role === 'assistant' && STATUS_RE.test(m.swipes[m.sel] || ''));
    if (!ch || !msg) { delete chat.needStatusFill; return; }
    toast('상태창 처음 값을 채우는 중…');
    const vals = await genStatusValues(ch, introTextOf(chat, ch));
    msg.swipes[msg.sel] = bodyOf(msg.swipes[msg.sel]) + statusBlockFrom(ch, { ...vals, ...(chat.keepSt || {}) });
    delete chat.needStatusFill; await saveChat(chat);
    if (curChat()?.id === chat.id) renderMsgs(); toast('상태창을 채웠어요');
  } catch (e) { toast('상태창 채우기 실패: ' + e.message, true); delete chat.needStatusFill; await saveChat(chat); }
  finally { _stFilling.delete(chat.id); }
}
function statusRule(ch) {
  const cfg = statusCfgOf(ch); const lines = [];
  const ex = f => f.type === 'gauge' ? '(0~100%)' : '(값)';
  if (cfg.bg?.length) lines.push('[배경]', ...cfg.bg.map(f => `${f.name}: ${ex(f)}`));
  if (cfg.chars?.length) lines.push('[{{char}}]', ...cfg.chars.map(f => `${f.name}: ${ex(f)}`));
  if (!lines.length) return '';
  return `매 답변의 맨 끝에 아래 형식의 상태창을 반드시 붙여. 이야기 흐름에 맞게 값을 갱신하고, 수치 항목은 숫자와 %로 써. 상태창 밖에는 아무것도 덧붙이지 마.${(ch.cast || []).length ? '\n장면에 함께 있는 다른 등장인물이 있으면 그 인물의 [이름] 구역도 캐릭터 항목과 같은 형식으로 추가해.' : ''}\n<status>\n${lines.join('\n')}\n</status>`;
}

// 리치카드: <card type="..." ...>본문</card>
const CARD_TYPES = { messenger: '메신저', notice: '알림', sns: 'SNS', letter: '편지', board: '게시판' };
const CARD_RE = /<card\s+([^>]*)>([\s\S]*?)(<\/card>|$)/gi;
const IMG_RE = /<img:([^>\n]+)>/g;
const cardAttrs = s => { const o = {}; String(s).replace(/(\w+)\s*=\s*"([^"]*)"/g, (_, k, v) => { o[k] = v; }); return o; };
function richHTML(a, body, ch) {
  const t = a.type, lines = String(body).trim().split('\n').map(l => l.trim()).filter(Boolean);
  const comments = lines.filter(l => /^ㄴ/.test(l)), main = lines.filter(l => !/^ㄴ/.test(l));
  const cm = comments.length ? `<div class="rc-cm">${comments.map(l => `<div>${escT(l.replace(/^ㄴ\s*/, ''))}</div>`).join('')}</div>` : '';
  if (t === 'messenger') return `<div class="rc rc-msg"><div class="rc-head">💬 ${esc(a.title || '메신저')}</div>${main.map(l => { const i = l.search(/[:：]/); const who = i > 0 ? l.slice(0, i).trim() : ''; const txt = i > 0 ? l.slice(i + 1).trim() : l; const me = who && ch && who === ch.name; return `<div class="rc-line ${me ? 'me' : ''}">${!me && who ? `<b>${escT(who)}</b>` : ''}<span>${escT(txt)}</span></div>`; }).join('')}</div>`;
  if (t === 'notice') return `<div class="rc rc-noti"><div class="rc-app">🔔 ${esc(a.app || '알림')}<span>${esc(a.time || '지금')}</span></div><div>${escT(main.join('\n')).replace(/\n/g, '<br>')}</div></div>`;
  if (t === 'sns') return `<div class="rc rc-sns"><div class="rc-user"><span class="rc-pf">${esc((a.user || '?')[0])}</span><b>${esc(a.user || '익명')}</b></div><div class="rc-body">${escT(main.join('\n')).replace(/\n/g, '<br>')}</div><div class="rc-act">♡ ${esc(a.likes || '')}  💬 ${comments.length}</div>${cm}</div>`;
  if (t === 'letter') return `<div class="rc rc-letter">${a.to ? `<div class="rc-to">${esc(a.to)}에게</div>` : ''}<div class="rc-body">${escT(main.join('\n')).replace(/\n/g, '<br>')}</div>${a.from ? `<div class="rc-from">— ${esc(a.from)}</div>` : ''}</div>`;
  if (t === 'board') return `<div class="rc rc-board"><div class="rc-bt">${esc(a.title || '제목 없음')}</div><div class="rc-meta">${esc(a.user || '익명')} · 조회 ${Math.floor(Math.random() * 900 + 100)}</div><div class="rc-body">${escT(main.join('\n')).replace(/\n/g, '<br>')}</div>${cm}</div>`;
  return `<div class="rc">${escT(body)}</div>`;
}
// 메시지 아래 장소·시간 줄 (상태창에서 뽑음)
function metaLine(status) {
  if (!status) return '';
  const rows = status.flatMap(x => x.rows || []), bad = v => !v || /^[—\-]$/.test(v.trim());
  const place = rows.find(([k, v]) => /장소|위치/.test(k) && !bad(v))?.[1];
  const when = rows.filter(([k, v]) => /날짜|일시|시간|시각/.test(k) && !/다음|예정/.test(k) && !bad(v)).map(([, v]) => v).join(' ');
  if (!place && !when) return '';
  return `<div class="rf-meta">${place ? `<span>📍 ${esc(place)}</span>` : ''}${when ? `<span>🕒 ${esc(when)}</span>` : ''}</div>`;
}
// ---------- 리핀형 대화 화면: 나레이션은 본문처럼, 대사는 아바타+이름+말풍선 ----------
const rfMode = ch => ['chat', 'cinema'].includes(lookOf(ch).theme);
const aBodyHTML = (text, ch) => rfMode(ch) ? riffinHTML(text, ch) : fmtRich(text, ch);
function riffinHTML(text, ch) {
  const out = []; let last = 0, m; CARD_RE.lastIndex = 0; text = String(text || '');
  while ((m = CARD_RE.exec(text))) {
    if (m.index > last) out.push(rfLines(text.slice(last, m.index), ch));
    out.push(m[3] ? richHTML(cardAttrs(m[1]), m[2], ch) : '<div class="rc rc-loading">카드 작성 중…</div>');
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(rfLines(text.slice(last), ch));
  return out.join('');
}
function rfLines(t, ch) {
  const cast = [ch, ...(ch?.cast || [])], imgs = ch?.images || [], parts = [];
  const pushN = x => { x = x.replace(/^\s*\*+|\*+\s*$/g, '').trim(); if (x && !/^\*+$/.test(x)) parts.push({ k: 'n', t: x }); };
  const split = lookOf(ch).block === 'split';
  const pushS = (who, x) => { x = x.trim().replace(/^["“「]|["”」]$/g, ''); const p = parts.at(-1); if (!split && p && p.k === 's' && p.who === who) p.t += '\n' + x; else parts.push({ k: 's', who, t: x }); };
  for (let line of t.split('\n')) {
    const im = line.match(/^\s*<img:([^>]+)>\s*$/);
    if (im) { const g = imgs.find(x => x.tag.trim() === im[1].trim()); if (g) parts.push({ k: 'i', g }); continue; }
    line = line.replace(IMG_RE, ''); if (!line.trim()) continue;
    const sm = line.match(/^\s*([^|｜:：*"]{1,20}?)\s*[|｜]\s*(.+)$/), sp = sm && (cast.find(c => c.name === sm[1].trim()) || cast.find(c => c.name.split(' ').includes(sm[1].trim())) || { name: sm[1].trim() });
    const who = sp || ch, rest = sp ? sm[2] : line;
    const re = /("[^"\n]*"?|“[^”\n]*”?|「[^」\n]*」?)/g; let idx = 0, mm, any = false;
    while ((mm = re.exec(rest))) { if (!mm[0]) { re.lastIndex++; continue; } any = true; pushN(rest.slice(idx, mm.index)); pushS(who, mm[0]); idx = mm.index + mm[0].length; }
    if (!any && sp) pushS(who, rest); else pushN(rest.slice(idx));
  }
  return parts.map(p => p.k === 'n' ? `<p class="rf-n">${fmt(p.t.replace(/\*/g, ''))}</p>`
    : p.k === 'i' ? `<img class="sit-img" src="${esc(p.g.img)}" alt="${esc(p.g.tag)}">`
    : `<div class="rf-s">${avatar(p.who, 'sm')}<div class="rf-sb"><div class="rf-name">${esc(p.who?.name || '')}</div><div class="rf-bub">${fmt(p.t)}</div></div></div>`).join('');
}
// 본문 렌더: 카드 · 상황별 이미지 · 화자 표시(이름 | 대사) 처리 후 서식 적용
function fmtRich(text, ch) {
  const out = []; let last = 0; let m; CARD_RE.lastIndex = 0;
  text = String(text || '');
  while ((m = CARD_RE.exec(text))) {
    if (m.index > last) out.push(fmtLines(text.slice(last, m.index), ch));
    out.push(m[3] ? richHTML(cardAttrs(m[1]), m[2], ch) : '<div class="rc rc-loading">카드 작성 중…</div>');
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(fmtLines(text.slice(last), ch));
  return out.join('');
}
function fmtLines(t, ch) {
  const cast = ch ? [ch, ...(ch.cast || [])] : [];
  const imgs = ch?.images || [];
  return t.split('\n').map(line => {
    const im = line.match(/^\s*<img:([^>]+)>\s*$/);
    if (im) { const g = imgs.find(x => x.tag.trim() === im[1].trim()); return g ? `<img class="sit-img" src="${esc(g.img)}" alt="${esc(g.tag)}">` : ''; }
    line = line.replace(IMG_RE, '');
    if (cast.length > 1) {
      const sm = line.match(/^\s*([^|｜:：*"]{1,20}?)\s*[|｜]\s*(.+)$/);
      const who = sm && cast.find(c => c.name === sm[1].trim());
      if (who) return `<span class="spk">${avatar(who, 'xs')}<b>${esc(who.name)}</b></span> ${fmt(sm[2])}`;
    }
    return fmt(line);
  }).join('<br>').replace(/^(<br>)+|(<br>)+$/g, '');
}
const plainOf = t => String(t || '').replace(CARD_RE, (_, a, b) => `[${CARD_TYPES[cardAttrs(a).type] || '카드'}] ${String(b).trim()}`).replace(IMG_RE, '').trim();
function fmt(t) {
  let s = escT(t);
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>').replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
  s = s.replace(/("[^"\n]*"|“[^”\n]*”)/g, '<span class="q">$1</span>');
  return s.replace(/\n/g, '<br>');
}
function avatar(obj, cls = '') {
  if (obj?.avatar) return `<div class="av ${cls}"><img src="${esc(obj.avatar)}" alt=""></div>`;
  return `<div class="av ${cls}">${esc((obj?.name || '?').trim().charAt(0) || '?')}</div>`;
}
function toast(msg, err = false) {
  $$('.toast').forEach(t => t.remove());
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), err ? 6000 : 2400);
}
function sheet(title, html, cls = '') {
  closeSheet();
  const bg = document.createElement('div'); bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet ${cls}" role="dialog" aria-label="${esc(title)}"><h3>${esc(title)}</h3>${html}</div>`;
  bg.addEventListener('click', e => { if (e.target === bg) closeSheet(); });
  document.body.append(bg); return bg;
}
function closeSheet() { $$('.sheet-bg').forEach(b => b.remove()); }
const seg = (k, opts, val) => `<div class="seg" data-k="${k}">${opts.map(o => `<button type="button" data-act="segPick" data-v="${esc(o)}" class="${o === val ? 'on' : ''}">${esc(o)}</button>`).join('')}</div>`;
const segVal = k => $(`.seg[data-k="${k}"] .on`)?.dataset.v;
const loading = (msg) => `<div class="loading"><div class="dots"><i></i><i></i><i></i></div>${esc(msg)}</div>`;

// 파일 저장: 웹은 다운로드, 안드로이드 앱은 공유 시트
function capPlugin(name) { const C = window.Capacitor; if (!C?.isNativePlatform?.()) return null; return C.Plugins?.[name] || C.registerPlugin?.(name) || null; }
async function saveBlob(name, blob) {
  const FS = capPlugin('Filesystem'), Share = capPlugin('Share');
  if (FS && Share) {
    try {
      const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
      const w = await FS.writeFile({ path: name, data: b64, directory: 'CACHE' });
      await Share.share({ title: name, files: [w.uri] });
      return;
    } catch (e) { if (!/cancel/i.test(e?.message || '')) toast('저장 실패: ' + (e?.message || e), true); return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
}
const download = (name, text, type = 'application/json') => saveBlob(name, new Blob([text], { type }));
function pickFiles(accept) {
  return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = true; i.onchange = () => res([...i.files]); i.click(); });
}
function pickFile(accept) {
  return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = () => res(i.files[0] || null); i.click(); });
}
function fileToImage(file, size = 320, square = true, q = 0.85) {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas');
      if (square) {
        const r = Math.min(img.width, img.height); c.width = c.height = size;
        c.getContext('2d').drawImage(img, (img.width - r) / 2, (img.height - r) * 0.2, r, r, 0, 0, size, size);
      } else {
        const k = Math.min(1, size / Math.max(img.width, img.height)); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      }
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', q));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('이미지를 읽지 못했어요')); };
    img.src = url;
  });
}
function parseJSONLoose(t, open = '{', close = '}') {
  t = String(t).replace(/```(?:json)?/gi, '');
  const a = t.indexOf(open), b = t.lastIndexOf(close);
  if (a < 0 || b <= a) throw new Error('AI 응답에서 결과를 찾지 못했어요. 다시 시도해 주세요.');
  return JSON.parse(t.slice(a, b + 1));
}

const I = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5M5 20h14"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
  bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M12 3a6 6 0 00-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0012 3z"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2V5z"/><path d="M4 19a2 2 0 012-2h13"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.5-6 8-6s7 2 8 6"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/></svg>',
};

// ================= 내비게이션 =================
function stopBgm() { if (S.audio) { S.audio.pause(); S.audio = null; } S.bgmChar = null; }
function go(view, params = {}) {
  if (view !== 'chat' && view !== 'phone') { S.ctxUser = null; }
  S.stack.push({ view: S.view, params: S.params });
  S.view = view; S.params = params; S.selMsg = null; S.editMsg = null; S.capture = null; S.chips = null;
  history.pushState({ d: S.stack.length }, '');
  render();
}
function navBack() { if (S.stack.length) history.back(); else { S.view = 'home'; S.params = {}; render(); } }
window.addEventListener('popstate', () => {
  if ($('.sheet-bg')) { closeSheet(); history.pushState({ d: S.stack.length }, ''); return; } // 시트가 열려 있으면 시트만 닫기
  if ($('.fulled')) { $$('.fulled').forEach(x => x.remove()); return; } // 전체 화면 편집 닫기
  if (S.capture) { S.capture = null; renderChat($('#main')); return; } // 캡처 모드만 종료
  const p = S.stack.pop();
  if (p) { S.view = p.view; S.params = p.params; } else { S.view = 'home'; S.params = {}; }
  if (S.view !== 'chat' && S.view !== 'phone') S.ctxUser = null;
  if (S.view === 'home') stopBgm();
  S.selMsg = null; S.editMsg = null; S.capture = null; S.chips = null; render();
});

// ================= 렌더 =================
function render() {
  document.body.classList.toggle('at-home', S.view === 'home');
  renderSide(); renderMain();
}
function lastMsgOf(charId) {
  const cs = S.chats.filter(c => c.charId === charId).sort((a, b) => b.updatedAt - a.updatedAt);
  const m = cs[0]?.messages.at(-1); return m ? { text: m.swipes[m.sel], t: cs[0].updatedAt } : null;
}
function renderSide() {
  const cur = S.view === 'chat' ? curChat()?.charId : null;
  const chars = [...S.chars].sort((a, b) => (lastMsgOf(b.id)?.t || b.createdAt || 0) - (lastMsgOf(a.id)?.t || a.createdAt || 0));
  const p = persona();
  $('#side').innerHTML = `
  <div class="bar"><h1>민트챗</h1>
    <button class="ib" data-act="toggleDark" title="라이트/다크 전환" aria-label="라이트/다크 전환">${appDark() ? '☀️' : '🌙'}</button>
    <button class="ib" data-act="importChar" title="캐릭터 카드 가져오기 (PNG/JSON)" aria-label="캐릭터 가져오기">${I.upload}</button>
    <button class="ib" data-act="newChar" title="새 캐릭터" aria-label="새 캐릭터">${I.plus}</button></div>
  <div class="scroll">
    <button class="persona-chip" data-act="nav" data-v="personas">${avatar(p || { name: '나' }, 'sm')}<span class="grow">지금 나는 <b>${esc(userName())}</b></span><span class="muted">페르소나 변경</span></button>
    <div class="sec">캐릭터</div>
    <div class="list">${chars.length ? chars.map(c => { const l = lastMsgOf(c.id); return `
      <button class="item ${cur === c.id ? 'on' : ''}" data-act="openChar" data-id="${c.id}">${avatar(c)}
        <div class="tx"><div class="t">${esc(c.name)}${worldById(c.worldId) ? ` <span class="wtag">${esc(worldById(c.worldId).name)}</span>` : ''}</div><div class="s">${esc(l ? sub(bodyOf(l.text), c).replace(/\*/g, '').replace(/\s+/g, ' ') : (c.tagline || '대화를 시작해 보세요'))}</div></div></button>`; }).join('')
      : `<div class="empty"><div class="big">🫧</div>아직 캐릭터가 없어요.<br><br><button class="btn" data-act="newChar">${I.plus} 첫 캐릭터 만들기</button><br><br><span class="muted">SillyTavern 등에서 쓰던 PNG/JSON 캐릭터 카드도 가져올 수 있어요.</span></div>`}</div>
  </div>
  <div class="navrow five">
    <button data-act="nav" data-v="worlds"><span class="nv-ic">🌍</span>세계관</button>
    <button data-act="nav" data-v="lores">${I.book}로어북</button>
    <button data-act="nav" data-v="notes">${I.note}유저노트</button>
    <button data-act="nav" data-v="personas">${I.user}페르소나</button>
    <button data-act="nav" data-v="settings">${I.gear}설정</button>
  </div>`;
}
function bar(title, right = '', backBtn = true) {
  return `<div class="bar">${backBtn ? `<button class="ib" data-act="back" aria-label="뒤로">${I.back}</button>` : ''}<h2>${title}</h2>${right}</div>`;
}
const VIEWS = {};
function shortModel() { const id = (S.settings.models[S.settings.provider] || '').replace(/^models\//, '').replace(/^[^/]+\//, ''); return id ? (id.length > 16 ? id.slice(0, 15) + '…' : id) : '모델 없음'; }
function rememberModel(prov, id) { if (!id) return; const r = (S.settings.recentModels ||= []).filter(x => !(x.p === prov && x.id === id)); r.unshift({ p: prov, id }); S.settings.recentModels = r.slice(0, 8); }
function findRun(q) {
  const chat = curChat(), ch = charById(chat.charId); q = (q || '').trim(); S.find.q = q;
  S.find.hits = q ? chat.messages.filter(m => sub(m.swipes[m.sel] || '', ch).toLowerCase().includes(q.toLowerCase())).map(m => m.id).reverse() : []; S.find.i = 0;
  findShow();
}
function findShow() {
  $$('.m.hit').forEach(e => e.classList.remove('hit', 'flash'));
  const n = $('#findN'); if (n) n.textContent = S.find.hits.length ? `${S.find.i + 1}/${S.find.hits.length}` : S.find.q ? '0건' : '';
  S.find.hits.forEach(id => document.getElementById('m-' + id)?.classList.add('hit'));
  const el = document.getElementById('m-' + S.find.hits[S.find.i]); if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); }
}
function timelinesSheet() {
  const chat = curChat(), ch = charById(chat.charId), cs = S.chats.filter(c => c.charId === ch.id).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  sheet('시간선', `<div class="pad tl-list"><button class="btn sub" style="width:100%" data-act="tlNew">＋ 새 시간선 시작</button>
    ${cs.map(c => { const last = c.messages.at(-1), turns = c.messages.filter(m => m.role === 'user').length; return `<div class="tl ${c.id === chat.id ? 'on' : ''}"><button class="tl-main" data-act="tlOpen" data-id="${c.id}"><b>${esc(c.title)}${c.id === chat.id ? ' <span class="tl-now">지금</span>' : ''}</b><small>${turns}턴 · 메시지 ${c.messages.length}개 · ${fmtDate(c.updatedAt || c.createdAt)}</small><small class="tl-last">${esc(last ? sub(bodyOf(last.swipes[last.sel]), ch).replace(/[*"]/g, '').slice(0, 70) : '')}</small></button>
      <div class="tl-acts"><button class="ib" data-act="renameChat" data-id="${c.id}" aria-label="이름 변경">✎</button><button class="ib" data-act="exportChat" data-id="${c.id}" aria-label="내보내기">⇩</button>${c.id === chat.id ? '' : `<button class="ib" data-act="tlDel" data-id="${c.id}" aria-label="삭제">🗑</button>`}</div></div>`; }).join('')}</div>`, 'wide');
}
function renderMain() {
  const m = $('#main');
  if (S.view === 'home') {
    const hasKey = (S.settings.keys[S.settings.provider] || S.settings.provider === 'custom') && S.settings.models[S.settings.provider];
    m.innerHTML = `<div class="welcome"><div style="font-size:44px">🫧</div><b style="color:var(--ink)">왼쪽에서 캐릭터를 골라 대화를 시작하세요</b>
      ${hasKey ? '' : '<span>먼저 설정에서 API 키와 모델을 입력해야 답변이 생성돼요.</span><button class="btn" data-act="nav" data-v="settings">설정 열기</button>'}</div>`;
    return;
  }
  (VIEWS[S.view] || (() => navBack()))(m);
  if (S.view === 'char') { growIntroTA(m); const v = $('.ie-view', m); if (v && S.params.draft) { const live = S.params.id && charById(S.params.id); applyLook(v, { ...S.params.draft, look: live ? live.look : S.params.draft.look }); } }
}

// ================= 채팅 화면 =================
VIEWS.chat = m => { renderChat(m); const c = curChat(); if (c?.needStatusFill && !S.gen) fillIntroStatus(c); };
function applyLook(el, ch) {
  const L = lookOf(ch);
  el.style.setProperty('--u-bub', L.uBub); el.style.setProperty('--c-bub', L.cBub); el.style.setProperty('--txt', L.txt);
  el.style.setProperty('--narr', L.narr); el.style.setProperty('--dial', L.dial); el.style.setProperty('--chat-fs', L.fs + 'px');
  const sp = (k, v) => v ? el.style.setProperty(k, v) : el.style.removeProperty(k);
  sp('--act', L.act); sp('--u-dial', L.uDial); sp('--u-act', L.uAct);
  loadFont(L.font); el.style.setProperty('--chat-ff', (FONTS[L.font] || FONTS.pretendard)[1]);
  el.style.setProperty('--chat-lh', L.lh); el.style.setProperty('--chat-pg', L.pg + 'px'); el.style.setProperty('--chat-ls', (L.ls / 100) + 'em'); el.style.setProperty('--chat-pad', L.pad + 'px');
  el.classList.toggle('wrap-char', L.wrap === 'char'); el.classList.toggle('al-just', L.align === 'justify'); el.classList.toggle('blk-split', L.block === 'split'); el.classList.toggle('no-img', L.showImg === false);
  el.style.background = L.bgImg ? `linear-gradient(rgba(0,0,0,${L.dim}),rgba(0,0,0,${L.dim})), url("${L.bgImg}") center/cover` : L.bg;
  const dark = L.bgImg || isDark(L.bg);
  el.classList.toggle('on-dark', !!dark);
  const box = $('#msgs', el); if (box) box.className = 'msgs theme-' + L.theme;
  el.classList.toggle('cinema', L.theme === 'cinema');
  if (L.theme === 'cinema') { if (L.dial === DEFAULT_LOOK.dial) el.style.setProperty('--dial', '#FFFFFF'); if (L.narr === DEFAULT_LOOK.narr) el.style.setProperty('--narr', '#D8D8E2'); }
  if (L.theme === 'cinema' && !L.bgImg) { const im = ch?.avatar; el.style.background = im ? `linear-gradient(rgba(10,10,16,.55),rgba(10,10,16,.88) 60%), url("${im}") center top/cover fixed` : '#121218'; el.classList.add('on-dark'); }
}
function isDark(hex) { const h = String(hex || '').replace('#', ''); if (h.length < 6) return false; const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); return (r * 299 + g * 587 + b * 114) / 1000 < 110; }

function renderChat(m) {
  const chat = curChat(); if (!chat) { navBack(); return; }
  const ch = charById(chat.charId);
  S.ctxUser = chat.userProfile || null;
  if (S.find && S.find.chatId !== chat.id) S.find = null;
  if (S.bgmChar && S.bgmChar !== ch.id) stopBgm();
  const cap = S.capture;
  const head = cap
    ? bar(`${cap.ids.size}개 선택됨`, `<button class="btn sm ghost" data-act="capAll">전체</button><button class="btn sm" data-act="capNext" ${cap.ids.size ? '' : 'disabled'}>다음</button>`)
    : bar(`<span class="row" style="flex-wrap:nowrap;gap:10px;cursor:pointer" data-act="editChar" data-id="${ch.id}">${avatar(ch, 'sm')}<span style="overflow:hidden;text-overflow:ellipsis">${esc(ch.name)}</span></span>`,
      `<button class="mdl" data-act="modelQuick" title="모델 바꾸기"><i></i>${esc(shortModel())}</button><button class="ib" data-act="findOpen" aria-label="대화 검색">🔍</button>${ch.bgm?.data ? `<button class="ib" data-act="bgm" aria-label="배경음악" title="배경음악">${S.bgmChar === ch.id ? '⏸' : '🎵'}</button>` : ''}<button class="ib" data-act="chatMenu" aria-label="대화 메뉴">${I.more}</button>`);
  m.innerHTML = `${head}${S.find && !cap ? `<div class="findbar"><input id="findQ" type="search" placeholder="대화에서 찾기" value="${esc(S.find.q)}" aria-label="대화에서 찾기"><span class="muted" id="findN">${S.find.hits.length ? `${S.find.i + 1}/${S.find.hits.length}` : S.find.q ? '0건' : ''}</span><button class="ib" data-act="findStep" data-d="-1" aria-label="이전 결과">↑</button><button class="ib" data-act="findStep" data-d="1" aria-label="다음 결과">↓</button><button class="ib" data-act="findClose" aria-label="검색 닫기">✕</button></div>` : ''}
  <div class="scroll chatbg" id="chatScroll"><div class="msgs" id="msgs"></div></div>
  ${cap ? '<div class="composer"><div class="muted" style="text-align:center">캡처할 메시지를 눌러 고르세요</div></div>' : `<div class="composer rfc">
    <div class="chips" id="chips"></div>
    <div class="in">
      <textarea id="inp" rows="1" placeholder="메시지를 입력해주세요"></textarea>
      <button class="send ${S.gen ? 'stop' : ''}" id="sendBtn" data-act="${S.gen ? 'stop' : 'send'}" aria-label="${S.gen ? '생성 중지' : '보내기'}">${S.gen ? I.stop : I.send}</button>
    </div>
    <div class="cbar">
      <button class="cpill" data-act="profilePick">${avatar(userObj(), 'xs')}${esc(userName())}</button>
      <button class="cpill" data-act="toolsSheet">⚏ 도구${chat.choiceMode ? ' <span class="cdot"></span>' : ''}</button><button class="cic" data-act="contSheet" aria-label="이어서 진행" title="이어서 진행">⏭</button><button class="cic" data-act="autoReply" aria-label="자동 응답" title="자동 응답 (내 대사 대신 쓰기)">✨</button>
      <span class="grow"></span>
      <button class="cic" data-act="chatSettings" aria-label="채팅 설정" title="채팅 설정">⚙</button>
      <button class="cic" data-act="infoSheet" aria-label="정보" title="정보 · 기억">ⓘ</button>
      <button class="cic" data-act="inpIns" data-v="/" aria-label="단축어" title="단축어">/</button>
      <button class="cic" data-act="inpIns" data-v="*" aria-label="행동 지문 별표" title="*행동* 넣기">✳</button>
    </div></div>`}`;
  applyLook($('#chatScroll'), ch);
  renderMsgs(true); renderChips();
}
function renderMsgs(scroll) {
  const chat = curChat(); const box = $('#msgs'); if (!chat || !box) return;
  const ch = charById(chat.charId); const p = persona(); const cap = S.capture;
  const lastIdx = chat.messages.length - 1; const rf = rfMode(ch);
  box.innerHTML = chat.messages.map((msg, i) => {
    const isA = msg.role === 'assistant', who = isA ? ch : userObj();
    const raw = msg.swipes[msg.sel] ?? '';
    let { body, status } = isA ? splitStatus(raw) : { body: raw, status: null };
    if (isA && (msg.kind === 'char' || (!msg.kind && i < (chat.introN || 0) && !/^\s*<img:/.test(body)))) body = quoteDialog(body);
    const typing = S.gen && S.gen.msgId === msg.id;
    const ooc = !isA && /^\s*\(OOC/i.test(body);
    let bodyHTML;
    if (S.editMsg === msg.id) {
      bodyHTML = `<div class="editbox"><textarea id="editTa" rows="7">${escT(raw)}</textarea>
        <div class="acts" style="margin-top:6px"><button data-act="saveEdit" data-id="${msg.id}">저장</button><button data-act="cancelEdit">취소</button></div></div>`;
    } else {
      const rfA = rf && isA;
      bodyHTML = `<div class="${rfA ? 'rf-body' : 'bub'} ${typing ? 'typing' : ''} ${ooc ? 'ooc' : ''}" id="b-${msg.id}" data-act="${cap ? 'capToggle' : 'selMsg'}" data-id="${msg.id}">${(rfA ? riffinHTML(sub(msg.kind === 'narr' ? `*${body}*` : body, ch), ch) : isA ? fmtRich(sub(body, ch), ch) : fmt(sub(body, ch))) || (typing ? '' : '<span class="muted">(빈 메시지)</span>')}</div>`
        + `<div id="st-${msg.id}">${typing ? '' : statusHTML(status, ch)}</div>`;
    }
    let tools = '';
    if (!cap && !S.gen && isA && i === lastIdx) {
      tools = `<button data-act="capStart" data-id="${msg.id}" aria-label="캡처" title="캡처">📷</button><span class="grow"></span>`
        + (i > 0 ? `<button data-act="regenSheet" aria-label="재생성" title="재생성">↻</button>` : '')
        + (msg.swipes.length > 1 ? `<span class="swipe"><button data-act="swipe" data-d="-1" aria-label="이전 답변">‹</button>${msg.sel + 1}/${msg.swipes.length}<button data-act="swipe" data-d="1" aria-label="다른 답변">›</button></span>` : '')
        + `<button data-act="msgMenu" data-id="${msg.id}" aria-label="메시지 메뉴">⋮</button>`;
    }
    const meta = isA && !typing ? metaLine(status) : '';
    if (meta) bodyHTML = bodyHTML.replace(`<div id="st-${msg.id}">`, `${meta}<div id="st-${msg.id}">`);
    if (msg.bookmark) bodyHTML = `<div class="bm-tag" data-act="bmSheet" data-id="${msg.id}">🔖 ${esc(msg.bookmark.memo || '북마크')}</div>` + bodyHTML;
    const picked = cap && cap.ids.has(msg.id);
    if (isA && !typing && S.settings.showUsage !== false && msg.usage?.[msg.sel]) bodyHTML += usageLine(msg.usage[msg.sel]);
    if (tools) tools = `<div class="acts rfa">${tools}</div>`;
    if (rf && isA) return `<div id="m-${msg.id}" class="m rf ${S.selMsg === msg.id ? 'sel' : ''} ${picked ? 'picked' : ''} ${cap ? 'capmode' : ''}"><div class="body">${bodyHTML}${tools}</div>${cap ? `<span class="pick">${picked ? '✓' : ''}</span>` : ''}</div>`;
    if (msg.kind === 'narr') return `<div class="m narr ${picked ? 'picked' : ''} ${cap ? 'capmode' : ''}"><div class="body">${bodyHTML}${tools}</div></div>`;
    return `<div id="m-${msg.id}" class="m ${msg.role} ${picked ? 'picked' : ''} ${cap ? 'capmode' : ''}">${avatar(who, 'sm')}<div class="body"><div class="name">${esc(who.name)}</div>${bodyHTML}${tools}</div>${cap ? `<span class="pick">${picked ? '✓' : ''}</span>` : ''}</div>`;
  }).join('') + (!cap && !S.gen && chat.messages.at(-1)?.role === 'user' ? `<div class="retry"><button class="btn sub sm" data-act="send">↻ 답변 생성</button></div>` : '')
    + (!chat.messages.length ? `<div class="empty">첫 메시지가 없는 캐릭터예요. 먼저 말을 걸어보세요.</div>` : '');
  if (scroll) { const sc = $('#chatScroll'); sc.scrollTop = sc.scrollHeight; }
  if (S.editMsg) $('#editTa')?.focus();
}
function renderChips() {
  const el = $('#chips'); if (!el) return;
  const chat = curChat(); const ch = chat && charById(chat.charId);
  const inp = $('#inp')?.value || '';
  let html = '';
  if (S.auto && !inp.startsWith('/')) {
    el.innerHTML = S.auto.loading ? `<div class="autoc">${loading('대사를 떠올리는 중')}</div>` : `<div class="autoc"><div class="autoc-t">${fmt(sub(S.auto.text, ch))}</div><div class="autoc-a"><button class="ib" data-act="autoUse" aria-label="입력창에 넣고 고치기" title="고쳐서 보내기">✎</button><button class="ib" data-act="autoReply" aria-label="다시 쓰기" title="다시 쓰기">↻</button><button class="ib" data-act="autoSend" aria-label="바로 보내기" title="바로 보내기">➜</button><button class="ib" data-act="autoClose" aria-label="닫기">✕</button></div></div>`;
    el.classList.add('on', 'col'); return;
  }
  if (inp.startsWith('/') && !inp.includes(' ') && !inp.includes('\n')) {
    const q = inp.toLowerCase();
    const list = [...BUILTIN_CMDS, ...(ch?.shortcuts || []), ...shortcuts()].filter(s => s.cmd && s.cmd.toLowerCase().startsWith(q));
    html = list.map(s => `<button class="chip cmd" data-act="pickCmd" data-v="${esc(s.cmd)}"><b>${esc(s.cmd)}</b> <span>${esc(sub(s.text, ch)).slice(0, 40)}</span></button>`).join('');
  } else if (S.chips?.loading) html = `<span class="chip ghost">${loading(chat?.choiceMode ? '선택지 만드는 중' : '추천 답변 만드는 중')}</span>`;
  else if (S.chips?.list && chat?.choiceMode && !S.chips.start) {
    el.innerHTML = `<div class="choices">${S.chips.list.map((t, i) => `<div class="choice"><button class="ch-t" data-act="sendChoice" data-i="${i}">${fmt(sub(t, ch))}</button><button class="ch-e" data-act="useChip" data-i="${i}" aria-label="고쳐서 보내기">✎</button></div>`).join('')}
      <div class="ch-foot"><button class="lnk" data-act="suggest">↻ 선택지 재생성</button><button class="lnk" data-act="closeChips">닫기</button></div></div>`;
    el.classList.add('on', 'col'); return;
  }
  else if (S.chips?.list) html = S.chips.list.map((t, i) => `<button class="chip" data-act="useChip" data-i="${i}">${esc(t)}</button>`).join('') + `<button class="chip ghost" data-act="closeChips" aria-label="닫기">✕</button>`;
  else if (chat && ch && chat.messages.length <= (chat.introN ?? 1) && !S.gen && !inp.trim()) {
    const sc = String(chat.startChoices ?? ch.startChoices ?? '').split('\n').map(s => s.trim()).filter(Boolean);
    if (sc.length) { S.chips = { list: sc, start: true }; html = sc.map((t, i) => `<button class="chip" data-act="useChip" data-i="${i}">${esc(sub(t, ch))}</button>`).join(''); }
  }
  el.innerHTML = html; el.classList.toggle('on', !!html); el.classList.remove('col');
}
function setSendBtn() {
  const b = $('#sendBtn'); if (!b) return;
  b.className = 'send' + (S.gen ? ' stop' : ''); b.dataset.act = S.gen ? 'stop' : 'send'; b.innerHTML = S.gen ? I.stop : I.send;
  b.setAttribute('aria-label', S.gen ? '생성 중지' : '보내기');
}
async function saveChat(chat) { chat.updatedAt = Date.now(); await put('chats', chat); }

// ---------- 인트로 / 새 대화 ----------
function introsOf(ch) {
  if (Array.isArray(ch.intros) && ch.intros.length) return ch.intros;
  const greets = [ch.firstMes, ...String(ch.altGreetings || '').split(/^\s*---\s*$/m)].map(s => (s || '').trim()).filter(Boolean);
  return greets.map((g, i) => ({ id: 'i' + i, title: i ? `인트로 ${i + 1}` : '기본 인트로', situation: '', mes: g }));
}
const INTRO_MAX = 10000;
const BLK = { char: '캐릭터', user: '플레이어', narr: '지문', img: '이미지' };
// 블록 → 예전 형식의 한 덩어리 첫 메시지 (미리보기·호환용)
// ---------- 인트로 편집기 (리핀식: 채팅처럼 한 줄씩 보내며 장면을 쌓음) ----------
const IE_MODES = [['chat', '대화'], ['script', '대본'], ['novel', '소설']];
const curIntro = ch => { const i = Math.min(S.params.ieIdx || 0, ch.intros.length - 1); S.params.ieIdx = i; return ch.intros[i]; };
const speakerOf = (ch, b) => b.who && b.who !== 'main' ? (ch.cast || []).find(c => c.id === b.who) || { name: '(지워진 인물)' } : ch;
function ieBlockHTML(ch, b, mode) {
  const sel = S.params.ieEdit === b.id ? ' editing' : S.params.ieAfter === b.id ? ' after' : '';
  const open = `<div class="ie-b${sel}" data-act="ieBlk" data-b="${b.id}">`;
  const q = t => /["“”「『]/.test(t) ? t : `"${t}"`;
  const txt = t => fmt(sub(t || '', ch));
  if (b.type === 'img') { const g = (ch.images || []).find(x => x.tag === b.tag); return open + (g ? `<img class="ie-img" src="${esc(g.img)}" alt="">` : '<p class="muted">(이미지 없음)</p>') + '</div>'; }
  if (b.type === 'narr') return open + `<p class="ie-narr">${txt(b.text)}</p></div>`;
  const who = b.type === 'user' ? userObj() : speakerOf(ch, b);
  if (mode === 'script') return open + `<p class="ie-script"><b>${esc(who.name)}</b><span class="sep">|</span>${txt(b.text)}</p></div>`;
  if (mode === 'novel') return open + `<p class="ie-novel">${txt(q(b.text))}</p></div>`;
  return open + `<div class="ie-msg ${b.type === 'user' ? 'me' : ''}">${b.type === 'user' ? '' : avatar(who, 'sm')}<div><div class="ie-name">${esc(who.name)}</div><div class="ie-bub">${txt(b.text)}</div></div></div></div>`;
}
function introEditorHTML(ch) {
  const it = curIntro(ch), mode = ch.introView || 'chat', cfg = ch.statusCfg || {};
  const who = S.params.ieWho || 'main', cast = ch.cast || [];
  const fields = [...(cfg.bg || []).map(f => ['bg', f]), ...(cfg.chars || []).map(f => ['ch', f])].filter(([, f]) => f.name);
  const choices = it.startChoices ?? (S.params.ieIdx ? '' : ch.startChoices || '');
  const nCh = String(choices).split('\n').filter(x => x.trim()).length;
  const editing = S.params.ieEdit && it.blocks.find(b => b.id === S.params.ieEdit);
  return `<div class="ie">
    <div class="ie-tabs">${ch.intros.map((x, i) => `<button class="ie-chip ${x === it ? 'on' : ''}" data-act="${x === it ? 'ieRename' : 'ieSel'}" data-i="${i}">${esc(x.title || `인트로 ${i + 1}`)}${x === it ? ' ✎' : ''}</button>`).join('')}<button class="ie-chip add" data-act="addIntro" aria-label="인트로 추가">＋</button><span class="grow"></span><button class="ib" data-act="ieGear" aria-label="인트로 설정">⚙</button></div>
    <details class="ie-sec"${ch.scenario ? '' : ''}><summary>공통 상황 / 시나리오 <span class="muted">${ch.scenario?.trim() ? '작성함' : '비어 있음'}</span></summary>${fieldHTML(ch)(CHAR_FIELDS.find(f => f[0] === 'scenario'))}</details>
    <div class="ie-view chatbg">${it.blocks.filter(b => (b.text || '').trim() || b.type === 'img').map(b => ieBlockHTML(ch, b, mode)).join('') || '<div class="ie-empty">아래 입력창에서 캐릭터 대사, 나레이션, 유저 대사를 한 줄씩 보내 첫 장면을 만들어 보세요.</div>'}</div>
    <details class="ie-sec" ${S.params.ieOpen === 'st' ? 'open' : ''} data-sec="st"><summary>상태창 <span class="muted">${ch.statusOn ? (cfg.showInIntro ? '인트로에 표시' : '인트로에 표시 안 함') : '사용 안 함'}</span></summary>
      ${ch.statusOn ? `${fields.length ? `<p class="hint" style="margin:0 0 8px">이 인트로로 시작할 때의 처음 값이에요. 비워 두면 상태창 탭의 처음 값을 쓰고, 그래도 빈 칸은 대화를 열 때 AI가 채워요.</p>
        ${fields.map(([g, f]) => `<div class="ie-st"><span>${esc(f.icon || '')} ${esc(f.name)}</span><input type="text" class="is-init" data-k="${g}:${esc(f.name)}" value="${esc(it.statusInit?.[`${g}:${f.name}`] || '')}" placeholder="${esc(f.init || (f.type === 'gauge' ? '예: 30%' : ''))}"></div>`).join('')}
        <button class="btn sub" style="width:100%;margin-top:8px" data-act="ieStatusAi">✨ 이 인트로에 맞춰 AI로 채우기</button>` : '<p class="hint">상태창 탭에서 항목을 먼저 추가해 주세요.</p>'}` : '<p class="hint" style="margin:0">상태창 탭에서 ‘상태창 사용’을 켜면 여기서 이 인트로의 처음 값을 정할 수 있어요.</p>'}
      <button class="lnk" data-act="charTab" data-v="상태창">상태창 탭으로 이동 ›</button></details>
    <details class="ie-sec" ${S.params.ieOpen === 'sc' ? 'open' : ''} data-sec="sc"><summary>시작 선택지 <span class="muted">${nCh ? `${nCh}개` : '사용 안 함'}</span></summary>
      <textarea id="i-choices" rows="3" placeholder="한 줄에 하나씩. 이 인트로로 시작할 때 버튼으로 보여요.">${escT(choices)}</textarea><span class="hint">예: *모른 척 지나간다* / "오랜만이야." / 우산을 씌워준다</span></details>
    <div class="ie-comp">
      <div class="ie-who">${[['main', ch.name || '캐릭터', ch], ...cast.filter(c => c.name).map(c => [c.id, c.name, c])].map(([id, n, o]) => `<button class="ie-pick ${who === id ? 'on' : ''}" data-act="ieWho" data-v="${id}">${avatar(o, 'xs')}${esc(n)}</button>`).join('')}</div>
      <div class="ie-who2"><button class="${who === 'narr' ? 'on' : ''}" data-act="ieWho" data-v="narr">나레이션</button><button class="${who === 'user' ? 'on' : ''}" data-act="ieWho" data-v="user">유저</button></div>
      ${editing ? `<div class="ie-editing">✏️ 말풍선 수정 중 <button class="lnk" data-act="ieCancel">취소</button></div>` : S.params.ieAfter ? `<div class="ie-editing">↳ 선택한 말풍선 아래에 넣는 중 <button class="lnk" data-act="ieCancel">취소</button></div>` : ''}
      <textarea id="ie-in" rows="2" placeholder="메시지를 입력해주세요">${escT(editing ? editing.text : '')}</textarea>
      <div class="ie-foot"><span class="ie-cnt" title="말풍선 ${it.blocks.length}개">${fmtN(introLen(it))}/${fmtN(INTRO_MAX)}</span>
        <span class="seg sm">${IE_MODES.map(([v, n]) => `<button class="${mode === v ? 'on' : ''}" data-act="ieMode" data-v="${v}">${n}</button>`).join('')}</span><span class="grow"></span>
        <button class="ie-tool" data-act="ieIns" data-v="{{user}}">{{user}}</button><button class="ie-tool" data-act="ieIns" data-v="*">✳</button><button class="ie-tool" data-act="ieImg" aria-label="이미지">🖼</button>
        <button class="ie-send" data-act="ieSend" aria-label="${editing ? '수정 완료' : '보내기'}">${editing ? '✓' : I.send}</button></div>
    </div></div>`;
}
const introLen = it => (it.blocks || []).reduce((n, b) => n + String(b.text || '').length, 0);
function introBlockHTML(it, b, bi, ch) {
  const g = b.type === 'img' && (ch.images || []).find(x => x.tag === b.tag);
  const ph = b.type === 'user' ? '{{user}}의 대사나 행동' : b.type === 'narr' ? '상황 묘사, 배경 서술' : `${ch.name || '캐릭터'}의 대사와 행동 (*행동* "대사")`;
  return `<div class="iblk t-${b.type}" data-bid="${b.id}" data-t="${b.type}" data-tag="${esc(b.tag || '')}">
    <div class="iblk-h"><span class="iblk-t">${BLK[b.type]}</span>${b.type !== 'img' ? ['char', 'user', 'narr'].filter(t => t !== b.type).map(t => `<button class="lnk" data-act="iblkType" data-id="${it.id}" data-b="${b.id}" data-t="${t}">${BLK[t]}로</button>`).join('') : ''}
      <span class="grow"></span><button class="ib" data-act="iblkInsMenu" data-id="${it.id}" data-b="${b.id}" aria-label="이 아래에 블록 넣기">＋</button><button class="ib" data-act="iblkMove" data-id="${it.id}" data-b="${b.id}" data-d="-1" aria-label="위로" ${bi ? '' : 'disabled'}>↑</button><button class="ib" data-act="iblkMove" data-id="${it.id}" data-b="${b.id}" data-d="1" aria-label="아래로">↓</button><button class="ib" data-act="iblkDel" data-id="${it.id}" data-b="${b.id}" aria-label="삭제">✕</button></div>
    ${b.type === 'img' ? (g ? `<img class="iblk-img" src="${esc(g.img)}" alt="">` : `<button class="btn ghost sm" data-act="iblkImg" data-id="${it.id}" data-b="${b.id}">이미지 고르기</button>`) : `<textarea class="iblk-ta" rows="${b.type === 'narr' ? 3 : 4}" placeholder="${esc(ph)}">${escT(b.text || '')}</textarea>`}</div>`;
}
// 인트로의 캐릭터 대사 블록: 따옴표 없이 쓴 말도 대사로 보이게 (별표 행동은 그대로)
function quoteDialog(text) {
  return String(text || '').split('\n').map(line => {
    if (!line.trim() || /["“”「」『』]/.test(line) || /^\s*</.test(line) || /^[^|\n*"]{1,30}\s\|\s/.test(line)) return line;
    return line.split(/(\*[^*]*\*)/).map(seg => seg.startsWith('*') || !seg.trim() ? seg : seg.replace(/^(\s*)(.*?)(\s*)$/, '$1"$2"$3')).join('');
  }).join('\n');
}
function blocksToMes(blocks) {
  return (blocks || []).filter(b => b.type === 'char' || b.type === 'narr').map(b => b.type === 'char' && b.who && b.who !== 'main' && b.whoName ? String(b.text || '').split('\n').map(l => l.trim() ? `${b.whoName} | ${l}` : '').join('\n') : b.type === 'narr' ? String(b.text || '').split('\n').map(l => l.trim() ? `*${l.trim().replace(/^\*|\*$/g, '')}*` : '').join('\n') : b.text || '').filter(t => t.trim()).join('\n\n');
}
function introMessages(ch, intro) {
  const st = ch.statusOn && statusCfgOf(ch).showInIntro ? statusBlockFrom(ch, intro?.statusInit) : '';
  let msgs;
  if (intro?.blocks?.some(b => (b.text || '').trim() || (b.type === 'img' && b.tag))) {
    msgs = intro.blocks.filter(b => (b.text || '').trim() || (b.type === 'img' && b.tag)).map((b, i) => ({
      id: uid(), role: b.type === 'user' ? 'user' : 'assistant', kind: b.type === 'narr' ? 'narr' : b.type === 'char' && (!b.who || b.who === 'main') ? 'char' : undefined,
      swipes: [b.type === 'img' ? `<img:${b.tag}>` : b.type === 'char' && b.who && b.who !== 'main' ? String(b.text).trim().split('\n').map(l => l.trim() ? `${speakerOf(ch, b).name} | ${l}` : l).join('\n') : String(b.text).trim()], sel: 0, t: Date.now() + i }));
  } else msgs = intro?.mes?.trim() ? [{ id: uid(), role: 'assistant', swipes: [intro.mes.trim()], sel: 0, t: Date.now() }] : [];
  const lastA = [...msgs].reverse().find(m => m.role === 'assistant'); // 상태창은 인트로의 맨 마지막 말풍선 아래에
  if (st && lastA) lastA.swipes[0] += st;
  return msgs;
}
function makeChat(ch, introIdx = 0) {
  const c = makeChat0(ch, introIdx); c.introN = c.messages.length; return c;
}
function makeChat0(ch, introIdx) {
  const intro = introsOf(ch)[introIdx];
  return { id: uid(), charId: ch.id, title: `${fmtDate(Date.now())} ${intro?.title && introsOf(ch).length > 1 ? intro.title : '대화'}`, createdAt: Date.now(), updatedAt: Date.now(),
    situation: intro?.situation || '', memory: { summary: '', events: [], upto: 0 }, messages: introMessages(ch, intro),
    introN: 0, startChoices: intro?.startChoices ?? undefined, keepSt: intro?.statusInit && Object.keys(intro.statusInit).length ? intro.statusInit : undefined,
    needStatusFill: !!(ch.statusOn && statusCfgOf(ch).showInIntro && ch.statusAutoFill !== false && [...(statusCfgOf(ch).bg || []).map(f => ['bg', f]), ...(statusCfgOf(ch).chars || []).map(f => ['ch', f])].some(([g, f]) => !intro?.statusInit?.[`${g}:${f.name}`] && !f.init?.trim())) || undefined };
}
async function startNewChat(ch, replace) {
  const intros = introsOf(ch);
  if (intros.length > 1) {
    sheet('어떤 이야기로 시작할까요?', `<div class="list">${intros.map((it, i) => `<button class="item" data-act="pickIntro" data-id="${ch.id}" data-i="${i}" data-r="${replace ? 1 : ''}"><div class="tx"><div class="t">${esc(it.title || `인트로 ${i + 1}`)}</div><div class="s">${esc(sub(it.situation || it.mes, ch).replace(/\*/g, ''))}</div></div></button>`).join('')}</div>`);
    return;
  }
  await createChat(ch, 0, replace);
}
async function createChat(ch, idx, replace) {
  const c = makeChat(ch, idx); S.chats.push(c); await saveChat(c);
  if (replace) { S.params = { chatId: c.id }; S.chips = null; render(); } else go('chat', { chatId: c.id });
  askUserProfile(ch, c);
}
function askUserProfile(ch, c) {
  const ps = (ch.userProfiles || []).filter(x => x.name?.trim());
  if (!ps.length) return;
  sheet('어떤 나로 시작할까요?', `<div class="list">${ps.map(x => `<button class="item" data-act="pickProfile" data-c="${c.id}" data-id="${x.id}">${avatar(x, 'sm')}<div class="tx"><div class="t">${esc(x.name)}</div><div class="s">${esc(x.desc || '')}</div></div></button>`).join('')}<button class="item" data-act="pickProfile" data-c="${c.id}" data-id="">${avatar(persona() || { name: '나' }, 'sm')}<div class="tx"><div class="t">내 페르소나 그대로 (${esc(persona()?.name || '나')})</div></div></button></div>`);
}

// ---------- 전송 / 생성 ----------
function expandShortcut(text, ch) {
  const m = text.match(/^(\/\S+)\s*([\s\S]*)$/); if (!m) return { text };
  const cmd = m[1];
  if (cmd === '/요약') return { builtin: 'summary' };
  const sc = [...(ch?.shortcuts || []), ...shortcuts()].find(s => s.cmd === cmd);
  if (!sc) return { text };
  return { text: sub(sc.text, ch) + (m[2].trim() ? '\n' + m[2].trim() : '') };
}
async function sendMessage() {
  if (S.gen) return;
  const chat = curChat(); if (!chat) return;
  const ch = charById(chat.charId);
  const ta = $('#inp'); let text = (ta?.value || '').trim();
  if (text) {
    const ex = expandShortcut(text, ch);
    if (ex.builtin === 'summary') { ta.value = ''; renderChips(); await summarize(chat, true); return; }
    text = ex.text;
    chat.messages.push({ id: uid(), role: 'user', swipes: [text], sel: 0, t: Date.now() }); ta.value = ''; ta.style.height = '';
  } else if (chat.messages.at(-1)?.role !== 'user') return;
  S.chips = null; S.auto = null;
  const am = { id: uid(), role: 'assistant', swipes: [''], sel: 0, t: Date.now() };
  chat.messages.push(am); await saveChat(chat);
  await generate(chat, am);
}
// ⏭ 이어서 진행 (유저 입력 없이 다음 장면)
const RG_PRESETS = [['기본', '↻', ''], ['캐릭터 설정 재확인', '👤', '캐릭터 설정(성격·말투·관계)을 다시 꼼꼼히 확인하고, 설정에서 벗어난 부분 없이 다시 써라.'], ['페르소나 재확인', '🙋', '{{user}}의 설정(이름·성별·외모·관계)을 다시 확인하고, 그와 어긋나는 묘사 없이 다시 써라.'], ['유저 노트 재확인', '📝', '유저노트에 적힌 지시를 하나하나 다시 확인하고 모두 지켜서 다시 써라.'], ['문체 재확인', '✍', '설정된 문체·시점·시제·응답 길이 규칙을 다시 확인하고 그대로 지켜서 다시 써라.']];
const CONT_PRESETS = [['기본', '➡', '이전 대화 내용에 이어서 이야기 전개', ''], ['만남', '💞', '{{user}}와 캐릭터가 만나는 장면 연출', '{{user}}와 {{char}}가 마주치거나 다시 만나는 장면으로 이어간다.'], ['다음 날', '⏰', '시간을 다음 날로 점프', '시간을 다음 날로 건너뛰어 새 장면을 시작한다. 시간이 흘렀음을 묘사로 보여준다.'], ['일주일 뒤', '📅', '시간을 일주일 뒤로 점프', '시간을 일주일 뒤로 건너뛴다. 그동안 있었던 일을 짧게 암시한다.'], ['건너뛰기', '⏩', '지금 진행 중인 사건을 건너뛰어 진행', '현재 진행 중인 사건을 마무리된 것으로 넘기고 그다음 상황부터 이어간다.'], ['제3자 개입', '➕', '새로운 인물이 자연스럽게 등장', '새로운 인물(등장인물 목록에 있으면 그중에서)이 자연스럽게 끼어든다.'], ['해프닝', '❗', '가벼운 해프닝 발생', '분위기를 바꾸는 가벼운 해프닝이 일어난다.'], ['긴급상황', '🚨', '긴급하고 심각한 상황이나 사건 발생', '긴급하고 심각한 사건이 터져 긴장감이 높아진다.']];
async function continueStory(direction) {
  const chat = curChat(); if (!chat || S.gen) return;
  if (chat.messages.at(-1)?.role === 'user') return sendMessage();
  S.chips = null;
  const am = { id: uid(), role: 'assistant', swipes: [''], sel: 0, t: Date.now(), cont: true };
  chat.messages.push(am); await saveChat(chat);
  await generate(chat, am, direction);
}
// ✨ 자동 응답: 유저 대사 초안 한 개
async function autoReply() {
  const chat = curChat(); if (!chat || S.gen || S.auto?.loading) return; const ch = charById(chat.charId);
  S.auto = { loading: true }; renderChips();
  try {
    const p = buildPrompt(chat, chat.messages.length, true);
    const out = await complete(p.system + sub('\n\n[지금 할 일]\n이야기를 이어 쓰지 말고, {{user}}의 다음 메시지 하나만 쓴다.', ch),
      [...p.messages, { role: 'user', content: sub('(OOC: 지금 흐름에 어울리게 {{user}}가 보낼 다음 메시지 하나를 {{user}}의 입장에서 써줘. *행동*과 "대사"를 섞어 1~3문장. {{user}}의 설정과 말투를 따르고, 설명이나 따옴표 밖 군더더기 없이 메시지 본문만 출력.)', ch) }], 600);
    const t = out.trim().replace(/^```\w*\n?|```$/g, '').trim(); if (!t) throw new Error('자동 응답을 만들지 못했어요');
    S.auto = { text: t };
  } catch (e) { S.auto = null; toast(e.message, true); }
  renderChips();
}
async function regenerate(direction) {
  const chat = curChat(); const msg = chat?.messages.at(-1);
  if (!msg || msg.role !== 'assistant' || S.gen) return;
  msg.swipes.push(''); msg.sel = msg.swipes.length - 1;
  await generate(chat, msg, direction);
}
async function generate(chat, msg, direction) {
  const idx = chat.messages.indexOf(msg);
  const prompt = buildPrompt(chat, idx);
  if (msg.cont) prompt.messages.push({ role: 'user', content: sub('(OOC: {{user}}는 이번에 아무 말도 행동도 하지 않는다. {{user}}의 대사·행동을 지어내지 말고, 직전 장면에서 이야기를 자연스럽게 이어서 진행해줘.)', charById(chat.charId)) });
  if (direction?.trim()) prompt.dyn = (prompt.dyn ? prompt.dyn + '\n\n' : '') + `[이번 답변의 방향 — 반드시 반영]\n${sub(direction.trim(), charById(chat.charId))}`;
  const inner = innerOn(); if (inner) { prompt.dyn = (prompt.dyn ? prompt.dyn + '\n\n' : '') + innerGuide(chat, idx, charById(chat.charId)); prompt.maxTokens = (prompt.maxTokens || S.settings.maxTokens) + 700; }
  placeDyn(prompt);
  if (chat.choiceMode) S.chips = null;
  const ctrl = new AbortController();
  S.gen = { msgId: msg.id, ctrl }; S.selMsg = null;
  renderMsgs(true); setSendBtn(); renderChips();
  const sc = $('#chatScroll'); const ch = charById(chat.charId);
  let out = '';
  try {
    const LK = lookOf(ch), delay = Math.max(0, (10 - (LK.typing ?? 10)) * 7);
    const usage = {}, estIn = estPrompt(prompt);
    for await (const piece of streamChat(prompt, ctrl.signal, { maxTokens: prompt.maxTokens, think: S.settings.think, usage })) {
      out += piece; const sp = inner ? splitThought(out) : { body: out }; msg.swipes[msg.sel] = sp.body; if (delay && !sp.pending) await new Promise(r => setTimeout(r, delay));
      const el = $('#b-' + msg.id);
      if (el) {
        const near = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 140;
        el.innerHTML = sp.pending ? '<span class="muted inner-wait">속으로 생각하는 중…</span>' : aBodyHTML(sub(splitStatus(sp.body).body, ch), ch);
        if (near) sc.scrollTop = sc.scrollHeight;
      }
    }
    if (inner) { const sp = splitThought(out); if (sp.thought) (msg.thoughts ||= {})[msg.sel] = sp.thought; else if (msg.thoughts) delete msg.thoughts[msg.sel];
      if (sp.pending) { msg.swipes[msg.sel] = ''; throw new Error('속마음만 쓰고 답변이 끊겼어요. 최대 응답 길이를 늘리거나 다시 생성해 주세요.'); } out = sp.body; msg.swipes[msg.sel] = out; }
    if (!out.trim()) throw new Error('빈 응답이 왔어요. (안전 필터에 걸렸거나, 추론형 모델이라 최대 토큰이 부족할 수 있어요)');
    (msg.usage ||= {})[msg.sel] = await logUsage(usage, estIn, out, 'chat');
  } catch (e) {
    const aborted = e.name === 'AbortError';
    if (!out.trim()) {
      msg.swipes.splice(msg.sel, 1);
      if (!msg.swipes.length) chat.messages.splice(chat.messages.indexOf(msg), 1); else msg.sel = msg.swipes.length - 1;
    }
    if (!aborted) toast(e.message || String(e), true);
  } finally {
    S.gen = null; await saveChat(chat);
    if (S.view === 'chat' && S.params.chatId === chat.id) { renderMsgs(false); setSendBtn(); renderChips(); }
    if (out.trim() && lookOf(charById(chat.charId)).haptic !== false) try { navigator.vibrate?.(25); } catch { }
    renderSide();
    maybeAutoSummarize(chat); maybeCState(chat); if (out.trim()) setTimeout(() => maybeDiary(charById(chat.charId)), 3000);
    if (chat.choiceMode && msg.swipes[msg.sel]?.trim() && curChat()?.id === chat.id) suggestReplies();
  }
}
// 한 번에 결과만 받는 호출 (추천 답변, 요약, 핸드폰, 마법사)
async function complete(system, messages, maxTokens = 2500) {
  let out = ''; const usage = {}, estIn = estPrompt({ system, messages });
  for await (const t of streamChat({ system, messages }, undefined, { maxTokens: Math.max(maxTokens, S.settings.maxTokens), usage, aux: true })) out += t;
  logUsage(usage, estIn, out, 'aux');
  if (!out.trim()) throw new Error('빈 응답이 왔어요. 최대 응답 길이를 늘려 보세요.');
  return out;
}

// ================= 프롬프트 구성 =================
function activeLore(ch, hist) {
  const scan = hist.slice(-Math.max(1, S.settings.loreScan)).map(m => m.swipes[m.sel] || '').join('\n').toLowerCase();
  const books = S.lores.filter(b => b.global || (ch.loreIds || []).includes(b.id));
  const hits = [];
  const wd = worldById(ch.worldId);
  for (const e of wd?.lore || []) {
    if (e.enabled === false || !e.content?.trim()) continue;
    const keys = String(e.keys || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
    if (wd.loreAllConst || e.constant || keys.some(k => scan.includes(k))) hits.push({ ...e, book: wd.name });
  }
  for (const e of ch.lore || []) {
    if (e.enabled === false || !e.content?.trim()) continue;
    const keys = String(e.keys || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
    if (ch.loreAllConst || e.constant || keys.some(k => scan.includes(k))) hits.push({ ...e, book: ch.name });
  }
  for (const b of books) for (const e of b.entries || []) {
    if (e.enabled === false || !e.content?.trim()) continue;
    const keys = String(e.keys || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
    if (b.allConstant || e.constant || keys.some(k => scan.includes(k))) hits.push({ ...e, book: b.name });
  }
  return hits.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}
function allEngines() { const o = { ...ENGINES }; for (const x of S.settings.styles || []) if (x.name?.trim()) o[x.name.trim()] = x.rules || ''; return o; }
const styleOf = name => (S.settings.styles || []).find(x => x.name?.trim() === name);
function respRules(r) {
  const out = [];
  out.push({ 짧게: '- 답변 길이: 1~2문단으로 짧게.', 보통: '- 답변 길이: 2~4문단.', 길게: '- 답변 길이: 4~7문단, 묘사를 풍부하게.' }[r.length] || '');
  out.push({ '1인칭': '- 시점: {{char}}의 1인칭("나")으로 서술.', '2인칭': '- 시점: {{user}}를 "너/당신"으로 부르는 2인칭으로 서술.', '3인칭': '- 시점: 3인칭으로 서술.' }[r.pov] || '');
  out.push(r.tense === '현재' ? '- 시제: 현재형(~한다)으로 서술.' : '- 시제: 과거형(~했다)으로 서술.');
  if (r.action === '없음') out.push('- 행동 지문 없이 대사 위주로 써.');
  out.push({ 빠르게: '- 전개: 사건을 적극적으로 빠르게 진행해.', 느리게: '- 전개: 한 장면을 천천히, 감정과 묘사를 깊게.' }[r.pace] || '');
  out.push({ '대사 위주': '- 나레이션은 최소로 하고 대사 위주로 써.', '나레이션 없음': '- 나레이션 없이 대사와 아주 짧은 행동만 써.' }[r.narration] || '');
  out.push({ 높음: '- {{char}}가 먼저 제안하고 사건을 일으키며 장면을 적극적으로 이끈다.', 낮음: '- {{user}}의 행동에 반응하는 쪽으로, 먼저 크게 이끌지 않는다.' }[r.active] || '');
  const EG = allEngines(), sty = styleOf(r.engine);
  if (EG[r.engine]) out.push(`- 문체(${r.engine}):\n${EG[r.engine]}`);
  if (sty?.useSample && sty.sample?.trim()) out.push(`- 아래 예시 글의 문장 리듬·어미·묘사 밀도만 참고해 같은 문체로 쓴다. 예시의 내용·인물·고유명사는 절대 가져오지 않는다.\n<문체 예시>\n${sty.sample.trim().slice(0, 3000)}\n</문체 예시>`);
  return out.filter(Boolean).join('\n');
}
function latestStatus(hist) {
  for (let i = hist.length - 1; i >= 0; i--) if (hist[i].role === 'assistant') { const s = splitStatus(hist[i].swipes[hist[i].sel]).status; if (s) return s; }
  return null;
}
// task=true 이면 추천답변·요약 등 보조 작업용 (상태창·길이 규칙 제외)
function buildPrompt(chat, uptoIdx, task = false) {
  const ch = charById(chat.charId), p = persona(), st = S.settings, r = respOf(chat);
  const hist = chat.messages.slice(0, uptoIdx).filter(m => (m.swipes[m.sel] || '').trim());
  const lore = activeLore(ch, hist);
  const mem = chat.memory || {};
  const ctx = hist.slice(-6).map(m => m.swipes[m.sel] || '').join('\n');
  const sec = (title, body) => body && String(body).trim() ? `[${title}]\n${String(body).trim()}\n` : '';
  const sRule = !task && ch.statusOn ? statusRule(ch) : '';
  const useStatus = !!sRule;
  const up = chat.userProfile || (p ? { name: p.name, desc: p.desc } : null);
  const cards = Object.entries(ch.richCards || {}).filter(([, v]) => v).map(([k]) => k);
  const imgTags = (ch.images || []).map(x => x.tag.trim()).filter(Boolean);
  const prevSt = useStatus ? latestStatus(hist) : null;
  const enabledNotes = [...notes(), ...(ch.notes || [])].filter(n => n.on !== false && n.content?.trim());
  const sysStable = sub([
    `너는 지금부터 "{{char}}"이(가) 되어 {{user}}와 롤플레이 대화를 이어간다.\n`,
    sec('세계관', [worldById(ch.worldId)?.desc, ch.world].filter(x => x && x.trim()).join('\n\n')),
    sec('{{char}} 설정', ch.description),
    sec('{{char}} 성격', ch.personality),
    sec('{{char}} 말투', ch.speech),
    sec('상황/시나리오', [ch.scenario, chat.situation].filter(Boolean).join('\n')),
    sec('{{user}} 정보', up ? `이름: ${up.name}\n${up.desc || ''}` : ''),
    sec('등장인물 ({{char}} 외에 필요할 때 등장시켜 직접 연기한다)', (ch.cast || []).map(c => `- ${c.name}: ${c.desc || ''}`).join('\n') + ((ch.cast || []).length ? '\n여러 인물이 말하는 장면에서는 대사 줄 앞에 "이름 | "를 붙여 누가 말하는지 표시한다.' : '')),
    sec('예시 대화 (문체 참고용, 그대로 반복하지 말 것)', ch.examples),
    sec('기본 규칙', SYSTEM_RULES.filter(([k]) => !(st.rulesOff || []).includes(k)).map(([, , t]) => `- ${t}`).join('\n')),
    sec('진행 지침', [st.globalPrompt, ch.extra, task ? '' : respRules(r)].filter(s => s && s.trim()).join('\n')),
    S.settings.allAdult !== false ? sec('등장인물 연령', '이 이야기의 모든 등장인물(캐릭터·조연·{{user}})은 성인(만 19세 이상)이다. 학창 시절은 지나간 과거의 회상일 뿐이며, 현재 장면의 인물을 미성년자처럼 묘사하지 않는다.') : '',
    sec('유저노트 (반드시 지킬 것)', [chat.userNote?.trim(), ...enabledNotes.map(n => `- ${n.content}`)].filter(Boolean).join('\n')),
    !task && cards.length ? sec('리치카드', `문자·알림·SNS·편지·게시판 글이 이야기 속에 실제로 등장하는 순간에만, 답변 중간에 아래 형식의 카드를 넣을 수 있다. 한 답변에 최대 1개, 남발하지 말 것.\n${cards.map(k => ({ messenger: '<card type="messenger" title="대화방 이름">이름: 메시지\n이름: 메시지</card>', notice: '<card type="notice" app="앱 이름" time="시간">알림 내용</card>', sns: '<card type="sns" user="계정 이름" likes="좋아요 수">게시글 본문\nㄴ 닉네임: 댓글</card>', letter: '<card type="letter" from="보내는 사람" to="받는 사람">편지 본문</card>', board: '<card type="board" title="글 제목" user="작성자">본문\nㄴ 닉네임: 댓글</card>' }[k])).join('\n')}`) : '',
    !task && imgTags.length ? sec('상황별 이미지', `장면이 아래 태그와 잘 맞을 때만, 그 위치에 <img:태그> 를 한 줄로 넣어 이미지를 보여줄 수 있다 (한 답변에 최대 1개). 사용 가능한 태그: ${imgTags.join(', ')}`) : '',
    useStatus ? sec('상태창 규칙', sRule) : '',
  ].join('\n'), ch).trim();
  const dyn = sub([
    sec('세계관 세부 설정 (로어북)', lore.map(e => e.content.trim()).join('\n\n')),
    sec('{{char}}의 장기 기억 (대화방이 바뀌어도 이어지는 기억. 지금 흐름에 맞을 때만 자연스럽게 반영하고 억지로 꺼내지 않는다)', ltmSection(ch, ctx)),
    sec('지금까지의 줄거리 요약', mem.summary),
    sec('현재 세계 상황 (이야기 진행으로 바뀐 것)', mem.world),
    sec('현재 시점', mem.now && [mem.now.date && `날짜: ${mem.now.date}`, mem.now.time && `시각: ${mem.now.time}`, mem.now.place && `장소: ${mem.now.place}`].filter(Boolean).join('\n')),
    mem.cstate?.on ? sec('인물별 현재 상태 (이 상태와 모순되지 않게 연기한다)', cstateText(mem.cstate)) : '',
    sec('이야기 속 주요 개체', (mem.entities || []).slice(-({ 낮음: 15, 보통: 40, 높음: 100 }[S.settings.memInject] || 40)).map(e => `- ${e.name}(${e.kind}): ${e.desc}`).join('\n')),
    sec('아직 풀리지 않은 떡밥 (억지로 말고, 흐름이 맞을 때 자연스럽게 회수하거나 키운다)', (mem.hooks || []).filter(h => !h.done).map(h => `- ${h.text}`).join('\n')),
    sec('주요 사건 기록', (() => { const n = { 낮음: 10, 보통: 30, 높음: 80 }[S.settings.memInject] || 30; return pickRelevant(mem.events || [], e => e.title + ' ' + (e.detail || ''), ctx, n, Math.ceil(n / 3)).map(e => `- ${e.title}${e.detail ? ': ' + e.detail : ''}`).join('\n'); })()),
    prevSt ? sec('직전 상태창', statusText(prevSt)) : '',
  ].join('\n'), ch).trim();
  const system = dyn ? sysStable + '\n\n' + dyn : sysStable;
  // 캐시가 잘 맞도록 창을 한 칸씩이 아니라 몇 칸씩 묶어서 민다 (최근 N ~ N+step-1개)
  const N = Math.max(2, st.contextCount), step = Math.max(4, Math.round(N / 2)), over = hist.length - N;
  const recent = over > 0 ? hist.slice(Math.floor(over / step) * step) : hist;
  const maxTokens = r.length === '길게' ? Math.max(st.maxTokens, 2500) : st.maxTokens;
  return { system, sysStable, dyn, messages: recent.map(m => ({ role: m.role, content: sub(m.kind === 'narr' ? blocksToMes([{ type: 'narr', text: bodyOf(m.swipes[m.sel]) }]) : m.role === 'assistant' ? bodyOf(m.swipes[m.sel]) : m.swipes[m.sel], ch) })), lore, maxTokens };
}
// 자주 바뀌는 정보(로어북·기억·상태)는 시스템 뒤쪽이 아니라 마지막 유저 메시지 앞에 붙인다 → 앞부분(설정+지난 대화)이 매번 같아져 캐시가 맞는다
function placeDyn(p) {
  p.system = p.sysStable ?? p.system;
  if (!p.dyn) return p;
  const box = `<현재 참고 정보 — 설정의 일부로 반영하고, 답변에 이 블록을 언급하지 말 것>\n${p.dyn}\n</현재 참고 정보>\n\n`;
  const last = p.messages.at(-1);
  if (last?.role === 'user') p.messages[p.messages.length - 1] = { ...last, content: box + last.content };
  else p.messages.push({ role: 'user', content: box + '(위 정보를 참고해 이어서 진행)' });
  p.dyn = ''; return p;
}
function normalizeTurns(msgs) {
  const out = [];
  for (const m of msgs) {
    if (out.length && out.at(-1).role === m.role) out.at(-1).content += '\n\n' + m.content;
    else out.push({ ...m });
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: '(대화 시작)' });
  return out;
}

// ================= 사용량 · 비용 =================
const estPrompt = p => estTokens(p.system || '') + (p.messages || []).reduce((a, m) => a + estTokens(m.content || '') + 4, 0);
// 공식 요금표에서 확인한 기본 가격 (100만 토큰당 USD) — 설정에서 직접 넣으면 그 값이 우선
const DEFAULT_PRICES = { 'claude-opus-5-5': { in: 4, out: 20, cache: 0.2, cw: 5 } };
function priceOf(model) { const P = S.settings.prices || {}, m = (model || '').replace(/^[^/]+\//, ''); return P[model] || P[m] || DEFAULT_PRICES[m] || null; }
function costOf(u) {
  if (typeof u.cost === 'number') return u.cost;
  const pr = priceOf(u.model); if (!pr || (pr.in == null && pr.out == null)) return null;
  const cached = Math.min(u.cached || 0, u.in || 0), cw = Math.min(u.cw || 0, (u.in || 0) - cached), cin = pr.cache != null && pr.cache !== '' ? +pr.cache : +pr.in, cwp = pr.cw != null && pr.cw !== '' ? +pr.cw : (+pr.in || 0) * 1.25;
  return (((u.in || 0) - cached - cw) * (+pr.in || 0) + cached * (cin || 0) + cw * cwp + (u.out || 0) * (+pr.out || 0)) / 1e6;
}
const usd = v => v == null ? '' : v < 0.01 ? '$' + v.toFixed(4) : '$' + v.toFixed(3);
const krw = v => v == null || !S.settings.krwRate ? '' : '₩' + Math.round(v * S.settings.krwRate).toLocaleString('ko-KR');
const money = v => v == null ? '' : `${usd(v)}${S.settings.krwRate ? ` (≈${krw(v)})` : ''}`;
const dayKey = (t = new Date()) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
async function logUsage(u, estIn, out, kind) {
  const { model, prov } = cfg(kind === 'aux');
  const rec = { model, prov, in: u.in ?? null, out: u.out ?? null, cached: u.cached || 0, cw: u.cw || 0, think: u.think || 0, est: u.in == null, kind, t: Date.now() };
  if (rec.in == null) rec.in = estIn; if (rec.out == null) rec.out = estTokens(out || '');
  if (typeof u.cost === 'number') rec.cost = u.cost;
  try {
    S.usage ||= (await all('meta')).find(x => x.id === 'usage') || { id: 'usage', days: {} };
    const d = (S.usage.days[dayKey()] ||= {}), m = (d[model] ||= { in: 0, out: 0, cached: 0, cw: 0, calls: 0, aux: 0, cost: 0, priced: true, est: false });
    m.in += rec.in; m.out += rec.out; m.cached += rec.cached; m.cw = (m.cw || 0) + rec.cw; m.calls++; if (kind === 'aux') m.aux++; if (rec.est) m.est = true;
    if (typeof rec.cost === 'number') m.cost += rec.cost; else m.priced = false;
    const keys = Object.keys(S.usage.days).sort(); while (keys.length > 120) delete S.usage.days[keys.shift()];
    await putRaw('meta', S.usage);
  } catch { }
  return rec;
}
async function usageLoad() { S.usage ||= (await all('meta')).find(x => x.id === 'usage') || { id: 'usage', days: {} }; return S.usage; }
function usageSum(days, model) {
  const r = { in: 0, out: 0, cached: 0, calls: 0, aux: 0, cost: 0, costKnown: true, est: false, models: {} };
  for (const d of days) for (const [mo, v] of Object.entries(d || {})) {
    r.in += v.in; r.out += v.out; r.cached += v.cached; r.calls += v.calls; r.aux += v.aux; if (v.est) r.est = true;
    const c = v.priced && v.cost ? v.cost : costOf({ model: mo, in: v.in, out: v.out, cached: v.cached, cw: v.cw || 0 });
    if (c == null) r.costKnown = false; else r.cost += c;
    const mm = (r.models[mo] ||= { in: 0, out: 0, calls: 0, cost: 0 }); mm.in += v.in; mm.out += v.out; mm.calls += v.calls; mm.cost += c || 0;
  }
  return r;
}
function chatUsage(chat) {
  const r = { in: 0, out: 0, cost: 0, n: 0, costKnown: true };
  for (const m of chat.messages) for (const u of Object.values(m.usage || {})) { r.in += u.in || 0; r.out += u.out || 0; r.n++; const c = costOf(u); if (c == null) r.costKnown = false; else r.cost += c; }
  return r;
}

function usageLine(u) { if (!u) return ''; const c = costOf(u);
  return `<div class="u-line" title="${u.est ? '서버가 사용량을 알려주지 않아 추정한 값이에요' : '서버가 알려준 실제 사용량'}${u.model ? ' · ' + esc(u.model) : ''}">${u.est ? '≈' : ''}입력 ${fmtN(u.in)} · 출력 ${fmtN(u.out)}${u.cached ? ` · 캐시 ${fmtN(u.cached)}` : ''}${u.cw ? ` · 캐시 저장 ${fmtN(u.cw)}` : ''}${c != null ? ` · ${money(c)}` : ''}</div>`; }

// ================= API 연결 (스트리밍) =================
async function* sse(resp) {
  const reader = resp.body.getReader(), dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  if (buf.trim().startsWith('data:')) yield buf.trim().slice(5).trim();
}
async function ensureOk(r) {
  if (r.ok) return;
  let msg = ''; try { const t = await r.text(); try { const j = JSON.parse(t); msg = j.error?.message || j.message || t; } catch { msg = t; } } catch { }
  const hint = r.status === 401 || r.status === 403 ? ' — API 키를 확인해 주세요.' : r.status === 404 ? ' — 모델 이름이나 주소를 확인해 주세요.' : r.status === 429 ? ' — 사용량 한도/요금제를 확인해 주세요.' : '';
  const err = new Error(`API 오류 (${r.status}) ${String(msg).slice(0, 300)}${hint}`); err.status = r.status; throw err;
}
// aux=true 이면 보조 작업용 모델(설정에 있을 때)을 쓴다: 요약·상태창·추천 답변·핸드폰·일기 등
const auxCfgOn = () => !!(S.settings.aux?.provider && PROVIDERS[S.settings.aux.provider] && (S.settings.aux.model || '').trim());
function cfg(aux) {
  const st = S.settings, useAux = aux && auxCfgOn(), prov = useAux ? st.aux.provider : st.provider, P = PROVIDERS[prov];
  const key = (st.keys[prov] || '').trim(), model = (useAux ? st.aux.model : st.models[prov] || '').trim().replace(/^models\//, '');
  const base = (prov === 'custom' ? st.baseUrl : P.base || '').trim().replace(/\/+$/, '');
  return { st, prov, P, key, model, base, aux: useAux };
}
const THINK = { Low: { effort: 'low', budget: 1024 }, Mid: { effort: 'medium', budget: 4096 }, High: { effort: 'high', budget: 12000 } };
async function* streamChat(p, signal, opts = {}) {
  const { st, prov, P, key, model, base } = cfg(opts.aux);
  const maxTokens = opts.maxTokens || st.maxTokens;
  if (!model) throw new Error('설정에서 모델을 먼저 입력해 주세요.');
  if (!key && prov !== 'custom') throw new Error('설정에서 API 키를 먼저 입력해 주세요.');
  if (P.kind === 'openai') {
    if (!base) throw new Error('설정에서 서버 주소(Base URL)를 입력해 주세요.');
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    if (prov === 'openrouter') { headers['HTTP-Referer'] = location.origin.startsWith('http') ? location.origin : 'https://mintchat.local'; headers['X-Title'] = 'MintChat'; }
    const body = { model, stream: true, temperature: st.temperature, messages: [{ role: 'system', content: p.system }, ...p.messages] };
    body.stream_options = { include_usage: true };
    if (prov === 'openai') body.max_completion_tokens = maxTokens; else body.max_tokens = maxTokens;
    const think = opts.think && THINK[opts.think]; if (think) body.reasoning_effort = think.effort;
    let r = await fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (r.status === 400) {
      const t = await r.clone().text();
      if (/temperature/i.test(t)) delete body.temperature;
      if (/reasoning/i.test(t)) delete body.reasoning_effort;
      if (/stream_options|include_usage/i.test(t)) delete body.stream_options;
      if (/temperature|reasoning|stream_options|include_usage/i.test(t)) r = await fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
    }
    await ensureOk(r);
    for await (const d of sse(r)) {
      if (d === '[DONE]') break;
      let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.error) throw new Error(j.error.message || 'API 오류');
      if (j.usage && opts.usage) Object.assign(opts.usage, { in: j.usage.prompt_tokens || 0, out: j.usage.completion_tokens || 0, cached: j.usage.prompt_tokens_details?.cached_tokens || 0, think: j.usage.completion_tokens_details?.reasoning_tokens || 0, ...(typeof j.usage.cost === 'number' ? { cost: j.usage.cost } : {}) });
      const t = j.choices?.[0]?.delta?.content; if (t) yield t;
    }
  } else if (P.kind === 'anthropic') {
    const think = opts.think && THINK[opts.think];
    // 생각이 항상 켜진 최신 모델(Opus 5.5 등): thinking.adaptive + output_config.effort, 생각 토큰은 max_tokens 안에 포함
    const adaptive = /opus-5-5|sonnet-5-5|fable-5|mythos-5/.test(model) || S.adaptiveModels?.[model];
    const turns = normalizeTurns(p.messages).map(m => ({ role: m.role, content: [{ type: 'text', text: m.content }] }));
    if (st.promptCache !== false) { const bi = turns.length >= 3 ? turns.length - 2 : -1; if (bi >= 0) turns[bi].content[0].cache_control = { type: 'ephemeral' }; }
    const ab = { model, max_tokens: maxTokens, temperature: Math.min(1, st.temperature), system: st.promptCache !== false ? [{ type: 'text', text: p.system, cache_control: { type: 'ephemeral' } }] : p.system, messages: turns, stream: true };
    const setAdaptive = () => { ab.thinking = { type: 'adaptive' }; ab.output_config = { effort: think?.effort || 'low' }; ab.max_tokens = maxTokens + ({ low: 3000, medium: 8000, high: 16000 }[ab.output_config.effort] || 8000); delete ab.temperature; };
    if (adaptive) setAdaptive();
    else if (think) { ab.thinking = { type: 'enabled', budget_tokens: think.budget }; ab.max_tokens = maxTokens + think.budget; delete ab.temperature; }
    const send = () => fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }, body: JSON.stringify(ab) });
    let r = await send();
    for (let tries = 0; r.status === 400 && tries < 3; tries++) {
      const t = await r.clone().text(); let fixed = false;
      if (/thinking\.type|adaptive/i.test(t) && ab.thinking?.type !== 'adaptive') { (S.adaptiveModels ||= {})[model] = true; setAdaptive(); fixed = true; }
      else if (/output_config|effort/i.test(t) && ab.output_config) { delete ab.output_config; fixed = true; }
      else if (/temperature/i.test(t) && 'temperature' in ab) { delete ab.temperature; fixed = true; }
      else if (/thinking/i.test(t) && ab.thinking) { delete ab.thinking; delete ab.output_config; ab.max_tokens = maxTokens; fixed = true; }
      if (!fixed) break; r = await send();
    }
    await ensureOk(r);
    for await (const d of sse(r)) {
      let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.type === 'error') throw new Error(j.error?.message || 'API 오류');
      if (opts.usage && j.type === 'message_start' && j.message?.usage) { const u = j.message.usage; Object.assign(opts.usage, { in: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), cached: u.cache_read_input_tokens || 0, cw: u.cache_creation_input_tokens || 0, out: u.output_tokens || 0 }); }
      if (opts.usage && j.type === 'message_delta' && j.usage) opts.usage.out = j.usage.output_tokens || opts.usage.out;
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') yield j.delta.text;
    }
  } else if (P.kind === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const think = opts.think && THINK[opts.think];
    const gb = { systemInstruction: { parts: [{ text: p.system }] },
      contents: normalizeTurns(p.messages).map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { temperature: st.temperature, maxOutputTokens: maxTokens + (think ? think.budget : 0) } };
    if (think) gb.generationConfig.thinkingConfig = { thinkingBudget: think.budget };
    const send = () => fetch(url, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(gb) });
    let r = await send();
    if (r.status === 400 && think) { delete gb.generationConfig.thinkingConfig; gb.generationConfig.maxOutputTokens = maxTokens; r = await send(); }
    await ensureOk(r);
    let finish = '';
    for await (const d of sse(r)) {
      let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.error) throw new Error(j.error.message);
      if (j.promptFeedback?.blockReason) throw new Error('Gemini가 요청을 차단했어요: ' + j.promptFeedback.blockReason);
      if (opts.usage && j.usageMetadata) { const u = j.usageMetadata; Object.assign(opts.usage, { in: u.promptTokenCount || 0, out: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), think: u.thoughtsTokenCount || 0, cached: u.cachedContentTokenCount || 0 }); }
      const c = j.candidates?.[0]; if (c?.finishReason) finish = c.finishReason;
      for (const part of c?.content?.parts || []) if (part.text && !part.thought) yield part.text;
    }
    if (finish && !['STOP', 'MAX_TOKENS'].includes(finish)) toast('Gemini 응답이 중간에 멈췄어요: ' + finish, true);
  }
}
async function listModels() {
  const { P, key, base } = cfg();
  if (P.kind === 'openai') {
    const r = await fetch(base + '/models', { headers: key ? { Authorization: 'Bearer ' + key } : {} }); await ensureOk(r);
    return ((await r.json()).data || []).map(m => m.id).sort();
  }
  if (P.kind === 'anthropic') {
    const r = await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } }); await ensureOk(r);
    return ((await r.json()).data || []).map(m => m.id);
  }
  if (P.kind === 'gemini') {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } }); await ensureOk(r);
    return ((await r.json()).models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, ''));
  }
  return [];
}

// ================= 추천 답변 =================
async function suggestReplies() {
  const chat = curChat(); if (!chat || S.gen || S.chips?.loading) return;
  const ch = charById(chat.charId);
  S.chips = { loading: true }; renderChips();
  try {
    const p = buildPrompt(chat, chat.messages.length, true);
    const out = await complete(p.system + sub('\n\n[지금 할 일]\n지금은 이야기를 쓰지 말고, {{user}}가 다음에 보낼 메시지 후보만 만든다.', ch),
      [...p.messages, { role: 'user', content: sub('(OOC: 위 대화에 이어 {{user}}가 보낼 법한 다음 메시지 3개를 서로 다른 방향(예: 다정하게 / 장난스럽게 / 진지하거나 대담하게)으로 만들어줘. 각각 1~2문장, {{user}}의 대사나 *행동*으로. 설명 없이 JSON 배열 ["...","...","..."] 하나만 출력해.)', ch) }], 800);
    const arr = parseJSONLoose(out, '[', ']').map(s => String(s).trim()).filter(Boolean).slice(0, 3);
    if (!arr.length) throw new Error('추천 답변을 만들지 못했어요');
    S.chips = { list: arr };
  } catch (e) { S.chips = null; toast(e.message, true); }
  renderChips();
}

// ================= 기억 (자동 요약 · 사건 기록) =================
function maybeAutoSummarize(chat) {
  if (!S.settings.autoMemory) return;
  const mem = chat.memory || (chat.memory = { summary: '', events: [], upto: 0 });
  const end = chat.messages.length - S.settings.contextCount;
  if (end - (mem.upto || 0) >= 10) summarize(chat, false);
}
async function summarize(chat, manual) {
  if (S.busy['sum' + chat.id]) return;
  const mem = chat.memory || (chat.memory = { summary: '', events: [], upto: 0 });
  const ch = charById(chat.charId);
  const end = manual ? chat.messages.length : chat.messages.length - S.settings.contextCount;
  const from = mem.upto || 0;
  if (end <= from) { if (manual) toast('새로 요약할 대화가 없어요'); return; }
  S.busy['sum' + chat.id] = true; if (manual) toast('대화를 요약하는 중…');
  try {
    const chunk = chat.messages.slice(from, end).map(m => `${m.role === 'user' ? userName() : ch.name}: ${sub(m.role === 'assistant' ? bodyOf(m.swipes[m.sel]) : m.swipes[m.sel], ch)}${m.thoughts?.[m.sel] ? `\n(${ch.name}의 속마음: ${m.thoughts[m.sel].replace(/\s*\n\s*/g, ' / ')})` : ''}`).join('\n\n');
    const system = '너는 롤플레이 대화의 기록 담당자다. 이야기를 이어 쓰지 말고, 지시받은 JSON만 출력한다.';
    const user = `[기존 줄거리 요약]\n${mem.summary || '(없음)'}\n\n[새로 추가된 대화]\n${chunk}\n\n위 내용을 반영해 다음 JSON 하나만 출력해:\n{${LTM_JSON_GUIDE},"summary":"기존 요약과 새 대화를 합친 전체 줄거리 요약. 이야기 속 날짜를 알 수 있으면 [YYYY-MM-DD~MM-DD] 같은 기간 머리말로 구간을 나누고, 각 구간은 '사건 → 사건 → 사건' 형식으로 이어 쓴다. 날짜를 모르면 [초반]·[중반] 같은 머리말을 쓴다. 중요한 관계 변화·약속·비밀·감정 위주, 전체 20문장 이내","now":{"date":"이야기 속 현재 날짜 (모르면 빈칸)","time":"현재 시각 (모르면 빈칸)","place":"현재 장소 (모르면 빈칸)"},"events":[{"title":"새 대화에서 일어난 중요한 사건 (짧은 제목)","detail":"한두 문장 설명"}],"entities":[{"name":"새로 등장했거나 정보가 바뀐 인물·장소·물건·단체 이름","kind":"인물|장소|물건|단체|기타","desc":"이 이야기에서 알려진 내용 한두 문장"}],"hooks":["새 대화에서 생긴, 아직 풀리지 않은 떡밥·복선·약속 (한 문장)"],"resolved":[이번 대화에서 풀린 기존 떡밥 번호]}\nevents에는 새 대화에서 처음 일어난 사건만 0~5개, entities는 0~6개, hooks는 0~3개 넣어. ltm은 아래 [이미 있는 장기기억]에 없는 것만 0~5개, 이번 이야기 안에서만 의미 있는 일은 넣지 말고, 약속·이름·고백처럼 절대 잊으면 안 되는 것만 important를 true로 해. {{char}}와 {{user}} 본인은 entities에 넣지 마.\n[기존 개체]\n${(mem.entities || []).map(e => `${e.name}(${e.kind}): ${e.desc}`).join('\n') || '(없음)'}\n[아직 안 풀린 떡밥]\n${(mem.hooks || []).filter(h => !h.done).map((h, i) => `${i + 1}. ${h.text}`).join('\n') || '(없음)'}\n[이미 있는 장기기억]\n${ltmOf(ch).map(x => '- ' + x.text).join('\n') || '(없음)'}`;
    const j = parseJSONLoose(await complete(system, [{ role: 'user', content: sub(user, ch) }], 2000));
    if (j.summary) mem.summary = String(j.summary).trim();
    for (const e of (j.events || [])) if (e?.title) mem.events.push({ id: uid(), title: String(e.title), detail: String(e.detail || ''), at: end, t: Date.now() });
    mergeMem(mem, j, end);
    if (mergeLtm(ch, j.ltm, chat.id)) await put('characters', ch);
    mem.upto = end; await saveChat(chat);
    if (manual) toast('기억에 저장했어요');
    if ($('.sheet .inf')) openInfo();
    if ($('.sheet.memory')) A.memorySheet();
  } catch (e) { if (manual) toast('요약 실패: ' + e.message, true); }
  finally { delete S.busy['sum' + chat.id]; }
}

function mergeMem(mem, j, at) {
  if (j.now && typeof j.now === 'object') { mem.now ||= {}; for (const k of ['date', 'time', 'place']) if (String(j.now[k] || '').trim()) mem.now[k] = String(j.now[k]).trim(); }
  mem.entities ||= []; mem.hooks ||= [];
  const open = mem.hooks.filter(h => !h.done);
  for (const n of (Array.isArray(j.resolved) ? j.resolved : [])) { const h = open[(+n) - 1]; if (h) { h.done = true; h.doneAt = at; } }
  for (const e of (Array.isArray(j.entities) ? j.entities : [])) {
    if (!e?.name) continue; const name = String(e.name).trim(); const ex = mem.entities.find(x => x.name === name);
    if (ex) { if (e.desc) ex.desc = String(e.desc); if (e.kind) ex.kind = String(e.kind); ex.t = Date.now(); }
    else mem.entities.push({ id: uid(), name, kind: String(e.kind || '기타'), desc: String(e.desc || ''), at, t: Date.now() });
  }
  for (const h of (Array.isArray(j.hooks) ? j.hooks : [])) { const t = String(h?.text || h || '').trim(); if (t && !mem.hooks.some(x => x.text === t)) mem.hooks.push({ id: uid(), text: t, done: false, at, t: Date.now() }); }
}

// ================= 캐릭터 상태 (케이브덕식: 호칭·감정·소지품·관계·계획·목표) =================
function cstateText(cs) {
  return Object.values(cs.chars || {}).map(c => [`■ ${c.name}`, c.nick && `- 부르는 호칭: ${c.nick}`, c.mood && `- 감정: ${c.mood}`, c.items?.length && `- 소지품: ${c.items.join(', ')}`,
    ...(c.rels || []).map(r => `- ${r.name}와의 관계(${r.type || '관계'}): 신뢰도 ${r.trust ?? '?'}%, 친밀도 ${r.intimacy ?? '?'}%${r.feeling ? `, 감정 ${r.feeling}` : ''}`),
    c.plans?.length && `- 계획: ${c.plans.join(' / ')}`, c.goal && `- 목표: ${c.goal}`].filter(Boolean).join('\n')).join('\n');
}
async function updateCState(chat, manual) {
  const key = 'cs' + chat.id; if (S.busy[key]) return; S.busy[key] = true; const ch = charById(chat.charId), mem = memOf(chat); mem.cstate ||= { on: false, chars: {} };
  if (manual && $('.sheet .inf')) infRe();
  try {
    const recent = chat.messages.slice(-24).map(m => `${m.role === 'user' ? userName() : m.kind === 'narr' ? '(지문)' : ch.name}: ${sub(m.role === 'assistant' ? bodyOf(m.swipes[m.sel]) : m.swipes[m.sel], ch)}`).join('\n\n');
    const names = [ch.name, ...(ch.cast || []).map(c => c.name).filter(Boolean)];
    const out = await complete('너는 롤플레이 대화의 인물 상태 기록 담당자다. 이야기를 이어 쓰지 말고, 지시받은 JSON만 출력한다.', [{ role: 'user', content: `[인물 설정]\n${ch.name}: ${(ch.description || '').slice(0, 800)}\n${(ch.cast || []).map(c => `${c.name}: ${(c.desc || '').slice(0, 200)}`).join('\n')}\n{{user}}(=${userName()}): ${(chat.userProfile?.desc || persona()?.desc || '').slice(0, 400)}\n\n[기존 상태]\n${cstateText(mem.cstate) || '(없음)'}\n\n[최근 대화]\n${recent}\n\n최근 대화까지 반영한 인물별 현재 상태를 다음 JSON 하나로만 출력해. 대상: ${names.join(', ')} 중 지금까지 등장한 인물, 그리고 ${userName()}.\n{"chars":[{"name":"이름","nick":"이 인물이 상대(주로 ${userName()})를 부르는 호칭","mood":"지금 감정 한두 단어","items":["지금 지니고 있는 물건"],"rels":[{"name":"상대 이름","type":"연인/친구/지인 등","trust":0~100 숫자,"intimacy":0~100 숫자,"feeling":"상대에 대한 감정 한 단어"}],"plans":["앞으로 하려는 일"],"goal":"장기 목표 한 문장"}]}\n기존 상태가 있으면 바뀐 부분만 고치고 나머지는 유지해. 대화에 근거가 없는 내용은 지어내지 말고 빈칸으로 둬.` }].map(m => ({ ...m, content: sub(m.content, ch) })), 2500);
    const j = parseJSONLoose(out);
    for (const c of (Array.isArray(j.chars) ? j.chars : [])) { if (!c?.name) continue; const n = String(c.name).trim();
      mem.cstate.chars[n] = { name: n, nick: String(c.nick || ''), mood: String(c.mood || ''), items: phArr(c.items).map(String).filter(Boolean), rels: phArr(c.rels).filter(r => r?.name).map(r => ({ name: String(r.name), type: String(r.type || ''), trust: Math.max(0, Math.min(100, +r.trust || 0)), intimacy: Math.max(0, Math.min(100, +r.intimacy || 0)), feeling: String(r.feeling || '') })), plans: phArr(c.plans).map(String).filter(Boolean), goal: String(c.goal || ''), t: Date.now() }; }
    mem.cstate.at = chat.messages.length; await saveChat(chat); if (manual) toast('캐릭터 상태를 갱신했어요');
  } catch (e) { if (manual) toast('상태 갱신 실패: ' + e.message, true); }
  finally { delete S.busy[key]; if ($('.sheet .inf')) infRe(); }
}
function maybeCState(chat) { const cs = chat.memory?.cstate; if (cs?.on && chat.messages.length - (cs.at || 0) >= 6) updateCState(chat, false); }

// ================= ⓘ 정보 시트 (월드 · 개체 · 사건 · 떡밥 · 요약 · 미디어) =================
const INF_TABS = [['world', '월드', '🌐'], ['state', '상태', '💗'], ['ent', '개체', '👥'], ['ev', '사건', '🕒'], ['hook', '떡밥', '🔖'], ['sum', '요약', '📄'], ['mem', '기억', '🧠'], ['media', '미디어', '🖼']];
// 관련도: 글자 2개 단위(바이그램)로 최근 대화와 겹치는 정도. 조사가 붙어도 대충 맞는다
function bigrams(str) { const out = new Set(); for (const w of String(str || '').toLowerCase().split(/[^0-9a-z가-힣]+/)) { if (w.length < 2) continue; for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2)); } return out; }
function relScore(q, text) { const b = bigrams(text); if (!b.size) return 0; let n = 0; for (const g of b) if (q.has(g)) n++; return n / Math.sqrt(b.size); }
// items 중 n개: 최근 keep개는 무조건, 나머지는 관련도 높은 순 (원래 순서 유지)
function pickRelevant(items, textOf, ctx, n, keep) {
  if (items.length <= n) return items;
  const q = bigrams(ctx), recent = new Set(items.slice(-Math.min(keep, n)));
  const rest = items.filter(x => !recent.has(x)).map((x, i) => ({ x, i, s: relScore(q, textOf(x)) })).filter(o => o.s > 0)
    .sort((a, b) => b.s - a.s || b.i - a.i).slice(0, n - recent.size).map(o => o.x);
  const pick = new Set([...recent, ...rest]); return items.filter(x => pick.has(x));
}
const LTM_KINDS = ['유저', '약속', '관계', '감정', '기타'];
const ltmOf = ch => (ch.ltm ||= []);
function ltmSection(ch, ctx) {
  const all = ltmOf(ch); if (!all.length) return '';
  const lim = { 낮음: 8, 보통: 16, 높음: 32 }[S.settings.memInject] || 16;
  const pins = all.filter(x => x.pin), rest = pickRelevant(all.filter(x => !x.pin), x => x.text, ctx, lim, Math.ceil(lim / 3));
  return [...pins, ...rest].map(x => `- (${x.kind || '기타'}) ${x.text}`).join('\n');
}
// 새 장기기억 합치기 (거의 같은 문장은 건너뜀). 바뀐 게 있으면 true
function mergeLtm(ch, arr, src) {
  const list = ltmOf(ch); let added = 0;
  for (const e of (Array.isArray(arr) ? arr : [])) {
    const text = String(e?.text || e || '').trim(); if (!text) continue;
    const q = bigrams(text); if (list.some(x => { const b = bigrams(x.text); let n = 0; for (const g of b) if (q.has(g)) n++; return n / Math.max(1, Math.min(b.size, q.size)) > 0.8; })) continue;
    const kind = LTM_KINDS.includes(e?.kind) ? e.kind : '기타';
    list.push({ id: uid(), text, kind, pin: e?.important === true && (kind === '약속' || kind === '관계' || kind === '유저'), t: Date.now(), src: src || '' }); added++;
  }
  return added > 0;
}
const LTM_JSON_GUIDE = '"ltm":[{"text":"대화방이 바뀌어도 {{char}}가 계속 기억해야 할 것 한 문장 — {{user}}에 대해 새로 알게 된 사실·취향, 둘 사이의 약속, 관계의 큰 전환점, 오래 남을 감정","kind":"유저|약속|관계|감정|기타","important":true/false}]';
// ================= 캐릭터 일기 =================
const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const diaryOf = ch => (ch.diary ||= []);
// 그날(실제 날짜) 이 캐릭터와 나눈 메시지. 시각이 없는 메시지는 바로 앞 메시지의 시각을 따른다
function msgsOnDay(ch, day) {
  const out = [];
  for (const c of S.chats.filter(x => x.charId === ch.id)) { let lt = c.createdAt || 0; for (const m of c.messages) { lt = m.t || lt; if (lt && dayOf(lt) === day && (m.swipes[m.sel] || '').trim()) out.push({ m, t: lt }); } }
  return out.sort((a, b) => a.t - b.t).map(x => x.m);
}
async function writeDiary(ch, day, manual) {
  const key = 'diary' + ch.id; if (S.busy[key]) return; 
  const msgs = msgsOnDay(ch, day).slice(-60);
  if (!msgs.length) { if (manual) toast('이 날 나눈 대화가 없어요', true); return; }
  S.busy[key] = true; if (manual) toast(`${ch.name}가 일기를 쓰는 중…`);
  try {
    const log = msgs.map(m => `${m.role === 'user' ? userName() : ch.name}: ${sub(m.role === 'assistant' ? bodyOf(m.swipes[m.sel]) : m.swipes[m.sel], ch).slice(0, 700)}${m.thoughts?.[m.sel] ? `\n(속마음: ${m.thoughts[m.sel].replace(/\s*\n\s*/g, ' / ')})` : ''}`).join('\n\n');
    const prev = diaryOf(ch).filter(d => d.day < day).slice(-1)[0];
    const system = sub(`너는 {{char}}다. 하루를 마치고 혼자 일기를 쓴다. 지시받은 JSON만 출력한다.`, ch);
    const user = sub(`[{{char}} 설정]\n${[ch.description, ch.personality, ch.speech].filter(Boolean).join('\n').slice(0, 2500)}\n\n[이미 있는 장기기억]\n${ltmOf(ch).map(x => '- ' + x.text).join('\n') || '(없음)'}\n${prev ? `\n[지난 일기 (${prev.day})]\n${prev.text.slice(0, 800)}\n` : ''}\n[${day}에 {{user}}와 나눈 대화 — 괄호 속 속마음은 {{char}}만 아는 것]\n${log}\n\n위 하루를 {{char}}의 1인칭 일기로 써. {{char}}의 말투와 성격 그대로, {{user}}에게 말하지 못한 속마음과 솔직한 감정, 오늘 인상 깊었던 순간, 내일 하고 싶은 것을 담아. 대화를 순서대로 옮겨 적지 말고 {{char}}가 하루를 돌아보며 느낀 것 위주로 400~900자. 다음 JSON 하나만 출력해:\n{"title":"일기 제목 (짧게)","diary":"일기 본문 (문단은 \\n으로)","mood":"오늘 기분 한두 단어",${LTM_JSON_GUIDE}}\nltm은 [이미 있는 장기기억]에 없는 것만 0~3개.`, ch);
    const j = parseJSONLoose(await complete(system, [{ role: 'user', content: user }], 2500));
    const text = String(j.diary || '').trim(); if (!text) throw new Error('일기 내용이 비어 있어요');
    const list = diaryOf(ch), old = list.find(d => d.day === day);
    const entry = { id: old?.id || uid(), day, title: String(j.title || '').trim(), mood: String(j.mood || '').trim(), text, t: Date.now() };
    if (old) Object.assign(old, entry); else { list.push(entry); list.sort((a, b) => a.day < b.day ? -1 : 1); }
    mergeLtm(ch, j.ltm, 'diary:' + day);
    await put('characters', ch);
    if (manual) toast('일기를 썼어요');
    if ($('.sheet .inf')) infRe();
  } catch (e) { if (manual) toast('일기 쓰기 실패: ' + e.message, true); }
  finally { delete S.busy[key]; }
}
// 오늘 이전에 대화한 날 중 일기가 없는 가장 최근 하루를 쓴다 (한 번에 하루, 최근 7일 안)
async function maybeDiary(ch) {
  if (!ch || ch.autoDiary === false) return;
  const today = dayOf(Date.now()), have = new Set(diaryOf(ch).map(d => d.day));
  for (let i = 1; i <= 7; i++) { const day = dayOf(Date.now() - i * 864e5); if (day === today || have.has(day)) continue; if (msgsOnDay(ch, day).length >= 4) return writeDiary(ch, day, false); }
}
const memOf = chat => { const m = chat.memory || (chat.memory = { summary: '', events: [], upto: 0 }); m.entities ||= []; m.hooks ||= []; m.events ||= []; return m; };
const infEmpty = (ic, t, act) => `<div class="inf-empty"><div class="ie-ic">${ic}</div><b>${t}</b><span>채팅을 진행하면 자동으로 채워져요</span>${act ? `<button class="btn sm sub" data-act="infAnalyze">지금 대화 분석하기</button>` : ''}</div>`;
function mediaOf(chat, ch) {
  const out = [], imgs = ch.images || [];
  chat.messages.forEach((m, i) => {
    const t = m.swipes?.[m.sel] || '';
    for (const mm of t.matchAll(/<img:([^>]+)>/g)) { const g = imgs.find(x => x.tag.trim() === mm[1].trim()); if (g) out.push({ src: g.img, tag: g.tag, mid: m.id, i }); }
    if (m.img) out.push({ src: m.img, tag: '', mid: m.id, i });
  });
  return out;
}
function infBody() {
  const chat = curChat(), ch = charById(chat.charId), mem = memOf(chat), tab = S.inf.tab;
  if (tab === 'world') { const w = worldById(ch.worldId);
    return `${w ? `<div class="cs-card"><div class="cs-sec">🌍 ${esc(w.name)}</div><div class="inf-txt">${esc(w.desc || '').slice(0, 1200)}</div></div>` : ''}
      ${ch.world?.trim() ? `<div class="cs-card"><div class="cs-sec">${esc(ch.name)}의 세계관</div><div class="inf-txt">${esc(sub(ch.world, ch)).slice(0, 1200)}</div></div>` : ''}
      <div class="cs-card"><div class="cs-sec">이 시간선의 세계 상황</div><p class="hint" style="margin:0">이야기가 진행되며 바뀐 세계의 상태를 적어 두면 AI가 계속 반영해요. (예: 왕국에 전쟁이 시작됐다)</p>
      <textarea id="inf-world" rows="6" maxlength="3000" placeholder="아직 기록이 없어요">${escT(mem.world || '')}</textarea>
      <div class="row"><span class="grow"></span><button class="btn sm" data-act="infWorldSave">✓ 저장</button></div></div>
      ${!w && !ch.world?.trim() && !mem.world ? '<p class="hint" style="text-align:center">캐릭터에 연결된 세계관이 없어요.</p>' : ''}`; }
  if (tab === 'state') { const cs = mem.cstate || { on: false, chars: {} }, list = Object.values(cs.chars || {}), busy = S.busy['cs' + chat.id];
    const bar = (n, v, c) => `<div class="cst-bar"><span>${n}</span><i><b style="width:${v}%;background:${c}"></b></i><em>${v}%</em></div>`;
    return `<div class="cs-card"><label class="cs-row sw-row"><span>캐릭터 상태 사용<small>켜면 AI가 인물별 상태를 참고하고, 답변 6개마다 자동으로 갱신해요</small></span><input type="checkbox" data-act="cstOn" ${cs.on ? 'checked' : ''}></label>
      <button class="btn sub sm" data-act="cstNow" ${busy ? 'disabled' : ''}>${busy ? '갱신하는 중…' : '↻ 지금 대화로 갱신'}</button></div>
      ${list.length ? list.map(c => `<details class="cst" ${S.inf.open === c.name ? 'open' : ''}><summary data-act="cstToggle" data-v="${esc(c.name)}">${avatar(phWho(ch, c.name), 'sm')}<b class="grow">${esc(c.name)}</b><span class="muted">${esc(c.mood || '')}</span></summary>
        ${c.nick ? `<div class="cst-f"><label>호칭</label><div>${esc(c.nick)}</div></div>` : ''}${c.mood ? `<div class="cst-f"><label>감정</label><div>${esc(c.mood)}</div></div>` : ''}
        ${c.items?.length ? `<div class="cst-f"><label>소지품</label><div class="cst-tags">${c.items.map(x => `<span>${esc(x)}</span>`).join('')}</div></div>` : ''}
        ${c.rels?.length ? `<div class="cst-f"><label>관계</label>${c.rels.map(r => `<div class="cst-rel"><b>${esc(r.name)}</b> <span class="muted">${esc(r.type)}</span>${bar('신뢰도', r.trust, '#4A8CF0')}${bar('친밀도', r.intimacy, '#E0508C')}${r.feeling ? `<div class="cst-sm"><span>감정</span>${esc(r.feeling)}</div>` : ''}</div>`).join('')}</div>` : ''}
        ${c.plans?.length ? `<div class="cst-f"><label>계획</label><ul>${c.plans.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}${c.goal ? `<div class="cst-f"><label>목표</label><div>${esc(c.goal)}</div></div>` : ''}
        <div class="row" style="justify-content:flex-end"><button class="btn sm ghost" data-act="cstEdit" data-v="${esc(c.name)}">✎ 고치기</button><button class="btn sm ghost" data-act="cstDel" data-v="${esc(c.name)}">삭제</button></div></details>`).join('') : infEmpty('💗', '아직 기록된 캐릭터 상태가 없어요', 0)}`; }
  if (tab === 'ent') { if (!mem.entities.length) return infEmpty('🐹', '아직 등장 개체가 없어요', 1);
    const kinds = [...new Set(mem.entities.map(e => e.kind || '기타'))];
    return kinds.map(k => `<div class="inf-sec">${esc(k)} <span class="muted">${mem.entities.filter(e => (e.kind || '기타') === k).length}</span></div>${mem.entities.filter(e => (e.kind || '기타') === k).map(e => `<button class="inf-item" data-act="infEnt" data-id="${e.id}"><span class="inf-av">${esc([...e.name][0] || '?')}</span><span class="grow"><b>${esc(e.name)}</b><small>${esc(e.desc)}</small></span></button>`).join('')}`).join(''); }
  if (tab === 'ev') { const bms = chat.messages.filter(m => m.bookmark);
    const seg = `<div class="seg sm inf-seg"><button class="${S.inf.ev !== 'bm' ? 'on' : ''}" data-act="infEvSeg" data-v="">사건 ${mem.events.length}</button><button class="${S.inf.ev === 'bm' ? 'on' : ''}" data-act="infEvSeg" data-v="bm">북마크 ${bms.length}</button></div>`;
    if (S.inf.ev === 'bm') return seg + (bms.length ? bms.map(m => `<div class="inf-item"><button class="grow inf-go" data-act="infGo" data-id="${m.id}"><b>🔖 ${esc(m.bookmark.memo || '메모 없음')}</b><small>${esc(bodyOf(m.swipes[m.sel]).replace(/[*"]/g, '').slice(0, 80))}</small></button><button class="ib" data-act="bmDel" data-id="${m.id}" aria-label="북마크 삭제">✕</button></div>`).join('') : '<div class="inf-empty"><div class="ie-ic">🔖</div><b>북마크가 없어요</b><span>답변의 ⋮ 메뉴에서 북마크할 수 있어요</span></div>');
    return seg + (mem.events.length ? `<div class="inf-tl">${[...mem.events].reverse().map(e => `<div class="inf-ev"><i></i><div class="grow"><b>${esc(e.title)}</b>${e.detail ? `<small>${esc(e.detail)}</small>` : ''}<span class="muted inf-at">${e.at ? `${e.at}번째 메시지 무렵` : ''}</span></div><button class="ib" data-act="infEvDel" data-id="${e.id}" aria-label="사건 삭제">✕</button></div>`).join('')}</div>` : infEmpty('🕒', '아직 기록된 사건이 없어요', 1)); }
  if (tab === 'hook') { if (!mem.hooks.length) return infEmpty('🎣', '아직 떡밥이 없어요', 1);
    const open = mem.hooks.filter(h => !h.done), done = mem.hooks.filter(h => h.done);
    const row = h => `<div class="inf-item hook ${h.done ? 'done' : ''}"><button class="hk" data-act="infHook" data-id="${h.id}" aria-label="${h.done ? '다시 열기' : '풀림으로 표시'}">${h.done ? '✓' : ''}</button><span class="grow">${esc(h.text)}</span><button class="ib" data-act="infHookDel" data-id="${h.id}" aria-label="떡밥 삭제">✕</button></div>`;
    return `<div class="inf-sec">안 풀린 떡밥 <span class="muted">${open.length}</span></div>${open.map(row).join('') || '<p class="hint">모두 풀렸어요.</p>'}${done.length ? `<div class="inf-sec">풀린 떡밥 <span class="muted">${done.length}</span></div>${done.map(row).join('')}` : ''}<p class="hint">안 풀린 떡밥은 AI에게 전달돼 이야기 속에서 자연스럽게 회수하도록 해요.</p>`; }
  if (tab === 'mem') { const ltm = ltmOf(ch), dia = diaryOf(ch), sub2 = S.inf.mem || 'ltm';
    const seg = `<div class="seg sm inf-seg"><button class="${sub2 === 'ltm' ? 'on' : ''}" data-act="infMemSeg" data-v="ltm">장기기억 ${ltm.length}</button><button class="${sub2 === 'diary' ? 'on' : ''}" data-act="infMemSeg" data-v="diary">일기 ${dia.length}</button></div>`;
    if (sub2 === 'diary') { const busy = S.busy['diary' + ch.id];
      return seg + `<div class="cs-card"><label class="cs-row sw-row"><span>자동 일기<small>대화한 다음 날, ${esc(ch.name)}가 전날 일을 일기로 남겨요 (보조 작업용 모델 사용)</small></span><input type="checkbox" data-act="diaryAuto" ${ch.autoDiary !== false ? 'checked' : ''}></label>
        <button class="btn sub sm" data-act="diaryNow" ${busy ? 'disabled' : ''}>${busy ? '쓰는 중…' : '✍️ 오늘 일기 지금 쓰게 하기'}</button></div>`
        + (dia.length ? [...dia].reverse().map((d, i) => `<details class="diary" ${i === 0 ? 'open' : ''}><summary><b class="grow">${esc(d.title || '무제')}</b><span class="muted">${esc(d.day)}${d.mood ? ' · ' + esc(d.mood) : ''}</span></summary><div class="diary-txt">${esc(d.text).replace(/\n/g, '<br>')}</div><div class="row" style="justify-content:flex-end"><button class="btn sm ghost" data-act="diaryRe" data-v="${esc(d.day)}">다시 쓰기</button><button class="btn sm ghost" data-act="diaryDel" data-id="${d.id}">삭제</button></div></details>`).join('')
          : infEmpty('📔', '아직 일기가 없어요', 0)); }
    const row = x => `<div class="inf-item ltm ${x.pin ? 'pin' : ''}"><button class="ib" data-act="ltmPin" data-id="${x.id}" aria-label="${x.pin ? '고정 해제' : '고정'}" title="${x.pin ? '고정 해제' : '항상 기억하도록 고정'}">${x.pin ? '📌' : '📍'}</button><span class="grow"><span class="ltm-k">${esc(x.kind || '기타')}</span> ${esc(x.text)}</span><button class="ib" data-act="ltmDel" data-id="${x.id}" aria-label="삭제">✕</button></div>`;
    const pins = ltm.filter(x => x.pin), rest = ltm.filter(x => !x.pin).reverse();
    return seg + `<p class="hint" style="margin:4px 2px 10px">${esc(ch.name)}가 모든 대화방에서 이어서 기억하는 내용이에요. 대화를 요약할 때와 일기를 쓸 때 자동으로 쌓여요. 📌 고정한 기억은 항상 넣고, 나머지는 지금 대화와 관련 있는 것부터 골라 넣어요.</p>`
      + (ltm.length ? `${pins.length ? `<div class="inf-sec">고정 <span class="muted">${pins.length}</span></div>${pins.map(row).join('')}` : ''}<div class="inf-sec">기억 <span class="muted">${rest.length}</span></div>${rest.map(row).join('') || '<p class="hint">고정하지 않은 기억이 없어요.</p>'}` : infEmpty('🧠', '아직 장기기억이 없어요', 0)); }
  if (tab === 'sum') { const left = chat.messages.length - (mem.upto || 0);
    const nw = mem.now || {};
    return `<div class="cs-card"><div class="cs-sec">현재 시점</div><div class="now-row"><input id="now-d" type="text" placeholder="📅 날짜" value="${esc(nw.date || '')}" aria-label="이야기 속 날짜"><input id="now-t" type="text" placeholder="🕒 시각" value="${esc(nw.time || '')}" aria-label="시각"></div><input id="now-p" type="text" placeholder="📍 장소" value="${esc(nw.place || '')}" aria-label="장소"><p class="hint" style="margin:0">요약할 때 자동으로 채워지고, AI가 지금 시점으로 참고해요.</p></div>
      <div class="cs-card"><div class="cs-sec">줄거리 요약</div><p class="hint" style="margin:0">요약된 메시지 ${mem.upto || 0}개 · 아직 요약 안 된 메시지 ${left}개${S.settings.autoMemory ? '' : ' · 자동 요약 꺼짐'}</p>
      <textarea id="memSum" rows="12" placeholder="아직 요약이 없어요">${escT(mem.summary)}</textarea>
      <div class="row"><button class="btn sub grow" data-act="sumNow">${S.busy['sum' + chat.id] ? '요약하는 중…' : '지금 요약하기'}</button><button class="btn grow" data-act="infSumSave">✓ 저장</button></div></div>`; }
  const md = mediaOf(chat, ch);
  return md.length ? `<div class="inf-media">${md.map(x => `<button data-act="infGo" data-id="${x.mid}"><img src="${esc(x.src)}" alt="${esc(x.tag || '장면')}" loading="lazy"></button>`).join('')}</div>` : `<div class="inf-empty"><div class="ie-ic">🖼</div><b>아직 장면이 없어요</b><span>상황별 이미지가 답변에 나오면 여기 모여요</span></div>`;
}
function entEdit(e) {
  sheet(e ? '개체 수정' : '개체 추가', `<div class="pad"><div class="field"><label for="ent-n">이름</label><input id="ent-n" value="${esc(e?.name || '')}" placeholder="예: 세나 이즈미"></div>
    <div class="field"><label for="ent-k">종류</label><input id="ent-k" value="${esc(e?.kind || '인물')}" list="ent-kinds"><datalist id="ent-kinds"><option>인물</option><option>장소</option><option>물건</option><option>단체</option><option>기타</option></datalist></div>
    <div class="field"><label for="ent-d">설명</label><textarea id="ent-d" rows="4" placeholder="이 이야기에서 알려진 내용">${escT(e?.desc || '')}</textarea></div>
    <div class="row">${e ? `<button class="btn ghost" data-act="infEntDel" data-id="${e.id}">삭제</button>` : ''}<span class="grow"></span><button class="btn ghost" data-act="infBack">취소</button><button class="btn" data-act="infEntSave" data-id="${e?.id || ''}">저장</button></div></div>`);
}
function openInfo() {
  const tab = S.inf.tab, fab = { ent: 'infEntAdd', ev: S.inf.ev === 'bm' ? '' : 'infEvAdd', hook: 'infHookAdd', mem: (S.inf.mem || 'ltm') === 'ltm' ? 'ltmAdd' : '' }[tab];
  const html = `<div class="cs inf"><div class="cs-scroll" id="infScroll">${infBody()}</div>${fab ? `<button class="fab" data-act="${fab}" aria-label="추가">＋</button>` : ''}
    <div class="cs-tabs"><button class="cs-x" data-act="closeSheet" aria-label="닫기">✕</button>${INF_TABS.map(([k, n, i]) => `<button class="${tab === k ? 'on' : ''}" data-act="infTab" data-v="${k}"><span>${i}</span>${n}</button>`).join('')}</div></div>`;
  const open = $('.sheet .inf');
  if (open) { const y = $('#infScroll').scrollTop; open.outerHTML = html; if (S.inf.keepY) $('#infScroll').scrollTop = y; S.inf.keepY = false; }
  else sheet('', html, 'wide cs-sheet');
}
const infRe = () => { S.inf.keepY = true; openInfo(); };

// ================= 대화 캡처 이미지 =================
const CAP_BGS = ['#FFFFFF', '#14191E', '#F3FAFB', '#EEF7FD', '#FBF6EC', '#FDF3F7', '#F1EEFB', '#FFF4EC'];
function capRuns(text) { // [{t, k:'n'|'em'|'q'}]
  const runs = []; const re = /(\*[^*\n]+\*|"[^"\n]*"|“[^”\n]*”)/g; let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ t: text.slice(last, m.index), k: 'n' });
    runs.push(m[0][0] === '*' ? { t: m[0].slice(1, -1), k: 'em' } : { t: m[0], k: 'q' }); last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ t: text.slice(last), k: 'n' });
  return runs;
}
function renderCapture(opts) {
  const chat = curChat(), ch = charById(chat.charId);
  const W = 1080, PAD = 72, fs = opts.fs * 2.2, lh = fs * 1.65;
  const dark = isDark(opts.bg);
  const col = { n: dark ? '#E8F1F2' : '#1F3A45', em: dark ? '#9FB3BB' : '#6B8591', q: dark ? '#7FD6F7' : '#2F86B8', name: dark ? '#7FE0D3' : '#14897F', uname: dark ? '#9FB3BB' : '#6B8591', meta: dark ? '#6F8790' : '#9AB0B8',
    ubub: dark ? '#1F4D49' : '#D9F6F2', cbub: dark ? '#232B33' : '#FFFFFF', line: dark ? '#2C363F' : '#E3EEF0' };
  const font = (k, b) => `${k === 'em' ? 'italic ' : ''}${b ? '700 ' : '400 '}${fs}px "Pretendard","Apple SD Gothic Neo","Noto Sans KR",sans-serif`;
  const ctx = document.createElement('canvas').getContext('2d');
  const msgs = chat.messages.filter(m => S.capture.ids.has(m.id));
  // 블록 만들기
  const blocks = msgs.map(m => {
    const isU = m.role === 'user', name = isU ? userName() : ch.name;
    let text = sub(isU ? m.swipes[m.sel] : plainOf(bodyOf(m.swipes[m.sel])), ch).trim();
    if (opts.format === '대본') text = text; // 이름은 따로 그림
    return { isU, name, runs: capRuns(text) };
  });
  const innerW = opts.format === '대화' ? W - PAD * 2 - 64 : W - PAD * 2;
  function wrap(runs, maxW) {
    const lines = [[]]; let x = 0;
    const push = (ch, k) => { ctx.font = font(k); const w = ctx.measureText(ch).width; if (x + w > maxW && ch !== ' ') { lines.push([]); x = 0; if (ch === ' ') return; } lines.at(-1).push({ c: ch, k, w }); x += w; };
    for (const r of runs) for (const c of r.t) { if (c === '\n') { lines.push([]); x = 0; continue; } push(c, r.k); }
    return lines.map(l => { const out = []; for (const g of l) { if (out.length && out.at(-1).k === g.k) { out.at(-1).t += g.c; out.at(-1).w += g.w; } else out.push({ t: g.c, k: g.k, w: g.w }); } return out; });
  }
  const laid = blocks.map(b => {
    if (opts.format === '대본') { ctx.font = font('n', true); const nw = ctx.measureText(b.name + '  ').width; return { ...b, nw, lines: wrap(b.runs, innerW - nw) }; }
    return { ...b, lines: wrap(b.runs, innerW - (opts.format === '대화' ? 56 : 0)) };
  });
  const blockH = b => opts.format === '대화' ? fs * 1.4 + b.lines.length * lh + 56 + 28 : b.lines.length * lh + (opts.format === '소설' ? fs * 0.9 : fs * 1.1);
  const headH = fs * 3.4, footH = fs * 2.6;
  const pageH = opts.ratio === '1:1' ? W : opts.ratio === '3:4' ? W * 4 / 3 : Infinity;
  const pages = [[]]; let y = headH;
  for (const b of laid) { const h = blockH(b); if (y + h > pageH - footH && pages.at(-1).length) { pages.push([]); y = headH; } pages.at(-1).push(b); y += h; }
  return pages.map((pg, pi) => {
    const H = pageH === Infinity ? Math.min(16000, headH + pg.reduce((s, b) => s + blockH(b), 0) + footH) : pageH;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    g.fillStyle = opts.bg; g.fillRect(0, 0, W, H);
    g.textBaseline = 'top';
    g.font = font('n', true); g.fillStyle = col.name; g.fillText(ch.name, PAD, fs * 1.2);
    g.font = font('n'); g.fillStyle = col.meta; g.textAlign = 'right'; g.fillText(chat.title, W - PAD, fs * 1.2); g.textAlign = 'left';
    g.fillStyle = col.line; g.fillRect(PAD, headH - fs * 0.9, W - PAD * 2, 2);
    let yy = headH;
    for (const b of pg) {
      const drawLines = (x0, y0) => b.lines.forEach((ln, li) => { let x = x0; for (const r of ln) { g.font = font(r.k); g.fillStyle = b.isU && opts.format === '소설' && r.k === 'n' ? col.em : col[r.k]; g.fillText(r.t, x, y0 + li * lh + (lh - fs) / 2); x += r.w; } });
      if (opts.format === '대화') {
        g.font = font('n', true); g.fillStyle = b.isU ? col.uname : col.name; g.textAlign = b.isU ? 'right' : 'left';
        g.fillText(b.name, b.isU ? W - PAD : PAD, yy); g.textAlign = 'left';
        const bw = Math.max(...b.lines.map(l => l.reduce((s, r) => s + r.w, 0)), fs) + 56, bh = b.lines.length * lh + 56;
        const bx = b.isU ? W - PAD - bw : PAD, by = yy + fs * 1.4;
        g.fillStyle = b.isU ? col.ubub : col.cbub; g.beginPath(); if (g.roundRect) g.roundRect(bx, by, bw, bh, 34); else g.rect(bx, by, bw, bh); g.fill();
        if (!b.isU && !dark) { g.strokeStyle = col.line; g.lineWidth = 2; g.stroke(); }
        drawLines(bx + 28, by + 28);
      } else if (opts.format === '대본') {
        g.font = font('n', true); g.fillStyle = b.isU ? col.uname : col.name; g.fillText(b.name, PAD, yy + (lh - fs) / 2);
        drawLines(PAD + b.nw, yy);
      } else drawLines(PAD, yy);
      yy += blockH(b);
    }
    g.font = font('n'); g.fillStyle = col.meta; g.fillText('MINTCHAT', PAD, H - footH + fs * 0.8);
    if (pages.length > 1) { g.textAlign = 'right'; g.fillText(`${pi + 1} / ${pages.length}`, W - PAD, H - footH + fs * 0.8); g.textAlign = 'left'; }
    return c;
  });
}
function capOpts() { return S.capture.opts || (S.capture.opts = { format: '대화', ratio: '자유', bg: '#FFFFFF', fs: 15 }); }
function renderCapSheet() {
  const o = capOpts();
  sheet('대화 캡처', `<div class="pad">
    <div class="cap-prev" id="capPrev"></div>
    <div class="field"><label>형식</label>${seg('capFormat', ['대화', '대본', '소설'], o.format)}</div>
    <div class="field"><label>비율</label>${seg('capRatio', ['자유', '3:4', '1:1'], o.ratio)}</div>
    <div class="field"><label>배경</label><div class="swatches">${CAP_BGS.map(c => `<button class="sw ${c === o.bg ? 'on' : ''}" style="background:${c}" data-act="capBg" data-v="${c}" aria-label="배경 ${c}"></button>`).join('')}</div></div>
    <div class="field"><label>글자 크기</label><div class="row"><button class="btn sm ghost" data-act="capFs" data-d="-1">−</button><b id="capFsV">${o.fs}</b><button class="btn sm ghost" data-act="capFs" data-d="1">+</button></div></div>
    <div class="row"><button class="btn ghost grow" data-act="closeSheet">취소</button><button class="btn grow" data-act="capSave">이미지 저장</button></div></div>`, 'wide');
  drawCapPreview();
}
function drawCapPreview() {
  const box = $('#capPrev'); if (!box) return;
  const pages = renderCapture(capOpts()); S.capture.pages = pages;
  box.innerHTML = ''; const c = pages[0]; c.className = 'cap-canvas'; box.append(c);
  if (pages.length > 1) box.insertAdjacentHTML('beforeend', `<div class="muted" style="text-align:center">총 ${pages.length}장으로 나눠 저장돼요</div>`);
}


// ================= ⚙ 채팅 설정 시트 (리핀식: 채팅 · 출력 · 프로필 · 유저 노트) =================
const CS_TABS = [['chat', '채팅', '💬'], ['out', '출력', '🎚'], ['prof', '프로필', '👤'], ['note', '유저 노트', '📝']];
const THEMES4 = [['chat', '대화'], ['script', '대본'], ['novel', '소설'], ['cinema', '시네마']];
const PALETTE = ['#FFFFFF', '#E6E6EC', '#B4B4C0', '#7C7C8A', '#4A4A56', '#2A2A33', '#141419', '#000000', '#F2C38B', '#E9D27A', '#F09A9A', '#EE9AC9', '#B9A6F2', '#93C9F0', '#86D9C3', '#A9D98E', '#26265E', '#3A3A8F', '#1F4D49', '#2E5C7A', '#5C3A7A', '#7A2E46', '#5C4A2E', '#2E5C3A'];
const COLOR_KEYS = [['bg', '배경'], ['uBub', '내 말풍선'], ['cBub', '캐릭터 말풍선'], ['narr', '나레이션'], ['dial', '대사'], ['act', '행동지문'], ['uDial', '유저 대사'], ['uAct', '유저 행동지문']];
const csCh = () => charById(curChat()?.charId);
const stepper = (k, v, unit = '') => `<span class="stp"><button data-act="csStep" data-k="${k}" data-d="-1">−</button><b>${v}${unit}</b><button data-act="csStep" data-k="${k}" data-d="1">+</button></span>`;
const segCS = (k, opts, v) => `<span class="seg sm">${opts.map(([val, n]) => `<button class="${v === val ? 'on' : ''}" data-act="csSet" data-k="${k}" data-v="${val}">${n}</button>`).join('')}</span>`;
function csPreview(ch) {
  const L = lookOf(ch), rf = ['chat', 'cinema'].includes(L.theme);
  const a = '창문 너머로 노을이 스며들었다.\n"오늘 하루는 어땠어?" *고개를 살짝 기울인다*', u = '"나도 그 생각 했어." *웃으며 고개를 끄덕인다*';
  const A2 = rf ? `<div class="m rf"><div class="body"><div class="rf-body">${riffinHTML(sub(a, ch), ch)}</div></div></div>`
    : `<div class="m assistant">${avatar(ch, 'sm')}<div class="body"><div class="name">${esc(ch.name)}</div><div class="bub">${fmtRich(sub(a, ch), ch)}</div></div></div>`;
  return `<div class="cs-prev chatbg" id="csPrev"><div class="cs-dots"><i></i><i></i><i></i><span>미리보기</span></div><div class="msgs">${A2}<div class="m user">${avatar(userObj(), 'sm')}<div class="body"><div class="name">${esc(userName())}</div><div class="bub">${fmt(sub(u, ch))}</div></div></div></div></div>`;
}
function csBody() {
  const chat = curChat(), ch = csCh(), L = lookOf(ch), cs = S.cs;
  if (cs.tab === 'chat') {
    if (cs.sub === 'viewer') return `<div class="cs-head"><button class="ib" data-act="csSub" data-v="">‹</button><b>뷰어</b></div>${csPreview(ch)}
      <div class="cs-card"><div class="cs-row"><span>글꼴</span><select data-cs="font">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}" ${L.font === k ? 'selected' : ''}>${f[0]}</option>`).join('')}</select></div>
      <div class="cs-row"><span>글자 크기</span>${stepper('fs', L.fs)}</div><div class="cs-row"><span>줄 간격</span>${stepper('lh', Number(L.lh).toFixed(1))}</div>
      <div class="cs-row"><span>문단 간격</span>${stepper('pg', L.pg)}</div><div class="cs-row"><span>자간</span>${stepper('ls', L.ls)}</div>
      <div class="cs-row"><span>줄바꿈</span>${segCS('wrap', [['char', '글자 단위'], ['word', '단어 단위']], L.wrap)}</div>
      <div class="cs-row"><span>정렬</span>${segCS('align', [['left', '왼쪽'], ['justify', '양쪽']], L.align)}</div>
      <div class="cs-row"><span>대화 블록</span>${segCS('block', [['merge', '합치기'], ['split', '분리']], L.block)}</div>
      <div class="cs-row"><span>채팅창 좌우 여백</span>${stepper('pad', L.pad, 'px')}</div></div>
      <button class="btn ghost" style="width:100%" data-act="csReset" data-v="viewer">↺ 기본값으로 되돌리기</button>`;
    if (cs.sub === 'color') { const k = cs.color || 'bg';
      return `<div class="cs-head"><button class="ib" data-act="csSub" data-v="">‹</button><b>채팅 색상</b></div>
      <div class="cs-colors">${COLOR_KEYS.map(([kk, n]) => `<button class="cs-ck ${kk === k ? 'on' : ''} ${kk === 'bg' || kk === 'uAct' ? 'wide' : ''}" data-act="csColorKey" data-v="${kk}"><span>${n}</span><i style="background:${L[kk] || 'transparent'}" class="${L[kk] ? '' : 'none'}"></i></button>`).join('')}</div>
      <div class="cs-pal"><button class="sw none" data-act="csColor" data-v="" title="기본값" aria-label="기본값"></button>${PALETTE.map(c => `<button class="sw ${L[k] === c ? 'on' : ''}" style="background:${c}" data-act="csColor" data-v="${c}" aria-label="${c}"></button>`).join('')}<label class="sw rainbow" title="직접 고르기"><input type="color" data-cs-color value="${/^#/.test(L[k]) ? L[k] : '#888888'}"></label></div>
      ${csPreview(ch)}
      <div class="cs-card"><div class="cs-row"><span>배경 사진</span><span><button class="btn sm sub" data-act="csBgImg">사진 고르기</button>${L.bgImg ? ' <button class="btn sm ghost" data-act="csBgClear">빼기</button>' : ''}</span></div>
      ${L.bgImg ? `<div class="cs-row"><span>배경 어둡게</span>${stepper('dim', Math.round(L.dim * 100), '%')}</div>` : ''}
      <div class="cs-row"><span>색 조합</span><span class="row" style="gap:4px">${Object.keys(LOOK_PRESETS).map(n => `<button class="btn sm ghost" data-act="csPreset" data-v="${n}">${n}</button>`).join('')}</span></div></div>
      <button class="btn ghost" style="width:100%" data-act="csReset" data-v="color">↺ 기본값으로 되돌리기</button>`; }
    if (cs.sub === 'fx') return `<div class="cs-head"><button class="ib" data-act="csSub" data-v="">‹</button><b>표시 · 효과</b></div>
      <div class="cs-card"><div class="cs-sec">표시</div>
      <label class="cs-row sw-row"><span>이미지 표시<small>상황별 이미지를 본문에 함께 표시</small></span><input type="checkbox" data-cs="showImg" ${L.showImg !== false ? 'checked' : ''}></label>
      <label class="cs-row sw-row"><span>상태창 표시<small>답변 아래 상태창 카드</small></span><input type="checkbox" data-cs-ch="statusOn" ${ch.statusOn ? 'checked' : ''}></label>
      <label class="cs-row sw-row"><span>선택지 모드<small>답변마다 다음 행동 선택지를 보여줘요</small></span><input type="checkbox" data-cs-chat="choiceMode" ${chat.choiceMode ? 'checked' : ''}></label></div>
      <div class="cs-card"><div class="cs-sec">효과</div>
      <div class="cs-row"><span>타이핑 속도<small>10은 바로바로, 낮을수록 천천히</small></span>${stepper('typing', L.typing ?? 10)}</div>
      <label class="cs-row sw-row"><span>답변 완료 햅틱<small>답변이 다 오면 짧게 진동으로 알려요</small></span><input type="checkbox" data-cs="haptic" ${L.haptic !== false ? 'checked' : ''}></label></div>`;
    return `<div class="cs-card"><div class="cs-row"><b class="cs-tl">${esc(chat.title)}</b><button class="ib" data-act="renameChat" data-id="${chat.id}" aria-label="이름 변경">✎</button></div>
      <div class="cs-4"><button data-act="newChatHere"><span>＋</span>새 시간선</button><button data-act="dupChat"><span>⧉</span>복제</button><button data-act="chatList" data-id="${ch.id}"><span>⇄</span>전환</button><button data-act="exportChat" data-id="${chat.id}"><span>⇩</span>내보내기</button></div></div>
      <div class="cs-card"><div class="cs-row"><b>대화 테마</b><button class="lnk" data-act="csSub" data-v="viewer">미리보기 ›</button></div>
      <div class="cs-themes">${THEMES4.map(([v, n]) => `<button class="cs-th ${L.theme === v ? 'on' : ''}" data-act="csSet" data-k="theme" data-v="${v}"><span class="thi th-${v}"><i></i><i></i><i></i></span>${n}${v === 'cinema' ? '<sup>BETA</sup>' : ''}</button>`).join('')}</div></div>
      <div class="cs-card">
      <button class="cs-row cs-link" data-act="csSub" data-v="viewer"><span>뷰어</span><span class="muted">${FONTS[L.font]?.[0] || '프리텐다드'} · ${L.fs}px ›</span></button>
      <button class="cs-row cs-link" data-act="csSub" data-v="color"><span>채팅 색상</span><span class="dots">${['uBub', 'cBub', 'narr', 'dial', 'act', 'uDial'].map(k => `<i style="background:${L[k] || 'var(--line)'}"></i>`).join('')} ›</span></button>
      <button class="cs-row cs-link" data-act="lookSheet"><span>상세 꾸미기</span><span class="muted">예전 방식 ›</span></button>
      <button class="cs-row cs-link" data-act="csSub" data-v="fx"><span>표시 · 효과</span><span class="muted">이미지 · 상태창 · 선택지 ›</span></button></div>`;
  }
  if (cs.tab === 'out') { const r = respOf(chat), st = S.settings;
    const sg = (k, opts, v) => `<div class="seg" data-k="${k}">${opts.map(o => `<button type="button" data-act="segPick" data-v="${esc(o)}" class="${o === v ? 'on' : ''}">${esc(o)}</button>`).join('')}</div>`;
    return `<div class="cs-card"><div class="cs-sec">응답 설정</div>
      <div class="field"><label>사고량</label>${segCS('think', [['', '기본'], ['Low', 'Low'], ['Mid', 'Mid'], ['High', 'High']], st.think || '')}<span class="hint">생각하는 모델(o-시리즈·Claude·Gemini 2.5 등)에서만 적용돼요. 높을수록 느리고 비용이 늘어요.</span></div>
      <div class="field"><label>캐릭터 속마음</label>${segCS('inner', [['', '켜기'], ['off', '끄기']], st.inner || '')}<span class="hint">답하기 전에 캐릭터가 유저 말의 속뜻·자기 감정·반응 방향을 속으로 정리한 뒤 답해요. 화면엔 답만 보이고, 메시지 ⋮ → 속마음 보기로 확인할 수 있어요. 답변마다 출력 토큰이 조금 늘어요.</span></div>
      <div class="field"><label>응답 길이</label>${sg('rLength', ['짧게', '보통', '길게'], r.length)}</div>
      <div class="field"><label>기억 주입량</label>${segCS('memInject', [['낮음', '낮음'], ['보통', '보통'], ['높음', '높음']], st.memInject || '보통')}<span class="hint">사건은 최대 ${({ 낮음: 10, 보통: 30, 높음: 80 })[st.memInject || '보통']}개, 장기기억은 고정한 것 + ${({ 낮음: 8, 보통: 16, 높음: 32 })[st.memInject || '보통']}개를 넣어요. 최근 것 일부는 항상, 나머지는 지금 대화와 관련 있는 것부터 골라요.</span></div></div>
      <div class="cs-card"><div class="cs-sec">스타일</div>
      <div class="field"><label>문체 엔진</label><select id="cs-engine">${Object.keys(allEngines()).map(k => `<option ${k === r.engine ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select><span class="hint" id="cs-eng-d">${esc(allEngines()[r.engine] || '')}</span></div>
      <div class="field"><label>나레이션</label>${sg('rNarr', ['기본', '대사 위주', '나레이션 없음'], r.narration)}</div>
      <div class="field"><label>시점</label>${sg('rPov', ['1인칭', '2인칭', '3인칭'], r.pov)}</div>
      <div class="field"><label>시제</label>${sg('rTense', ['과거', '현재'], r.tense)}</div>
      <div class="field"><label>행동 지문</label>${sg('rAction', ['있음', '없음'], r.action)}</div>
      <div class="field"><label>전개 속도</label>${sg('rPace', ['빠르게', '자연스럽게', '느리게'], r.pace)}</div>
      <div class="field"><label>능동성</label>${sg('rActive', ['낮음', '보통', '높음'], r.active)}</div>
      <div class="row"><button class="btn ghost grow" data-act="respReset">캐릭터 기본값</button><button class="btn grow" data-act="csRespSave">이 대화에 적용</button></div></div>
      ${usageCardHTML(chat)}`; }
  if (cs.tab === 'prof') { const ps = (ch.userProfiles || []).filter(x => x.name?.trim()), cur = chat.userProfile?.name;
    return `<div class="cs-card cs-me">${avatar(userObj(), 'lg')}<div class="grow"><b>${esc(userName())}</b><div class="muted cs-desc">${esc(chat.userProfile?.desc || persona()?.desc || '설명이 없어요')}</div></div></div>
      <div class="cs-card"><div class="cs-sec">이 대화에서 쓸 프로필</div>${ps.length ? '<div class="muted" style="font-size:12px;margin:2px 0 6px">제작자 제공 프로필</div>' : ''}
      ${ps.map(x => `<button class="cs-prof ${cur === x.name ? 'on' : ''}" data-act="pickProfile" data-c="${chat.id}" data-id="${x.id}">${avatar(x, 'sm')}<span class="grow"><b>${esc(x.name)}</b><small>${esc(x.desc || '')}</small></span>${cur === x.name ? '✓' : ''}</button>`).join('')}
      <div class="muted" style="font-size:12px;margin:10px 0 6px">내 프로필 (페르소나)</div>
      ${S.personas.map(x => `<button class="cs-prof ${!cur && S.settings.activePersona === x.id ? 'on' : ''}" data-act="csPersona" data-id="${x.id}">${avatar(x, 'sm')}<span class="grow"><b>${esc(x.name)}</b><small>${esc(x.desc || '')}</small></span>${!cur && S.settings.activePersona === x.id ? '✓' : ''}</button>`).join('') || '<p class="hint">아직 페르소나가 없어요.</p>'}
      <button class="btn sub" style="width:100%;margin-top:8px" data-act="nav" data-v="persona">＋ 새 프로필 추가 · 관리</button></div>`; }
  return `<div class="cs-card"><div class="cs-sec">이 대화의 유저 노트</div><p class="hint" style="margin-top:0">이 대화에서만 AI가 꼭 지킬 설정·요청을 적어요. (모든 대화에 쓰는 노트는 아래 ‘공용 노트’)</p>
    <textarea id="cs-note" rows="10" maxlength="5000" placeholder="예: 리리는 레오의 연인이다. 둘은 동거 중이다.">${escT(chat.userNote || '')}</textarea>
    <div class="row" style="margin-top:6px"><span class="muted" style="font-size:12px"><span id="cs-note-n">${(chat.userNote || '').length}</span> / 5000</span><span class="grow"></span><button class="btn sm ghost" data-act="csNoteImport">가져오기</button><button class="btn sm" data-act="csNoteSave">✓ 저장</button></div></div>
    <div class="cs-card"><div class="cs-sec">내 메모</div><p class="hint" style="margin-top:0">나만 보는 메모예요. AI에게는 보내지 않아요.</p><textarea id="cs-memo" rows="4" maxlength="5000" placeholder="예: 다음엔 바닷가 데이트 장면 해 보기">${escT(chat.privMemo || '')}</textarea><div class="row" style="margin-top:6px"><span class="grow"></span><button class="btn sm" data-act="csMemoSave">✓ 저장</button></div></div>
    <div class="cs-card"><div class="cs-sec">공용 노트 (모든 대화)</div>${notes().map(n => `<label class="switch note-row"><input type="checkbox" data-act="toggleNote" data-id="${n.id}" ${n.on ? 'checked' : ''}> <span><b>${esc(n.title)}</b><br><span class="muted">${esc(n.content)}</span></span></label>`).join('') || '<p class="hint">공용 노트가 없어요.</p>'}
    <button class="btn ghost" style="width:100%;margin-top:6px" data-act="gotoNotes">공용 노트 · 단축어 편집</button></div>`;
}
function usageCardHTML(chat) {
  const { model } = cfg(), pr = priceOf(model) || {}, st = S.settings, U = S.usage || { days: {} };
  const p = buildPrompt(chat, chat.messages.length), nextIn = estPrompt(p), nextOut = p.maxTokens || st.maxTokens;
  const today = usageSum([U.days[dayKey()]]), mon = usageSum(Object.entries(U.days).filter(([k]) => k.startsWith(dayKey().slice(0, 7))).map(([, v]) => v)), cu = chatUsage(chat);
  const c1 = costOf({ model, in: nextIn, out: 0 }), c2 = costOf({ model, in: nextIn, out: nextOut });
  const tot = (r, extra = '') => `${r.est ? '≈' : ''}입력 ${fmtN(r.in)} · 출력 ${fmtN(r.out)}${extra}${r.costKnown && (r.in || r.out) ? `<br><b>${money(r.cost)}</b>` : r.in || r.out ? '<br><span class="muted">가격을 넣으면 금액이 나와요</span>' : ''}`;
  return `<div class="cs-card" id="usageCard"><div class="cs-sec">사용량 · 비용</div>
    <div class="uc-row"><span>다음 요청 (추정)</span><div>입력 약 ${fmtN(nextIn)} 토큰${c1 != null ? `<br><b>${money(c1)}</b> + 출력(최대 ${fmtN(nextOut)} 토큰이면 최대 ${money(c2)})` : ''}</div></div>
    <div class="uc-row"><span>이 대화 누적</span><div>${cu.n ? tot(cu, ` · 답변 ${cu.n}번`) : '아직 기록 없음'}</div></div>
    <div class="uc-row"><span>오늘 전체</span><div>${today.calls ? tot(today, ` · 요청 ${today.calls}번${today.aux ? `(보조 ${today.aux})` : ''}`) : '아직 기록 없음'}</div></div>
    <div class="uc-row"><span>이번 달</span><div>${mon.calls ? tot(mon, ` · 요청 ${mon.calls}번`) : '아직 기록 없음'}</div></div>
    <div class="cs-sec" style="margin-top:8px;font-size:14px">${esc(model || '모델 없음')} 가격 <small class="muted" style="font-weight:400">100만 토큰당 달러</small></div>
    <div class="uc-price"><label>입력<input type="number" step="any" min="0" id="pr-in" value="${pr.in ?? ''}" placeholder="예: 3"></label><label>출력<input type="number" step="any" min="0" id="pr-out" value="${pr.out ?? ''}" placeholder="예: 15"></label><label>캐시 읽기<input type="number" step="any" min="0" id="pr-cache" value="${pr.cache ?? ''}" placeholder="없으면 비움"></label></div>
    <div class="uc-price"><label>환율 (1달러 = 원)<input type="number" step="1" min="0" id="pr-krw" value="${st.krwRate ?? ''}" placeholder="예: 1350"></label></div>
    <p class="hint" style="margin:0">가격은 쓰는 서비스의 요금표에서 확인해 넣어 주세요. OpenRouter는 서버가 실제 금액을 알려줘서 가격을 안 넣어도 돼요. 토큰 수는 서버가 알려준 실제 값이고, ≈ 표시는 서버가 알려주지 않아 추정한 값이에요. 요약·상태·핸드폰 같은 보조 요청도 '오늘 전체'에 들어가요.</p>
    <label class="cs-row sw-row"><span>답변 아래 사용량 표시</span><input type="checkbox" id="pr-show" ${st.showUsage !== false ? 'checked' : ''}></label>
    <label class="cs-row sw-row"><span>프롬프트 캐싱 (Claude)<small>설정과 지난 대화를 캐시에 저장해 다음 턴부터 싸게 읽어요. 캐시는 5분 동안 유지되고, 5분 넘게 쉬면 한 번 다시 저장돼요.</small></span><input type="checkbox" id="pr-cache-on" ${st.promptCache !== false ? 'checked' : ''}></label>
    <button class="btn" data-act="priceSave">✓ 가격 저장</button></div>`;
}
function openCS() {
  const html = `<div class="cs"><div class="cs-scroll" id="csScroll">${csBody()}</div>
    <div class="cs-tabs"><button class="cs-x" data-act="closeSheet" aria-label="닫기">✕</button>${CS_TABS.map(([k, n, i]) => `<button class="${S.cs.tab === k ? 'on' : ''}" data-act="csTab" data-v="${k}"><span>${i}</span>${n}</button>`).join('')}</div></div>`;
  const open = $('.sheet .cs');
  if (open) { const y = $('#csScroll').scrollTop; open.outerHTML = html; $('#csScroll').scrollTop = S.cs.keepY ? y : 0; S.cs.keepY = false; }
  else sheet('', html, 'wide cs-sheet');
  const pv = $('#csPrev'); if (pv) applyLook(pv, csCh());
}
async function csSaveLook(patch) {
  const ch = csCh(); ch.look = { ...(ch.look || {}), ...patch }; await put('characters', ch);
  applyLook($('#chatScroll'), ch); renderMsgs(false); S.cs.keepY = true; openCS();
}

// ================= 핸드폰 엿보기 (리핀식: 누구 폰 → 부팅 → 홈 화면 · 앱) =================
const WALLS = { sunset: ['노을', 'linear-gradient(180deg,#3B2A6B 0%,#8B3F7A 45%,#E0857A 100%)'], sea: ['바다', 'linear-gradient(180deg,#0E2F44 0%,#14646E 50%,#4FB3B0 100%)'], rose: ['장미', 'linear-gradient(180deg,#5A1E3C 0%,#A3456E 50%,#E7A1B8 100%)'], forest: ['숲', 'linear-gradient(180deg,#14301F 0%,#2F6B43 55%,#8FC27F 100%)'] };
const PH_APPS = [['memo', '메모', '📒', '#F7D54A'], ['diary', '일기', '📔', '#E26D8C'], ['wallet', '지갑', '💳', '#2B2B30'], ['watch', '시청 기록', '▶', '#E5332A'], ['settings', '설정', '⚙', '#8E8E93']];
const PH_DOCK = [['calls', '전화', '📞', '#34C759'], ['msgs', '메시지', '💬', '#34C759'], ['web', '인터넷', '🌐', '#2F7BF6']];
const BOOT_STEPS = ['메시지를 동기화하는 중', '통화 기록을 불러오는 중', '메모와 일정을 여는 중', '결제 내역을 확인하는 중', '알림을 준비하는 중'];
function phOwners(ch) { return [{ key: 'main', name: ch.name, avatar: ch.avatar, desc: [ch.description, ch.personality].filter(Boolean).join('\n') }, ...(ch.cast || []).filter(c => c.name?.trim()).map(c => ({ key: c.id, name: c.name, avatar: c.avatar, desc: c.desc || '' }))]; }
function phStore(chat) { chat.phones ||= {}; if (chat.phone?.data && !chat.phones.main) { chat.phones.main = [{ id: uid(), t: chat.phone.at || Date.now(), at: chat.messages.length, data: chat.phone.data }]; delete chat.phone; } return chat.phones; }
function phSnap(chat, owner) { const list = phStore(chat)[owner] || []; return list.find(x => x.id === S.params.snap) || list.at(-1); }
const phWho = (ch, name) => { const n = (name || '').replace(/[♡♥☆★~]/g, '').trim(); if (!n) return { name: '?' };
  const near = (a, b) => a && b && (a === b || (Math.min(a.length, b.length) >= 2 && (a.includes(b) || b.includes(a))));
  if (n === userName() || (userName().length >= 2 && near(n, userName()))) return userObj();
  if (near(n, ch.name) || ch.name.split(/\s+/).some(w => w.length >= 2 && w === n)) return ch;
  return (ch.cast || []).find(c => near(n, c.name) || (c.name || '').split(/\s+/).some(w => w.length >= 2 && w === n)) || { name: n }; };
const phArr = x => Array.isArray(x) ? x : [];
function phAppHTML(ch, D, owner) {
  const app = S.params.app, sub2 = S.params.sub, back = (t, act = 'phApp', v = '') => `<div class="pa-nav"><button class="pa-back" data-act="${act}" data-v="${v}">‹ ${t}</button></div>`;
  if (app === 'msgs') { const rooms = phArr(D.messages);
    if (sub2 != null && rooms[sub2]) { const r = rooms[sub2], w = phWho(ch, r.name);
      return `<div class="pa-room"><div class="pa-rhead"><button class="pa-back" data-act="phSub" data-v="">‹</button><div class="pa-rwho">${avatar(w, 'sm')}<span>${esc(r.name)} ›</span></div></div>
        <div class="pa-bubs">${r.time ? `<div class="pa-day">${esc(r.time)}</div>` : ''}${phArr(r.messages).map(m => `<div class="pa-b ${m.me ? 'me' : ''}">${esc(m.text)}</div>`).join('')}${phArr(r.messages).at(-1)?.me ? '<div class="pa-read">전송됨</div>' : ''}</div>
        <div class="pa-input"><span>＋</span><div>문자 메시지</div></div></div>`; }
    return `${back('')}<h1 class="pa-h">메시지</h1>${rooms.map((r, i) => `<button class="pa-row" data-act="phSub" data-v="${i}">${r.unread ? '<i class="pa-dot"></i>' : ''}${avatar(phWho(ch, r.name), '')}<span class="grow"><span class="pa-t"><b>${esc(r.name)}</b><small>${esc(r.time || '')} ›</small></span><small class="pa-2l">${esc(phArr(r.messages).at(-1)?.text || '')}</small></span></button>`).join('')}`; }
  if (app === 'memo') { const ms = phArr(D.memos);
    if (sub2 != null && ms[sub2]) { const m = ms[sub2]; return `${back('메모', 'phSub', '')}<div class="pa-date">${esc(m.time || '')}</div><h1 class="pa-h2">${esc(m.title)}</h1><div class="pa-txt">${esc(m.body)}</div>`; }
    const row = (m, i) => `<button class="pa-li" data-act="phSub" data-v="${i}"><b>${esc(m.title)}</b><small><span>${esc(m.time || '')}</span> ${esc((m.body || '').slice(0, 40))}</small></button>`;
    const pin = ms.map((m, i) => [m, i]).filter(([m]) => m.pinned), rest = ms.map((m, i) => [m, i]).filter(([m]) => !m.pinned);
    return `${back('')}<h1 class="pa-h">메모</h1>${pin.length ? `<div class="pa-gh">고정됨</div><div class="pa-grp">${pin.map(([m, i]) => row(m, i)).join('')}</div>` : ''}<div class="pa-gh">메모</div><div class="pa-grp">${rest.map(([m, i]) => row(m, i)).join('') || '<div class="pa-li muted">비어 있어요</div>'}</div><div class="pa-foot">메모 ${ms.length}개</div>`; }
  if (app === 'diary') { const ds = phArr(D.diary);
    if (sub2 != null && ds[sub2]) { const d = ds[sub2]; return `${back('일기', 'phSub', '')}<div class="pa-date c">${esc(d.date || '')}</div><h1 class="pa-h2">${esc(d.title)}</h1><div class="pa-txt">${esc(d.body)}</div>`; }
    return `${back('')}<h1 class="pa-h">일기</h1><div class="pa-grp">${ds.map((d, i) => `<button class="pa-li" data-act="phSub" data-v="${i}"><span class="pa-blue">${esc(d.date || '')}</span><b>${esc(d.title)}</b><small class="pa-2l">${esc(d.body || '')}</small></button>`).join('')}</div><div class="pa-foot">일기 ${ds.length}편</div>`; }
  if (app === 'wallet') { const W = D.wallet || {}, ps = phArr(W.payments);
    return `${back('')}<h1 class="pa-h">지갑</h1><div class="pa-card"><span>${esc(W.card || '체크카드')}</span><b>•••• ${String(1000 + (ch.name.length * 731) % 9000)}</b></div><div class="pa-gh">최근 결제</div><div class="pa-grp">${ps.map(x => `<div class="pa-li pa-pay"><span class="grow"><b>${esc(x.place)}</b><small>${esc(x.time || '')}</small></span><b class="pa-amt">${esc(String(x.amount))}</b></div>`).join('') || '<div class="pa-li muted">결제 내역이 없어요</div>'}</div>`; }
  if (app === 'watch') { const f = S.params.wf || '전체', ws = phArr(D.watch).filter(x => f === '전체' || (f === 'Shorts') === (x.type === 'shorts'));
    const days = [...new Set(ws.map(x => x.day || '최근'))];
    return `${back('')}<h1 class="pa-h">시청 기록</h1><div class="pa-chips">${['전체', '동영상', 'Shorts'].map(t => `<button class="${t === f ? 'on' : ''}" data-act="phWf" data-v="${t}">${t}</button>`).join('')}</div>
      ${days.map(dd => `<div class="pa-gh big">${esc(dd)}</div>${ws.filter(x => (x.day || '최근') === dd).map(x => x.type === 'shorts' ? `<div class="pa-short"><div class="pa-th sh" style="background:${phGrad(x.title)}"><span>${esc((x.title || '').slice(0, 14))}</span></div><b>${esc(x.title)}</b><small>조회수 ${esc(x.views || '')}</small></div>` : `<div class="pa-vid"><div class="pa-th" style="background:${phGrad(x.title)}"><em>${esc(x.dur || '')}</em></div><span class="grow"><b class="pa-2l">${esc(x.title)}</b><small>${esc(x.channel || '')} · 조회수 ${esc(x.views || '')}</small></span></div>`).join('')}`).join('') || '<p class="muted" style="text-align:center">기록이 없어요</p>'}`; }
  if (app === 'calls') { const f = S.params.cf || '전체', cs = phArr(D.calls).filter(c => f === '전체' || c.type === 'missed');
    return `${back('')}<h1 class="pa-h">최근 기록</h1><div class="pa-seg">${['전체', '부재중'].map(t => `<button class="${t === f ? 'on' : ''}" data-act="phCf" data-v="${t}">${t}</button>`).join('')}</div>
      <div class="pa-grp flat">${cs.map(c => `<div class="pa-li pa-call ${c.type === 'missed' ? 'miss' : ''}"><span class="ci">${c.type === 'out' ? '↗' : c.type === 'missed' ? '↙' : '↙'}</span><span class="grow"><b>${esc(c.name)}</b><small>${c.type === 'missed' ? '부재중 전화' : c.type === 'out' ? '발신 전화' : '받은 전화'}${c.dur ? ' · ' + esc(c.dur) : ''}</small></span><small>${esc(c.time || '')}</small></div>`).join('') || '<div class="pa-li muted">기록이 없어요</div>'}</div>`; }
  if (app === 'web') { const ws = phArr(D.web);
    return `${back('')}<h1 class="pa-h">인터넷</h1><div class="pa-sub">검색과 방문 기록</div><div class="pa-grp">${ws.map(x => `<div class="pa-li pa-web"><span class="pa-fav">${esc((x.domain || '?')[0].toUpperCase())}</span><span class="grow"><b>${esc(x.title)}</b><small>${esc(x.domain || '')} · ${esc(x.time || '')}</small>${x.query ? `<small class="pa-blue">🔍 ${esc(x.query)}</small>` : ''}</span></div>`).join('')}</div>`; }
  if (app === 'settings') { const ui = S.ph.ui, o = phOwners(ch).find(x => x.key === owner) || {};
    return `${back('')}<h1 class="pa-h">설정</h1><div class="pa-grp"><div class="pa-li pa-prof">${avatar(o, '')}<span class="grow"><b>${esc(o.name)}</b><small>${esc(D.profileNote || `${o.name}의 폰`)}</small></span></div></div>
      <div class="pa-grp"><div class="pa-li pa-set"><span class="si" style="background:#34C759">🔋</span><span class="grow">배터리</span><small>${esc(String(D.battery ?? ''))}${/%/.test(String(D.battery)) ? '' : '%'}</small></div><div class="pa-li pa-set"><span class="si" style="background:#8E8E93">🕒</span><span class="grow">날짜 및 시간</span><small>${esc(D.date || '')}</small></div></div>
      <div class="pa-grp"><div class="pa-li pa-set"><span class="si" style="background:#5E5CE6">⌛</span><span class="grow">스크린 타임</span><small>${esc(D.screenTime || '')} ›</small></div></div>
      <div class="pa-gh">배경화면</div><div class="pa-grp pa-walls"><button class="pa-w add" data-act="phWallPhoto"><span>＋</span>사진 선택</button>${Object.entries(WALLS).map(([k, [n, g]]) => `<button class="pa-w ${ui.wall === k ? 'on' : ''}" data-act="phWall" data-v="${k}"><i style="background:${g}"></i>${n}</button>`).join('')}</div>
      <div class="pa-gh">화면 모드</div><div class="pa-grp pa-modes">${[['light', '라이트'], ['dark', '다크']].map(([k, n]) => `<button class="${ui.mode === k ? 'on' : ''}" data-act="phMode" data-v="${k}"><i class="pm-${k}"><b></b><b></b><b></b></i>${n}<span class="rd">${ui.mode === k ? '✓' : ''}</span></button>`).join('')}</div>`; }
  return '';
}
function phGrad(t = '') { let h = 0; for (const c of t) h = (h * 31 + c.charCodeAt(0)) % 360; return `linear-gradient(135deg,hsl(${h},55%,42%),hsl(${(h + 50) % 360},60%,28%))`; }
function phHomeHTML(D) {
  const w = D.weather || {}, c = D.calendar || {}, unread = phArr(D.messages).filter(r => r.unread).length;
  const day = (String(D.date || '').match(/(\d{1,2})일/) || [])[1] || new Date().getDate(), wd = (String(D.date || '').match(/([월화수목금토일])요일/) || [])[1] || '오늘';
  const icon = ([k, n, ic, bg], badge) => `<button class="ph-ic" data-act="phApp" data-v="${k}"><span class="ico" style="background:${bg}">${ic}${badge ? `<em>${badge}</em>` : ''}</span><small>${n}</small></button>`;
  return `<div class="ph-home"><div class="ph-wid"><div class="wg weather"><b>${esc(String(w.temp ?? 14))}°C</b><span>☀ ${esc(w.cond || '맑음')}</span><small>최고 ${esc(String(w.hi ?? ''))}° · 최저 ${esc(String(w.lo ?? ''))}°</small></div><div class="wg cal"><span class="wd">${esc(wd)}</span><b>${esc(String(day))}</b><div class="ev"><i></i><span><span>${esc(c.title || '일정 없음')}</span><small>${esc(c.time || '')}</small></span></div></div></div>
    <div class="ph-wl"><span>날씨</span><span>캘린더</span></div>
    <div class="ph-grid">${PH_APPS.map(a => icon(a)).join('')}</div>
    <div class="ph-dock">${PH_DOCK.map(a => icon(a, a[0] === 'msgs' && unread ? unread : 0)).join('')}</div></div>`;
}
VIEWS.phone = m => {
  const chat = curChat(); if (!chat) { navBack(); return; } const ch = charById(chat.charId);
  const owners = phOwners(ch), owner = S.params.owner || 'main', o = owners.find(x => x.key === owner) || owners[0];
  const busy = S.busy['phone' + chat.id + owner], snap = phSnap(chat, owner);
  S.ph = S.ph || {}; S.ph.ui = { wall: 'rose', mode: 'dark', ...(chat.phoneUi || {}) };
  if (S.params.on && snap && !busy) {
    const D = snap.data || {}, ui = S.ph.ui, app = S.params.app;
    m.innerHTML = `<div class="ph2 pm-${ui.mode} ${app ? 'in-app' : ''}" style="${app ? '' : `background:${ui.photo ? `url('${ui.photo}') center/cover` : WALLS[ui.wall]?.[1] || WALLS.rose[1]}`}">
      <div class="ph2-sb"><b>${esc(D.time || '')}</b><span>${esc(o.name)}의 폰</span><b>🔋 ${esc(String(D.battery ?? ''))}${/%/.test(String(D.battery)) ? '' : '%'}</b></div>
      <button class="ph2-x" data-act="phOff" aria-label="핸드폰 닫기">✕</button>
      <div class="ph2-body">${app ? `<div class="pa">${phAppHTML(ch, D, owner)}</div>` : phHomeHTML(D)}</div></div>`;
    return;
  }
  const n = S.ph.boot || 0;
  m.innerHTML = `${bar('누구의 핸드폰을 볼까요?', `<button class="ib" data-act="phHist" aria-label="이전에 본 기록">🕒</button>`)}
    <div class="scroll ph-pick"><div class="ph-who">${owners.map(x => `<button class="${x.key === owner ? 'on' : ''}" data-act="phOwner" data-v="${x.key}" ${busy ? 'disabled' : ''}>${avatar(x, '')}<span>${esc(x.name)}</span></button>`).join('')}</div>
    <div class="ph-frame"><div class="ph-notch"></div>
      ${busy ? `<div class="ph-boot"><div class="dots"><i></i><i></i><i></i></div><div class="pb"><i style="width:${Math.min(95, 12 + n * 18)}%"></i></div><span>${BOOT_STEPS[n % BOOT_STEPS.length]}</span></div>`
      : `<div class="ph-off">${avatar(o, 'lg')}<b>${esc(o.name)}의 핸드폰</b><span class="muted">${snap ? `${new Date(snap.t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}에 본 화면이 있어요` : '지금까지의 대화를 바탕으로 AI가 만들어요'}</span></div>`}
    </div>
    ${busy ? '' : `<div class="ph-acts">${snap ? `<button class="ph-slide" data-act="phOn"><span>➜</span>밀어서 전원 켜기</button><button class="btn sm ghost" data-act="phGen">지금 시점으로 새로 열기</button>` : `<button class="ph-slide" data-act="phGen"><span>➜</span>밀어서 전원 켜기</button>`}</div>`}
    <p class="muted" style="text-align:center;font-size:12px;margin:10px 0 30px">AI가 지어낸 내용이에요. 대화 기억에는 들어가지 않아요.</p></div>`;
};
async function phoneGen(owner) {
  const chat = curChat(); const ch = charById(chat.charId); const o = phOwners(ch).find(x => x.key === owner) || phOwners(ch)[0];
  const key = 'phone' + chat.id + owner; if (S.busy[key]) return;
  S.busy[key] = true; S.ph.boot = 0; renderMain();
  const tick = setInterval(() => { S.ph.boot++; if (S.view === 'phone' && !S.params.on) renderMain(); }, 1600);
  try {
    const p = buildPrompt(chat, chat.messages.length, true);
    const who = owner === 'main' ? '{{char}}' : `${o.name} ({{char}}의 주변 인물. 설정: ${o.desc || '대화 속 모습 참고'})`;
    const out = await complete(p.system + '\n\n[지금 할 일]\n이야기를 이어 쓰지 말고, 지시받은 JSON만 출력한다.', [...p.messages, { role: 'user', content: sub(`(OOC: 지금 이 시점의 ${who}의 스마트폰 속을 상상해서 만들어줘. 지금까지의 대화, 이 사람의 성격·말투·비밀·인간관계, {{user}}에 대한 감정이 은근히 드러나게. 메시지 말투는 각 인물의 말투를 살릴 것. 다음 JSON 하나만 출력:
{"time":"HH:MM","date":"YYYY년 M월 D일 X요일","battery":"64%","screenTime":"4시간 18분","profileNote":"설정 앱 프로필 밑에 적어 둔 한 줄","weather":{"temp":14,"cond":"맑음","hi":14,"lo":8},"calendar":{"title":"오늘 일정 제목","time":"19:30"},
"messages":[{"name":"대화 상대 이름","time":"오후 3:12","unread":true,"messages":[{"me":true,"text":"폰 주인이 보낸 말"},{"me":false,"text":"상대가 보낸 말"}]}],
"memos":[{"title":"제목","body":"내용","time":"오후 2:10","pinned":true}],
"diary":[{"date":"2024년 3월 15일 금요일 · 오후 3:14","title":"제목","body":"일기 본문 (6~10문장, 폰 주인의 속마음)"}],
"wallet":{"card":"카드 이름","payments":[{"place":"가맹점","amount":"12,800원","time":"오늘 오후 1:20"}]},
"watch":[{"day":"어제","type":"video","title":"영상 제목","channel":"채널명","views":"4.2만회","dur":"14:20"},{"day":"수요일","type":"shorts","title":"쇼츠 제목","views":"18.2만회"}],
"calls":[{"name":"이름","type":"missed","time":"오후 3:05","dur":""},{"name":"이름","type":"in","time":"3월 14일","dur":"1:42"}],
"web":[{"title":"방문한 페이지 제목","domain":"example.com","time":"오후 2:58","query":"그때 검색한 검색어"}]}
messages는 4~5개 방(그중 하나는 {{user}}와의 방, 최근 순), 방마다 4~8개 메시지. memos 3개(1개 pinned), diary 2편, payments 5~7개, watch 5~6개, calls 4~6개, web 3~5개. 실제 브랜드명·실존 인물은 피할 것.)`, ch) }], 6000);
    const data = parseJSONLoose(out);
    const list = (phStore(chat)[owner] ||= []); list.push({ id: uid(), t: Date.now(), at: chat.messages.length, data }); if (list.length > 10) list.shift();
    await saveChat(chat); S.params.snap = null; S.params.on = true; S.params.app = null;
    if (navigator.vibrate && lookOf(ch).haptic !== false) navigator.vibrate(25);
  } catch (e) { toast('핸드폰을 열지 못했어요: ' + e.message, true); }
  finally { clearInterval(tick); delete S.busy[key]; if (S.view === 'phone') renderMain(); }
}

// ================= 대화 목록 =================
VIEWS.chats = m => {
  const ch = charById(S.params.charId); if (!ch) { navBack(); return; }
  const cs = S.chats.filter(c => c.charId === ch.id).sort((a, b) => b.updatedAt - a.updatedAt);
  m.innerHTML = `${bar(`${esc(ch.name)} · 대화 목록`, `<button class="ib" data-act="newChatFor" data-id="${ch.id}" aria-label="새 대화">${I.plus}</button>`)}
  <div class="scroll"><div class="form-wrap pad">${cs.map(c => { const last = c.messages.at(-1); return `
    <div class="card"><div class="grow" style="min-width:0;cursor:pointer" data-act="openChat" data-id="${c.id}">
      <b>${esc(c.title)}</b> <span class="muted">· 메시지 ${c.messages.length}개 · ${fmtDate(c.updatedAt)}</span>
      <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(last ? sub(bodyOf(last.swipes[last.sel]), ch) : '')}</div></div>
      <div class="row" style="margin-top:8px"><button class="btn sm sub" data-act="openChat" data-id="${c.id}">열기</button><button class="btn sm ghost" data-act="renameChat" data-id="${c.id}">이름 변경</button><button class="btn sm ghost" data-act="exportChat" data-id="${c.id}">텍스트로 저장</button><button class="btn sm danger" data-act="delChat" data-id="${c.id}">삭제</button></div></div>`; }).join('') || '<div class="empty">대화가 없어요.</div>'}
  </div></div>`;
};

// ================= 캐릭터 편집 =================
const CHAR_FIELDS = [
  ['name', '이름', 'text', '대화창과 프롬프트에 쓰이는 이름이에요.'],
  ['tagline', '한 줄 소개', 'text', '목록에 보이는 짧은 소개 (프롬프트에는 안 들어가요).'],
  ['world', '세계관 직접 쓰기', 'area', '세계관을 불러오지 않고 여기에 바로 써도 되고, 불러온 세계관에 이 캐릭터만의 내용을 덧붙여도 돼요. 매번 AI에게 전달돼요.', 5],
  ['description', '캐릭터 설정', 'area', '외모, 나이, 직업, 배경, {{user}}와의 관계 등. {{char}}, {{user}}를 쓰면 이름으로 바뀌어요.', 8],
  ['personality', '성격', 'area', '', 4],
  ['speech', '말투', 'area', '예: 반말, 짧고 툭툭 던지는 말투, 사투리, 자주 쓰는 말버릇', 3],
  ['scenario', '공통 상황/시나리오', 'area', '모든 인트로에 공통으로 깔리는 배경.', 3],
];
const CHAR_FIELDS2 = [
  ['examples', '예시 대화 (선택)', 'area', '문체를 잡아주는 예시. 예) {{user}}: 안녕 / {{char}}: *고개를 든다* "왔어?"', 5],
  ['extra', '캐릭터 전용 추가 지시 (선택)', 'area', '이 캐릭터에만 적용할 규칙.', 3],
];
const fieldHTML = (ch) => ([k, label, type, hint, rows]) => `<div class="field"><label for="f-${k}">${label}</label>
  ${type === 'text' ? `<input type="text" id="f-${k}" value="${esc(ch[k] || '')}">` : `<textarea id="f-${k}" rows="${rows}">${escT(ch[k] || '')}</textarea>`}
  ${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</div>`;
const CHAR_TABS = ['정보', '인트로', '스타일', '상태창', '로어북', '고급', '노트'];
const sfRow = (f, grp) => `<div class="sf-row" data-grp="${grp}" data-fid="${f.id}">
  <input type="text" class="sf-icon" value="${esc(f.icon || '')}" maxlength="2" aria-label="아이콘">
  <input type="text" class="sf-name" value="${esc(f.name)}" placeholder="항목 이름">
  <select class="sf-type" aria-label="종류"><option value="text" ${f.type !== 'gauge' ? 'selected' : ''}>글</option><option value="gauge" ${f.type === 'gauge' ? 'selected' : ''}>수치 %</option></select>
  <input type="text" class="sf-init" value="${esc(f.init || '')}" placeholder="처음 값">
  <button class="ib" data-act="sfDel" data-id="${f.id}" aria-label="항목 삭제">✕</button></div>`;
function statusPreview(ch) {
  const cfg = statusCfgOf(ch); const v = f => f.init?.trim() || (f.type === 'gauge' ? '15%' : '—');
  const secs = []; if (cfg.bg.length) secs.push({ title: '배경', rows: cfg.bg.map(f => [f.name, v(f)]) });
  if (cfg.chars.length) secs.push({ title: ch.name || '캐릭터', rows: cfg.chars.map(f => [f.name, v(f)]) });
  return secs.length ? statusHTML(secs, ch) : '<div class="muted">항목을 추가하면 미리보기가 보여요.</div>';
}
// ---------- 작성 토큰 추정 ----------
// 한글·한자·가나는 글자당 1, 영문·숫자는 4글자당 1, 기호는 1개당 1로 셈 (모델마다 실제 값은 다름)
function estTokens(t) {
  t = String(t || ''); if (!t) return 0;
  const cjk = (t.match(/[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g) || []).length;
  const words = (t.match(/[A-Za-z0-9]+/g) || []).reduce((n, w) => n + Math.ceil(w.length / 4), 0);
  const sym = (t.match(/[^\sA-Za-z0-9\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g) || []).length;
  return cjk + words + sym;
}
function charTokens(d) {
  const T = estTokens, sum = a => a.reduce((n, x) => n + x, 0);
  const loreTok = e => T(e.title) + T(e.keys) + T(e.content);
  const world = worldById(d.worldId);
  const books = S.lores.filter(b => b.global || (d.loreIds || []).includes(b.id));
  const constOf = (list, all) => (list || []).filter(e => e.enabled !== false && (all || e.constant));
  const keyOf = (list, all) => (list || []).filter(e => e.enabled !== false && !(all || e.constant));
  const introT = (d.intros || []).map(it => T(it.title) + T(it.situation) + sum((it.blocks || []).map(b => T(b.text))) + (!(it.blocks || []).length ? T(it.mes) : 0));
  const rows = [
    ['기본 설정', sum([...CHAR_FIELDS, ...CHAR_FIELDS2].filter(([k]) => k !== 'tagline').map(([k]) => T(d[k]))), true],
    ['인트로' + ((d.intros || []).length > 1 ? ` ${d.intros.length}개` : ''), sum(introT), false, introT.length ? Math.max(...introT) : 0],
    ['시작 선택지', T(d.startChoices), false],
    ['로어북 항상 포함', sum(constOf(d.lore, d.loreAllConst).map(loreTok)), true],
    ['로어북 키워드 항목', sum(keyOf(d.lore, d.loreAllConst).map(loreTok)), false],
    ['등장인물', sum((d.cast || []).map(c => T(c.name) + T(c.desc))), true],
    ['유저 프로필', sum((d.userProfiles || []).map(c => T(c.name) + T(c.desc))), false],
    ['노트', sum((d.notes || []).filter(n => n.on !== false).map(n => T(n.title) + T(n.content))), true],
    ['상태창', d.statusOn ? sum([...(d.statusCfg?.bg || []), ...(d.statusCfg?.chars || [])].map(f => T(f.name) + T(f.init))) + 40 : 0, true],
  ];
  const own = rows.length; // 여기까지가 이 캐릭터에 직접 쓴 내용
  rows.push(
    ['세계관' + (world ? ` (${world.name})` : '') + ' 설명·항상 포함', world ? T(world.desc) + sum(constOf(world.lore, world.loreAllConst).map(loreTok)) : 0, true, 0, true],
    ['세계관 키워드 항목', world ? sum(keyOf(world.lore, world.loreAllConst).map(loreTok)) : 0, false, 0, true],
    ['공유 로어북 항상 포함', sum(books.map(b => sum(constOf(b.entries, b.allConstant).map(loreTok)))), true, 0, true],
    ['공유 로어북 키워드 항목', sum(books.map(b => sum(keyOf(b.entries, b.allConstant).map(loreTok)))), false, 0, true],
  );
  const total = sum(rows.filter(r => !r[4]).map(r => r[1]));
  const fixed = sum(rows.filter(r => r[2]).map(r => r[1])) + (rows[1][3] || 0);
  return { rows, total, fixed };
}
const fmtN = n => Math.round(n || 0).toLocaleString('ko-KR');
function tokbarHTML(d) {
  const { total, fixed } = charTokens(d), lim = S.settings.tokenLimit || 0, over = lim && fixed > lim;
  const pct = lim ? Math.min(100, Math.round(fixed / lim * 100)) : 0;
  return `<button class="tokbar ${over ? 'over' : ''}" id="tokbar" data-act="tokInfo">${lim ? `<span class="tk-meter"><i style="width:${pct}%"></i></span>` : ''}<span>작성 토큰 약 <b>${fmtN(total)}</b></span><span class="muted">· 매 요청 고정 약 ${fmtN(fixed)}${lim ? ` / ${fmtN(lim)}` : ''}</span>${(() => { const c = costOf({ model: cfg().model, in: fixed, out: 0 }); return c != null ? `<span class="muted">· 요청당 고정 ${money(c)}</span>` : ''; })()}${over ? '<span class="tk-over">초과</span>' : ''}<span class="muted tk-i">ⓘ</span></button>`;
}
let _tokT;
function renderKeep() { const y = $('#charScroll')?.scrollTop; renderMain(); const sc = $('#charScroll'); if (sc && y != null) sc.scrollTop = y; }
function growIntroTA(root = document) { $$('.iblk-ta', root).forEach(t => { t.style.height = 'auto'; t.style.height = Math.max(t.scrollHeight + 2, 72) + 'px'; }); }
function refreshTokbar() { clearTimeout(_tokT); _tokT = setTimeout(() => { const el = $('#tokbar'); if (!el || !S.params.draft) return; readCharForm(); el.outerHTML = tokbarHTML(S.params.draft); }, 350); }
VIEWS.char = m => {
  const isNew = !S.params.id; const ch = isNew ? (S.params.draft || (S.params.draft = { name: '' })) : (S.params.draft || (S.params.draft = clone(charById(S.params.id) || {})));
  if (!isNew && !charById(S.params.id)) { navBack(); return; }
  if (!ch.intros) ch.intros = clone(introsOf(ch)).map(x => ({ ...x, id: x.id || uid() }));
  if (!ch.intros.length) ch.intros.push({ id: uid(), title: '기본 인트로', situation: '', mes: '' });
  for (const it of ch.intros) if (!Array.isArray(it.blocks)) it.blocks = it.mes?.trim() ? [{ id: uid(), type: 'char', text: it.mes }] : [];
  ch.lore = ch.lore || []; ch.notes = ch.notes || []; ch.shortcuts = ch.shortcuts || []; ch.cast = ch.cast || []; ch.userProfiles = ch.userProfiles || []; ch.images = ch.images || [];
  ch.richCards = ch.richCards || {};
  if (!ch.statusCfg) ch.statusCfg = ch.statusFields ? clone(statusCfgOf(ch)) : { title: '', showInIntro: true, design: 'basic', bg: BG_PRESETS.slice(0, 3).map(([n, i, t]) => ({ id: uid(), name: n, icon: i, type: t, init: '' })), chars: CH_PRESETS.slice(0, 5).map(([n, i, t]) => ({ id: uid(), name: n, icon: i, type: t, init: n === '호감도' ? '15%' : '' })) };
  const r = { ...RESP_DEFAULT, ...(ch.resp || {}) }; const sc = ch.statusCfg;
  const tab = S.params.tab || '정보';
  const lores = S.lores.filter(b => !b.global);
  const pane = (name, html) => `<section class="ctab ${tab === name ? 'on' : ''}" data-tab="${name}">${html}</section>`;
  const badge = n => n ? ` <span class="cnt">${n}</span>` : '';
  const done = { 정보: !!(ch.name?.trim() && (ch.description || '').trim()), 인트로: ch.intros.some(x => x.blocks?.length), 스타일: !!ch.resp, 상태창: !!ch.statusOn, 로어북: ch.lore.length > 0 || (ch.loreIds || []).length > 0, 고급: ch.cast.length > 0 || ch.images.length > 0, 노트: ch.notes.length + ch.shortcuts.length > 0 };
  m.innerHTML = `${bar(isNew ? '새 캐릭터' : '캐릭터 수정', `<button class="btn sm ghost" data-act="saveDraftChar">임시 저장</button><button class="btn sm" data-act="saveChar">등록</button>`)}
  <div class="tabs">${CHAR_TABS.map(t => `<button class="${t === tab ? 'on' : ''}" data-act="charTab" data-v="${t}">${t}${done[t] ? '<span class="tchk">✓</span>' : ''}${t === '로어북' ? badge(ch.lore.length) : t === '노트' ? badge(ch.notes.length + ch.shortcuts.length) : t === '상태창' && ch.statusOn ? ' <span class="cnt">ON</span>' : ''}</button>`).join('')}</div>
  ${tokbarHTML(ch)}
  <div class="scroll" id="charScroll"><div class="form-wrap pad">
  ${pane('정보', `
    <div class="hero"><div id="avPrev">${avatar({ name: ch.name, avatar: ch.avatar }, 'lg')}</div>
      <div class="row"><button class="btn sm sub" data-act="pickAvatar">이미지 선택</button>${ch.avatar ? '<button class="btn sm ghost" data-act="clearAvatar">이미지 삭제</button>' : ''}</div></div>
    ${CHAR_FIELDS.filter(f => f[0] !== 'scenario').map(f => f[0] === 'world' ? worldPickerHTML(ch) + fieldHTML(ch)(f) : fieldHTML(ch)(f)).join('')}
    <div class="field"><label for="f-tags">장르 · 해시태그</label><input type="text" id="f-tags" value="${esc(ch.tags || '')}" placeholder="예: 로맨스, 현대물, 아이돌"><span class="hint">목록에서 캐릭터를 구분하는 용도예요. 프롬프트에는 들어가지 않아요.</span></div>`)}
  ${pane('인트로', introEditorHTML(ch))}
  ${pane('스타일', `
    <p class="muted">이 캐릭터와 대화할 때의 기본값이에요. 대화 중 메뉴 → 응답 설정에서 그 대화만 따로 바꿀 수도 있어요.</p>
    <div class="field"><label>응답 길이</label>${seg('cLength', ['짧게', '보통', '길게'], r.length)}</div>
    <div class="field"><label>시점</label>${seg('cPov', ['1인칭', '2인칭', '3인칭'], r.pov)}</div>
    <div class="field"><label>시제</label>${seg('cTense', ['과거', '현재'], r.tense)}</div>
    <div class="field"><label>행동 지문</label>${seg('cAction', ['있음', '없음'], r.action)}</div>
    <div class="field"><label>전개 속도</label>${seg('cPace', ['빠르게', '자연스럽게', '느리게'], r.pace)}</div>
    <div class="field"><label>나레이션</label>${seg('cNarr', ['기본', '대사 위주', '나레이션 없음'], r.narration)}</div>
    <div class="field"><label>능동성</label>${seg('cActive', ['낮음', '보통', '높음'], r.active)}</div>
    <div class="field"><label>문체 엔진</label><div class="engines">${Object.entries(allEngines()).map(([k, v]) => `<button type="button" class="engine ${k === r.engine ? 'on' : ''}" data-act="pickEngine" data-v="${esc(k)}"><b>${esc(k)}</b><span>${esc((v || '특별한 문체 지시 없이 캐릭터 설정을 따라요.').replace(/\n/g, ' ').slice(0, 80))}</span></button>`).join('')}</div></div>
    ${CHAR_FIELDS2.map(fieldHTML(ch)).join('')}`)}
  ${pane('상태창', `
    <label class="switch" style="margin-bottom:6px"><input type="checkbox" id="f-statusOn" ${ch.statusOn ? 'checked' : ''}> <b>상태창 사용</b></label>
    <p class="hint" style="margin:0 0 14px 26px">AI가 매 답변 끝에 아래 항목을 갱신해서 붙여요.</p>
    <div class="field"><label for="sf-title">상태창 제목 (선택)</label><input type="text" id="sf-title" value="${esc(sc.title || '')}" placeholder="예: STATUS"></div>
    <label class="switch" style="margin-bottom:6px"><input type="checkbox" id="sf-intro" ${sc.showInIntro ? 'checked' : ''}> 인트로에 처음 상태창 표시</label>
    <label class="switch" style="margin-bottom:4px"><input type="checkbox" id="sf-auto" ${ch.statusAutoFill !== false ? 'checked' : ''}> 새 대화를 열 때 AI가 첫 장면에 맞춰 상태창 채우기</label>
    <p class="hint" style="margin:0 0 10px 26px">아래 ‘처음 값’을 기본값으로 삼고, 빈 칸은 캐릭터 설정과 인트로를 보고 채워요. API를 한 번 더 써요.</p>
    <button class="btn sub" style="width:100%;margin-bottom:16px" data-act="sfAiFill">✨ 캐릭터 설정으로 ‘처음 값’ 채우기</button>
    <div class="card"><b>배경 상태</b> <span class="muted">모든 인물 공통 · 맨 위에 한 번만</span>
      <div class="sf-list">${sc.bg.map(f => sfRow(f, 'bg')).join('')}</div>
      <div class="tags">${BG_PRESETS.filter(([n]) => !sc.bg.some(f => f.name === n)).map(([n, i]) => `<button class="tagbtn" data-act="sfAdd" data-grp="bg" data-v="${n}">${i} ${n} +</button>`).join('')}<button class="tagbtn" data-act="sfAdd" data-grp="bg" data-v="">+ 직접 추가</button></div></div>
    <div class="card"><b>캐릭터 상태</b> <span class="muted">장면에 있는 인물마다 표시</span>
      <div class="sf-list">${sc.chars.map(f => sfRow(f, 'chars')).join('')}</div>
      <div class="tags">${CH_PRESETS.filter(([n]) => !sc.chars.some(f => f.name === n)).map(([n, i]) => `<button class="tagbtn" data-act="sfAdd" data-grp="chars" data-v="${n}">${i} ${n} +</button>`).join('')}<button class="tagbtn" data-act="sfAdd" data-grp="chars" data-v="">+ 직접 추가</button></div></div>
    <div class="field"><label>디자인</label><div class="designs">${Object.entries(STATUS_DESIGNS).map(([k, n]) => `<button type="button" class="design ${k === (sc.design || 'basic') ? 'on' : ''}" data-act="sfDesign" data-v="${k}"><span class="dz d-${k}"></span>${n}</button>`).join('')}</div></div>
    <div class="field"><label>미리보기</label><div class="st-preview" id="stPrev">${statusPreview(ch)}</div></div>`)}
  ${pane('로어북', `
    <p class="muted">이 캐릭터 전용 세계관 설정이에요. 대화에 키워드가 나오면 그 항목이 AI에게 전달되고, ‘항상 포함’ 항목은 매번 전달돼요.</p>
    <label class="switch" style="margin-bottom:12px"><input type="checkbox" id="f-loreAll" ${ch.loreAllConst ? 'checked' : ''}> 모든 항목 항상 포함</label>
    <div class="row" style="margin-bottom:12px"><button class="btn ghost grow" data-act="ceCsv">CSV 가져오기</button><button class="btn ghost grow" data-act="ceCsvExport" ${ch.lore.length ? '' : 'disabled'}>CSV로 내보내기</button></div>
    ${ch.lore.map((e, i) => `<div class="card lore-entry ce" data-eid="${e.id}">
      <div class="row" style="margin-bottom:8px"><input type="text" class="e-title grow" value="${esc(e.title || '')}" placeholder="항목 ${i + 1} 이름">
        <label class="switch"><input type="checkbox" class="e-on" ${e.enabled !== false ? 'checked' : ''}> 사용</label>
        <label class="switch"><input type="checkbox" class="e-const" ${e.constant ? 'checked' : ''}> 항상 포함</label>
        <button class="btn sm danger" data-act="ceDel" data-id="${e.id}">삭제</button></div>
      <div class="field"><label>키워드 (쉼표로 구분)</label><input type="text" class="e-keys" value="${esc(e.keys)}" placeholder="예: 마탑, 마법탑, 탑주"></div>
      <div class="field" style="margin:0"><label>내용</label><textarea class="e-content" rows="4">${escT(e.content)}</textarea></div></div>`).join('') || '<div class="empty" style="padding:20px">아직 항목이 없어요.</div>'}
    <button class="btn sub" style="width:100%;margin-bottom:20px" data-act="ceAdd">${I.plus} 항목 추가</button>
    <div class="field"><label>함께 쓸 공유 로어북 (선택)</label>
      ${lores.length ? lores.map(b => `<label class="switch"><input type="checkbox" class="f-lore" value="${b.id}" ${(ch.loreIds || []).includes(b.id) ? 'checked' : ''}> ${esc(b.name)} <span class="muted">(항목 ${b.entries?.length || 0}개)</span></label>`).join('') : '<span class="hint">여러 캐릭터가 같이 쓰는 로어북은 메인 화면의 ‘로어북’ 메뉴에서 만들 수 있어요.</span>'}
    </div>`)}
  ${pane('고급', `
    <div class="sec0">등장인물 <span class="muted">— ${esc(ch.name || '이 캐릭터')} 외에 이야기에 나오는 인물</span></div>
    ${ch.cast.map(c => `<div class="card cast" data-cid="${c.id}"><div class="row" style="flex-wrap:nowrap"><button class="avbtn" data-act="castAvatar" data-id="${c.id}" aria-label="이미지 선택">${avatar(c)}</button><input type="text" class="c-name grow" value="${esc(c.name)}" placeholder="이름"><button class="ib" data-act="castDel" data-id="${c.id}" aria-label="삭제">✕</button></div>
      <textarea class="c-desc" rows="3" style="margin-top:8px" placeholder="외모, 성격, 말투, ${esc(ch.name || '캐릭터')}와의 관계">${escT(c.desc || '')}</textarea></div>`).join('')}
    <button class="btn sub" style="width:100%;margin-bottom:6px" data-act="castAdd">${I.plus} 등장인물 추가</button>
    <div class="row" style="margin-bottom:6px"><button class="btn ghost grow" data-act="castCsv">CSV 가져오기</button><button class="btn ghost grow" data-act="castCsvExport" ${ch.cast.length ? '' : 'disabled'}>CSV로 내보내기</button><button class="btn ghost" data-act="castCsvTemplate">양식</button></div>
    <p class="hint" style="margin:0 0 20px">AI가 "이름 | 대사" 형식으로 쓰면 채팅에 그 인물의 프로필이 같이 표시돼요.</p>

    <div class="sec0">유저 기본 프로필 <span class="muted">— 새 대화를 열 때 골라서 시작 (최대 5개)</span></div>
    ${ch.userProfiles.map(x => `<div class="card uprof" data-pid="${x.id}"><div class="row" style="flex-wrap:nowrap"><button class="avbtn" data-act="profAvatar" data-id="${x.id}" aria-label="이미지 선택">${avatar(x)}</button><input type="text" class="u-name grow" value="${esc(x.name)}" placeholder="이름"><button class="ib" data-act="profDel" data-id="${x.id}" aria-label="삭제">✕</button></div>
      <textarea class="u-desc" rows="2" style="margin-top:8px" placeholder="이 이야기에서 내 설정">${escT(x.desc || '')}</textarea></div>`).join('')}
    ${ch.userProfiles.length < 5 ? `<button class="btn sub" style="width:100%;margin-bottom:20px" data-act="profAdd">${I.plus} 프로필 추가</button>` : ''}

    <div class="sec0">상황별 이미지 <span class="muted">— 장면에 맞으면 AI가 채팅에 띄워요</span></div>
    <div class="imggrid">${ch.images.map(x => `<div class="imgitem" data-gid="${x.id}"><img src="${esc(x.img)}" alt=""><input type="text" class="g-tag" value="${esc(x.tag)}" placeholder="태그 (예: 웃는 얼굴)"><button class="ib" data-act="imgDel" data-id="${x.id}" aria-label="삭제">✕</button></div>`).join('')}</div>
    <button class="btn sub" style="width:100%;margin-bottom:20px" data-act="imgAdd">${I.plus} 이미지 추가 (여러 장 가능)</button>

    <div class="sec0">리치카드 <span class="muted">— 문자·알림·SNS 등을 카드로 보여줘요</span></div>
    <div class="card">${Object.entries(CARD_TYPES).map(([k, n]) => `<label class="switch" style="padding:6px 0"><input type="checkbox" class="rc-on" value="${k}" ${ch.richCards[k] ? 'checked' : ''}> ${n}</label>`).join('')}</div>

    <div class="sec0">BGM</div>
    <div class="card">${ch.bgm?.data ? `<div class="row"><span class="grow">🎵 ${esc(ch.bgm.name)}</span><button class="btn sm ghost" data-act="bgmDel">빼기</button></div>` : '<span class="muted">채팅방 위의 🎵 버튼으로 켜고 끌 수 있어요.</span>'}
      <button class="btn sub sm" style="margin-top:8px" data-act="bgmPick">음악 파일 고르기</button></div>

    <div class="sec0">플러그인</div>
    <label class="switch"><input type="checkbox" id="f-phoneOn" ${ch.phoneOn !== false ? 'checked' : ''}> 핸드폰 몰래 보기</label>`)}
  ${pane('노트', `
    <div class="sec0">유저노트 <span class="muted">— 이 캐릭터와 대화할 때만 AI가 꼭 지켜요</span></div>
    ${ch.notes.map(n => `<div class="card note cn" data-nid="${n.id}"><div class="row" style="margin-bottom:8px;flex-wrap:nowrap"><label class="switch"><input type="checkbox" class="n-on" ${n.on !== false ? 'checked' : ''}></label><input type="text" class="n-title grow" value="${esc(n.title)}" placeholder="노트 제목"><button class="btn sm danger" data-act="cnDel" data-id="${n.id}">삭제</button></div>
      <textarea class="n-content" rows="3" placeholder="AI에게 줄 지시">${escT(n.content)}</textarea></div>`).join('')}
    <button class="btn sub" style="width:100%;margin-bottom:20px" data-act="cnAdd">${I.plus} 노트 추가</button>
    <div class="sec0">단축어 <span class="muted">— 이 캐릭터 대화에서만 쓰는 /명령</span></div>
    ${ch.shortcuts.map(s => `<div class="card shortcut cs" data-sid="${s.id}"><div class="row" style="margin-bottom:8px;flex-wrap:nowrap"><input type="text" class="s-cmd" style="max-width:140px" value="${esc(s.cmd)}" placeholder="/명령"><span class="grow"></span><button class="btn sm danger" data-act="csDel" data-id="${s.id}">삭제</button></div>
      <textarea class="s-text" rows="2" placeholder="보낼 내용 (예: (OOC: ...))">${escT(s.text)}</textarea></div>`).join('')}
    <button class="btn sub" style="width:100%" data-act="csAdd">${I.plus} 단축어 추가</button>`)}
    <div class="row" style="margin:20px 0 40px"><button class="btn grow" data-act="saveChar">저장</button>
      ${isNew ? '' : `<button class="btn ghost" data-act="exportChar" data-id="${S.params.id}">카드 내보내기</button><button class="btn danger" data-act="delChar" data-id="${S.params.id}">삭제</button>`}</div>
  </div></div>`;
};
function readCharForm() {
  const d = S.params.draft;
  for (const [k] of [...CHAR_FIELDS, ...CHAR_FIELDS2]) d[k] = $('#f-' + k).value;
  d.tags = $('#f-tags').value;
  d.statusOn = $('#f-statusOn').checked;
  { const it = curIntro(d); const ci = $('#i-choices'); if (ci) it.startChoices = ci.value;
    if ($('.is-init')) it.statusInit = Object.fromEntries($$('.is-init').map(x => [x.dataset.k, x.value.trim()]).filter(([, v]) => v));
    for (const x of d.intros) { for (const b of x.blocks || []) if (b.who && b.who !== 'main') b.whoName = speakerOf(d, b).name; x.mes = blocksToMes(x.blocks); }
    d.startChoices = d.intros[0]?.startChoices ?? d.startChoices ?? ''; }
  d.firstMes = d.intros[0]?.mes || ''; d.altGreetings = '';
  d.loreIds = $$('.f-lore').filter(x => x.checked).map(x => x.value);
  d.loreAllConst = $('#f-loreAll').checked;
  d.lore = $$('.lore-entry.ce').map(c => ({ id: c.dataset.eid, title: $('.e-title', c).value.trim(), keys: $('.e-keys', c).value, content: $('.e-content', c).value, enabled: $('.e-on', c).checked, constant: $('.e-const', c).checked, order: 100 }));
  d.notes = $$('.note.cn').map(c => ({ id: c.dataset.nid, title: $('.n-title', c).value, content: $('.n-content', c).value, on: $('.n-on', c).checked }));
  d.shortcuts = $$('.shortcut.cs').map(c => { let cmd = $('.s-cmd', c).value.trim().replace(/\s+/g, ''); if (cmd && !cmd.startsWith('/')) cmd = '/' + cmd; return { id: c.dataset.sid, cmd, text: $('.s-text', c).value }; });
  d.resp = { length: segVal('cLength'), pov: segVal('cPov'), tense: segVal('cTense'), action: segVal('cAction'), pace: segVal('cPace'), narration: segVal('cNarr'), active: segVal('cActive'), engine: $('.engine.on')?.dataset.v || '기본' };
  const sfr = grp => $$(`.sf-row[data-grp="${grp}"]`).map(r => ({ id: r.dataset.fid, icon: $('.sf-icon', r).value.trim(), name: $('.sf-name', r).value.trim(), type: $('.sf-type', r).value, init: $('.sf-init', r).value })).filter(f => f.name);
  d.statusAutoFill = $('#sf-auto').checked;
  d.statusCfg = { title: $('#sf-title').value.trim(), showInIntro: $('#sf-intro').checked, design: $('.design.on')?.dataset.v || 'basic', bg: sfr('bg'), chars: sfr('chars') };
  const keepAv = (list, id) => (list || []).find(x => x.id === id)?.avatar || '';
  d.cast = $$('.card.cast').map(c => ({ id: c.dataset.cid, name: $('.c-name', c).value.trim(), desc: $('.c-desc', c).value, avatar: keepAv(d.cast, c.dataset.cid) }));
  d.userProfiles = $$('.card.uprof').map(c => ({ id: c.dataset.pid, name: $('.u-name', c).value.trim(), desc: $('.u-desc', c).value, avatar: keepAv(d.userProfiles, c.dataset.pid) }));
  d.images = $$('.imgitem').map(c => ({ id: c.dataset.gid, tag: $('.g-tag', c).value.trim(), img: (d.images || []).find(x => x.id === c.dataset.gid)?.img || '' })).filter(x => x.img);
  d.richCards = Object.fromEntries($$('.rc-on').map(x => [x.value, x.checked]));
  d.phoneOn = $('#f-phoneOn').checked;
  return d;
}
async function saveChar() {
  const f = readCharForm(); if (!f.name.trim()) { toast('이름을 입력해 주세요', true); return; }
  if (S.params.id && S.chats.some(c => c.charId === S.params.id)) { const ch = charById(S.params.id); Object.assign(ch, f, { id: ch.id }); await put('characters', ch); navBack(); toast('저장했어요'); }
  else if (S.params.id) { // 임시 저장만 해 둔 새 캐릭터: 등록하면 첫 대화를 엶
    const ch = charById(S.params.id); Object.assign(ch, f, { id: ch.id }); await put('characters', ch);
    const c = makeChat(ch, 0); S.chats.push(c); await saveChat(c);
    S.stack = []; S.view = 'chat'; S.params = { chatId: c.id }; render(); toast('캐릭터를 등록했어요');
    if (introsOf(ch).length > 1) startNewChatPick(ch, c); else askUserProfile(ch, c);
  }
  else {
    const ch = { ...f, id: uid(), createdAt: Date.now() }; S.chars.push(ch); await put('characters', ch);
    const c = makeChat(ch, 0); S.chats.push(c); await saveChat(c);
    S.view = 'chat'; S.params = { chatId: c.id }; render(); toast('캐릭터를 만들었어요');
    if (introsOf(ch).length > 1) startNewChatPick(ch, c); else askUserProfile(ch, c);
  }
}
function startNewChatPick(ch, c) { // 새로 만든 캐릭터가 인트로 여러 개면 바로 고르기
  sheet('어떤 이야기로 시작할까요?', `<div class="list">${introsOf(ch).map((it, i) => `<button class="item" data-act="pickIntroFirst" data-id="${c.id}" data-i="${i}"><div class="tx"><div class="t">${esc(it.title)}</div><div class="s">${esc(sub(it.situation || it.mes, ch).replace(/\*/g, ''))}</div></div></button>`).join('')}</div>`);
}

// ================= AI 캐릭터 마법사 =================
VIEWS.wizard = m => {
  const w = S.params.w || (S.params.w = { 성격: [], 장르: [], 관계: [], name: '', extra: '' });
  if (S.params.busy) { m.innerHTML = `${bar('AI로 캐릭터 만들기')}<div class="welcome">${loading('캐릭터를 만드는 중… 30초 정도 걸릴 수 있어요')}</div>`; return; }
  m.innerHTML = `${bar('AI로 캐릭터 만들기')}
  <div class="scroll"><div class="form-wrap pad">
    <p class="muted">태그를 고르면 AI가 설정, 말투, 첫 메시지, 시작 선택지까지 써줘요. 만든 뒤 자유롭게 고칠 수 있어요.</p>
    ${Object.entries(WIZ_TAGS).map(([k, tags]) => `<div class="field"><label>${k} 태그</label><div class="tags" data-k="${k}">${[...new Set([...tags, ...w[k]])].map(t => `<button type="button" class="tagbtn ${w[k].includes(t) ? 'on' : ''}" data-act="wizTag" data-k="${k}" data-v="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <div class="row" style="margin-top:6px;flex-wrap:nowrap"><input type="text" class="wiz-custom" data-k="${k}" placeholder="직접 입력"><button class="btn sm sub" data-act="wizAdd" data-k="${k}">추가</button></div></div>`).join('')}
    ${S.worlds.length ? `<div class="field"><label>세계관 (선택)</label><div class="tags">${S.worlds.map(x => `<button type="button" class="tagbtn wizworld ${w.worldId === x.id ? 'on' : ''}" data-act="wizWorld" data-id="${x.id}">🌍 ${esc(x.name)}</button>`).join('')}</div><span class="hint">고르면 그 세계관 안의 인물로 만들고, 캐릭터에 세계관이 연결돼요.</span></div>` : ''}
    <div class="field"><label for="w-name">이름 (선택)</label><input type="text" id="w-name" value="${esc(w.name)}" placeholder="비워두면 AI가 지어요"></div>
    <div class="field"><label for="w-extra">더 원하는 점 (선택)</label><textarea id="w-extra" rows="3" placeholder="예: 겉으로는 차갑지만 나한테만 약한 마법사 스승">${escT(w.extra)}</textarea></div>
    <button class="btn" style="width:100%;margin-bottom:40px" data-act="wizGen">✨ 캐릭터 만들기</button>
  </div></div>`;
};
async function wizGen() {
  const w = S.params.w; w.name = $('#w-name').value.trim(); w.extra = $('#w-extra').value.trim();
  if (!w.성격.length && !w.장르.length && !w.관계.length && !w.extra) { toast('태그를 하나 이상 고르거나 원하는 점을 적어 주세요', true); return; }
  S.params.busy = true; renderMain();
  try {
    const out = await complete('너는 롤플레이 캐릭터 설정 작가다. 지시받은 JSON만 출력한다.', [{ role: 'user', content: `다음 조건으로 롤플레이 캐릭터를 만들어줘. 유저는 {{user}}로 표기해.
- 성격: ${w.성격.join(', ') || '자유'}
- 장르: ${w.장르.join(', ') || '자유'}
- {{user}}와의 관계: ${w.관계.join(', ') || '자유'}
- 이름: ${w.name || 'AI가 어울리게 지을 것'}
- 추가 요청: ${w.extra || '없음'}${worldById(w.worldId) ? `\n- 이 세계관 안의 인물로 만들 것 (world 항목에는 세계관을 반복하지 말고 이 인물 주변의 추가 설정만 짧게):\n${worldById(w.worldId).desc}` : ''}

다음 JSON 하나만 출력해:
{"name":"이름","tagline":"한 줄 소개(25자 이내)","world":"이야기의 무대가 되는 세계관 (시대·장소·사회 구조·규칙, 4~6문장)","description":"외모·나이·직업·배경·{{user}}와의 관계를 담은 설정 (8~12문장)","personality":"성격 (4~6문장, 겉과 속의 차이 포함)","speech":"말투 설명과 자주 쓰는 표현 예시","scenario":"이야기가 시작되는 상황 (3~4문장)","firstMes":"{{char}}가 먼저 건네는 첫 메시지. *행동 묘사*와 \\"대사\\"를 섞어 3~5문단","startChoices":["{{user}}가 고를 첫 반응 1","2","3"],"statusFields":"이 이야기에 어울리는 상태창 항목 4~6개를 쉼표로"}` }], 3500);
    const j = parseJSONLoose(out);
    const draft = { name: j.name || w.name || '새 캐릭터', tagline: j.tagline || '', world: j.world || '', worldId: w.worldId || undefined, description: j.description || '', personality: j.personality || '', speech: j.speech || '', scenario: j.scenario || '',
      intros: [{ id: uid(), title: '기본 인트로', situation: '', mes: j.firstMes || '' }], startChoices: (j.startChoices || []).join('\n'), statusOn: !!j.statusFields, statusFields: j.statusFields || '', examples: '', extra: '' };
    S.view = 'char'; S.params = { draft }; render(); toast('초안을 만들었어요. 확인하고 저장해 주세요');
  } catch (e) { S.params.busy = false; renderMain(); toast('생성 실패: ' + e.message, true); }
}

// ================= 로어북 =================
VIEWS.lores = m => {
  m.innerHTML = `${bar('로어북 (세계관)', `<button class="ib" data-act="newLore" aria-label="새 로어북">${I.plus}</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <p class="muted">대화에 <b>키워드</b>가 나오면 해당 설정이 자동으로 프롬프트에 들어가요. 캐릭터 편집 화면에서 연결하거나, ‘모든 캐릭터에 적용’을 켜세요.</p>
    <div class="row" style="margin-bottom:14px"><button class="btn sub grow" data-act="loreCsvNew">📥 CSV로 로어북 만들기</button><button class="btn ghost" data-act="loreCsvTemplate">CSV 양식 받기</button></div>
    ${S.lores.map(b => `<div class="card" style="cursor:pointer" data-act="editLore" data-id="${b.id}"><b>${esc(b.name)}</b> ${b.global ? '<span class="tag mint">모든 캐릭터</span>' : ''}${b.allConstant ? '<span class="tag">전부 항상 포함</span>' : ''}
      <div class="muted">항목 ${b.entries?.length || 0}개 · 연결된 캐릭터 ${S.chars.filter(c => (c.loreIds || []).includes(b.id)).map(c => esc(c.name)).join(', ') || '없음'}</div></div>`).join('') || `<div class="empty"><div class="big">📖</div>로어북이 없어요.<br><br><button class="btn" data-act="newLore">새 로어북</button></div>`}
  </div></div>`;
};
VIEWS.lore = m => {
  const d = S.params.draft;
  m.innerHTML = `${bar(S.params.id ? '로어북 수정' : '새 로어북', `<button class="btn sm" data-act="saveLore">저장</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <p class="muted">항목 ${d.entries.length}개</p>
    <div class="field"><label for="l-name">로어북 이름</label><input type="text" id="l-name" value="${esc(d.name)}"></div>
    <label class="switch" style="margin-bottom:8px"><input type="checkbox" id="l-global" ${d.global ? 'checked' : ''}> 모든 캐릭터에 적용</label>
    <label class="switch" style="margin-bottom:4px"><input type="checkbox" id="l-allconst" ${d.allConstant ? 'checked' : ''}> 이 로어북의 모든 항목 항상 포함</label>
    <p class="hint" style="margin:0 0 16px 26px">켜면 키워드와 상관없이 모든 항목이 매번 AI에게 전달돼요.</p>
    ${d.entries.map((e, i) => `<div class="card lore-entry" data-eid="${e.id}">
      <div class="row" style="margin-bottom:8px"><input type="text" class="e-title grow" value="${esc(e.title || '')}" placeholder="항목 ${i + 1} 제목 (선택)">
        <label class="switch"><input type="checkbox" class="e-on" ${e.enabled !== false ? 'checked' : ''}> 사용</label>
        <label class="switch"><input type="checkbox" class="e-const" ${e.constant ? 'checked' : ''}> 항상 포함</label>
        <button class="btn sm danger" data-act="delEntry" data-id="${e.id}">삭제</button></div>
      <div class="field"><label>키워드 (쉼표로 구분)</label><input type="text" class="e-keys" value="${esc(e.keys)}" placeholder="예: 마탑, 마법탑, 탑주"></div>
      <div class="field" style="margin:0"><label>내용</label><textarea class="e-content" rows="4">${escT(e.content)}</textarea></div>
    </div>`).join('')}
    <button class="btn sub" style="width:100%" data-act="addEntry">${I.plus} 항목 추가</button>
    <div class="row" style="margin-top:8px"><button class="btn ghost grow" data-act="loreCsvAppend">CSV에서 항목 추가</button><button class="btn ghost grow" data-act="loreCsvExport">CSV로 내보내기</button></div>
    <div class="row" style="margin:20px 0 40px"><button class="btn grow" data-act="saveLore">저장</button>${S.params.id ? `<button class="btn danger" data-act="delLore">로어북 삭제</button>` : ''}</div>
  </div></div>`;
};
function readLoreForm() {
  const d = S.params.draft;
  d.name = $('#l-name').value; d.global = $('#l-global').checked; d.allConstant = $('#l-allconst').checked;
  d.entries = $$('.lore-entry').map(c => ({ id: c.dataset.eid, title: $('.e-title', c).value.trim(), keys: $('.e-keys', c).value, content: $('.e-content', c).value, enabled: $('.e-on', c).checked, constant: $('.e-const', c).checked, order: d.entries.find(e => e.id === c.dataset.eid)?.order ?? 100 }));
  return d;
}

// ================= 로어북 CSV =================
// 따옴표·줄바꿈·쉼표가 든 칸, BOM, 엑셀식 CP949(EUC-KR) 저장 파일까지 처리
async function readTextAuto(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
  catch { return new TextDecoder('euc-kr').decode(buf); }
}
function parseCSV(text) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const cnt = ch => (first.match(new RegExp('\\' + ch, 'g')) || []).length;
  const delim = [',', '\t', ';'].sort((a, b) => cnt(b) - cnt(a))[0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}
const CSV_COLS = {
  keys: ['키워드', '키', '트리거', '활성화키워드', '활성화 키워드', 'keyword', 'keywords', 'keys', 'key', 'trigger', 'triggers'],
  content: ['내용', '설명', '본문', '설정', '로어', 'content', 'description', 'text', 'entry', 'value'],
  title: ['제목', '이름', '항목', '항목명', '명칭', 'title', 'name', 'comment', 'memo'],
  constant: ['항상', '항상포함', '항상 포함', '상시', '고정', 'constant', 'always'],
  enabled: ['사용', '활성', '활성화', 'enabled', 'enable', 'active', 'on'],
  order: ['순서', '우선순위', '중요도', 'order', 'priority', 'insertion_order'],
};
const truthy = v => /^(1|y|yes|true|o|on|사용|예|네|활성|항상|✓|v)$/i.test(String(v).trim());
function csvToEntries(rows) {
  if (!rows.length) throw new Error('CSV가 비어 있어요');
  const norm = s => String(s).trim().toLowerCase().replace(/[\s_\-()]/g, '');
  const head = rows[0].map(norm);
  const idx = {}; for (const [k, names] of Object.entries(CSV_COLS)) { const i = head.findIndex(h => names.map(norm).includes(h)); if (i >= 0) idx[k] = i; }
  let body = rows;
  if (idx.keys != null || idx.content != null) body = rows.slice(1);
  else { // 머리글이 없으면: 2열 = 키워드,내용 / 3열 이상 = 제목,키워드,내용
    if (rows[0].length >= 3) Object.assign(idx, { title: 0, keys: 1, content: 2 }); else Object.assign(idx, { keys: 0, content: 1 });
  }
  if (idx.content == null) throw new Error('‘내용’ 열을 찾지 못했어요. 첫 줄에 키워드, 내용 같은 열 이름을 넣어 주세요');
  const get = (r, k) => idx[k] != null ? String(r[idx[k]] ?? '').trim() : '';
  return body.map(r => ({
    id: uid(), title: get(r, 'title'),
    keys: get(r, 'keys').split(/[,，|/;、\n]+/).map(s => s.trim()).filter(Boolean).join(', '),
    content: get(r, 'content'),
    constant: idx.constant != null ? truthy(get(r, 'constant')) : true, // 열이 없으면 기본 '항상 포함'
    enabled: idx.enabled != null && get(r, 'enabled') !== '' ? truthy(get(r, 'enabled')) : true,
    order: idx.order != null && get(r, 'order') !== '' && !isNaN(+get(r, 'order')) ? +get(r, 'order') : 100,
  })).filter(e => e.content || e.keys);
}
const csvCell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
// 리핀 양식과 같은 형식: 이름,키워드(;로 구분),내용
function entriesToCSV(entries) {
  const rows = [['이름', '키워드', '내용'], ...entries.map(e => [e.title || '', String(e.keys || '').split(',').map(k => k.trim()).filter(Boolean).join(';'), e.content])];
  // 내용 열은 리핀 양식처럼 항상 큰따옴표로 감쌈
  return '﻿' + rows.map((r, ri) => r.map((v, ci) => ri && ci === 2 ? '"' + String(v ?? '').replace(/"/g, '""') + '"' : csvCell(v)).join(',')).join('\r\n');
}
// 등장인물 CSV: 이름, 설명(+ 외모·성격·말투·관계 같은 추가 열은 '열이름: 값'으로 설명에 합침)
function csvToCast(rows) {
  if (!rows.length) throw new Error('CSV가 비어 있어요');
  const norm = s => String(s).trim().toLowerCase().replace(/[\s_\-()]/g, '');
  const NAME = ['이름', '캐릭터', '캐릭터명', '인물', '등장인물', '인물명', 'name', 'character'].map(norm);
  const DESC = ['설명', '내용', '소개', '프로필', '설정', 'description', 'desc', 'content', 'profile'].map(norm);
  const head = rows[0].map(norm);
  let ni = head.findIndex(h => NAME.includes(h)), body = rows.slice(1), heads = rows[0].map(h => String(h).trim());
  if (ni < 0) { ni = 0; body = rows; heads = rows[0].map(() => ''); } // 머리글 없음: 1열 이름, 나머지 설명
  const di = head.findIndex(h => DESC.includes(h));
  return body.map(r => {
    const name = String(r[ni] ?? '').trim();
    const parts = [];
    if (di >= 0 && String(r[di] ?? '').trim()) parts.push(String(r[di]).trim());
    r.forEach((v, i) => { v = String(v ?? '').trim(); if (i === ni || i === di || !v) return; parts.push(heads[i] ? `${heads[i]}: ${v}` : v); });
    return { id: uid(), name, desc: parts.join('\n'), avatar: '' };
  }).filter(c => c.name);
}
function castToCSV(cast) { return '\ufeff' + [['이름', '설명'], ...cast.map(c => [c.name, c.desc || ''])].map(r => r.map(csvCell).join(',')).join('\r\n'); }
function ieAddBlock(b) {
  const it = curIntro(S.params.draft), at = S.params.ieAfter ? it.blocks.findIndex(x => x.id === S.params.ieAfter) : -1;
  if (at >= 0) { it.blocks.splice(at + 1, 0, b); S.params.ieAfter = b.id; } else it.blocks.push(b);
  const sc = $('#charScroll'), nearEnd = at < 0; renderKeep();
  if (nearEnd) { const v = $('.ie-view'); v?.lastElementChild?.scrollIntoView({ block: 'center' }); }
  $('#ie-in')?.focus();
}
function pickIntroImage() {
  const d = S.params.draft; d.images = d.images || [];
  return new Promise(res => {
    window.__introImgRes = res;
    sheet('인트로 이미지', `<div class="imggrid pick">${d.images.map(x => `<button class="imgitem" data-act="introImgPick" data-tag="${esc(x.tag)}"><img src="${esc(x.img)}" alt=""><span>${esc(x.tag)}</span></button>`).join('')}</div>
      <button class="btn sub" style="width:100%;margin-top:10px" data-act="introImgNew">${I.plus} 새 이미지 올리기</button><p class="hint">올린 이미지는 ‘고급’ 탭의 상황별 이미지에도 함께 저장돼요.</p>`);
  });
}
async function loadLoreCSV() {
  const f = await pickFile('.csv,.tsv,.txt,text/csv,text/tab-separated-values'); if (!f) return null;
  const entries = csvToEntries(parseCSV(await readTextAuto(f)));
  if (!entries.length) throw new Error('가져올 항목이 없어요');
  return { name: f.name.replace(/\.(csv|tsv|txt)$/i, ''), entries };
}

// ================= 유저노트 · 단축어 =================
VIEWS.notes = m => {
  const ns = S.params.nd || (S.params.nd = clone(notes())), sc = S.params.sd || (S.params.sd = clone(shortcuts()));
  m.innerHTML = `${bar('유저노트 · 단축어', `<button class="btn sm" data-act="saveNotes">저장</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <div class="sec0">유저노트 <span class="muted">— 켜둔 노트는 모든 대화에서 AI가 꼭 지켜요</span></div>
    ${ns.map(n => `<div class="card note" data-nid="${n.id}"><div class="row" style="margin-bottom:8px;flex-wrap:nowrap"><label class="switch"><input type="checkbox" class="n-on" ${n.on ? 'checked' : ''}></label><input type="text" class="n-title grow" value="${esc(n.title)}" placeholder="노트 제목"><button class="btn sm danger" data-act="delNote" data-id="${n.id}">삭제</button></div>
      <textarea class="n-content" rows="3" placeholder="AI에게 줄 지시">${escT(n.content)}</textarea></div>`).join('')}
    <button class="btn sub" style="width:100%;margin-bottom:24px" data-act="addNote">${I.plus} 노트 추가</button>
    <div class="sec0">단축어 <span class="muted">— 입력창에 /단축어 를 치면 아래 지시로 바뀌어 보내져요</span></div>
    <div class="card"><b>/요약</b> <span class="muted">(기본) 지금까지의 대화를 바로 요약해 기억에 저장</span></div>
    ${sc.map(s => `<div class="card shortcut" data-sid="${s.id}"><div class="row" style="margin-bottom:8px;flex-wrap:nowrap"><input type="text" class="s-cmd" style="max-width:140px" value="${esc(s.cmd)}" placeholder="/명령"><span class="grow"></span><button class="btn sm danger" data-act="delShortcut" data-id="${s.id}">삭제</button></div>
      <textarea class="s-text" rows="2" placeholder="보낼 내용 (예: (OOC: ...))">${escT(s.text)}</textarea></div>`).join('')}
    <button class="btn sub" style="width:100%;margin-bottom:40px" data-act="addShortcut">${I.plus} 단축어 추가</button>
  </div></div>`;
};
function readNotesForm() {
  S.params.nd = $$('.note').map(c => ({ id: c.dataset.nid, title: $('.n-title', c).value, content: $('.n-content', c).value, on: $('.n-on', c).checked }));
  S.params.sd = $$('.shortcut').map(c => { let cmd = $('.s-cmd', c).value.trim().replace(/\s+/g, ''); if (cmd && !cmd.startsWith('/')) cmd = '/' + cmd; return { id: c.dataset.sid, cmd, text: $('.s-text', c).value }; });
}

// ================= 페르소나 =================
VIEWS.personas = m => {
  const act = S.settings.activePersona;
  m.innerHTML = `${bar('내 페르소나', `<button class="ib" data-act="newPersona" aria-label="새 페르소나">${I.plus}</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <p class="muted">대화할 때 ‘나’의 이름과 설정이에요. 선택한 페르소나가 모든 대화에 적용돼요.</p>
    <div class="card row" style="cursor:pointer" data-act="usePersona" data-id="">${avatar({ name: '나' })}<div class="grow"><b>기본 (나)</b><div class="muted">설정 없이 ‘나’로 대화</div></div>${!act ? '<span class="tag mint">사용 중</span>' : ''}</div>
    ${S.personas.map(p => `<div class="card"><div class="row" style="cursor:pointer" data-act="usePersona" data-id="${p.id}">${avatar(p)}<div class="grow" style="min-width:0"><b>${esc(p.name)}</b><div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.desc || '')}</div></div>${act === p.id ? '<span class="tag mint">사용 중</span>' : ''}</div>
      <div class="row" style="margin-top:8px"><button class="btn sm sub" data-act="usePersona" data-id="${p.id}">이걸로 대화</button><button class="btn sm ghost" data-act="editPersona" data-id="${p.id}">수정</button></div></div>`).join('')}
  </div></div>`;
};
VIEWS.persona = m => {
  const p = S.params.id ? S.personas.find(x => x.id === S.params.id) : { name: '', desc: '' };
  if (S.params.avatar === undefined) S.params.avatar = p.avatar || '';
  m.innerHTML = `${bar(S.params.id ? '페르소나 수정' : '새 페르소나', `<button class="btn sm" data-act="savePersona">저장</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <div class="hero"><div id="avPrev">${avatar({ name: p.name, avatar: S.params.avatar }, 'lg')}</div><button class="btn sm sub" data-act="pickAvatar">이미지 선택</button></div>
    <div class="field"><label for="p-name">이름</label><input type="text" id="p-name" value="${esc(p.name)}"></div>
    <div class="field"><label for="p-desc">설정</label><textarea id="p-desc" rows="6" placeholder="외모, 성격, 캐릭터와의 관계 등">${escT(p.desc || '')}</textarea></div>
    <div class="row" style="margin:8px 0 40px"><button class="btn grow" data-act="savePersona">저장</button>${S.params.id ? '<button class="btn danger" data-act="delPersona">삭제</button>' : ''}</div>
  </div></div>`;
};

// ================= 설정 =================
VIEWS.settings = m => {
  const st = S.settings, prov = st.provider;
  m.innerHTML = `${bar('설정')}
  <div class="scroll"><div class="form-wrap pad">
    <div class="card"><div class="field" style="margin:0"><label>화면 테마</label><div class="seg">${[['light', '라이트 · 민트'], ['dark', '다크 · 리핀'], ['auto', '자동']].map(([v, n]) => `<button type="button" data-act="appTheme" data-v="${v}" class="${(st.appTheme || 'light') === v ? 'on' : ''}">${n}</button>`).join('')}</div></div></div>
    <div class="card">
      <div class="field"><label for="s-prov">AI 제공사</label><select id="s-prov">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === prov ? 'selected' : ''}>${v.name}</option>`).join('')}</select></div>
      ${prov === 'custom' ? `<div class="field"><label for="s-base">서버 주소 (Base URL)</label><input type="text" id="s-base" value="${esc(st.baseUrl)}" placeholder="예: https://내서버/v1"><span class="hint">/chat/completions 앞부분까지 입력해요.</span></div>` : ''}
      <div class="field"><label for="s-key">API 키</label><div class="row" style="flex-wrap:nowrap"><input type="password" id="s-key" value="${esc(st.keys[prov] || '')}" autocomplete="off" placeholder="${prov === 'custom' ? '필요 없으면 비워두세요' : '여기에 붙여넣기'}"><button class="btn sm ghost" data-act="toggleKey">보기</button></div>
        <span class="hint">키는 이 기기 안에만 저장되고, 선택한 AI 회사 서버로만 전송돼요.</span></div>
      <div class="field"><label for="s-model">모델</label><div class="row" style="flex-wrap:nowrap"><input type="text" id="s-model" value="${esc(st.models[prov] || '')}" placeholder="모델 ID"><button class="btn sm sub" data-act="loadModels">목록</button></div>
        <span class="hint">‘목록’을 누르면 내 키로 쓸 수 있는 모델을 불러와요.</span></div>
      <button class="btn sub" data-act="testApi" style="width:100%">연결 테스트</button>
    </div>
    <div class="card">
      <b>보조 작업용 모델</b><p class="muted">요약·장기기억 정리·상태창·추천 답변·핸드폰 엿보기·일기처럼 대화 밖에서 도는 작업만 이 모델로 보내요. 비워 두면 위의 대화 모델을 그대로 써요. 무료 모델을 넣으면 비용을 아낄 수 있어요.</p>
      <div class="field"><label for="s-auxprov">제공사</label><select id="s-auxprov"><option value="">대화 모델과 같게</option>${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === st.aux?.provider ? 'selected' : ''}>${v.name}</option>`).join('')}</select></div>
      <div class="field"><label for="s-auxmodel">모델 ID</label><input type="text" id="s-auxmodel" value="${esc(st.aux?.model || '')}" placeholder="예: gemini-3.5-flash-lite"></div>
      <div class="field"><label for="s-auxkey">이 제공사의 API 키</label><input type="password" id="s-auxkey" autocomplete="off" value="${esc(st.aux?.provider ? st.keys[st.aux.provider] || '' : '')}" placeholder="대화 모델과 같은 제공사면 비워 둬도 돼요"><span class="hint">제공사별로 저장돼요. 같은 제공사의 키를 위에서 바꾸면 여기도 같이 바뀌어요. 직접 입력 서버는 위의 서버 주소를 함께 써요.</span></div>
    </div>
    <div class="card">
      <div class="field"><label for="s-temp">창의성 (temperature): <span id="tempv">${st.temperature}</span></label><input type="range" id="s-temp" min="0" max="2" step="0.05" value="${st.temperature}"><span class="hint">높을수록 다양하고 낮을수록 안정적이에요. Claude는 최대 1로 적용돼요.</span></div>
      <div class="field"><label for="s-max">최대 응답 길이 (토큰)</label><input type="number" id="s-max" min="64" max="64000" value="${st.maxTokens}"><span class="hint">추론형 모델은 생각하는 데도 토큰을 써서, 답이 비거나 잘리면 늘려 주세요.</span></div>
      <div class="field"><label for="s-ctx">기억할 최근 메시지 수</label><input type="number" id="s-ctx" min="2" max="500" value="${st.contextCount}"><span class="hint">이보다 오래된 대화는 자동 요약으로 기억해요.</span></div>
      <label class="switch" style="margin-bottom:14px"><input type="checkbox" id="s-automem" ${st.autoMemory ? 'checked' : ''}> 오래된 대화 자동 요약 (사건 기록 포함)</label>
      <div class="field"><label for="s-scan">로어북 키워드 검사 범위 (최근 메시지 수)</label><input type="number" id="s-scan" min="1" max="50" value="${st.loreScan}"></div>
      <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="s-adult" ${st.allAdult !== false ? 'checked' : ''}> 모든 등장인물은 성인이라고 AI에게 알려 주기 <span class="muted">(학원물 원작이라도 현재 나이 기준)</span></label>
      <div class="field"><label>내 문체 <span class="muted">(예시 글로 문체를 만들어 문체 엔진에 추가)</span></label><div class="rules">${(st.styles || []).map(x => `<div class="sty-row"><span class="grow"><b>${esc(x.name)}</b><br><span class="muted">${esc((x.rules || '').replace(/\n/g, ' ').slice(0, 70))}…</span></span><button class="btn sm ghost" data-act="styEdit" data-id="${x.id}">편집</button></div>`).join('')}<button class="btn sub sm" data-act="styEdit">＋ 문체 만들기</button></div></div>
      <div class="field"><label>시스템 기본 규칙 <span class="muted">(모든 캐릭터에 항상 들어가요 · 끄고 싶은 것만 해제)</span></label><div class="rules">${SYSTEM_RULES.map(([k, n, t]) => `<label class="switch rule"><input type="checkbox" class="s-rule" value="${k}" ${(st.rulesOff || []).includes(k) ? '' : 'checked'}> <span><b>${n}</b><br><span class="muted">${esc(t)}</span></span></label>`).join('')}</div></div>
      <div class="field"><label for="s-gp">공통 진행 지침 (모든 캐릭터)</label><textarea id="s-gp" rows="6">${escT(st.globalPrompt)}</textarea></div>
      <div class="row"><button class="btn grow" data-act="saveSettings">설정 저장</button><button class="btn ghost" data-act="resetPrompt">지침 기본값</button></div>
    </div>
    <div class="card"><b>사용량 · 비용 (이 기기)</b>${(() => { const U = S.usage || { days: {} }, ks = Object.keys(U.days).sort().reverse().slice(0, 7);
      if (!ks.length) return '<p class="muted">아직 기록이 없어요. 대화하면 요청마다 실제 토큰 수가 쌓여요.</p>';
      const mon = usageSum(Object.entries(U.days).filter(([k]) => k.startsWith(dayKey().slice(0, 7))).map(([, v]) => v));
      return `<div class="uc-tbl">${ks.map(k => { const r = usageSum([U.days[k]]); return `<div><span>${k.slice(5).replace('-', '/')}</span><span>${fmtN(r.in)} / ${fmtN(r.out)}</span><span>${r.costKnown ? money(r.cost) : '가격 미입력'}</span></div>`; }).join('')}</div>
        <p class="hint" style="margin:6px 0 0">날짜 · 입력/출력 토큰 · 금액. 이번 달 합계 ${fmtN(mon.in)} / ${fmtN(mon.out)} 토큰${mon.costKnown ? ` · <b>${money(mon.cost)}</b>` : ''}. 모델별 가격은 채팅방 ⚙ → 출력 탭에서 넣어요.</p>
        ${Object.keys(mon.models).length > 1 ? `<div class="uc-tbl">${Object.entries(mon.models).map(([mo, v]) => `<div><span>${esc(mo)}</span><span>${v.calls}번</span><span>${v.cost ? money(v.cost) : ''}</span></div>`).join('')}</div>` : ''}`; })()}</div>
    <div class="card">
      <b>기기 간 동기화 (민트챗 서버)</b><p class="muted">웹과 폰 앱에 같은 서버 주소와 비밀번호를 넣으면 캐릭터·대화·세계관·설정이 내 Cloudflare 서버를 통해 맞춰져요. 앱을 열 때, 앱을 닫거나 내릴 때, 수정 후 20초 뒤에 동기화해요. 처음 연결하면 이 기기 데이터를 서버에 올리고, 다른 기기와 겹치는 항목은 더 최근에 고친 쪽이 남아요.</p>
      <div class="field"><label for="s-srvurl">서버 주소</label><input id="s-srvurl" autocomplete="off" placeholder="https://mintchat-server.….workers.dev" value="${esc(st.sync?.mode === 'server' ? st.sync.url || '' : '')}"></div>
      <div class="field"><label for="s-srvtok">서버 비밀번호</label><input type="password" id="s-srvtok" autocomplete="off" value="${esc(st.sync?.mode === 'server' ? st.sync.token || '' : '')}"><span class="hint">GitHub Secrets의 MINTCHAT_SERVER_TOKEN 에 넣은 값이에요. 이 기기에만 저장되고 동기화·백업 파일에는 들어가지 않아요.</span></div>
      <label class="switch" style="margin-bottom:6px"><input type="checkbox" id="s-srvkeys" ${st.sync?.mode === 'server' && st.sync?.keys ? 'checked' : ''}> API 키도 함께 동기화</label>
      ${st.sync?.mode === 'server' ? syncStatHTML() : ''}
      <div class="row"><button class="btn" data-act="srvSave">저장하고 지금 동기화</button>${st.sync?.mode === 'server' ? '<button class="btn ghost" data-act="syncOff">동기화 끄기</button>' : ''}</div>
    </div>
    <details class="card"><summary><b>예전 방식: GitHub Gist 동기화</b></summary><p class="muted">서버로 옮기기 전에 쓰던 방식이에요. 서버 동기화를 켜면 이 방식은 꺼져요.</p>
      <div class="field"><label for="s-ghtok">GitHub 토큰</label><input type="password" id="s-ghtok" autocomplete="off" placeholder="ghp_… 또는 github_pat_…" value="${esc(st.sync?.mode !== 'server' ? st.sync?.token || '' : '')}"><span class="hint">Tokens (classic)이면 <b>gist</b> 권한 하나만 체크하면 돼요.</span></div>
      <label class="switch" style="margin-bottom:6px"><input type="checkbox" id="s-synckeys" ${st.sync?.mode !== 'server' && st.sync?.keys ? 'checked' : ''}> API 키도 함께 동기화</label>
      ${st.sync?.token && st.sync?.mode !== 'server' ? syncStatHTML() : ''}
      <div class="row"><button class="btn sub" data-act="syncSave">Gist로 동기화</button>${st.sync?.token && st.sync?.mode !== 'server' ? '<button class="btn ghost" data-act="syncOff">동기화 끄기</button>' : ''}</div>
    </details>
    <div class="card">
      <b>백업 · 기기 간 옮기기</b><p class="muted">웹과 폰 앱은 저장 공간이 따로예요. 한쪽에서 백업을 내보내고 다른 쪽에서 가져오면 똑같이 옮겨져요.</p>
      <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="s-withkey"> 백업에 API 키 포함</label>
      <div class="row"><button class="btn sub" data-act="exportAll">백업 내보내기</button><button class="btn sub" data-act="importAll">백업 가져오기</button><button class="btn danger" data-act="wipeAll">전체 삭제</button></div>
    </div>
    <p class="muted" style="text-align:center;margin-bottom:40px">민트챗 v3 · ${st.sync?.mode === 'server' ? '민트챗 서버 동기화 사용 중' : st.sync?.token ? 'GitHub 동기화 사용 중' : '모든 데이터는 이 기기에만 저장돼요'}</p>
  </div></div>`;
};
function readSettingsForm() {
  const st = S.settings, prov = st.provider;
  st.allAdult = $('#s-adult').checked; st.keys[prov] = $('#s-key').value.trim(); st.models[prov] = $('#s-model').value.trim(); rememberModel(prov, st.models[prov]);
  if ($('#s-base')) st.baseUrl = $('#s-base').value.trim();
  if ($('#s-auxprov')) { const ap = $('#s-auxprov').value, am = $('#s-auxmodel').value.trim(), ak = $('#s-auxkey').value.trim();
    st.aux = ap ? { provider: ap, model: am } : null; if (ap && ak && ap !== prov) st.keys[ap] = ak; else if (ap && ak && ap === prov && !st.keys[prov]) st.keys[prov] = ak; }
  st.temperature = +$('#s-temp').value; st.maxTokens = Math.max(64, +$('#s-max').value || 1500);
  st.contextCount = Math.max(2, +$('#s-ctx').value || 40); st.loreScan = Math.max(1, +$('#s-scan').value || 6);
  st.rulesOff = $$('.s-rule').filter(x => !x.checked).map(x => x.value); st.globalPrompt = $('#s-gp').value; st.autoMemory = $('#s-automem').checked;
}
const saveSettings = () => put('meta', S.settings);

// ================= 캐릭터 카드 가져오기 =================
function pngTextChunks(buf) {
  const v = new DataView(buf), out = {}; let p = 8; const lat = new TextDecoder('latin1');
  while (p + 8 <= v.byteLength) {
    const len = v.getUint32(p), type = lat.decode(new Uint8Array(buf, p + 4, 4));
    if (type === 'tEXt') { const d = new Uint8Array(buf, p + 8, len), z = d.indexOf(0); out[lat.decode(d.slice(0, z))] = lat.decode(d.slice(z + 1)); }
    if (type === 'IEND') break; p += 12 + len;
  }
  return out;
}
const b64utf8 = s => new TextDecoder().decode(Uint8Array.from(atob(s), c => c.charCodeAt(0)));
async function importCharFile() {
  const f = await pickFile('.png,.json,image/png,application/json'); if (!f) return;
  try {
    let card, av = '';
    if (/\.png$/i.test(f.name) || f.type === 'image/png') {
      const t = pngTextChunks(await f.arrayBuffer()); const raw = t.ccv3 || t.chara;
      if (!raw) throw new Error('이 PNG에는 캐릭터 정보가 없어요');
      card = JSON.parse(b64utf8(raw)); av = await fileToImage(f);
    } else card = JSON.parse(await f.text());
    let ch, book = null;
    if (card.mintchat === 'character') { ch = { ...card.character }; book = card.lorebooks?.[0] || null;
      if (card.world) { if (!worldById(card.world.id)) { S.worlds.push(card.world); await put('worlds', card.world); } ch.worldId = card.world.id; } else delete ch.worldId; }
    else if (card.mintchat === 'world') { const w = { ...card.world }; if (worldById(w.id)) w.id = uid(); S.worlds.push(w); await put('worlds', w); renderSide(); toast(`‘${w.name}’ 세계관을 가져왔어요`); return; }
    else {
      const d = card.data || card, alts = d.alternate_greetings || [];
      const greets = [d.first_mes || d.char_greeting || '', ...alts].filter(s => s && s.trim());
      ch = { name: d.name || d.char_name || '이름 없음', tagline: '', description: d.description || d.char_persona || '', personality: d.personality || '', speech: '',
        scenario: d.scenario || d.world_scenario || '', intros: greets.map((g, i) => ({ id: uid(), title: i ? `인트로 ${i + 1}` : '기본 인트로', situation: '', mes: g })),
        examples: d.mes_example || d.example_dialogue || '', extra: [d.system_prompt, d.post_history_instructions].filter(Boolean).join('\n') };
      ch.firstMes = greets[0] || '';
      const cb = d.character_book;
      if (cb?.entries?.length) book = { name: `${ch.name} 로어북`, global: false, entries: cb.entries.map(e => ({ id: uid(), keys: (e.keys || []).join(', '), content: e.content || '', constant: !!e.constant, enabled: e.enabled !== false, order: e.insertion_order ?? 100 })) };
    }
    ch.id = uid(); ch.createdAt = Date.now(); ch.avatar = ch.avatar || av; ch.loreIds = [];
    if (book) ch.lore = [...(ch.lore || []), ...book.entries.map(e => ({ ...e, id: uid() }))];
    S.chars.push(ch); await put('characters', ch);
    renderSide(); toast(`‘${ch.name}’ 캐릭터를 가져왔어요${book ? ' (로어북 포함)' : ''}`);
  } catch (e) { toast('가져오기 실패: ' + e.message, true); }
}

// ================= 액션 =================
// ================= 세계관 =================
const worldById = id => S.worlds.find(w => w.id === id);
function worldPickerHTML(ch) {
  const w = worldById(ch.worldId);
  return `<div class="field"><label>세계관 불러오기</label>
    ${w ? `<div class="world-link">${w.cover ? `<img src="${esc(w.cover)}" alt="">` : '<span class="wl-ic">🌍</span>'}<div class="grow" style="min-width:0"><b>${esc(w.name)}</b><div class="muted wl-desc">${esc(w.desc || '')}</div></div>
      <div class="wl-btns"><button class="btn sm ghost" data-act="pickWorld">바꾸기</button><button class="btn sm ghost" data-act="clearWorld">해제</button></div></div>
      <span class="hint">연결된 세계관은 매번 AI에게 전달돼요. 세계관 메뉴에서 고치면 연결된 모든 캐릭터에 같이 반영돼요.</span>`
      : `<button class="btn sub" style="width:100%" data-act="pickWorld">🌍 세계관 불러오기</button><span class="hint">세계관 메뉴에 만들어 둔 세계관을 이 캐릭터에 연결해요.</span>`}</div>`;
}
VIEWS.worlds = m => {
  m.innerHTML = `${bar('세계관', `<button class="ib" data-act="newWorld" aria-label="새 세계관">${I.plus}</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <p class="muted">세계관을 따로 만들어 두고 여러 캐릭터를 붙일 수 있어요. 붙은 캐릭터와 대화하면 세계관 내용이 매번 AI에게 전달돼요.</p>
    ${S.worlds.map(w => { const cs = S.chars.filter(c => c.worldId === w.id); return `<div class="card world-card" data-act="editWorld" data-id="${w.id}">
      ${w.cover ? `<img class="wc-cover" src="${esc(w.cover)}" alt="">` : ''}
      <div class="wc-body"><b>${esc(w.name)}</b><div class="muted wl-desc">${esc(w.desc || '설명 없음')}</div>
      <div class="row" style="margin-top:8px;gap:4px">${cs.slice(0, 8).map(c => avatar(c, 'sm')).join('')}<span class="muted">캐릭터 ${cs.length}명 · 세부 설정 ${w.lore?.length || 0}개</span></div></div></div>`; }).join('')
      || `<div class="empty"><div class="big">🌍</div>아직 세계관이 없어요.<br><br><button class="btn" data-act="newWorld">새 세계관 만들기</button></div>`}
  </div></div>`;
};
VIEWS.world = m => {
  const d = S.params.draft; if (!d) { navBack(); return; }
  d.lore = d.lore || [];
  const cs = S.chars.filter(c => c.worldId === d.id);
  m.innerHTML = `${bar(S.params.isNew ? '새 세계관' : '세계관 수정', `<button class="btn sm" data-act="saveWorld">저장</button>`)}
  <div class="scroll" id="worldScroll"><div class="form-wrap pad">
    <div class="w-cover">${d.cover ? `<img src="${esc(d.cover)}" alt="">` : '<span>🌍</span>'}</div>
    <div class="row" style="justify-content:center;margin-bottom:14px"><button class="btn sm sub" data-act="worldCover">대표 이미지</button>${d.cover ? '<button class="btn sm ghost" data-act="worldCoverDel">빼기</button>' : ''}</div>
    <div class="field"><label for="wd-name">세계관 이름</label><input type="text" id="wd-name" value="${esc(d.name || '')}" placeholder="예: 앙상블 스퀘어"></div>
    <div class="field"><label for="wd-desc">세계관 설명</label><textarea id="wd-desc" rows="9" placeholder="시대, 장소, 사회 구조, 규칙, 주요 단체 등. 붙은 캐릭터와 대화할 때 매번 AI에게 전달돼요.">${escT(d.desc || '')}</textarea></div>

    <div class="sec0">이 세계관의 캐릭터 <span class="muted">${cs.length}명</span></div>
    <div class="list card" style="padding:4px 0">${cs.map(c => `<div class="item" style="cursor:default">${avatar(c)}<div class="tx"><div class="t">${esc(c.name)}</div><div class="s">${esc(c.tagline || '')}</div></div><button class="btn sm ghost" data-act="detachChar" data-id="${c.id}">떼기</button></div>`).join('') || '<div class="muted" style="padding:12px 16px">아직 붙은 캐릭터가 없어요.</div>'}</div>
    <div class="row" style="margin-bottom:20px"><button class="btn sub grow" data-act="attachSheet">기존 캐릭터 붙이기</button><button class="btn sub grow" data-act="newCharInWorld">새 캐릭터 만들기</button></div>

    <div class="sec0">세부 설정 (로어북) <span class="muted">— 키워드가 나올 때 전달</span></div>
    <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="wd-allconst" ${d.loreAllConst ? 'checked' : ''}> 모든 항목 항상 포함</label>
    <div class="row" style="margin-bottom:10px"><button class="btn ghost grow" data-act="weCsv">CSV 가져오기</button><button class="btn ghost grow" data-act="weCsvExport" ${d.lore.length ? '' : 'disabled'}>CSV로 내보내기</button></div>
    ${d.lore.map((e, i) => `<div class="card lore-entry we" data-eid="${e.id}">
      <div class="row" style="margin-bottom:8px"><input type="text" class="e-title grow" value="${esc(e.title || '')}" placeholder="항목 ${i + 1} 이름">
        <label class="switch"><input type="checkbox" class="e-on" ${e.enabled !== false ? 'checked' : ''}> 사용</label>
        <label class="switch"><input type="checkbox" class="e-const" ${e.constant ? 'checked' : ''}> 항상 포함</label>
        <button class="btn sm danger" data-act="weDel" data-id="${e.id}">삭제</button></div>
      <div class="field"><label>키워드 (쉼표로 구분)</label><input type="text" class="e-keys" value="${esc(e.keys)}"></div>
      <div class="field" style="margin:0"><label>내용</label><textarea class="e-content" rows="4">${escT(e.content)}</textarea></div></div>`).join('')}
    <button class="btn sub" style="width:100%" data-act="weAdd">${I.plus} 항목 추가</button>
    <div class="row" style="margin:20px 0 40px"><button class="btn grow" data-act="saveWorld">저장</button>${S.params.isNew ? '' : `<button class="btn ghost" data-act="exportWorld">내보내기</button><button class="btn danger" data-act="delWorld">삭제</button>`}</div>
  </div></div>`;
};
function readWorldForm() {
  const d = S.params.draft;
  d.name = $('#wd-name').value.trim(); d.desc = $('#wd-desc').value; d.loreAllConst = $('#wd-allconst').checked;
  d.lore = $$('.lore-entry.we').map(c => ({ id: c.dataset.eid, title: $('.e-title', c).value.trim(), keys: $('.e-keys', c).value, content: $('.e-content', c).value, enabled: $('.e-on', c).checked, constant: $('.e-const', c).checked, order: 100 }));
  return d;
}
async function saveWorldDraft() {
  const d = readWorldForm(); if (!d.name) { toast('세계관 이름을 입력해 주세요', true); return false; }
  const i = S.worlds.findIndex(w => w.id === d.id); const obj = clone(d);
  if (i >= 0) S.worlds[i] = obj; else S.worlds.push(obj);
  await put('worlds', obj); S.params.isNew = false; return true;
}
const WA = {
  newWorld: () => go('world', { isNew: true, draft: { id: uid(), name: '', desc: '', cover: '', lore: [], loreAllConst: false } }),
  editWorld: d => go('world', { draft: clone(worldById(d.id)) }),
  saveWorld: async () => { if (await saveWorldDraft()) { navBack(); toast('세계관을 저장했어요'); } },
  delWorld: async () => {
    const d = S.params.draft; const cs = S.chars.filter(c => c.worldId === d.id);
    if (!confirm(`‘${d.name}’ 세계관을 삭제할까요?${cs.length ? ` 붙어 있던 캐릭터 ${cs.length}명은 세계관 연결만 풀려요.` : ''}`)) return;
    for (const c of cs) { delete c.worldId; await put('characters', c); }
    S.worlds = S.worlds.filter(w => w.id !== d.id); await del('worlds', d.id); navBack(); renderSide();
  },
  exportWorld: () => { const d = readWorldForm(); download(`${d.name || '세계관'}.world.json`.replace(/[\\/:*?"<>|]/g, '_'), JSON.stringify({ mintchat: 'world', version: 1, world: d }, null, 2)); },
  worldCover: async () => { readWorldForm(); const f = await pickFile('image/*'); if (!f) return; S.params.draft.cover = await fileToImage(f, 900, false, 0.82); renderMain(); },
  worldCoverDel: () => { readWorldForm(); S.params.draft.cover = ''; renderMain(); },
  weAdd: () => { readWorldForm(); S.params.draft.lore.push({ id: uid(), title: '', keys: '', content: '', enabled: true, constant: false, order: 100 }); renderMain(); const sc = $('#worldScroll'); sc.scrollTop = sc.scrollHeight; },
  weDel: d => { readWorldForm(); S.params.draft.lore = S.params.draft.lore.filter(e => e.id !== d.id); renderMain(); },
  weCsv: async () => { readWorldForm(); try { const r = await loadLoreCSV(); if (!r) return; S.params.draft.lore = S.params.draft.lore.filter(e => e.keys.trim() || e.content.trim()).concat(r.entries); renderMain(); toast(`항목 ${r.entries.length}개를 추가했어요. 저장을 눌러야 반영돼요`); } catch (e) { toast('CSV 가져오기 실패: ' + e.message, true); } },
  weCsvExport: () => { const d = readWorldForm(); download(`${d.name || '세계관'}_세부설정.csv`.replace(/[\\/:*?"<>|]/g, '_'), entriesToCSV(d.lore), 'text/csv'); },
  attachSheet: () => {
    readWorldForm(); const d = S.params.draft;
    const cs = S.chars.filter(c => c.worldId !== d.id);
    if (!cs.length) { toast('붙일 수 있는 캐릭터가 없어요'); return; }
    sheet('어느 캐릭터를 붙일까요?', `<div class="list">${cs.map(c => { const ow = worldById(c.worldId); return `<button class="item" data-act="attachChar" data-id="${c.id}">${avatar(c, 'sm')}<div class="tx"><div class="t">${esc(c.name)}</div><div class="s">${ow ? `지금: ${esc(ow.name)} → 옮기기` : esc(c.tagline || '')}</div></div></button>`; }).join('')}</div>`);
  },
  attachChar: async d => {
    closeSheet(); if (S.params.isNew && !(await saveWorldDraft())) return;
    const c = charById(d.id); c.worldId = S.params.draft.id; await put('characters', c);
    readWorldForm(); renderMain(); renderSide(); toast(`‘${c.name}’을(를) 붙였어요`);
  },
  detachChar: async d => { readWorldForm(); const c = charById(d.id); delete c.worldId; await put('characters', c); renderMain(); renderSide(); },
  newCharInWorld: async () => { if (!(await saveWorldDraft())) return; go('char', { draft: { name: '', worldId: S.params.draft.id } }); },
  // 캐릭터 편집 화면에서
  pickWorld: () => {
    readCharForm();
    sheet('세계관 불러오기', S.worlds.length ? `<div class="list">${S.worlds.map(w => `<button class="item" data-act="setWorld" data-id="${w.id}"><span class="wl-ic sm">${w.cover ? `<img src="${esc(w.cover)}" alt="">` : '🌍'}</span><div class="tx"><div class="t">${esc(w.name)}</div><div class="s">${esc(w.desc || '')}</div></div></button>`).join('')}</div>
      <div class="pad" style="padding-top:0"><button class="btn ghost" style="width:100%" data-act="worldsFromChar">세계관 메뉴에서 새로 만들기</button></div>`
      : `<div class="pad"><p class="muted">아직 만든 세계관이 없어요.</p><button class="btn" style="width:100%" data-act="worldsFromChar">세계관 만들러 가기</button></div>`);
  },
  setWorld: d => { closeSheet(); S.params.draft.worldId = d.id; renderMain(); toast(`‘${worldById(d.id).name}’ 세계관을 연결했어요. 저장을 눌러야 반영돼요`); },
  clearWorld: () => { readCharForm(); delete S.params.draft.worldId; renderMain(); },
  worldsFromChar: () => { closeSheet(); go('worlds', {}); },
  wizWorld: (d, el) => { S.params.w.worldId = S.params.w.worldId === d.id ? null : d.id; $$('.wizworld').forEach(b => b.classList.toggle('on', b.dataset.id === S.params.w.worldId)); },
};

const A = {
  ...WA,
  back: () => navBack(),
  closeSheet: () => closeSheet(),
  nav: d => go(d.v),
  segPick: (d, el) => { el.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); onSeg(el.parentElement.dataset.k, d.v); },
  newChar: () => sheet('새 캐릭터', `<div class="list">
    <button class="item" data-act="newCharAI"><div class="tx"><div class="t">✨ AI로 만들기</div><div class="s">성격·장르·관계 태그만 고르면 AI가 초안을 써줘요</div></div></button>
    <button class="item" data-act="newCharManual"><div class="tx"><div class="t">✏️ 직접 만들기</div><div class="s">빈 양식에 직접 써요</div></div></button>
    <button class="item" data-act="importChar"><div class="tx"><div class="t">📥 캐릭터 카드 가져오기</div><div class="s">PNG/JSON 카드 파일</div></div></button></div>`),
  newCharAI: () => { closeSheet(); go('wizard', {}); },
  newCharManual: () => { closeSheet(); go('char', {}); },
  editChar: d => { closeSheet(); go('char', { id: d.id }); },
  importChar: () => { closeSheet(); importCharFile(); },
  openChar: async d => {
    const ch = charById(d.id); let c = S.chats.filter(x => x.charId === ch.id).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!c) { if (introsOf(ch).length > 1) return startNewChat(ch, false); c = makeChat(ch, 0); S.chats.push(c); await saveChat(c); setTimeout(() => askUserProfile(ch, c), 50); }
    if (S.view === 'chat') { S.params = { chatId: c.id }; S.selMsg = S.editMsg = null; S.chips = null; S.capture = null; render(); } else go('chat', { chatId: c.id });
  },
  pickIntro: async d => { closeSheet(); await createChat(charById(d.id), +d.i, !!d.r); },
  pickIntroFirst: async d => {
    closeSheet(); const c = chatById(d.id), ch = charById(c.charId), it = introsOf(ch)[+d.i];
    const fresh = makeChat(ch, +d.i); c.situation = fresh.situation; c.messages = fresh.messages;
    c.title = `${fmtDate(Date.now())} ${it.title}`; await saveChat(c); S.chips = null; render(); askUserProfile(ch, c);
  },
  openChat: d => go('chat', { chatId: d.id }),
  refillStatus: () => { closeSheet(); const c = curChat(); if (c) fillIntroStatus(c); },
  chatMenu: () => {
    const chat = curChat();
    sheet('대화 메뉴', `<div class="list menu">
      <button class="item" data-act="newChatHere">✨ 새 대화 시작</button>
      <button class="item" data-act="chatList" data-id="${chat.charId}">🗂 이 캐릭터의 대화 목록</button>
      ${charById(chat.charId)?.statusOn && chat.messages.some(m => m.role === 'assistant' && STATUS_RE.test(m.swipes[m.sel] || '')) ? '<button class="item" data-act="refillStatus">📋 첫 상태창 AI로 다시 채우기</button>' : ''}
      <button class="item" data-act="lookSheet">🎨 대화 꾸미기 (테마·색·배경)</button>
      <button class="item" data-act="respSheet">🎚 응답 설정 · 문체</button>
      <button class="item" data-act="memorySheet">🧠 기억 · 사건 기록</button>
      <button class="item" data-act="notesSheet">📝 유저노트</button>
      ${charById(chat.charId).phoneOn === false ? '' : `<button class="item" data-act="openPhone">📱 ${esc(charById(chat.charId).name)}의 핸드폰 엿보기</button>`}
      <button class="item" data-act="capStart">📸 대화 캡처</button>
      <button class="item" data-act="editChar" data-id="${chat.charId}">✏️ 캐릭터 수정</button>
      <button class="item" data-act="previewPrompt">🔍 이번에 보낼 프롬프트 보기</button>
      <button class="item" data-act="renameChat" data-id="${chat.id}">🏷 대화 이름 변경</button></div>`);
  },
  chatList: () => timelinesSheet(),
  tlOpen: d => { closeSheet(); if (d.id !== S.params.chatId) go('chat', { chatId: d.id }); },
  tlNew: async () => { closeSheet(); const chat = curChat(); await startNewChat(charById(chat.charId), true); },
  tlDel: async d => { if (!confirm('이 시간선을 삭제할까요? 되돌릴 수 없어요.')) return; S.chats = S.chats.filter(c => c.id !== d.id); await del('chats', d.id); timelinesSheet(); },
  findOpen: () => { S.find = S.find || { q: '', hits: [], i: 0, chatId: S.params.chatId }; renderChat($('#main')); setTimeout(() => $('#findQ')?.focus(), 30); },
  findClose: () => { S.find = null; $$('.m.hit').forEach(e => e.classList.remove('hit')); renderChat($('#main')); },
  findStep: d => { if (!S.find?.hits.length) return; S.find.i = (S.find.i + (+d.d) + S.find.hits.length) % S.find.hits.length; findShow(); },
  modelQuick: () => { const st = S.settings, prov = st.provider, cur = st.models[prov];
    const rec = (st.recentModels || []).filter(x => PROVIDERS[x.p]);
    sheet('모델 바꾸기', `<div class="pad"><div class="mq-cur"><span class="muted">지금</span><b>${esc(cur || '모델 없음')}</b><small class="muted">${esc(PROVIDERS[prov]?.name || '')}</small></div>
      ${rec.length ? `<div class="mq-h">최근 쓴 모델</div><div class="mq-list">${rec.map((x, i) => `<button class="mq ${x.p === prov && x.id === cur ? 'on' : ''}" data-act="mqPick" data-p="${x.p}" data-id="${esc(x.id)}"><b>${esc(x.id)}</b><small>${esc(PROVIDERS[x.p].name)}${st.keys[x.p] || x.p === 'custom' ? '' : ' · 키 없음'}</small></button>`).join('')}</div>` : ''}
      <div class="mq-h">${esc(PROVIDERS[prov]?.name || '')}의 모델</div><div id="mqAll"><button class="btn sub" style="width:100%" data-act="mqLoad">목록 불러오기</button></div>
      <button class="btn ghost" style="width:100%;margin-top:10px" data-act="nav" data-v="settings">API 설정 열기</button></div>`, 'wide'); },
  mqLoad: async () => { const box = $('#mqAll'); box.innerHTML = loading('모델 목록을 불러오는 중…');
    try { const ids = await listModels(); box.innerHTML = `<input type="search" id="mqQ" placeholder="모델 이름으로 찾기" aria-label="모델 찾기"><div class="mq-list" id="mqL">${ids.map(id => `<button class="mq ${id === S.settings.models[S.settings.provider] ? 'on' : ''}" data-act="mqPick" data-p="${S.settings.provider}" data-id="${esc(id)}"><b>${esc(id)}</b></button>`).join('') || '<p class="hint">불러온 모델이 없어요.</p>'}</div>`; }
    catch (e) { box.innerHTML = `<p class="hint">목록을 불러오지 못했어요: ${esc(e.message)}</p>`; } },
  mqPick: async d => { const st = S.settings; if (d.p !== 'custom' && !st.keys[d.p]) return toast(`${PROVIDERS[d.p].name} API 키가 없어요. 설정에서 먼저 넣어 주세요.`, true);
    st.provider = d.p; st.models[d.p] = d.id; rememberModel(d.p, d.id); await saveSettings(); closeSheet(); renderChat($('#main')); toast(`${d.id}(으)로 바꿨어요`); },
  newChatHere: async () => { closeSheet(); const chat = curChat(); if (confirm('새 대화를 시작할까요? 지금 대화는 대화 목록에 남아요.')) await startNewChat(charById(chat.charId), true); },
  newChatFor: async d => { await startNewChat(charById(d.id), false); },
  previewPrompt: () => {
    const chat = curChat(); const p = buildPrompt(chat, chat.messages.length);
    sheet('프롬프트 미리보기', `<div class="pad"><div class="muted">적용된 로어북 항목: ${p.lore.length ? p.lore.map(e => `<span class="tag">${esc(String(e.keys || '항상').split(',')[0])}</span>`).join('') : '없음'} · 보낼 메시지 ${p.messages.length}개</div>
      <pre class="pre">${escT(p.system)}</pre></div>`, 'wide');
  },
  renameChat: async d => { closeSheet(); const c = chatById(d.id); const t = prompt('대화 이름', c.title); if (t == null) return; c.title = t.trim() || c.title; await put('chats', c); renderMain(); },
  delChat: async d => { if (!confirm('이 대화를 삭제할까요? 되돌릴 수 없어요.')) return; S.chats = S.chats.filter(c => c.id !== d.id); await del('chats', d.id); render(); },
  exportChat: d => {
    const c = chatById(d.id), ch = charById(c.charId);
    download(`${ch.name}_${c.title}.txt`.replace(/[\\/:*?"<>|]/g, '_'), c.messages.map(m => `${m.role === 'user' ? userName() : ch.name}: ${sub(m.swipes[m.sel], ch)}`).join('\n\n'), 'text/plain');
  },
  // --- 전송 / 생성 ---
  send: () => sendMessage(),
  stop: () => S.gen?.ctrl.abort(),
  regen: () => regenerate(),
  suggest: () => suggestReplies(),
  useChip: d => { const ch = charById(curChat().charId); const t = sub(S.chips.list[+d.i], ch); const ta = $('#inp'); ta.value = t; ta.focus(); ta.dispatchEvent(new Event('input', { bubbles: true })); S.chips = null; renderChips(); },
  closeChips: () => { S.chips = null; renderChips(); },
  pickCmd: d => { const ta = $('#inp'); ta.value = d.v + ' '; ta.focus(); renderChips(); },
  swipe: async d => {
    const chat = curChat(), msg = chat.messages.at(-1); const n = msg.sel + (+d.d);
    if (n < 0) return;
    if (n >= msg.swipes.length) { if (chat.messages.length > 1) return regenerate(); return; }
    msg.sel = n; await saveChat(chat); renderMsgs(false);
  },
  selMsg: (d, el, e) => { if (S.gen) return; if (window.getSelection?.()?.toString()) return; A.msgMenu(d); },
  msgMenu: d => {
    const chat = curChat(), msg = chat.messages.find(m => m.id === d.id); if (!msg) return;
    sheet('메시지', `<div class="list menu">
      <button class="item" data-act="fullEdit" data-id="${d.id}">✏️ 편집</button>
      <button class="item" data-act="bmSheet" data-id="${d.id}">🔖 ${msg.bookmark ? '북마크 수정' : '북마크'}</button>
      <button class="item" data-act="textSel" data-id="${d.id}">📋 텍스트 선택 · 복사</button>
      ${msg.thoughts?.[msg.sel] ? `<button class="item" data-act="innerView" data-id="${d.id}">💭 속마음 보기</button>` : ''}
      <button class="item" data-act="branchQ" data-id="${d.id}">🌿 여기서 시간선 분기</button>
      <button class="item" data-act="capStart" data-id="${d.id}">📸 캡처</button>
      <button class="item danger" data-act="delMsgQ" data-id="${d.id}">🗑 대화 삭제</button></div>`);
  },
  innerView: d => { const chat = curChat(), msg = chat.messages.find(m => m.id === d.id), t = msg?.thoughts?.[msg.sel]; if (!t) return;
    sheet(`💭 ${esc(charById(chat.charId)?.name || '캐릭터')}의 속마음`, `<div class="pad"><p class="muted" style="margin-top:0">이 답변을 쓰기 전에 속으로 정리한 내용이에요. 대화에는 보이지 않아요.</p><div class="inner-box">${esc(t).replace(/\n/g, '<br>')}</div></div>`); },
  branchQ: d => { closeSheet(); A.branch(d); },
  delMsgQ: d => { closeSheet(); A.delMsg(d); },
  fullEdit: d => {
    closeSheet(); const chat = curChat(), msg = chat.messages.find(m => m.id === d.id); if (!msg) return;
    const el = document.createElement('div'); el.className = 'fulled'; el.innerHTML = `<div class="bar"><button class="ib" data-act="fullEditClose" aria-label="닫기">✕</button><h2>메시지 편집</h2><button class="btn sm" data-act="fullEditSave" data-id="${d.id}">저장</button></div>
      <textarea id="fullTa">${escT(msg.swipes[msg.sel])}</textarea><p class="hint" style="margin:6px 14px 12px">*별표*는 행동·나레이션, "큰따옴표"는 대사예요. 등장인물 대사는 '이름 | 대사'로 써요. &lt;status&gt; 부분은 상태창이에요.</p>`;
    document.body.append(el); history.pushState({ d: S.stack.length, ov: 1 }, ''); setTimeout(() => $('#fullTa')?.focus(), 50);
  },
  fullEditClose: () => { history.back(); },
  fullEditSave: async d => { const chat = curChat(), msg = chat.messages.find(m => m.id === d.id); msg.swipes[msg.sel] = $('#fullTa').value; await saveChat(chat); history.back(); renderMsgs(false); toast('수정했어요'); },
  bmSheet: d => {
    closeSheet(); const msg = curChat().messages.find(m => m.id === d.id);
    sheet('북마크 저장', `<div class="tk-wrap"><label class="muted" for="bm-memo">내 메모 <span>(선택)</span></label><textarea id="bm-memo" rows="4" maxlength="200" placeholder="기억하고 싶은 내용을 남겨보세요.">${escT(msg.bookmark?.memo || '')}</textarea>
      <div class="muted" style="text-align:right;font-size:12px"><span id="bm-n">${(msg.bookmark?.memo || '').length}</span> / 200</div>
      <div class="row" style="margin-top:10px">${msg.bookmark ? `<button class="btn ghost" data-act="bmDel" data-id="${d.id}">북마크 해제</button>` : ''}<button class="btn grow" data-act="bmSave" data-id="${d.id}">저장</button></div></div>`);
  },
  bmSave: async d => { const chat = curChat(), msg = chat.messages.find(m => m.id === d.id); msg.bookmark = { memo: $('#bm-memo').value.trim(), at: Date.now() }; await saveChat(chat); closeSheet(); renderMsgs(false); toast('북마크했어요'); },
  bmDel: async d => { const chat = curChat(), msg = chat.messages.find(m => m.id === d.id); delete msg.bookmark; await saveChat(chat); renderMsgs(false); if ($('.sheet .inf')) infRe(); else closeSheet(); },
  textSel: d => {
    closeSheet(); const chat = curChat(), msg = chat.messages.find(m => m.id === d.id), ch = charById(chat.charId);
    const t = sub(bodyOf(msg.swipes[msg.sel]), ch);
    sheet('텍스트 선택', `<div class="tk-wrap"><div class="selbox">${escT(t)}</div><p class="hint">원하는 부분을 길게 눌러 선택해 복사하세요.</p><button class="btn" style="width:100%" data-act="copyMsg" data-id="${d.id}">전체 복사</button></div>`, 'wide');
  },
  contSheet: () => { const ch = charById(curChat().charId);
    sheet('이어서 진행', `<p class="hint pad" style="margin:0 0 4px">내가 말하지 않아도 이야기를 다음으로 진행해요. AI가 흐름에 안 맞는다고 판단하면 반영되지 않을 수 있어요.</p><div class="list">${CONT_PRESETS.map(([n, ic, d], i) => `<button class="item" data-act="contGo" data-i="${i}"><span class="cp-ic">${ic}</span><div class="tx"><div class="t">${n}</div><div class="s">${esc(sub(d, ch))}</div></div></button>`).join('')}
      <div class="item" style="flex-direction:column;align-items:stretch;gap:6px"><div class="t">직접 입력</div><div class="row" style="flex-wrap:nowrap"><input type="text" id="cont-own" placeholder="예: 갑자기 비가 쏟아진다"><button class="btn sm" data-act="contOwn">진행</button></div></div></div>`); },
  contGo: d => { closeSheet(); continueStory(CONT_PRESETS[+d.i][3]); },
  contOwn: () => { const v = $('#cont-own').value.trim(); closeSheet(); continueStory(v); },
  contNow: () => continueStory(''),
  autoReply: () => autoReply(),
  autoUse: () => { const t = $('#inp'); t.value = S.auto.text; S.auto = null; renderChips(); t.focus(); t.dispatchEvent(new Event('input', { bubbles: true })); },
  autoSend: () => { const t = $('#inp'); t.value = S.auto.text; S.auto = null; renderChips(); sendMessage(); },
  autoClose: () => { S.auto = null; renderChips(); },
  rgPreset: d => { const t = $('#rg-dir'); t.value = RG_PRESETS[+d.i][2]; $$('.rg-p').forEach(b => b.classList.toggle('on', b.dataset.i === d.i)); },
  regenSheet: () => {
    sheet('재생성', `<div class="tk-wrap"><div class="rg-ps">${RG_PRESETS.map(([n, ic], i) => `<button class="rg-p" data-act="rgPreset" data-i="${i}">${ic} ${n}</button>`).join('')}</div><textarea id="rg-dir" rows="3" placeholder="원하는 방향이 있으면 적어 주세요 (비워도 돼요)"></textarea>
      <div class="row" style="margin-top:10px"><button class="btn grow" data-act="regenGo">재생성</button><button class="btn ghost" data-act="rgStar" aria-label="별표 넣기">✳</button></div></div>`);
    setTimeout(() => $('#rg-dir')?.focus(), 50);
  },
  rgStar: () => { const t = $('#rg-dir'); const a = t.selectionStart, b = t.selectionEnd; t.value = t.value.slice(0, a) + '*' + t.value.slice(a, b) + '*' + t.value.slice(b); t.focus(); t.setSelectionRange(b + (a === b ? 1 : 2), b + (a === b ? 1 : 2)); },
  regenGo: () => { const v = $('#rg-dir')?.value || ''; closeSheet(); regenerate(v); },
  inpIns: d => { const t = $('#inp'); if (!t) return; const a = t.selectionStart ?? t.value.length, b = t.selectionEnd ?? a;
    if (d.v === '*') { t.value = t.value.slice(0, a) + '*' + t.value.slice(a, b) + '*' + t.value.slice(b); t.focus(); const c = a === b ? a + 1 : b + 2; t.setSelectionRange(c, c); }
    else { if (!t.value.startsWith('/')) t.value = '/' + t.value; t.focus(); t.setSelectionRange(1, 1); }
    t.dispatchEvent(new Event('input', { bubbles: true })); },
  profilePick: () => {
    const chat = curChat(), ch = charById(chat.charId), ps = (ch.userProfiles || []).filter(x => x.name?.trim()), cur = chat.userProfile?.name;
    sheet('프로필 선택', `<div class="list">${ps.length ? '<div class="sec0" style="padding:0 16px">제작자 제공 프로필</div>' : ''}${ps.map(x => `<button class="item ${cur === x.name ? 'on' : ''}" data-act="pickProfile" data-c="${chat.id}" data-id="${x.id}">${avatar(x, 'sm')}<div class="tx"><div class="t">${esc(x.name)}</div><div class="s">${esc(x.desc || '')}</div></div></button>`).join('')}
      <div class="sec0" style="padding:8px 16px 0">내 프로필</div><button class="item ${!cur ? 'on' : ''}" data-act="pickProfile" data-c="${chat.id}" data-id="">${avatar(persona() || { name: '나' }, 'sm')}<div class="tx"><div class="t">${esc(persona()?.name || '나')}</div><div class="s">지금 페르소나 그대로</div></div></button>
      <button class="item" data-act="nav" data-v="persona"><div class="tx"><div class="t">＋ 페르소나 관리</div></div></button></div>`);
  },
  toolsSheet: () => {
    const chat = curChat(), ch = charById(chat.charId);
    sheet('도구', `<div class="tgrid">
      <button class="tbtn" data-act="choiceToggle"><span class="tic">☰</span>선택지<span class="tsw ${chat.choiceMode ? 'on' : ''}"></span></button>
      ${ch.phoneOn === false ? '' : '<button class="tbtn" data-act="openPhone"><span class="tic">📱</span>핸드폰</button>'}
      <button class="tbtn" data-act="suggestOnce"><span class="tic">💡</span>추천 답변</button>
      <button class="tbtn" data-act="capStart"><span class="tic">📸</span>캡처</button>
      <button class="tbtn" data-act="memorySheet"><span class="tic">🧠</span>기억</button>
      <button class="tbtn" data-act="newChatHere"><span class="tic">✨</span>새 시간선</button>
      <button class="tbtn" data-act="chatList" data-id="${ch.id}"><span class="tic">🗂</span>시간선 목록</button>
      <button class="tbtn" data-act="previewPrompt"><span class="tic">🔍</span>프롬프트</button></div>`);
  },
  choiceToggle: async () => { const chat = curChat(); chat.choiceMode = !chat.choiceMode; await saveChat(chat); closeSheet(); renderChat($('#main')); toast(chat.choiceMode ? '선택지 모드를 켰어요' : '선택지 모드를 껐어요'); if (chat.choiceMode && chat.messages.at(-1)?.role === 'assistant') suggestReplies(); else { S.chips = null; renderChips(); } },
  suggestOnce: () => { closeSheet(); suggestReplies(); },
  chatSettings: async () => { S.cs = { tab: 'chat', sub: null }; await usageLoad(); openCS(); },
  csTab: d => { S.cs.tab = d.v; S.cs.sub = null; openCS(); },
  csSub: d => { S.cs.sub = d.v || null; openCS(); },
  csSet: async d => {
    if (d.k === 'think' || d.k === 'memInject' || d.k === 'inner') { S.settings[d.k] = d.v; await saveSettings(); S.cs.keepY = true; return openCS(); }
    await csSaveLook({ [d.k]: d.v });
  },
  csStep: async d => {
    const L = lookOf(csCh()), dd = +d.d;
    const R = { fs: [12, 24, 1], lh: [1.2, 2.6, 0.1], pg: [0, 30, 2], ls: [-5, 10, 1], pad: [0, 40, 2], typing: [1, 10, 1], dim: [0, 80, 5] }[d.k];
    let v = d.k === 'dim' ? Math.round(L.dim * 100) : Number(L[d.k] ?? DEFAULT_LOOK[d.k]);
    v = Math.min(R[1], Math.max(R[0], +(v + dd * R[2]).toFixed(1)));
    await csSaveLook({ [d.k]: d.k === 'dim' ? v / 100 : v });
  },
  csReset: async d => { const ch = csCh(); const keys = d.v === 'viewer' ? ['font', 'fs', 'lh', 'pg', 'ls', 'wrap', 'align', 'block', 'pad'] : ['bg', 'uBub', 'cBub', 'narr', 'dial', 'act', 'uDial', 'uAct', 'txt', 'bgImg', 'dim'];
    const lk = { ...(ch.look || {}) }; for (const k of keys) delete lk[k]; ch.look = lk; await put('characters', ch); applyLook($('#chatScroll'), ch); renderMsgs(false); openCS(); toast('기본값으로 되돌렸어요'); },
  csColorKey: d => { S.cs.color = d.v; S.cs.keepY = true; openCS(); },
  csColor: async d => { const k = S.cs.color || 'bg'; const patch = { [k]: d.v }; if (k === 'bg' && d.v) patch.bgImg = ''; if (!d.v && DEFAULT_LOOK[k]) patch[k] = DEFAULT_LOOK[k]; await csSaveLook(patch); },
  csPreset: async d => { await csSaveLook({ ...LOOK_PRESETS[d.v] }); },
  csBgImg: async () => { const f = await pickFile('image/*'); if (!f) return; await csSaveLook({ bgImg: await fileToImage(f, 1400, false, 0.8) }); },
  csBgClear: async () => { await csSaveLook({ bgImg: '' }); },
  dupChat: async () => { const chat = curChat(); const c = { ...clone(chat), id: uid(), title: `${chat.title} (복제)`, createdAt: Date.now() }; S.chats.push(c); await saveChat(c); closeSheet(); S.params = { chatId: c.id }; render(); toast('시간선을 복제했어요'); },
  priceSave: async () => { const { model } = cfg(); if (!model) return toast('먼저 모델을 정해 주세요', true);
    const v = id => { const x = $(id).value.trim(); return x === '' ? null : +x; };
    S.settings.prices = { ...(S.settings.prices || {}), [model]: { in: v('#pr-in'), out: v('#pr-out'), cache: v('#pr-cache') } };
    S.settings.krwRate = v('#pr-krw'); S.settings.showUsage = $('#pr-show').checked; S.settings.promptCache = $('#pr-cache-on').checked; await saveSettings(); renderMsgs(false); S.cs.keepY = true; openCS(); toast('가격을 저장했어요'); },
  csRespSave: async () => { const chat = curChat(); chat.resp = { ...(chat.resp || {}), length: segVal('rLength'), pov: segVal('rPov'), tense: segVal('rTense'), action: segVal('rAction'), pace: segVal('rPace'), narration: segVal('rNarr'), active: segVal('rActive'), engine: $('#cs-engine').value }; await saveChat(chat); toast('이 대화에 적용했어요'); },
  csPersona: async d => { const chat = curChat(); chat.userProfile = null; await saveChat(chat); S.settings.activePersona = d.id; await saveSettings(); S.ctxUser = null; renderChat($('#main')); S.cs.keepY = true; openCS(); },
  csNoteSave: async () => { const chat = curChat(); chat.userNote = $('#cs-note').value; await saveChat(chat); toast('유저 노트를 저장했어요'); },
  csNoteImport: () => { const ns = notes(); if (!ns.length) return toast('가져올 공용 노트가 없어요', true); const t = $('#cs-note'); t.value = (t.value ? t.value + '\n' : '') + ns.map(n => n.content).join('\n'); $('#cs-note-n').textContent = t.value.length; },
  cstOn: async () => { const chat = curChat(), mem = memOf(chat); mem.cstate ||= { on: false, chars: {} }; mem.cstate.on = !mem.cstate.on; await saveChat(chat); if (mem.cstate.on && !Object.keys(mem.cstate.chars).length && chat.messages.length) updateCState(chat, true); else infRe(); },
  cstNow: () => updateCState(curChat(), true),
  cstToggle: (d, el) => { const dt = el.parentNode; dt.open = !dt.open; S.inf.open = dt.open ? d.v : null; },
  cstDel: async d => { if (!confirm(`${d.v}의 상태 기록을 지울까요?`)) return; const chat = curChat(); delete memOf(chat).cstate.chars[d.v]; await saveChat(chat); infRe(); },
  cstEdit: d => { const c = memOf(curChat()).cstate.chars[d.v]; S.inf.open = d.v;
    sheet(`${c.name} 상태 고치기`, `<div class="pad"><div class="field"><label for="ce-nick">호칭</label><input id="ce-nick" value="${esc(c.nick)}"></div><div class="field"><label for="ce-mood">감정</label><input id="ce-mood" value="${esc(c.mood)}"></div>
      <div class="field"><label for="ce-items">소지품 (쉼표로 구분)</label><input id="ce-items" value="${esc((c.items || []).join(', '))}"></div>
      <div class="field"><label for="ce-rels">관계 (한 줄에 하나: 이름 | 관계 | 신뢰도 | 친밀도 | 감정)</label><textarea id="ce-rels" rows="3">${escT((c.rels || []).map(r => [r.name, r.type, r.trust, r.intimacy, r.feeling].join(' | ')).join('\n'))}</textarea></div>
      <div class="field"><label for="ce-plans">계획 (한 줄에 하나)</label><textarea id="ce-plans" rows="3">${escT((c.plans || []).join('\n'))}</textarea></div>
      <div class="field"><label for="ce-goal">목표</label><input id="ce-goal" value="${esc(c.goal)}"></div>
      <div class="row"><span class="grow"></span><button class="btn ghost" data-act="infBack">취소</button><button class="btn" data-act="cstSave" data-v="${esc(c.name)}">저장</button></div></div>`); },
  cstSave: async d => { const chat = curChat(), c = memOf(chat).cstate.chars[d.v];
    Object.assign(c, { nick: $('#ce-nick').value.trim(), mood: $('#ce-mood').value.trim(), items: $('#ce-items').value.split(',').map(x => x.trim()).filter(Boolean), goal: $('#ce-goal').value.trim(), plans: $('#ce-plans').value.split('\n').map(x => x.trim()).filter(Boolean),
      rels: $('#ce-rels').value.split('\n').map(l => l.split('|').map(x => x.trim())).filter(a => a[0]).map(([name, type, trust, intimacy, feeling]) => ({ name, type: type || '', trust: Math.max(0, Math.min(100, +trust || 0)), intimacy: Math.max(0, Math.min(100, +intimacy || 0)), feeling: feeling || '' })) });
    await saveChat(chat); S.inf.tab = 'state'; closeSheet(); openInfo(); toast('상태를 고쳤어요'); },
  csMemoSave: async () => { const chat = curChat(); chat.privMemo = $('#cs-memo').value; await saveChat(chat); toast('메모를 저장했어요'); },
  infoSheet: () => { S.inf = { tab: 'world' }; openInfo(); },
  infBack: () => { closeSheet(); openInfo(); },
  infTab: d => { S.inf.tab = d.v; openInfo(); },
  infEvSeg: d => { S.inf.ev = d.v; openInfo(); },
  infMemSeg: d => { S.inf.mem = d.v; openInfo(); },
  ltmAdd: async () => { const ch = charById(curChat().charId), t = prompt(`${ch.name}가 계속 기억할 내용 (예: 초야는 민트색을 좋아한다)`); if (!t?.trim()) return;
    ltmOf(ch).push({ id: uid(), text: t.trim(), kind: '유저', pin: true, t: Date.now(), src: 'manual' }); await put('characters', ch); infRe(); },
  ltmPin: async d => { const ch = charById(curChat().charId), x = ltmOf(ch).find(y => y.id === d.id); if (x) { x.pin = !x.pin; await put('characters', ch); } infRe(); },
  ltmDel: async d => { const ch = charById(curChat().charId); ch.ltm = ltmOf(ch).filter(y => y.id !== d.id); await put('characters', ch); infRe(); },
  diaryNow: async () => { const ch = charById(curChat().charId); await writeDiary(ch, dayOf(Date.now()), true); infRe(); },
  diaryRe: async d => { if (!confirm('이 날 일기를 새로 쓸까요? 지금 일기는 바뀌어요.')) return; const ch = charById(curChat().charId); await writeDiary(ch, d.v, true); infRe(); },
  diaryDel: async d => { if (!confirm('이 일기를 삭제할까요?')) return; const ch = charById(curChat().charId); ch.diary = diaryOf(ch).filter(x => x.id !== d.id); await put('characters', ch); infRe(); },
  diaryAuto: async () => { const ch = charById(curChat().charId); ch.autoDiary = ch.autoDiary === false; await put('characters', ch); infRe(); },
  infAnalyze: async () => { const chat = curChat(); if (!chat.messages.length) return toast('분석할 대화가 없어요', true); memOf(chat).upto = Math.min(memOf(chat).upto || 0, chat.messages.length - 1); await summarize(chat, true); openInfo(); },
  infWorldSave: async () => { const chat = curChat(); memOf(chat).world = $('#inf-world').value; await saveChat(chat); toast('세계 상황을 저장했어요'); },
  infSumSave: async () => { const chat = curChat(); const mm = memOf(chat); mm.now = { date: $('#now-d').value.trim(), time: $('#now-t').value.trim(), place: $('#now-p').value.trim() }; mm.summary = $('#memSum').value; await saveChat(chat); toast('요약을 저장했어요'); },
  infEnt: d => { const mem = memOf(curChat()), e = mem.entities.find(x => x.id === d.id); entEdit(e); },
  infEntAdd: () => entEdit(null),
  infEntSave: async d => { const chat = curChat(), mem = memOf(chat), name = $('#ent-n').value.trim(); if (!name) return toast('이름을 적어 주세요', true);
    let e = mem.entities.find(x => x.id === d.id); if (!e) { e = { id: uid(), at: chat.messages.length }; mem.entities.push(e); }
    Object.assign(e, { name, kind: $('#ent-k').value.trim() || '기타', desc: $('#ent-d').value.trim(), t: Date.now() }); await saveChat(chat); S.inf.tab = 'ent'; closeSheet(); openInfo(); },
  infEntDel: async d => { const chat = curChat(), mem = memOf(chat); mem.entities = mem.entities.filter(x => x.id !== d.id); await saveChat(chat); closeSheet(); openInfo(); },
  infEvAdd: async () => { const t = prompt('사건 제목 (예: 첫 키스)'); if (!t?.trim()) return; const chat = curChat(); memOf(chat).events.push({ id: uid(), title: t.trim(), detail: '', at: chat.messages.length, t: Date.now() }); await saveChat(chat); infRe(); },
  infEvDel: async d => { const chat = curChat(), mem = memOf(chat); mem.events = mem.events.filter(e => e.id !== d.id); await saveChat(chat); infRe(); },
  infHookAdd: async () => { const t = prompt('떡밥 (예: 레오가 숨기고 있는 악보의 정체)'); if (!t?.trim()) return; const chat = curChat(); memOf(chat).hooks.push({ id: uid(), text: t.trim(), done: false, at: chat.messages.length, t: Date.now() }); await saveChat(chat); infRe(); },
  infHook: async d => { const chat = curChat(), h = memOf(chat).hooks.find(x => x.id === d.id); if (h) { h.done = !h.done; await saveChat(chat); } infRe(); },
  infHookDel: async d => { const chat = curChat(), mem = memOf(chat); mem.hooks = mem.hooks.filter(x => x.id !== d.id); await saveChat(chat); infRe(); },
  infGo: d => { closeSheet(); const el = document.getElementById('m-' + d.id); if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600); } else toast('메시지를 찾지 못했어요', true); },
  sendChoice: d => { const ch = charById(curChat().charId); const ta = $('#inp'); ta.value = sub(S.chips.list[+d.i], ch); S.chips = null; sendMessage(); },
  editMsg: d => { S.editMsg = d.id; renderMsgs(false); },
  cancelEdit: () => { S.editMsg = null; renderMsgs(false); },
  saveEdit: async d => {
    const chat = curChat(), msg = chat.messages.find(m => m.id === d.id);
    msg.swipes[msg.sel] = $('#editTa').value; S.editMsg = null; S.selMsg = null; await saveChat(chat); renderMsgs(false);
  },
  copyMsg: async d => {
    const chat = curChat(), msg = chat.messages.find(m => m.id === d.id);
    try { await navigator.clipboard.writeText(sub(bodyOf(msg.swipes[msg.sel]), charById(chat.charId))); toast('복사했어요'); } catch { toast('복사하지 못했어요', true); }
  },
  delMsg: async d => {
    const chat = curChat(); const i = chat.messages.findIndex(m => m.id === d.id);
    const after = chat.messages.length - 1 - i;
    const ans = after > 0 ? prompt(`삭제 방법을 골라 주세요.\n1 = 이 메시지만 삭제\n2 = 이 메시지부터 아래 ${after}개까지 모두 삭제`, '1') : (confirm('이 메시지를 삭제할까요?') ? '1' : null);
    if (ans === '1') chat.messages.splice(i, 1); else if (ans === '2') chat.messages.splice(i); else return;
    S.selMsg = null; await saveChat(chat); renderMsgs(false);
  },
  branch: async d => {
    const chat = curChat(); const i = chat.messages.findIndex(m => m.id === d.id);
    const c = { ...clone(chat), id: uid(), title: `${chat.title} (분기)`, createdAt: Date.now(), messages: clone(chat.messages.slice(0, i + 1)), phone: undefined, phones: undefined };
    if (c.memory && c.memory.upto > i + 1) c.memory = { summary: '', events: [], upto: 0 };
    S.chats.push(c); await saveChat(c); S.params = { chatId: c.id }; S.selMsg = null; render(); toast('여기서 새 갈래를 만들었어요. 원래 대화는 대화 목록에 남아 있어요.');
  },
  // --- 캡처 ---
  capStart: d => { closeSheet(); S.capture = { ids: new Set(d.id ? [d.id] : []) }; S.selMsg = null; history.pushState({ d: S.stack.length, cap: 1 }, ''); renderChat($('#main')); },
  capToggle: d => { const ids = S.capture.ids; ids.has(d.id) ? ids.delete(d.id) : ids.add(d.id); renderChat($('#main')); },
  capAll: () => { const chat = curChat(); const ids = S.capture.ids; if (ids.size === chat.messages.length) ids.clear(); else chat.messages.forEach(m => ids.add(m.id)); renderChat($('#main')); },
  capNext: () => renderCapSheet(),
  capBg: (d, el) => { capOpts().bg = d.v; $$('.sw').forEach(b => b.classList.toggle('on', b === el)); drawCapPreview(); },
  capFs: d => { const o = capOpts(); o.fs = Math.min(24, Math.max(11, o.fs + (+d.d))); $('#capFsV').textContent = o.fs; drawCapPreview(); },
  capSave: async () => {
    const pages = S.capture.pages || renderCapture(capOpts()); const ch = charById(curChat().charId);
    for (let i = 0; i < pages.length; i++) {
      const blob = await new Promise(r => pages[i].toBlob(r, 'image/png'));
      await saveBlob(`${ch.name}_캡처_${Date.now()}${pages.length > 1 ? '_' + (i + 1) : ''}.png`.replace(/[\\/:*?"<>|]/g, '_'), blob);
    }
    closeSheet(); history.back(); toast('이미지를 저장했어요');
  },
  // --- 꾸미기 ---
  lookSheet: () => {
    const ch = charById(curChat().charId), L = lookOf(ch);
    S.lookDraft = { ...L };
    const color = (k, label) => `<label class="colorf"><input type="color" data-lk="${k}" value="${L[k]}"><span>${label}</span></label>`;
    sheet('대화 꾸미기', `<div class="pad">
      <div class="field"><label>테마</label>${seg('lookTheme', ['대화', '대본', '소설'], { chat: '대화', script: '대본', novel: '소설' }[L.theme])}</div>
      <div class="field"><label>색 조합</label><div class="row">${Object.keys(LOOK_PRESETS).map(k => `<button class="btn sm ghost" data-act="lookPreset" data-v="${k}">${k}</button>`).join('')}</div></div>
      <div class="field"><label>색 직접 고르기</label><div class="colors">${color('uBub', '내 말풍선')}${color('cBub', '캐릭터 말풍선')}${color('txt', '글자')}${color('narr', '나레이션·지문')}${color('dial', '대사')}${color('bg', '배경색')}</div></div>
      <div class="field"><label>글자 크기: <span id="lookFs">${L.fs}</span>px</label><input type="range" min="12" max="22" step="1" value="${L.fs}" data-lk="fs"></div>
      <div class="field"><label>배경 사진</label><div class="row"><button class="btn sm sub" data-act="lookBgImg">사진 고르기</button>${L.bgImg ? '<button class="btn sm ghost" data-act="lookBgClear">사진 빼기</button>' : ''}</div></div>
      <div class="field"><label>배경 어둡게: <span id="lookDim">${Math.round(L.dim * 100)}</span>%</label><input type="range" min="0" max="0.8" step="0.05" value="${L.dim}" data-lk="dim"></div>
      <div class="row"><button class="btn ghost grow" data-act="lookDefault">모든 캐릭터 기본값으로</button><button class="btn grow" data-act="lookSave">이 캐릭터에 저장</button></div></div>`, 'wide');
  },
  lookPreset: d => { Object.assign(S.lookDraft, LOOK_PRESETS[d.v]); $$('[data-lk]').forEach(i => { if (i.type === 'color') i.value = S.lookDraft[i.dataset.lk]; }); previewLook(); },
  lookBgImg: async () => { const f = await pickFile('image/*'); if (!f) return; S.lookDraft.bgImg = await fileToImage(f, 1400, false, 0.8); previewLook(); toast('배경 사진을 넣었어요. 저장을 눌러야 유지돼요'); },
  lookBgClear: () => { S.lookDraft.bgImg = ''; previewLook(); },
  lookSave: async () => { const ch = charById(curChat().charId); ch.look = { ...S.lookDraft }; await put('characters', ch); closeSheet(); toast('꾸미기를 저장했어요'); },
  lookDefault: async () => { const { bgImg, ...rest } = S.lookDraft; S.settings.look = rest; await saveSettings(); const ch = charById(curChat().charId); ch.look = { bgImg }; await put('characters', ch); closeSheet(); toast('모든 캐릭터의 기본 꾸미기로 저장했어요'); applyLook($('#chatScroll'), ch); },
  // --- 응답 설정 ---
  respSheet: () => {
    const r = respOf(curChat());
    sheet('응답 설정 · 문체', `<div class="pad">
      <div class="field"><label>응답 길이</label>${seg('rLength', ['짧게', '보통', '길게'], r.length)}</div>
      <div class="field"><label>시점</label>${seg('rPov', ['1인칭', '2인칭', '3인칭'], r.pov)}</div>
      <div class="field"><label>시제</label>${seg('rTense', ['과거', '현재'], r.tense)}</div>
      <div class="field"><label>행동 지문</label>${seg('rAction', ['있음', '없음'], r.action)}</div>
      <div class="field"><label>전개 속도</label>${seg('rPace', ['빠르게', '자연스럽게', '느리게'], r.pace)}</div>
      <div class="field"><label>나레이션</label>${seg('rNarr', ['기본', '대사 위주', '나레이션 없음'], r.narration)}</div>
      <div class="field"><label>능동성</label>${seg('rActive', ['낮음', '보통', '높음'], r.active)}</div>
      <div class="field"><label>문체 엔진</label><div class="engines">${Object.entries(allEngines()).map(([k, v]) => `<button type="button" class="engine ${k === r.engine ? 'on' : ''}" data-act="pickEngine" data-v="${esc(k)}"><b>${esc(k)}</b><span>${esc((v || '특별한 문체 지시 없이 캐릭터 설정을 따라요.').replace(/\n/g, ' ').slice(0, 80))}</span></button>`).join('')}</div></div>
      <div class="row"><button class="btn ghost grow" data-act="respReset">캐릭터 기본값으로</button><button class="btn grow" data-act="respSave">이 대화에 적용</button></div></div>`, 'wide');
  },
  pickEngine: (d, el) => { $$('.engine').forEach(b => b.classList.toggle('on', b === el)); },
  respSave: async () => {
    const chat = curChat();
    chat.resp = { length: segVal('rLength'), pov: segVal('rPov'), tense: segVal('rTense'), action: segVal('rAction'), pace: segVal('rPace'), narration: segVal('rNarr'), active: segVal('rActive'), engine: $('.engine.on')?.dataset.v || '기본' };
    await saveChat(chat); closeSheet(); toast('다음 답변부터 적용돼요');
  },
  // --- 기억 ---
  memorySheet: () => { S.inf = { tab: 'sum' }; openInfo(); },

  sumNow: async () => { const chat = curChat(); const v = $('#memSum')?.value; if (v != null) chat.memory.summary = v; await summarize(chat, true); },
  memSave: async () => { const chat = curChat(); chat.memory.summary = $('#memSum').value; await saveChat(chat); closeSheet(); toast('기억을 저장했어요'); },
  delEvent: async d => { const chat = curChat(); chat.memory.summary = $('#memSum').value; chat.memory.events = chat.memory.events.filter(e => e.id !== d.id); await saveChat(chat); A.memorySheet(); },
  addEvent: async () => { const t = $('#evTitle').value.trim(); if (!t) return; const chat = curChat(); chat.memory.summary = $('#memSum').value; chat.memory.events.push({ id: uid(), title: t, detail: '', at: chat.messages.length, t: Date.now() }); await saveChat(chat); A.memorySheet(); },
  // --- 유저노트 (대화 중 빠른 켜기/끄기) ---
  notesSheet: () => {
    sheet('유저노트', `<div class="pad"><p class="muted">켜둔 노트는 모든 대화에서 AI가 꼭 지켜요.</p>
      ${notes().map(n => `<label class="switch note-row"><input type="checkbox" data-act="toggleNote" data-id="${n.id}" ${n.on ? 'checked' : ''}> <span><b>${esc(n.title)}</b><br><span class="muted">${esc(n.content)}</span></span></label>`).join('')}
      <button class="btn sub" style="width:100%;margin-top:10px" data-act="gotoNotes">노트·단축어 편집하기</button></div>`, 'wide');
  },
  toggleNote: async (d, el) => { const ns = clone(notes()); const n = ns.find(x => x.id === d.id); n.on = el.checked; S.settings.notes = ns; await saveSettings(); },
  gotoNotes: () => { closeSheet(); go('notes', {}); },
  addNote: () => { readNotesForm(); S.params.nd.push({ id: uid(), title: '', content: '', on: true }); renderMain(); },
  delNote: d => { readNotesForm(); S.params.nd = S.params.nd.filter(n => n.id !== d.id); renderMain(); },
  addShortcut: () => { readNotesForm(); S.params.sd.push({ id: uid(), cmd: '/', text: '(OOC: )' }); renderMain(); const sc = $('#main .scroll'); sc.scrollTop = sc.scrollHeight; },
  delShortcut: d => { readNotesForm(); S.params.sd = S.params.sd.filter(s => s.id !== d.id); renderMain(); },
  saveNotes: async () => { readNotesForm(); S.settings.notes = S.params.nd.filter(n => n.title.trim() || n.content.trim()); S.settings.shortcuts = S.params.sd.filter(s => s.cmd.length > 1); await saveSettings(); navBack(); toast('저장했어요'); },
  // --- 핸드폰 ---
  openPhone: () => { closeSheet(); S.ph = {}; go('phone', { chatId: S.params.chatId, owner: 'main' }); },
  phOwner: d => { S.params.owner = d.v; S.params.snap = null; renderMain(); },
  phGen: () => phoneGen(S.params.owner || 'main'),
  phOn: () => { S.params.on = true; S.params.app = null; renderMain(); },
  phOff: () => { S.params.app = null; S.params.sub = null; S.params.on = false; renderMain(); },
  phApp: d => { S.params.app = d.v || null; S.params.sub = null; renderMain(); $('.ph2-body')?.scrollTo(0, 0); },
  phSub: d => { S.params.sub = d.v === '' ? null : +d.v; renderMain(); $('.ph2-body')?.scrollTo(0, d.v === '' ? 0 : 1e6); },
  phWf: d => { S.params.wf = d.v; renderMain(); },
  phCf: d => { S.params.cf = d.v; renderMain(); },
  phWall: async d => { const chat = curChat(); chat.phoneUi = { ...(chat.phoneUi || {}), wall: d.v, photo: '' }; await saveChat(chat); renderMain(); },
  phWallPhoto: async () => { const f = await pickFile('image/*'); if (!f) return; const chat = curChat(); chat.phoneUi = { ...(chat.phoneUi || {}), photo: await fileToImage(f, 900, false, 0.8) }; await saveChat(chat); renderMain(); toast('배경화면을 바꿨어요'); },
  phMode: async d => { const chat = curChat(); chat.phoneUi = { ...(chat.phoneUi || {}), mode: d.v }; await saveChat(chat); renderMain(); },
  phHist: () => { const chat = curChat(), ch = charById(chat.charId), owner = S.params.owner || 'main', list = phStore(chat)[owner] || [], o = phOwners(ch).find(x => x.key === owner);
    sheet(`${o?.name || ''}의 핸드폰 기록`, list.length ? `<div class="list">${[...list].reverse().map(x => `<div class="item"><button class="tx grow" data-act="phPickSnap" data-id="${x.id}" style="border:0;background:none;text-align:left;color:inherit;cursor:pointer"><div class="t">${new Date(x.t).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div><div class="s">${x.at}번째 메시지 시점 · ${esc(x.data?.date || '')} ${esc(x.data?.time || '')}</div></button><button class="ib" data-act="phDelSnap" data-id="${x.id}" aria-label="기록 삭제">✕</button></div>`).join('')}</div>` : '<p class="pad muted">아직 열어 본 기록이 없어요.</p>'); },
  phPickSnap: d => { closeSheet(); S.params.snap = d.id; S.params.on = true; S.params.app = null; renderMain(); },
  phDelSnap: async d => { const chat = curChat(), st = phStore(chat), owner = S.params.owner || 'main'; st[owner] = (st[owner] || []).filter(x => x.id !== d.id); await saveChat(chat); A.phHist(); renderMain(); },
  // --- 마법사 ---
  wizTag: (d, el) => { const arr = S.params.w[d.k]; const i = arr.indexOf(d.v); i >= 0 ? arr.splice(i, 1) : arr.push(d.v); el.classList.toggle('on'); },
  wizAdd: d => { const inp = $(`.wiz-custom[data-k="${d.k}"]`); const v = inp.value.trim(); if (!v) return; S.params.w.name = $('#w-name').value; S.params.w.extra = $('#w-extra').value; if (!S.params.w[d.k].includes(v)) S.params.w[d.k].push(v); renderMain(); },
  wizGen: () => wizGen(),
  // --- 캐릭터 편집 ---
  sfAdd: d => { readCharForm(); const sc = S.params.draft.statusCfg; const pre = [...BG_PRESETS, ...CH_PRESETS].find(([n]) => n === d.v); sc[d.grp].push({ id: uid(), name: d.v || '', icon: pre?.[1] || '', type: pre?.[2] || 'text', init: '' }); renderMain(); },
  sfDel: d => { readCharForm(); const sc = S.params.draft.statusCfg; sc.bg = sc.bg.filter(f => f.id !== d.id); sc.chars = sc.chars.filter(f => f.id !== d.id); renderMain(); },
  sfDesign: (d, el) => { $$('.design').forEach(b => b.classList.toggle('on', b === el)); readCharForm(); $('#stPrev').innerHTML = statusPreview(S.params.draft); },
  castCsv: async () => {
    readCharForm(); const d = S.params.draft;
    try {
      const f = await pickFile('.csv,.tsv,.txt,text/csv,text/tab-separated-values'); if (!f) return;
      const list = csvToCast(parseCSV(await readTextAuto(f))); if (!list.length) throw new Error('가져올 인물이 없어요');
      let add = 0, upd = 0;
      d.cast = d.cast.filter(c => c.name.trim() || c.desc.trim());
      for (const c of list) { if (c.name === (d.name || '').trim()) continue; const old = d.cast.find(x => x.name === c.name); if (old) { old.desc = c.desc; upd++; } else { d.cast.push(c); add++; } }
      renderMain(); toast(`등장인물 ${add}명 추가${upd ? `, ${upd}명 갱신` : ''}. 저장을 눌러야 반영돼요`);
    } catch (e) { toast('CSV 가져오기 실패: ' + e.message, true); }
  },
  castCsvExport: () => { readCharForm(); const d = S.params.draft; download(`${d.name || '캐릭터'}_등장인물.csv`.replace(/[\\/:*?"<>|]/g, '_'), castToCSV(d.cast.filter(c => c.name)), 'text/csv'); },
  castCsvTemplate: () => download('등장인물_양식.csv', '\ufeff' + [['이름', '설명', '외모', '성격', '말투', '관계'], ['예시 인물', '같은 반 친구. 밝고 수다스럽다', '갈색 단발', '활발함', '반말, 끝에 ~잖아를 자주 붙임', '{{char}}의 소꿉친구']].map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv'),
  castAdd: () => { readCharForm(); S.params.draft.cast.push({ id: uid(), name: '', desc: '', avatar: '' }); renderMain(); },
  castDel: d => { readCharForm(); S.params.draft.cast = S.params.draft.cast.filter(x => x.id !== d.id); renderMain(); },
  castAvatar: async d => { readCharForm(); const f = await pickFile('image/*'); if (!f) return; S.params.draft.cast.find(x => x.id === d.id).avatar = await fileToImage(f); renderMain(); },
  profAdd: () => { readCharForm(); if (S.params.draft.userProfiles.length < 5) S.params.draft.userProfiles.push({ id: uid(), name: '', desc: '', avatar: '' }); renderMain(); },
  profDel: d => { readCharForm(); S.params.draft.userProfiles = S.params.draft.userProfiles.filter(x => x.id !== d.id); renderMain(); },
  profAvatar: async d => { readCharForm(); const f = await pickFile('image/*'); if (!f) return; S.params.draft.userProfiles.find(x => x.id === d.id).avatar = await fileToImage(f); renderMain(); },
  imgAdd: async () => { readCharForm(); const fs = await pickFiles('image/*'); if (!fs.length) return; for (const f of fs) S.params.draft.images.push({ id: uid(), tag: f.name.replace(/\.[^.]+$/, ''), img: await fileToImage(f, 900, false, 0.82) }); renderMain(); toast(`이미지 ${fs.length}장을 넣었어요. 태그를 확인하고 저장해 주세요`); },
  imgDel: d => { readCharForm(); S.params.draft.images = S.params.draft.images.filter(x => x.id !== d.id); renderMain(); },
  bgmPick: async () => { readCharForm(); const f = await pickFile('audio/*'); if (!f) return; if (f.size > 15e6) { toast('15MB 이하 음악 파일만 넣을 수 있어요', true); return; } const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); }); S.params.draft.bgm = { name: f.name, data }; renderMain(); },
  bgmDel: () => { readCharForm(); S.params.draft.bgm = null; renderMain(); },
  csAdd: () => { readCharForm(); S.params.draft.shortcuts.push({ id: uid(), cmd: '/', text: '(OOC: )' }); renderMain(); const sc = $('#charScroll'); sc.scrollTop = sc.scrollHeight; },
  csDel: d => { readCharForm(); S.params.draft.shortcuts = S.params.draft.shortcuts.filter(x => x.id !== d.id); renderMain(); },
  pickProfile: async d => { closeSheet(); const c = chatById(d.c), ch = charById(c.charId); const x = (ch.userProfiles || []).find(y => y.id === d.id); c.userProfile = x ? { name: x.name, desc: x.desc, avatar: x.avatar } : null; await saveChat(c); if (S.view === 'chat') renderChat($('#main')); },
  bgm: () => { const ch = charById(curChat().charId); if (S.bgmChar === ch.id) stopBgm(); else { stopBgm(); S.audio = new Audio(ch.bgm.data); S.audio.loop = true; S.audio.volume = 0.6; S.audio.play().catch(() => toast('음악을 재생하지 못했어요', true)); S.bgmChar = ch.id; } renderChat($('#main')); },
  charTab: d => { readCharForm(); S.params.tab = d.v; renderMain(); $('#charScroll').scrollTop = 0; },
  ceAdd: () => { readCharForm(); S.params.draft.lore.push({ id: uid(), title: '', keys: '', content: '', enabled: true, constant: false, order: 100 }); renderMain(); const sc = $('#charScroll'); sc.scrollTop = sc.scrollHeight; },
  ceDel: d => { readCharForm(); S.params.draft.lore = S.params.draft.lore.filter(e => e.id !== d.id); renderMain(); },
  ceCsv: async () => {
    readCharForm();
    try { const r = await loadLoreCSV(); if (!r) return; const dr = S.params.draft; dr.lore = dr.lore.filter(e => e.keys.trim() || e.content.trim()).concat(r.entries); renderMain(); toast(`항목 ${r.entries.length}개를 추가했어요. 저장을 눌러야 반영돼요`); }
    catch (e) { toast('CSV 가져오기 실패: ' + e.message, true); }
  },
  ceCsvExport: () => { const d = readCharForm(); download(`${d.name || '캐릭터'}_로어북.csv`.replace(/[\\/:*?"<>|]/g, '_'), entriesToCSV(d.lore), 'text/csv'); },
  cnAdd: () => { readCharForm(); S.params.draft.notes.push({ id: uid(), title: '', content: '', on: true }); renderMain(); const sc = $('#charScroll'); sc.scrollTop = sc.scrollHeight; },
  cnDel: d => { readCharForm(); S.params.draft.notes = S.params.draft.notes.filter(n => n.id !== d.id); renderMain(); },
  respReset: async () => { const chat = curChat(); delete chat.resp; await saveChat(chat); closeSheet(); toast('캐릭터 기본 스타일로 돌아갔어요'); },
  addIntro: () => { readCharForm(); const a = S.params.draft.intros; a.push({ id: uid(), title: `인트로 ${a.length + 1}`, situation: '', mes: '', blocks: [] }); S.params.ieIdx = a.length - 1; S.params.ieEdit = S.params.ieAfter = null; renderKeep(); },
  sfAiFill: async () => {
    const d = readCharForm(); const empty = $$('.sf-row').filter(r => !$('.sf-init', r).value.trim());
    const targets = empty.length ? empty : $$('.sf-row');
    if (!targets.length) return toast('상태창 항목을 먼저 추가해 주세요', true);
    const btn = $('[data-act=sfAiFill]'); btn.disabled = true; btn.textContent = '채우는 중…';
    try {
      const vals = await genStatusValues(d, blocksToMes(d.intros?.[0]?.blocks) || d.intros?.[0]?.mes || '');
      for (const r of targets) { const k = (r.dataset.grp === 'bg' ? 'bg:' : 'ch:') + $('.sf-name', r).value.trim(); if (vals[k] != null) $('.sf-init', r).value = String(vals[k]); }
      readCharForm(); toast(empty.length ? '빈 칸을 채웠어요. 저장을 눌러야 반영돼요' : '모든 처음 값을 새로 채웠어요. 저장을 눌러야 반영돼요');
    } catch (e) { toast('채우기 실패: ' + e.message, true); }
    btn.disabled = false; btn.textContent = '✨ 캐릭터 설정으로 ‘처음 값’ 채우기';
  },
  tokInfo: () => {
    readCharForm(); const { rows, total, fixed } = charTokens(S.params.draft); const lim = S.settings.tokenLimit || 0;
    const line = ([n, v, f, mx]) => `<div class="tk-row"><span>${esc(n)}${f ? '' : ' <span class="muted">(그때그때)</span>'}${mx && mx !== v ? `<br><span class="muted">가장 긴 인트로 ${fmtN(mx)}</span>` : ''}</span><b>${fmtN(v)}</b></div>`;
    const ext = rows.filter(r => r[4] && r[1]);
    sheet('작성 토큰 (추정)', `<div class="tk-wrap"><div class="tk-table">${rows.filter(r => !r[4] && r[1]).map(line).join('') || '<p class="muted">아직 쓴 내용이 없어요.</p>'}
      <div class="tk-row tot"><span>작성 토큰 합계 <span class="muted">(이 캐릭터에 직접 쓴 내용)</span></span><b>${fmtN(total)}</b></div>
      ${(() => { const m = cfg().model, cf = costOf({ model: m, in: fixed, out: 0 }), co = costOf({ model: m, in: 0, out: S.settings.maxTokens }); return `<div class="tk-row"><span>요청 1번 비용 (${esc(m || '모델 없음')})<br><span class="muted">고정 설정분 입력${co != null ? ` + 출력 최대 ${fmtN(S.settings.maxTokens)} 토큰` : ''}. 대화가 길어지면 대화 기록만큼 입력이 더 늘어요.</span></span><b>${cf != null ? money(cf + (co || 0)) : '가격 미입력'}</b></div>`; })()}
      ${ext.length ? `<div class="tk-sub">불러온 세계관 · 공유 로어북</div>${ext.map(line).join('')}` : ''}
      <div class="tk-row tot"><span>매 요청에 늘 들어가는 양<br><span class="muted">기본 설정·항상 포함 로어·등장인물·노트·상태창·세계관 + 가장 긴 인트로</span></span><b>${fmtN(fixed)}</b></div></div>
      <div class="field" style="margin-top:14px"><label for="tk-lim">경고 기준 (매 요청 고정 분량)</label><input type="number" id="tk-lim" min="0" step="1000" value="${lim || ''}" placeholder="비워 두면 경고 없음 (예: 15000)"></div>
      <button class="btn" style="width:100%" data-act="tokLimSave">기준 저장</button>
      <p class="hint" style="margin-top:10px">한글 1글자를 약 1토큰, 영문은 4글자를 약 1토큰으로 어림한 값이에요. 실제 토큰은 쓰는 모델마다 달라요. ‘그때그때’ 항목은 키워드가 나오거나 그 인트로로 시작할 때만 들어가요. 여기에 대화 기록과 답변 설정 지시가 더해져서 실제 요청이 돼요.</p></div>`);
  },
  tokLimSave: async () => { S.settings.tokenLimit = Math.max(0, +$('#tk-lim').value || 0); await saveSettings(); closeSheet(); const el = $('#tokbar'); if (el) el.outerHTML = tokbarHTML(S.params.draft); toast('경고 기준을 저장했어요'); },
  ieSel: d => { readCharForm(); S.params.ieIdx = +d.i; S.params.ieEdit = S.params.ieAfter = null; renderKeep(); },
  ieRename: d => { readCharForm(); const it = curIntro(S.params.draft);
    sheet('인트로 이름', `<div class="tk-wrap"><input type="text" id="ie-title" value="${esc(it.title || '')}" placeholder="예: 비 오는 밤의 재회"><button class="btn" style="width:100%;margin-top:10px" data-act="ieRenameOk">확인</button></div>`); setTimeout(() => $('#ie-title')?.focus(), 50); },
  ieRenameOk: () => { const it = curIntro(S.params.draft); it.title = $('#ie-title').value.trim() || it.title; closeSheet(); renderKeep(); },
  ieGear: () => { readCharForm(); const d = S.params.draft, it = curIntro(d);
    sheet('인트로 설정', `<div class="tk-wrap"><div class="field"><label for="ie-title">이름</label><input type="text" id="ie-title" value="${esc(it.title || '')}"></div>
      <div class="field"><label for="ie-sit">이 인트로의 상황 (선택)</label><textarea id="ie-sit" rows="3" placeholder="이 시작에만 해당하는 상황 설명. AI에게 전달돼요">${escT(it.situation || '')}</textarea></div>
      <button class="btn" style="width:100%" data-act="ieGearOk">저장</button>
      ${d.intros.length > 1 ? `<div class="row" style="margin-top:10px"><button class="btn ghost grow" data-act="ieMoveIntro" data-d="-1">← 앞으로</button><button class="btn ghost grow" data-act="ieMoveIntro" data-d="1">뒤로 →</button></div><button class="btn danger" style="width:100%;margin-top:10px" data-act="ieDelIntro">이 인트로 삭제</button>` : ''}
      <button class="btn ghost" style="width:100%;margin-top:10px" data-act="ieClear">첫 장면 모두 지우기</button></div>`); },
  ieGearOk: () => { const it = curIntro(S.params.draft); it.title = $('#ie-title').value.trim() || it.title; it.situation = $('#ie-sit').value; closeSheet(); renderKeep(); },
  ieMoveIntro: d => { const a = S.params.draft.intros, i = S.params.ieIdx, j = i + +d.d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; S.params.ieIdx = j; closeSheet(); renderKeep(); },
  ieDelIntro: () => { const a = S.params.draft.intros; if (a.length < 2) return; a.splice(S.params.ieIdx, 1); S.params.ieIdx = 0; closeSheet(); renderKeep(); toast('인트로를 지웠어요. 저장을 눌러야 반영돼요'); },
  ieClear: () => { curIntro(S.params.draft).blocks = []; S.params.ieEdit = S.params.ieAfter = null; closeSheet(); renderKeep(); },
  ieWho: d => { const v = $('#ie-in')?.value; readCharForm(); S.params.ieWho = d.v; renderKeep(); const t = $('#ie-in'); if (t && v != null) { t.value = v; } },
  ieMode: d => { const v = $('#ie-in')?.value; readCharForm(); S.params.draft.introView = d.v; renderKeep(); if (v != null) $('#ie-in').value = v; },
  ieIns: d => { const t = $('#ie-in'); if (!t) return; const a = t.selectionStart, b = t.selectionEnd, v = t.value;
    if (d.v === '*') { t.value = v.slice(0, a) + '*' + v.slice(a, b) + '*' + v.slice(b); t.focus(); t.setSelectionRange(b === a ? a + 1 : b + 2, b === a ? a + 1 : b + 2); }
    else { t.value = v.slice(0, a) + d.v + v.slice(b); t.focus(); t.setSelectionRange(a + d.v.length, a + d.v.length); } },
  ieImg: async () => { readCharForm(); const tag = await pickIntroImage(); if (!tag) return; ieAddBlock({ id: uid(), type: 'img', tag }); },
  ieSend: () => {
    const t = $('#ie-in'); const text = (t?.value || '').replace(/\s+$/, ''); readCharForm();
    const d = S.params.draft, it = curIntro(d), w = S.params.ieWho || 'main';
    const type = w === 'narr' ? 'narr' : w === 'user' ? 'user' : 'char', who = type === 'char' ? w : undefined;
    if (S.params.ieEdit) { const b = it.blocks.find(x => x.id === S.params.ieEdit); if (b) { if (!text.trim() && b.type !== 'img') it.blocks = it.blocks.filter(x => x !== b); else if (b.type !== 'img') Object.assign(b, { type, who, text }); } S.params.ieEdit = null; renderKeep(); return; }
    if (!text.trim()) return;
    if (introLen(it) + text.length > INTRO_MAX) return toast(`인트로는 ${INTRO_MAX.toLocaleString()}자까지예요`, true);
    ieAddBlock({ id: uid(), type, who, text });
  },
  ieBlk: d => { readCharForm(); const it = curIntro(S.params.draft), i = it.blocks.findIndex(b => b.id === d.b), b = it.blocks[i]; if (!b) return;
    sheet(b.type === 'img' ? '이미지' : '말풍선', `<div class="list menu">
      ${b.type !== 'img' ? `<button class="item" data-act="ieEditStart" data-b="${b.id}">✏️ 수정</button>` : ''}
      <button class="item" data-act="ieAfterStart" data-b="${b.id}">↳ 이 아래에 끼워 넣기</button>
      ${i > 0 ? `<button class="item" data-act="ieMoveBlk" data-b="${b.id}" data-d="-1">⬆ 위로</button>` : ''}
      ${i < it.blocks.length - 1 ? `<button class="item" data-act="ieMoveBlk" data-b="${b.id}" data-d="1">⬇ 아래로</button>` : ''}
      <button class="item" data-act="ieDup" data-b="${b.id}">⧉ 복제</button>
      <button class="item danger" data-act="ieDelBlk" data-b="${b.id}">🗑 삭제</button></div>`); },
  ieEditStart: d => { closeSheet(); const b = curIntro(S.params.draft).blocks.find(x => x.id === d.b); S.params.ieEdit = d.b; S.params.ieAfter = null;
    S.params.ieWho = b.type === 'narr' ? 'narr' : b.type === 'user' ? 'user' : (b.who || 'main'); renderKeep(); const t = $('#ie-in'); t?.focus(); t?.scrollIntoView({ block: 'nearest' }); },
  ieAfterStart: d => { closeSheet(); S.params.ieAfter = d.b; S.params.ieEdit = null; renderKeep(); $('#ie-in')?.focus(); },
  ieCancel: () => { readCharForm(); S.params.ieEdit = S.params.ieAfter = null; renderKeep(); },
  ieMoveBlk: d => { closeSheet(); const bs = curIntro(S.params.draft).blocks, i = bs.findIndex(b => b.id === d.b), j = i + +d.d; if (j < 0 || j >= bs.length) return; [bs[i], bs[j]] = [bs[j], bs[i]]; renderKeep(); },
  ieDup: d => { closeSheet(); const bs = curIntro(S.params.draft).blocks, i = bs.findIndex(b => b.id === d.b); bs.splice(i + 1, 0, { ...bs[i], id: uid() }); renderKeep(); },
  ieDelBlk: d => { closeSheet(); const it = curIntro(S.params.draft); it.blocks = it.blocks.filter(b => b.id !== d.b); if (S.params.ieEdit === d.b) S.params.ieEdit = null; renderKeep(); },
  ieStatusAi: async () => {
    const d = readCharForm(), it = curIntro(d), btn = $('[data-act=ieStatusAi]'); btn.disabled = true; btn.textContent = '채우는 중…';
    try { const vals = await genStatusValues(d, blocksToMes(it.blocks) + (it.situation ? `\n(상황: ${it.situation})` : ''));
      for (const x of $$('.is-init')) if (vals[x.dataset.k] != null) x.value = String(vals[x.dataset.k]);
      readCharForm(); toast('이 인트로의 상태창 처음 값을 채웠어요. 저장을 눌러야 반영돼요');
    } catch (e) { toast('채우기 실패: ' + e.message, true); }
    btn.disabled = false; btn.textContent = '✨ 이 인트로에 맞춰 AI로 채우기';
  },
  introImgPick: d => { closeSheet(); window.__introImgRes?.(d.tag); window.__introImgRes = null; },
  introImgNew: async () => {
    const f = await pickFile('image/*'); if (!f) return; const dd = S.params.draft;
    let n = 1; while (dd.images.some(x => x.tag === `인트로 이미지 ${n}`)) n++;
    const tag = `인트로 이미지 ${n}`; dd.images.push({ id: uid(), tag, img: await fileToImage(f, 900, false, 0.82) });
    closeSheet(); window.__introImgRes?.(tag); window.__introImgRes = null;
  },
  iblkAdd: async d => {
    readCharForm(); const it = S.params.draft.intros.find(x => x.id === d.id); if (!it) return;
    if (introLen(it) >= INTRO_MAX) return toast(`인트로는 ${INTRO_MAX.toLocaleString()}자까지예요`, true);
    const b = { id: uid(), type: d.t, text: '' };
    if (d.t === 'img') { const tag = await pickIntroImage(); if (!tag) return; b.tag = tag; }
    const at = d.after ? it.blocks.findIndex(x => x.id === d.after) : -1;
    if (at >= 0) it.blocks.splice(at + 1, 0, b); else it.blocks.push(b);
    closeSheet(); renderKeep();
    setTimeout(() => $(`.iblk[data-bid="${b.id}"] .iblk-ta`)?.focus(), 30);
  },
  iblkInsMenu: d => sheet('이 아래에 넣을 블록', `<div class="iadd" style="padding:4px 16px 16px">${['char', 'user', 'narr', 'img'].map(t => `<button class="chipbtn" data-act="iblkAdd" data-id="${d.id}" data-t="${t}" data-after="${d.b}">${BLK[t]} +</button>`).join('')}</div>`),
  iblkDel: d => { readCharForm(); const it = S.params.draft.intros.find(x => x.id === d.id); it.blocks = it.blocks.filter(b => b.id !== d.b); renderKeep(); },
  iblkType: d => { readCharForm(); const b = S.params.draft.intros.find(x => x.id === d.id).blocks.find(x => x.id === d.b); b.type = d.t; renderKeep(); },
  iblkMove: d => { readCharForm(); const bs = S.params.draft.intros.find(x => x.id === d.id).blocks, i = bs.findIndex(b => b.id === d.b), j = i + +d.d; if (j < 0 || j >= bs.length) return; [bs[i], bs[j]] = [bs[j], bs[i]]; renderKeep(); },
  iblkImg: async d => { readCharForm(); const tag = await pickIntroImage(); if (!tag) return; S.params.draft.intros.find(x => x.id === d.id).blocks.find(x => x.id === d.b).tag = tag; renderKeep(); },
  delIntro: d => { readCharForm(); S.params.draft.intros = S.params.draft.intros.filter(x => x.id !== d.id); renderMain(); },
  pickAvatar: async () => {
    const f = await pickFile('image/*'); if (!f) return;
    try {
      const img = await fileToImage(f);
      if (S.view === 'char') { S.params.draft.avatar = img; $('#avPrev').innerHTML = avatar({ name: $('#f-name')?.value, avatar: img }, 'lg'); }
      else { S.params.avatar = img; $('#avPrev').innerHTML = avatar({ name: $('#p-name')?.value, avatar: img }, 'lg'); }
    } catch (e) { toast(e.message, true); }
  },
  clearAvatar: () => { S.params.draft.avatar = ''; $('#avPrev').innerHTML = avatar({ name: $('#f-name')?.value }, 'lg'); },
  saveChar: () => saveChar(),
  saveDraftChar: async () => {
    const f = readCharForm(); if (!f.name.trim()) { toast('이름을 입력해 주세요', true); return; }
    if (S.params.id) { const ch = charById(S.params.id); Object.assign(ch, clone(f), { id: ch.id }); await put('characters', ch); }
    else { const ch = { ...clone(f), id: uid(), createdAt: Date.now() }; S.chars.push(ch); await put('characters', ch); S.params.id = ch.id; }
    renderKeep(); renderSide?.(); toast('임시 저장했어요');
  },
  delChar: async d => {
    const ch = charById(d.id); if (!confirm(`‘${ch.name}’와 이 캐릭터의 모든 대화를 삭제할까요?`)) return;
    for (const c of S.chats.filter(c => c.charId === d.id)) await del('chats', c.id);
    S.chats = S.chats.filter(c => c.charId !== d.id); S.chars = S.chars.filter(c => c.id !== d.id); await del('characters', d.id);
    S.stack = []; S.view = 'home'; S.params = {}; render(); toast('삭제했어요');
  },
  exportChar: d => {
    const ch = charById(d.id); const books = S.lores.filter(b => (ch.loreIds || []).includes(b.id));
    download(`${ch.name}.mintchat.json`, JSON.stringify({ mintchat: 'character', version: 3, character: ch, lorebooks: books, world: worldById(ch.worldId) || null }, null, 2));
  },
  // --- 로어북 ---
  loreCsvNew: async () => {
    try { const r = await loadLoreCSV(); if (!r) return; go('lore', { draft: { name: r.name, global: false, entries: r.entries } }); toast(`항목 ${r.entries.length}개를 불러왔어요. 확인하고 저장해 주세요`); }
    catch (e) { toast('CSV 가져오기 실패: ' + e.message, true); }
  },
  loreCsvAppend: async () => {
    readLoreForm();
    try { const r = await loadLoreCSV(); if (!r) return; const d = S.params.draft; d.entries = d.entries.filter(e => e.keys.trim() || e.content.trim()).concat(r.entries); renderMain(); toast(`항목 ${r.entries.length}개를 추가했어요. 저장을 눌러야 반영돼요`); }
    catch (e) { toast('CSV 가져오기 실패: ' + e.message, true); }
  },
  loreCsvExport: () => { const d = readLoreForm(); download(`${d.name || '로어북'}.csv`.replace(/[\\/:*?"<>|]/g, '_'), entriesToCSV(d.entries), 'text/csv'); },
  loreCsvTemplate: () => download('로어북_양식.csv', entriesToCSV([
    { title: '마법 시스템', keys: '마법, 마나, 주문', content: '이 세계의 마법은 마나를 소모하여 사용한다. 마나는 자연에서 흡수하며 회복된다.' },
    { title: '엘프족', keys: '엘프, 엘프족, 숲의 민족', content: '숲에 거주하는 장수 종족. 자연 마법에 뛰어나며 활 솜씨가 좋다.' },
  ]), 'text/csv'),
  newLore: () => go('lore', { draft: { name: '새 로어북', global: false, entries: [{ id: uid(), keys: '', content: '', enabled: true, constant: false, order: 100 }] } }),
  editLore: d => go('lore', { id: d.id, draft: clone(S.lores.find(b => b.id === d.id)) }),
  addEntry: () => { readLoreForm(); S.params.draft.entries.push({ id: uid(), keys: '', content: '', enabled: true, constant: false, order: 100 }); renderMain(); const sc = $('#main .scroll'); sc.scrollTop = sc.scrollHeight; },
  delEntry: d => { readLoreForm(); S.params.draft.entries = S.params.draft.entries.filter(e => e.id !== d.id); renderMain(); },
  saveLore: async () => {
    const d = readLoreForm(); if (!d.name.trim()) { toast('이름을 입력해 주세요', true); return; }
    if (!d.id) d.id = uid(); const i = S.lores.findIndex(b => b.id === d.id);
    if (i >= 0) S.lores[i] = d; else S.lores.push(d);
    await put('lorebooks', d); navBack(); toast('로어북을 저장했어요');
  },
  delLore: async () => {
    if (!confirm('이 로어북을 삭제할까요?')) return; const id = S.params.id;
    S.lores = S.lores.filter(b => b.id !== id); await del('lorebooks', id);
    for (const c of S.chars) if ((c.loreIds || []).includes(id)) { c.loreIds = c.loreIds.filter(x => x !== id); await put('characters', c); }
    navBack();
  },
  // --- 페르소나 ---
  newPersona: () => go('persona', {}),
  editPersona: d => go('persona', { id: d.id }),
  usePersona: async d => { S.settings.activePersona = d.id || null; await saveSettings(); render(); toast(`이제 ‘${userName()}’(으)로 대화해요`); },
  savePersona: async () => {
    const name = $('#p-name').value.trim(); if (!name) { toast('이름을 입력해 주세요', true); return; }
    let p = S.params.id ? S.personas.find(x => x.id === S.params.id) : null;
    if (!p) { p = { id: uid() }; S.personas.push(p); if (!S.settings.activePersona) { S.settings.activePersona = p.id; await saveSettings(); } }
    Object.assign(p, { name, desc: $('#p-desc').value, avatar: S.params.avatar || '' }); await put('personas', p); navBack();
  },
  delPersona: async () => {
    if (!confirm('이 페르소나를 삭제할까요?')) return; const id = S.params.id;
    S.personas = S.personas.filter(p => p.id !== id); await del('personas', id);
    if (S.settings.activePersona === id) { S.settings.activePersona = null; await saveSettings(); }
    navBack();
  },
  // --- 설정 ---
  toggleKey: (d, el) => { const i = $('#s-key'); i.type = i.type === 'password' ? 'text' : 'password'; el.textContent = i.type === 'password' ? '보기' : '숨기기'; },
  appTheme: async d => { S.settings.appTheme = d.v; await saveSettings(); applyAppTheme(); render(); },
  toggleDark: async () => { S.settings.appTheme = appDark() ? 'light' : 'dark'; await saveSettings(); applyAppTheme(); render(); },
  saveSettings: async () => { readSettingsForm(); await saveSettings(); toast('설정을 저장했어요'); },
  resetPrompt: () => { $('#s-gp').value = DEFAULT_GLOBAL_PROMPT; },
  loadModels: async (d, el) => {
    readSettingsForm(); el.disabled = true; el.textContent = '…';
    try {
      const list = await listModels(); if (!list.length) throw new Error('불러온 모델이 없어요');
      sheet('모델 선택', `<div class="list">${list.map(id => `<button class="item" data-act="pickModel" data-id="${esc(id)}">${esc(id)}</button>`).join('')}</div>`);
    } catch (e) { toast('모델 목록을 못 불러왔어요: ' + e.message, true); }
    finally { el.disabled = false; el.textContent = '목록'; }
  },
  pickModel: d => { $('#s-model').value = d.id; closeSheet(); toast('모델을 골랐어요. ‘설정 저장’을 눌러 주세요'); },
  testApi: async (d, el) => {
    readSettingsForm(); await saveSettings(); el.disabled = true; el.textContent = '테스트 중…';
    try {
      let out = ''; for await (const t of streamChat({ system: '짧게 대답해.', messages: [{ role: 'user', content: '연결 테스트야. "연결 성공"이라고만 말해줘.' }] })) out += t;
      toast('응답: ' + (out.trim().slice(0, 60) || '(빈 응답)'));
    } catch (e) { toast(e.message, true); }
    finally { el.disabled = false; el.textContent = '연결 테스트'; }
  },
  syncSave: async () => { const tok = $('#s-ghtok').value.trim(); if (!tok) return toast('토큰을 넣어 주세요', true);
    const changed = tok !== S.settings.sync?.token; const prevG = S.settings.sync?.mode === 'server' ? {} : (S.settings.sync || {}); S.settings.sync = { ...prevG, token: tok, keys: $('#s-synckeys').checked, ...(changed ? { gist: '', last: 0 } : {}) }; delete S.settings.sync.mode;
    S.settings._t = Date.now(); await putRaw('meta', S.settings); await syncNow(true); renderMain(); },
  srvSave: async () => { const url = $('#s-srvurl').value.trim().replace(/\/+$/, ''), tok = $('#s-srvtok').value.trim();
    if (!/^https:\/\//.test(url)) return toast('서버 주소는 https:// 로 시작해야 해요', true); if (!tok) return toast('서버 비밀번호를 넣어 주세요', true);
    const prev = S.settings.sync?.mode === 'server' ? S.settings.sync : null, changed = !prev || prev.url !== url || prev.token !== tok;
    S.settings.sync = { ...(prev || {}), mode: 'server', url, token: tok, keys: $('#s-srvkeys').checked, ...(changed ? { rev: 0, last: 0, err: '' } : {}) };
    if (changed) { S.smap = {}; await putRaw('meta', { id: 'syncmap', map: {} }); }
    try { await srv('/ping'); } catch (e) { S.settings.sync.err = e.message; await putRaw('meta', S.settings); renderMain(); return toast(e.message, true); }
    await putRaw('meta', S.settings); await syncNow(true); renderMain(); },
  syncOff: async () => { if (!confirm('이 기기의 동기화를 끌까요? 서버(또는 GitHub)에 올라간 데이터와 이 기기 데이터는 그대로 남아요.')) return; delete S.settings.sync; await putRaw('meta', S.settings); renderMain(); toast('동기화를 껐어요'); },
  styEdit: d => { const x = (S.settings.styles || []).find(y => y.id === d.id) || { id: '', name: '', sample: '', rules: '', useSample: false };
    sheet(x.id ? '문체 편집' : '문체 만들기', `<div class="pad"><div class="field"><label for="sty-n">이름</label><input id="sty-n" value="${esc(x.name)}" placeholder="예: 내 문체, 레오 1인칭"></div>
      <div class="field"><label for="sty-s">예시 글 <span class="muted">(1000~3000자 권장, 내가 쓴 글이 가장 좋아요)</span></label><textarea id="sty-s" rows="8" maxlength="3000" placeholder="이 문체로 쓰고 싶은 글을 붙여 넣으세요">${escT(x.sample)}</textarea><span class="hint"><span id="sty-sn">${(x.sample || '').length}</span> / 3000</span></div>
      <button class="btn sub" style="width:100%" data-act="styAnalyze">✨ AI로 문체 분석해서 규칙 만들기</button>
      <div class="field" style="margin-top:10px"><label for="sty-r">문체 규칙 <span class="muted">(AI에게 실제로 전달되는 내용 · 직접 고쳐도 돼요)</span></label><textarea id="sty-r" rows="8" placeholder="- 문장은 짧게 끊는다\n- 어미는 ~다 체">${escT(x.rules)}</textarea></div>
      <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="sty-u" ${x.useSample ? 'checked' : ''}> 예시 글도 함께 보내기 <span class="muted">(문체가 더 비슷해지지만 매 요청 토큰이 예시 길이만큼 늘어요)</span></label>
      <div class="row">${x.id ? `<button class="btn ghost" data-act="styDel" data-id="${x.id}">삭제</button>` : ''}<span class="grow"></span><button class="btn" data-act="stySave" data-id="${x.id}">저장</button></div></div>`, 'wide'); },
  styAnalyze: async (d, el) => { const t = $('#sty-s').value.trim(); if (t.length < 200) return toast('예시 글을 200자 이상 넣어 주세요', true);
    el.disabled = true; el.textContent = '분석하는 중…';
    try { const out = await complete('너는 한국어 문체 분석가다. 설명 없이 규칙 목록만 출력한다.', [{ role: 'user', content: `다음 글의 문체를 분석해서, 다른 AI가 이 문체를 그대로 흉내 내 새 이야기를 쓸 수 있도록 규칙 8~12줄로 정리해줘.\n다룰 것: 문장 길이와 호흡, 어미(~다/~했다/구어체 등), 시점과 시제, 묘사 밀도와 감각 묘사, 대사 처리와 대사 비율, 문단 나누는 리듬, 자주 쓰는 수사·말버릇, 피하는 표현.\n내용·인물·고유명사는 언급하지 말고, 각 줄은 "- "로 시작하는 명령형으로 써.\n\n<글>\n${t}\n</글>` }], 1200);
      $('#sty-r').value = out.trim().replace(/^```\w*\n?|```$/g, '').trim(); toast('규칙을 만들었어요. 확인하고 저장하세요'); }
    catch (e) { toast('분석 실패: ' + e.message, true); }
    finally { el.disabled = false; el.textContent = '✨ AI로 문체 분석해서 규칙 만들기'; } },
  stySave: async d => { const name = $('#sty-n').value.trim(), rules = $('#sty-r').value.trim(); if (!name) return toast('이름을 넣어 주세요', true); if (!rules) return toast('문체 규칙이 비어 있어요. 분석하거나 직접 써 주세요', true);
    if (ENGINES[name]) return toast('기본 문체와 같은 이름은 쓸 수 없어요', true);
    const list = (S.settings.styles ||= []); let x = list.find(y => y.id === d.id); if (!x) { x = { id: uid() }; list.push(x); }
    Object.assign(x, { name, rules, sample: $('#sty-s').value, useSample: $('#sty-u').checked }); await saveSettings(); closeSheet(); renderMain(); toast(`'${name}' 문체를 저장했어요. 문체 엔진에서 고를 수 있어요`); },
  styDel: async d => { if (!confirm('이 문체를 삭제할까요?')) return; S.settings.styles = (S.settings.styles || []).filter(y => y.id !== d.id); await saveSettings(); closeSheet(); renderMain(); },
  exportAll: async () => {
    const st = clone(S.settings); delete st.sync; if (!$('#s-withkey').checked) st.keys = {};
    const data = { mintchat: 'backup', version: 2, exportedAt: new Date().toISOString(), characters: S.chars, worlds: S.worlds, lorebooks: S.lores, personas: S.personas, chats: S.chats, settings: st };
    const d = new Date(); download(`mintchat-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`, JSON.stringify(data));
  },
  importAll: async () => {
    const f = await pickFile('.json,application/json'); if (!f) return;
    try {
      const data = JSON.parse(await f.text()); if (data.mintchat !== 'backup') throw new Error('민트챗 백업 파일이 아니에요');
      const mode = prompt('가져오기 방식\n1 = 합치기 (지금 데이터 유지 + 백업 추가/덮어쓰기)\n2 = 전부 바꾸기 (지금 데이터 삭제)', '1'); if (!['1', '2'].includes(mode)) return;
      if (mode === '2') for (const s of ['characters', 'lorebooks', 'personas', 'chats', 'worlds']) await clearStore(s);
      for (const [s, arr] of [['characters', data.characters], ['worlds', data.worlds], ['lorebooks', data.lorebooks], ['personas', data.personas], ['chats', data.chats]]) for (const x of arr || []) await put(s, x);
      if (data.settings) { const keys = { ...S.settings.keys, ...(data.settings.keys || {}) }; S.settings = { ...DEFAULT_SETTINGS, ...data.settings, keys, id: 'settings' }; await saveSettings(); }
      await loadAll(); S.stack = []; S.view = 'home'; S.params = {}; render(); toast('백업을 가져왔어요');
    } catch (e) { toast('가져오기 실패: ' + e.message, true); }
  },
  wipeAll: async () => {
    if (prompt('모든 캐릭터·대화·설정을 지워요. 진행하려면 “삭제”라고 입력하세요.') !== '삭제') return;
    for (const s of STORES) await clearStore(s);
    S.settings = { ...DEFAULT_SETTINGS }; await loadAll(); S.stack = []; S.view = 'home'; render(); toast('모두 삭제했어요');
  },
};
function onSeg(k, v) {
  if (k === 'capFormat') { capOpts().format = v; drawCapPreview(); }
  if (k === 'capRatio') { capOpts().ratio = v; drawCapPreview(); }
  if (k === 'lookTheme') { S.lookDraft.theme = { 대화: 'chat', 대본: 'script', 소설: 'novel' }[v]; previewLook(); }
}
function previewLook() { const el = $('#chatScroll'); if (!el) return; const ch = charById(curChat().charId); const saved = ch.look; ch.look = S.lookDraft; applyLook(el, ch); ch.look = saved; }

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  if (el.tagName === 'INPUT') return; // 체크박스는 change에서 처리
  const fn = A[el.dataset.act]; if (fn) { e.preventDefault(); fn(el.dataset, el); }
});
document.addEventListener('keydown', e => {
  if (e.target.id === 'inp' && e.key === 'Enter' && !e.shiftKey && !e.isComposing && isFinePointer) { e.preventDefault(); sendMessage(); }
});
document.addEventListener('toggle', e => { const el = e.target; if (el?.classList?.contains('ie-sec') && el.dataset.sec) S.params.ieOpen = el.open ? el.dataset.sec : (S.params.ieOpen === el.dataset.sec ? null : S.params.ieOpen); }, true);
document.addEventListener('change', async e => {
  const t = e.target; if (!t.closest?.('.cs')) return;
  if (t.dataset.act === 'cstOn') return A.cstOn();
  if (t.dataset.cs) return csSaveLook({ [t.dataset.cs]: t.type === 'checkbox' ? t.checked : t.value });
  if (t.dataset.csCh) { const ch = csCh(); ch[t.dataset.csCh] = t.checked; await put('characters', ch); renderMsgs(false); return; }
  if (t.dataset.csChat) { const chat = curChat(); chat[t.dataset.csChat] = t.checked; await saveChat(chat); renderChat($('#main')); S.cs.keepY = true; openCS(); if (chat.choiceMode && chat.messages.at(-1)?.role === 'assistant') suggestReplies(); return; }
  if (t.hasAttribute('data-cs-color')) return A.csColor({ v: t.value });
  if (t.id === 'cs-engine') { const h = $('#cs-eng-d'); if (h) h.textContent = allEngines()[t.value] || ''; }
});
document.addEventListener('change', e => { if ($('#tokbar') && e.target.closest?.('#charScroll')) refreshTokbar(); });
document.addEventListener('keydown', e => { if (e.target.id === 'findQ' && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); clearTimeout(S.findT); if (S.find.q !== e.target.value.trim()) findRun(e.target.value); else A.findStep({ d: e.shiftKey ? -1 : 1 }); } if (e.target.id === 'findQ' && e.key === 'Escape') A.findClose(); });
document.addEventListener('keydown', e => { if (e.target.id === 'ie-in' && e.key === 'Enter' && !e.shiftKey && !e.isComposing && isFinePointer) { e.preventDefault(); A.ieSend(); } });
document.addEventListener('input', e => { if (e.target.id === 'sty-s') { const n = $('#sty-sn'); if (n) n.textContent = e.target.value.length; } if (e.target.id === 'findQ') { clearTimeout(S.findT); const v = e.target.value; S.findT = setTimeout(() => findRun(v), 200); } if (e.target.id === 'mqQ') { const q = e.target.value.toLowerCase(); $$('#mqL .mq').forEach(b => b.hidden = !b.dataset.id.toLowerCase().includes(q)); } if (e.target.id === 'cs-note') { const n = $('#cs-note-n'); if (n) n.textContent = e.target.value.length; } if (e.target.id === 'bm-memo') { const n = $('#bm-n'); if (n) n.textContent = e.target.value.length; } });
document.addEventListener('input', e => {
  if ($('#tokbar') && e.target.closest?.('#charScroll')) refreshTokbar();
  if (e.target.classList?.contains('iblk-ta')) {
    growIntroTA(e.target.closest('.iblk'));
    const card = e.target.closest('.intro'), tas = $$('.iblk-ta', card);
    let total = tas.reduce((n, t) => n + t.value.length, 0);
    if (total > INTRO_MAX) { e.target.value = e.target.value.slice(0, Math.max(0, e.target.value.length - (total - INTRO_MAX))); total = INTRO_MAX; }
    const c = $('.icount', card); if (c) { c.textContent = `${total.toLocaleString()} / ${INTRO_MAX.toLocaleString()}`; c.classList.toggle('full', total >= INTRO_MAX); }
  }
  const t = e.target;
  if (t.id === 'inp') {
    t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px';
    if (S.chips?.start && t.value.trim()) S.chips = null;
    if (!(S.chips?.list && !S.chips.start) || t.value.startsWith('/')) renderChips();
  }
  if (t.id === 's-temp') $('#tempv').textContent = t.value;
  if (t.closest?.('.sf-row') || t.id === 'sf-title') { readCharForm(); const pv = $('#stPrev'); if (pv) pv.innerHTML = statusPreview(S.params.draft); }
  if (t.dataset.lk && S.lookDraft) {
    S.lookDraft[t.dataset.lk] = t.type === 'range' ? +t.value : t.value;
    if (t.dataset.lk === 'fs') $('#lookFs').textContent = t.value;
    if (t.dataset.lk === 'dim') $('#lookDim').textContent = Math.round(t.value * 100);
    previewLook();
  }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 's-prov') { readSettingsForm(); S.settings.provider = t.value; await saveSettings(); renderMain(); }
  if (t.dataset.act === 'toggleNote') A.toggleNote(t.dataset, t);
  if (t.classList?.contains('sf-type')) { readCharForm(); const pv = $('#stPrev'); if (pv) pv.innerHTML = statusPreview(S.params.draft); }
});

// ================= 시작 =================
// ================= 기기 간 동기화 (GitHub 비공개 Gist) =================
const GIST_DESC = 'mintchat-sync (민트챗 자동 동기화 — 지우지 마세요)', CHUNK = 700000;
const u8len = str => { let n = 0; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); n += c < 0x80 ? 1 : c < 0x800 ? 2 : (c >= 0xD800 && c < 0xDC00) ? (i++, 4) : 3; } return n; };
let _syncT;
function syncSoon() { if (!S.settings?.sync?.token) return; S.syncDirty = true; try { localStorage.setItem('mc-dirty', '1'); } catch { } clearTimeout(_syncT); _syncT = setTimeout(() => syncNow(false), 20000); }
async function gh(path, opt = {}) {
  const r = await fetch('https://api.github.com' + path, { ...opt, headers: { Authorization: 'Bearer ' + S.settings.sync.token, Accept: 'application/vnd.github+json', ...(opt.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (r.status === 401) throw new Error('GitHub 토큰이 맞지 않거나 만료됐어요');
  if (r.status === 403 || r.status === 404) throw new Error('토큰에 Gist 권한이 없거나 Gist를 찾을 수 없어요 (' + r.status + ')');
  if (!r.ok) throw new Error('GitHub 오류 ' + r.status + ': ' + (await r.text()).slice(0, 120));
  return r.status === 204 ? null : r.json();
}
async function gistFile(f) { if (!f.truncated) return f.content; const r = await fetch(f.raw_url); if (!r.ok) throw new Error('큰 파일을 받지 못했어요'); return r.text(); }
function packFiles(name, arr) {
  const out = {}; let cur = [], size = 0, n = 0;
  const flush = () => { out[`mc-${name}-${n++}.json`] = { content: JSON.stringify(cur) }; cur = []; size = 0; };
  for (const x of arr) { const len = u8len(JSON.stringify(x)) + 1; if (size + len > CHUNK && cur.length) flush(); cur.push(x); size += len; }
  if (cur.length || n === 0) flush();
  return out;
}
const fnv = str => { let h = 0x811c9dc5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36) + ':' + str.length; };
const syncSettingsOf = st => { const c = clone(st); delete c.sync; if (!st.sync?.keys) delete c.keys; return c; };
async function gistSync(manual) {
  const cfgS = S.settings.sync; if (!cfgS?.token) { if (manual) toast('먼저 GitHub 토큰을 넣어 주세요', true); return; }
  if (S.syncing) return; if (S.gen) { syncSoon(); return; }
  S.syncing = true; clearTimeout(_syncT); syncBadge();
  let dirty = S.syncDirty; try { dirty = dirty || localStorage.getItem('mc-dirty') === '1'; } catch { }
  S.syncDirty = false; try { localStorage.removeItem('mc-dirty'); } catch { }
  try {
    let gid = cfgS.gist, ver = null;
    if (gid) { try { ver = (await gh(`/gists/${gid}/commits?per_page=1`))[0]?.version; } catch (e) { if (!/찾을 수 없/.test(e.message)) throw e; gid = ''; } }
    if (!gid) { const list = await gh('/gists?per_page=100'); gid = list.find(g => g.description === GIST_DESC)?.id || ''; if (gid) ver = (await gh(`/gists/${gid}/commits?per_page=1`))[0]?.version; }
    const remoteSame = gid && ver && ver === cfgS.ver && cfgS.hashes;
    if (remoteSame && !dirty) { S.settings.sync = { ...S.settings.sync, gist: gid, last: Date.now(), err: '' }; await putRaw('meta', S.settings); if (manual) toast('이미 최신이에요'); return; }
    const local = { characters: S.chars, lorebooks: S.lores, personas: S.personas, chats: S.chats, worlds: S.worlds };
    let pulled = 0, merged = local, tomb = { ...(S.tomb || {}) }, oldHashes = remoteSame ? cfgS.hashes : {};
    if (!remoteSame && gid) {
      const gist = await gh('/gists/' + gid); oldHashes = {};
      const remote = { tomb: {}, settings: null }; for (const st of SYNC_STORES) remote[st] = [];
      for (const [name, f] of Object.entries(gist.files)) {
        const m = name.match(/^mc-(\w+)-\d+\.json$/); if (!m) continue; const txt = await gistFile(f); oldHashes[name] = fnv(txt); const v = JSON.parse(txt);
        if (m[1] === 'tomb') Object.assign(remote.tomb, v[0] || {}); else if (m[1] === 'settings') remote.settings = v[0] || null; else if (remote[m[1]]) remote[m[1]].push(...v);
      }
      for (const [k, t] of Object.entries(remote.tomb)) tomb[k] = Math.max(tomb[k] || 0, t);
      merged = {};
      for (const st of SYNC_STORES) {
        const map = new Map(remote[st].map(x => [x.id, x]));
        for (const x of local[st]) { const r = map.get(x.id); if (!r || (x._t || 0) > (r._t || 0)) map.set(x.id, x); }
        for (const [id, x] of [...map]) if (tomb[st + ':' + id] >= (x._t || 0)) map.delete(id);
        merged[st] = [...map.values()];
        const lIds = new Map(local[st].map(x => [x.id, x._t || 0]));
        for (const x of merged[st]) if (!lIds.has(x.id) || lIds.get(x.id) < (x._t || 0)) { await putRaw(st, x); pulled++; }
        for (const [id] of lIds) if (!map.has(id)) { await tx(st, 'readwrite', o => o.delete(id)); pulled++; }
      }
      if (remote.settings && (remote.settings._t || 0) > (S.settings._t || 0)) {
        const keep = { sync: S.settings.sync, keys: S.settings.sync.keys && remote.settings.keys ? remote.settings.keys : S.settings.keys };
        S.settings = { ...DEFAULT_SETTINGS, ...remote.settings, ...keep, models: { ...(remote.settings.models || {}) } };
        await putRaw('meta', S.settings); pulled++; applyAppTheme();
      }
      S.tomb = tomb; await putRaw('meta', { id: 'tomb', map: tomb });
    }
    if (remoteSame) { merged = {}; for (const st of SYNC_STORES) merged[st] = local[st].filter(x => !(tomb[st + ':' + x.id] >= (x._t || 0))); }
    // 올리기: 바뀐 파일만
    const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0, tombS = Object.fromEntries(Object.entries(tomb).sort());
    const files = {}; for (const st of SYNC_STORES) Object.assign(files, packFiles(st, [...merged[st]].sort(byId)));
    Object.assign(files, packFiles('tomb', [tombS]), packFiles('settings', [syncSettingsOf(S.settings)]));
    const hashes = {}, send = {};
    for (const [name, f] of Object.entries(files)) { hashes[name] = fnv(f.content); if (hashes[name] !== oldHashes[name]) send[name] = f; }
    for (const name of Object.keys(oldHashes)) if (!files[name]) send[name] = null;
    let newVer = ver;
    if (!gid) { const g = await gh('/gists', { method: 'POST', body: JSON.stringify({ description: GIST_DESC, public: false, files }) }); gid = g.id; newVer = g.history?.[0]?.version; }
    else if (Object.keys(send).length) { const g = await gh('/gists/' + gid, { method: 'PATCH', body: JSON.stringify({ files: send }) }); newVer = g.history?.[0]?.version; }
    S.settings.sync = { ...S.settings.sync, gist: gid, ver: newVer, hashes, last: Date.now(), err: '' }; await putRaw('meta', S.settings);
    if (pulled) { await loadAll(); if (!S.gen && !document.activeElement?.matches?.('textarea,input')) { if (S.view === 'chat' && !curChat()) { S.view = 'home'; S.params = {}; } render(); } else renderSide(); }
    if (manual) toast(pulled ? `동기화했어요 (가져온 변경 ${pulled}건)` : '동기화했어요');
  } catch (e) { S.settings.sync = { ...S.settings.sync, err: e.message }; await putRaw('meta', S.settings); if (manual) toast('동기화 실패: ' + e.message, true); S.syncDirty = true; try { localStorage.setItem('mc-dirty', '1'); } catch { } }
  finally { S.syncing = false; syncBadge(); if (S.view === 'settings' && $('#syncStat')) $('#syncStat').outerHTML = syncStatHTML(); }
}
// ================= 기기 간 동기화 (민트챗 서버: Cloudflare Workers + D1) =================
function syncNow(manual) { return S.settings.sync?.mode === 'server' ? serverSync(manual) : gistSync(manual); }
async function srv(path, opt = {}) {
  const c = S.settings.sync;
  let r;
  try { r = await fetch(c.url.replace(/\/+$/, '') + path, { ...opt, headers: { Authorization: 'Bearer ' + c.token, ...(opt.headers || {}) } }); }
  catch { throw new Error('서버에 연결하지 못했어요. 주소와 인터넷 연결을 확인해 주세요'); }
  if (r.status === 401) throw new Error('서버 비밀번호가 맞지 않아요');
  if (!r.ok && r.status !== 409 && r.status !== 404) throw new Error('서버 오류 ' + r.status + ': ' + (await r.text()).slice(0, 120));
  return r;
}
async function serverSync(manual) {
  const c0 = S.settings.sync; if (!c0?.token || !c0?.url) { if (manual) toast('먼저 서버 주소와 비밀번호를 넣어 주세요', true); return; }
  if (S.syncing) return; if (S.gen) { syncSoon(); return; }
  S.syncing = true; clearTimeout(_syncT); syncBadge();
  S.syncDirty = false; try { localStorage.removeItem('mc-dirty'); } catch { }
  const smap = S.smap || (S.smap = {});
  let pulled = 0, pushed = 0, conflict = false;
  try {
    // 1) 받기: 지난번 이후 서버에서 바뀐 것
    const local = { characters: S.chars, lorebooks: S.lores, personas: S.personas, chats: S.chats, worlds: S.worlds };
    const tomb = { ...(S.tomb || {}) };
    let rev = c0.rev || 0, more = true;
    while (more) {
      const page = await (await srv('/changes?since=' + rev)).json();
      for (const ch of page.changes) {
        const key = ch.store + ':' + ch.id;
        if (ch.store === 'settings') {
          if (!ch.deleted && ch.t > (S.settings._t || 0)) {
            const r = await srv('/item/settings/settings'); if (r.status === 200) {
              const remote = await r.json(), keep = { sync: S.settings.sync, keys: S.settings.sync.keys && remote.keys ? remote.keys : S.settings.keys };
              S.settings = { ...DEFAULT_SETTINGS, ...remote, ...keep, models: { ...(remote.models || {}) }, _t: ch.t };
              await putRaw('meta', S.settings); pulled++; applyAppTheme();
            }
          }
          smap[key] = Math.max(smap[key] || 0, ch.t); continue;
        }
        if (!local[ch.store]) continue;
        const mine = local[ch.store].find(x => x.id === ch.id);
        if (ch.deleted) {
          if (mine && (mine._t || 0) <= ch.t) { await tx(ch.store, 'readwrite', o => o.delete(ch.id)); pulled++; }
          tomb[key] = Math.max(tomb[key] || 0, ch.t);
        } else if ((!mine || (mine._t || 0) < ch.t) && !(tomb[key] > ch.t)) {
          const r = await srv('/item/' + ch.store + '/' + encodeURIComponent(ch.id));
          if (r.status === 200) { const x = await r.json(); x._t = ch.t; await putRaw(ch.store, x); pulled++; }
          else { conflict = true; continue; }
        }
        smap[key] = Math.max(smap[key] || 0, ch.t);
      }
      rev = page.rev; more = page.more;
      S.settings.sync = { ...S.settings.sync, rev }; await putRaw('meta', S.settings); await putRaw('meta', { id: 'syncmap', map: smap });
    }
    if (pulled) await loadAll();
    S.tomb = { ...(S.tomb || {}), ...tomb }; await putRaw('meta', { id: 'tomb', map: S.tomb });
    // 2) 올리기: 서버에 아직 안 올라간 변경
    const jobs = [];
    const now = { characters: S.chars, lorebooks: S.lores, personas: S.personas, chats: S.chats, worlds: S.worlds };
    for (const st of SYNC_STORES) for (const x of now[st]) {
      const key = st + ':' + x.id, t = x._t || 1;
      if (t > (smap[key] || 0) && !(S.tomb[key] >= t)) jobs.push(() => srv(`/item/${st}/${encodeURIComponent(x.id)}?t=${t}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(x) }).then(r => r.status === 409 ? (conflict = true) : (smap[key] = t, pushed++)));
    }
    for (const [key, t] of Object.entries(S.tomb)) {
      if (t <= (smap[key] || 0)) continue; const i = key.indexOf(':'), st = key.slice(0, i), id = key.slice(i + 1);
      if (!SYNC_STORES.includes(st)) continue;
      jobs.push(() => srv(`/item/${st}/${encodeURIComponent(id)}?t=${t}`, { method: 'DELETE' }).then(r => { if (r.status === 409) conflict = true; else { smap[key] = t; pushed++; } }));
    }
    const sT = S.settings._t || 1;
    if (sT > (smap['settings:settings'] || 0)) jobs.push(() => srv(`/item/settings/settings?t=${sT}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(syncSettingsOf(S.settings)) }).then(r => r.status === 409 ? (conflict = true) : (smap['settings:settings'] = sT, pushed++)));
    let i = 0; const worker = async () => { while (i < jobs.length) await jobs[i++](); };
    await Promise.all([worker(), worker(), worker()]);
    await putRaw('meta', { id: 'syncmap', map: smap });
    S.settings.sync = { ...S.settings.sync, last: Date.now(), err: '' }; await putRaw('meta', S.settings);
    if (conflict) syncSoon();
    if (pulled) { if (!S.gen && !document.activeElement?.matches?.('textarea,input')) { if (S.view === 'chat' && !curChat()) { S.view = 'home'; S.params = {}; } render(); } else renderSide(); }
    if (manual) toast(pulled || pushed ? `동기화했어요 (가져옴 ${pulled} · 올림 ${pushed})` : '이미 최신이에요');
  } catch (e) {
    await putRaw('meta', { id: 'syncmap', map: smap });
    S.settings.sync = { ...S.settings.sync, err: e.message }; await putRaw('meta', S.settings); if (manual) toast('동기화 실패: ' + e.message, true);
    S.syncDirty = true; try { localStorage.setItem('mc-dirty', '1'); } catch { }
  }
  finally { S.syncing = false; syncBadge(); if (S.view === 'settings' && $('#syncStat')) $('#syncStat').outerHTML = syncStatHTML(); }
}
function syncStatHTML() { const c = S.settings.sync || {}; return `<p class="hint" id="syncStat">${S.syncing ? '동기화하는 중…' : c.err ? '⚠ ' + esc(c.err) : c.last ? '마지막 동기화: ' + new Date(c.last).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : c.token ? '아직 동기화하지 않았어요' : '꺼져 있어요'}</p>`; }
function syncBadge() { document.documentElement.classList.toggle('syncing', !!S.syncing); }

async function loadAll() {
  [S.chars, S.lores, S.personas, S.chats, S.worlds] = await Promise.all(['characters', 'lorebooks', 'personas', 'chats', 'worlds'].map(all));
  const meta = await all('meta'); const st = meta.find(x => x.id === 'settings');
  S.settings = { ...DEFAULT_SETTINGS, ...(st || {}), keys: { ...(st?.keys || {}) }, models: { ...(st?.models || {}) } };
  S.tomb = meta.find(x => x.id === 'tomb')?.map || {};
  S.smap = meta.find(x => x.id === 'syncmap')?.map || {};
  if (!S.settings.migCtx20) { if (S.settings.contextCount === 40) S.settings.contextCount = 20; S.settings.migCtx20 = true; }
  S.usage = meta.find(x => x.id === 'usage') || { id: 'usage', days: {} };
  for (const c of S.chats) if (!c.memory) c.memory = { summary: '', events: [], upto: 0 };
}
(async () => {
  try { if (navigator.storage?.persist) navigator.storage.persist(); } catch { }
  await loadAll(); applyAppTheme();
  history.replaceState({ d: 0 }, '');
  render();
  if (S.settings.sync?.token) setTimeout(() => syncNow(false), 800);
  document.addEventListener('visibilitychange', () => { if (document.hidden && S.syncDirty) syncNow(false); else if (!document.hidden && S.settings.sync?.token && Date.now() - (S.settings.sync.last || 0) > 60000) syncNow(false); });
  if (!window.Capacitor && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
})();
