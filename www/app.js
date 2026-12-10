'use strict';
/* 민트챗 — 개인용 캐릭터챗 (웹 + Android/Capacitor 공용) */

// ---------------- 저장소(IndexedDB) ----------------
const DB_NAME = 'mintchat', STORES = ['characters', 'lorebooks', 'personas', 'chats', 'meta'];
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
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
const put = (s, v) => tx(s, 'readwrite', st => st.put(v));
const del = (s, id) => tx(s, 'readwrite', st => st.delete(id));
const clearStore = s => tx(s, 'readwrite', st => st.clear());

// ---------------- 상태 ----------------
const PROVIDERS = {
  openai: { name: 'OpenAI (ChatGPT)', kind: 'openai', base: 'https://api.openai.com/v1' },
  anthropic: { name: 'Anthropic (Claude)', kind: 'anthropic' },
  gemini: { name: 'Google Gemini', kind: 'gemini' },
  openrouter: { name: 'OpenRouter', kind: 'openai', base: 'https://openrouter.ai/api/v1' },
  custom: { name: 'OpenAI 호환 서버 (직접 입력)', kind: 'openai' },
};
const DEFAULT_SETTINGS = {
  id: 'settings', provider: 'openai', keys: {}, models: {}, baseUrl: '',
  temperature: 0.9, maxTokens: 1500, contextCount: 40, loreScan: 6, activePersona: null,
  globalPrompt: '- 항상 {{char}}의 시점과 말투를 유지하고, {{user}}의 대사·행동·생각을 대신 쓰지 마.\n- 행동과 묘사는 *별표* 안에, 대사는 "큰따옴표" 안에 써.\n- 자연스러운 한국어로, 한 번에 2~5문단 정도로 답해.\n- 이전 답변과 같은 표현을 반복하지 말고 이야기를 조금씩 앞으로 진행해.',
};
const S = { chars: [], lores: [], personas: [], chats: [], settings: { ...DEFAULT_SETTINGS }, view: 'home', params: {}, stack: [], gen: null, selMsg: null, editMsg: null };

// ---------------- 유틸 ----------------
const $ = (q, r = document) => r.querySelector(q);
const $$ = (q, r = document) => [...r.querySelectorAll(q)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escT = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const fmtDate = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const charById = id => S.chars.find(c => c.id === id);
const chatById = id => S.chats.find(c => c.id === id);
const persona = () => S.personas.find(p => p.id === S.settings.activePersona) || null;
const userName = () => persona()?.name || '나';
const isFinePointer = matchMedia('(pointer:fine)').matches;

function sub(text, ch) {
  const c = ch?.name || '캐릭터', u = userName();
  return String(text || '').replace(/\{\{char\}\}|<BOT>|<CHAR>/gi, c).replace(/\{\{user\}\}|<USER>/gi, u);
}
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
  document.body.append(t); setTimeout(() => t.remove(), err ? 6000 : 2200);
}
function sheet(title, html) {
  closeSheet();
  const bg = document.createElement('div'); bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet" role="dialog" aria-label="${esc(title)}"><h3>${esc(title)}</h3>${html}</div>`;
  bg.addEventListener('click', e => { if (e.target === bg) closeSheet(); });
  document.body.append(bg); return bg;
}
function closeSheet() { $$('.sheet-bg').forEach(b => b.remove()); }
function download(name, text, type = 'application/json') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function pickFile(accept) {
  return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = () => res(i.files[0] || null); i.click(); });
}
function fileToAvatar(file) {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const size = 320, r = Math.min(img.width, img.height), c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(img, (img.width - r) / 2, (img.height - r) * 0.2, r, r, 0, 0, size, size);
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('이미지를 읽지 못했어요')); };
    img.src = url;
  });
}

const I = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5M5 20h14"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2V5z"/><path d="M4 19a2 2 0 012-2h13"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.5-6 8-6s7 2 8 6"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/></svg>',
};

// ---------------- 내비게이션 (뒤로가기 버튼/안드로이드 back 지원) ----------------
function go(view, params = {}) {
  S.stack.push({ view: S.view, params: S.params });
  S.view = view; S.params = params; S.selMsg = null; S.editMsg = null;
  history.pushState({ d: S.stack.length }, '');
  render();
}
function navBack() { if (S.stack.length) history.back(); else { S.view = 'home'; S.params = {}; render(); } }
window.addEventListener('popstate', () => {
  closeSheet();
  const p = S.stack.pop();
  if (p) { S.view = p.view; S.params = p.params; } else { S.view = 'home'; S.params = {}; }
  S.selMsg = null; S.editMsg = null; render();
});

// ---------------- 렌더 ----------------
function render() {
  document.body.classList.toggle('at-home', S.view === 'home');
  renderSide(); renderMain();
}
function lastMsgOf(charId) {
  const cs = S.chats.filter(c => c.charId === charId).sort((a, b) => b.updatedAt - a.updatedAt);
  const m = cs[0]?.messages.at(-1); return m ? { text: m.swipes[m.sel], t: cs[0].updatedAt } : null;
}
function renderSide() {
  const cur = S.view === 'chat' ? chatById(S.params.chatId)?.charId : null;
  const chars = [...S.chars].sort((a, b) => (lastMsgOf(b.id)?.t || b.createdAt || 0) - (lastMsgOf(a.id)?.t || a.createdAt || 0));
  const p = persona();
  $('#side').innerHTML = `
  <div class="bar"><h1>민트챗</h1>
    <button class="ib" data-act="importChar" title="캐릭터 카드 가져오기 (PNG/JSON)" aria-label="캐릭터 가져오기">${I.upload}</button>
    <button class="ib" data-act="newChar" title="새 캐릭터" aria-label="새 캐릭터">${I.plus}</button></div>
  <div class="scroll">
    <button class="persona-chip" data-act="nav" data-v="personas">${avatar(p || { name: '나' }, 'sm')}<span class="grow">지금 나는 <b>${esc(userName())}</b></span><span class="muted">페르소나 변경</span></button>
    <div class="sec">캐릭터</div>
    <div class="list">${chars.length ? chars.map(c => { const l = lastMsgOf(c.id); return `
      <button class="item ${cur === c.id ? 'on' : ''}" data-act="openChar" data-id="${c.id}">${avatar(c)}
        <div class="tx"><div class="t">${esc(c.name)}</div><div class="s">${esc(l ? sub(l.text, c).replace(/\*/g, '').replace(/\s+/g, ' ') : (c.tagline || '대화를 시작해 보세요'))}</div></div></button>`; }).join('')
      : `<div class="empty"><div class="big">🫧</div>아직 캐릭터가 없어요.<br><br><button class="btn" data-act="newChar">${I.plus} 첫 캐릭터 만들기</button><br><br><span class="muted">SillyTavern·리스AI 등에서 쓰던 PNG/JSON 캐릭터 카드도 가져올 수 있어요.</span></div>`}</div>
  </div>
  <div class="navrow">
    <button data-act="nav" data-v="lores">${I.book}로어북</button>
    <button data-act="nav" data-v="personas">${I.user}페르소나</button>
    <button data-act="nav" data-v="settings">${I.gear}설정</button>
  </div>`;
}
function bar(title, right = '', backBtn = true) {
  return `<div class="bar">${backBtn ? `<button class="ib" data-act="back" aria-label="뒤로">${I.back}</button>` : ''}<h2>${title}</h2>${right}</div>`;
}
function renderMain() {
  const m = $('#main');
  const v = S.view;
  if (v === 'home') {
    const hasKey = (S.settings.keys[S.settings.provider] || S.settings.provider === 'custom') && S.settings.models[S.settings.provider];
    m.innerHTML = `<div class="welcome"><div style="font-size:44px">🫧</div><b style="color:var(--ink)">왼쪽에서 캐릭터를 골라 대화를 시작하세요</b>
      ${hasKey ? '' : '<span>먼저 설정에서 API 키와 모델을 입력해야 답변이 생성돼요.</span><button class="btn" data-act="nav" data-v="settings">설정 열기</button>'}</div>`;
    return;
  }
  if (v === 'chat') return renderChat(m);
  if (v === 'chats') return renderChats(m);
  if (v === 'char') return renderCharEdit(m);
  if (v === 'lores') return renderLores(m);
  if (v === 'lore') return renderLoreEdit(m);
  if (v === 'personas') return renderPersonas(m);
  if (v === 'persona') return renderPersonaEdit(m);
  if (v === 'settings') return renderSettings(m);
}

// ---------------- 채팅 ----------------
function renderChat(m) {
  const chat = chatById(S.params.chatId); if (!chat) { navBack(); return; }
  const ch = charById(chat.charId);
  m.innerHTML = `${bar(`<span class="row" style="flex-wrap:nowrap;gap:10px;cursor:pointer" data-act="editChar" data-id="${ch.id}">${avatar(ch, 'sm')}<span style="overflow:hidden;text-overflow:ellipsis">${esc(ch.name)}</span></span>`,
    `<button class="ib" data-act="chatMenu" aria-label="대화 메뉴">${I.more}</button>`)}
  <div class="scroll" id="chatScroll"><div class="msgs" id="msgs"></div></div>
  <div class="composer"><div class="in">
    <textarea id="inp" rows="1" placeholder="${esc(userName())}(으)로 메시지 보내기${isFinePointer ? ' (Shift+Enter 줄바꿈)' : ''}"></textarea>
    <button class="send ${S.gen ? 'stop' : ''}" id="sendBtn" data-act="${S.gen ? 'stop' : 'send'}" aria-label="${S.gen ? '생성 중지' : '보내기'}">${S.gen ? I.stop : I.send}</button>
  </div></div>`;
  renderMsgs(true);
}
function renderMsgs(scroll) {
  const chat = chatById(S.params.chatId); const box = $('#msgs'); if (!chat || !box) return;
  const ch = charById(chat.charId); const p = persona();
  const lastIdx = chat.messages.length - 1;
  box.innerHTML = chat.messages.map((msg, i) => {
    const isA = msg.role === 'assistant', who = isA ? ch : (p || { name: userName() });
    const text = msg.swipes[msg.sel] ?? '';
    const typing = S.gen && S.gen.msgId === msg.id;
    let bodyHTML;
    if (S.editMsg === msg.id) {
      bodyHTML = `<div class="editbox"><textarea id="editTa" rows="6">${escT(text)}</textarea>
        <div class="acts" style="margin-top:6px"><button data-act="saveEdit" data-id="${msg.id}">저장</button><button data-act="cancelEdit">취소</button></div></div>`;
    } else {
      bodyHTML = `<div class="bub ${typing ? 'typing' : ''}" id="b-${msg.id}" data-act="selMsg" data-id="${msg.id}">${fmt(sub(text, ch)) || (typing ? '' : '<span class="muted">(빈 메시지)</span>')}</div>`;
    }
    const swipeNav = isA && i === lastIdx && i > 0 && !S.gen
      ? `<span class="swipe"><button data-act="swipe" data-d="-1" aria-label="이전 답변">‹</button>${msg.sel + 1}/${msg.swipes.length}<button data-act="swipe" data-d="1" aria-label="다른 답변 생성">›</button></span><button data-act="regen">↻ 재생성</button>`
      : (isA && i === 0 && i === lastIdx && msg.swipes.length > 1 && !S.gen ? `<span class="swipe"><button data-act="swipe" data-d="-1">‹</button>${msg.sel + 1}/${msg.swipes.length}<button data-act="swipe" data-d="1">›</button></span>` : '');
    const acts = S.selMsg === msg.id && S.editMsg !== msg.id && !S.gen
      ? `<button data-act="editMsg" data-id="${msg.id}">수정</button><button data-act="copyMsg" data-id="${msg.id}">복사</button><button data-act="branch" data-id="${msg.id}">여기서 분기</button><button data-act="delMsg" data-id="${msg.id}">삭제</button>` : '';
    return `<div class="m ${msg.role}">${avatar(who, 'sm')}<div class="body"><div class="name">${esc(who.name)}</div>${bodyHTML}${swipeNav || acts ? `<div class="acts">${swipeNav}${acts}</div>` : ''}</div></div>`;
  }).join('') + (!S.gen && chat.messages.at(-1)?.role === 'user' ? `<div class="retry"><button class="btn sub sm" data-act="send">↻ 답변 생성</button></div>` : '')
    + (!chat.messages.length ? `<div class="empty">첫 메시지가 없는 캐릭터예요. 먼저 말을 걸어보세요.</div>` : '');
  if (scroll) { const sc = $('#chatScroll'); sc.scrollTop = sc.scrollHeight; }
  if (S.editMsg) { const ta = $('#editTa'); ta?.focus(); }
}
function setSendBtn() {
  const b = $('#sendBtn'); if (!b) return;
  b.className = 'send' + (S.gen ? ' stop' : ''); b.dataset.act = S.gen ? 'stop' : 'send'; b.innerHTML = S.gen ? I.stop : I.send;
  b.setAttribute('aria-label', S.gen ? '생성 중지' : '보내기');
}
async function saveChat(chat) { chat.updatedAt = Date.now(); await put('chats', chat); }
function makeChat(ch) {
  const greets = [ch.firstMes, ...String(ch.altGreetings || '').split(/^\s*---\s*$/m)].map(s => (s || '').trim()).filter(Boolean);
  return { id: uid(), charId: ch.id, title: fmtDate(Date.now()) + ' 대화', createdAt: Date.now(), updatedAt: Date.now(),
    messages: greets.length ? [{ id: uid(), role: 'assistant', swipes: greets, sel: 0, t: Date.now() }] : [] };
}
async function startNewChat(ch, replace) {
  const c = makeChat(ch); S.chats.push(c); await saveChat(c);
  if (replace) { S.params = { chatId: c.id }; render(); } else go('chat', { chatId: c.id });
}

async function sendMessage() {
  if (S.gen) return;
  const chat = chatById(S.params.chatId); if (!chat) return;
  const ta = $('#inp'); const text = (ta?.value || '').trim();
  if (text) { chat.messages.push({ id: uid(), role: 'user', swipes: [text], sel: 0, t: Date.now() }); ta.value = ''; ta.style.height = ''; }
  else if (chat.messages.at(-1)?.role !== 'user') return;
  const am = { id: uid(), role: 'assistant', swipes: [''], sel: 0, t: Date.now() };
  chat.messages.push(am); await saveChat(chat);
  await generate(chat, am);
}
async function regenerate() {
  const chat = chatById(S.params.chatId); const msg = chat?.messages.at(-1);
  if (!msg || msg.role !== 'assistant' || S.gen) return;
  msg.swipes.push(''); msg.sel = msg.swipes.length - 1;
  await generate(chat, msg);
}
async function generate(chat, msg) {
  const idx = chat.messages.indexOf(msg);
  const prompt = buildPrompt(chat, idx);
  const ctrl = new AbortController();
  S.gen = { msgId: msg.id, ctrl }; S.selMsg = null;
  renderMsgs(true); setSendBtn();
  const sc = $('#chatScroll');
  let out = '';
  try {
    for await (const piece of streamChat(prompt, ctrl.signal)) {
      out += piece; msg.swipes[msg.sel] = out;
      const el = $('#b-' + msg.id);
      if (el) {
        const near = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120;
        el.innerHTML = fmt(sub(out, charById(chat.charId)));
        if (near) sc.scrollTop = sc.scrollHeight;
      }
    }
    if (!out.trim()) throw new Error('빈 응답이 왔어요. (안전 필터에 걸렸거나, 추론형 모델이라 최대 토큰이 부족할 수 있어요)');
  } catch (e) {
    const aborted = e.name === 'AbortError';
    if (!out.trim()) {
      msg.swipes.splice(msg.sel, 1);
      if (!msg.swipes.length) chat.messages.splice(chat.messages.indexOf(msg), 1); else msg.sel = msg.swipes.length - 1;
    }
    if (!aborted) toast(e.message || String(e), true);
  } finally {
    S.gen = null; await saveChat(chat);
    if (S.view === 'chat' && S.params.chatId === chat.id) { renderMsgs(false); setSendBtn(); }
    renderSide();
  }
}

// ---------------- 프롬프트 구성 ----------------
function activeLore(ch, hist) {
  const scan = hist.slice(-Math.max(1, S.settings.loreScan)).map(m => m.swipes[m.sel] || '').join('\n').toLowerCase();
  const books = S.lores.filter(b => b.global || (ch.loreIds || []).includes(b.id));
  const hits = [];
  for (const b of books) for (const e of b.entries || []) {
    if (e.enabled === false || !e.content?.trim()) continue;
    const keys = String(e.keys || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
    if (e.constant || keys.some(k => scan.includes(k))) hits.push({ ...e, book: b.name });
  }
  return hits.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}
function buildPrompt(chat, uptoIdx) {
  const ch = charById(chat.charId), p = persona(), st = S.settings;
  const hist = chat.messages.slice(0, uptoIdx).filter(m => (m.swipes[m.sel] || '').trim());
  const lore = activeLore(ch, hist);
  const sec = (title, body) => body && body.trim() ? `[${title}]\n${body.trim()}\n` : '';
  const system = sub([
    `너는 지금부터 "{{char}}"이(가) 되어 {{user}}와 롤플레이 대화를 이어간다.\n`,
    sec('{{char}} 설정', ch.description),
    sec('{{char}} 성격', ch.personality),
    sec('{{char}} 말투', ch.speech),
    sec('상황/시나리오', ch.scenario),
    sec('{{user}} 정보', p ? `이름: ${p.name}\n${p.desc || ''}` : ''),
    sec('세계관 정보', lore.map(e => e.content.trim()).join('\n\n')),
    sec('예시 대화 (문체 참고용, 그대로 반복하지 말 것)', ch.examples),
    sec('진행 지침', [st.globalPrompt, ch.extra].filter(s => s && s.trim()).join('\n')),
  ].join('\n'), ch).trim();
  const recent = hist.slice(-Math.max(2, st.contextCount));
  return { system, messages: recent.map(m => ({ role: m.role, content: sub(m.swipes[m.sel], ch) })), lore };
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

// ---------------- API 연결 (스트리밍) ----------------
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
  const err = new Error(`API 오류 (${r.status}) ${String(msg).slice(0, 300)}${hint}`); err.status = r.status; err.raw = msg; throw err;
}
function cfg() {
  const st = S.settings, prov = st.provider, P = PROVIDERS[prov];
  const key = (st.keys[prov] || '').trim(), model = (st.models[prov] || '').trim().replace(/^models\//, '');
  const base = (prov === 'custom' ? st.baseUrl : P.base || '').trim().replace(/\/+$/, '');
  return { st, prov, P, key, model, base };
}
async function* streamChat(p, signal) {
  const { st, prov, P, key, model, base } = cfg();
  if (!model) throw new Error('설정에서 모델을 먼저 입력해 주세요.');
  if (!key && prov !== 'custom') throw new Error('설정에서 API 키를 먼저 입력해 주세요.');
  if (P.kind === 'openai') {
    if (!base) throw new Error('설정에서 서버 주소(Base URL)를 입력해 주세요.');
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    if (prov === 'openrouter') { headers['HTTP-Referer'] = location.origin.startsWith('http') ? location.origin : 'https://mintchat.local'; headers['X-Title'] = 'MintChat'; }
    const body = { model, stream: true, temperature: st.temperature, messages: [{ role: 'system', content: p.system }, ...p.messages] };
    if (prov === 'openai') body.max_completion_tokens = st.maxTokens; else body.max_tokens = st.maxTokens;
    let r = await fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (r.status === 400) { // 일부 추론형 모델은 temperature 지정 불가 → 빼고 재시도
      const t = await r.clone().text();
      if (/temperature/i.test(t)) { delete body.temperature; r = await fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal }); }
    }
    await ensureOk(r);
    for await (const d of sse(r)) {
      if (d === '[DONE]') break;
      let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.error) throw new Error(j.error.message || 'API 오류');
      const t = j.choices?.[0]?.delta?.content; if (t) yield t;
    }
  } else if (P.kind === 'anthropic') {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model, max_tokens: st.maxTokens, temperature: Math.min(1, st.temperature), system: p.system, messages: normalizeTurns(p.messages), stream: true }),
    });
    await ensureOk(r);
    for await (const d of sse(r)) {
      let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.type === 'error') throw new Error(j.error?.message || 'API 오류');
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') yield j.delta.text;
    }
  } else if (P.kind === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const r = await fetch(url, {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: p.system }] },
        contents: normalizeTurns(p.messages).map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: { temperature: st.temperature, maxOutputTokens: st.maxTokens },
      }),
    });
    await ensureOk(r);
    let finish = '';
    for await (const d of sse(r)) {
      let j; try { j = JSON.parse(d); } catch { continue; }
      if (j.error) throw new Error(j.error.message);
      if (j.promptFeedback?.blockReason) throw new Error('Gemini가 요청을 차단했어요: ' + j.promptFeedback.blockReason);
      const c = j.candidates?.[0]; if (c?.finishReason) finish = c.finishReason;
      for (const part of c?.content?.parts || []) if (part.text && !part.thought) yield part.text;
    }
    if (finish && !['STOP', 'MAX_TOKENS'].includes(finish)) toast('Gemini 응답이 중간에 멈췄어요: ' + finish, true);
  }
}
async function listModels() {
  const { prov, P, key, base } = cfg();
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

// ---------------- 대화 목록 ----------------
function renderChats(m) {
  const ch = charById(S.params.charId); if (!ch) { navBack(); return; }
  const cs = S.chats.filter(c => c.charId === ch.id).sort((a, b) => b.updatedAt - a.updatedAt);
  m.innerHTML = `${bar(`${esc(ch.name)} · 대화 목록`, `<button class="ib" data-act="newChatFor" data-id="${ch.id}" aria-label="새 대화">${I.plus}</button>`)}
  <div class="scroll"><div class="form-wrap pad">${cs.map(c => { const last = c.messages.at(-1); return `
    <div class="card"><div class="row"><div class="grow" style="min-width:0;cursor:pointer" data-act="openChat" data-id="${c.id}">
      <b>${esc(c.title)}</b> <span class="muted">· 메시지 ${c.messages.length}개 · ${fmtDate(c.updatedAt)}</span>
      <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(last ? sub(last.swipes[last.sel], ch) : '')}</div></div></div>
      <div class="row" style="margin-top:8px"><button class="btn sm sub" data-act="openChat" data-id="${c.id}">열기</button><button class="btn sm ghost" data-act="renameChat" data-id="${c.id}">이름 변경</button><button class="btn sm ghost" data-act="exportChat" data-id="${c.id}">텍스트로 저장</button><button class="btn sm danger" data-act="delChat" data-id="${c.id}">삭제</button></div></div>`; }).join('') || '<div class="empty">대화가 없어요.</div>'}
  </div></div>`;
}

// ---------------- 캐릭터 편집 ----------------
const CHAR_FIELDS = [
  ['name', '이름', 'text', '대화창과 프롬프트에 쓰이는 이름이에요.'],
  ['tagline', '한 줄 소개', 'text', '목록에 보이는 짧은 소개 (프롬프트에는 안 들어가요).'],
  ['description', '캐릭터 설정', 'area', '외모, 나이, 직업, 배경, {{user}}와의 관계 등. {{char}}, {{user}}를 쓰면 이름으로 바뀌어요.', 8],
  ['personality', '성격', 'area', '', 4],
  ['speech', '말투', 'area', '예: 반말, 짧고 툭툭 던지는 말투, 사투리, 자주 쓰는 말버릇', 3],
  ['scenario', '상황/시나리오', 'area', '지금 둘이 어떤 상황에 있는지.', 4],
  ['firstMes', '첫 메시지', 'area', '새 대화를 열면 캐릭터가 먼저 하는 말.', 5],
  ['altGreetings', '다른 첫 메시지 (선택)', 'area', '여러 개면 한 줄에 --- 만 써서 구분해요. 첫 메시지에서 ‹ › 로 넘겨 고를 수 있어요.', 3],
  ['examples', '예시 대화 (선택)', 'area', '문체를 잡아주는 예시. 예) {{user}}: 안녕\\n{{char}}: *고개를 든다* "왔어?"', 5],
  ['extra', '캐릭터 전용 추가 지시 (선택)', 'area', '이 캐릭터에만 적용할 규칙.', 3],
];
function renderCharEdit(m) {
  const isNew = !S.params.id; const ch = isNew ? (S.params.draft || { name: '' }) : charById(S.params.id);
  if (!ch) { navBack(); return; }
  if (S.params.avatar === undefined) S.params.avatar = ch.avatar || '';
  const lores = S.lores.filter(b => !b.global);
  m.innerHTML = `${bar(isNew ? '새 캐릭터' : '캐릭터 수정', `<button class="btn sm" data-act="saveChar">저장</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <div class="hero"><div id="avPrev">${avatar({ name: ch.name, avatar: S.params.avatar }, 'lg')}</div>
      <div class="row"><button class="btn sm sub" data-act="pickAvatar">이미지 선택</button>${S.params.avatar ? '<button class="btn sm ghost" data-act="clearAvatar">이미지 삭제</button>' : ''}</div></div>
    ${CHAR_FIELDS.map(([k, label, type, hint, rows]) => `<div class="field"><label for="f-${k}">${label}</label>
      ${type === 'text' ? `<input type="text" id="f-${k}" value="${esc(ch[k] || '')}">` : `<textarea id="f-${k}" rows="${rows}">${escT(ch[k] || '')}</textarea>`}
      ${hint ? `<span class="hint">${esc(hint).replace(/\\n/g, ' / ')}</span>` : ''}</div>`).join('')}
    <div class="field"><label>연결할 로어북</label>
      ${lores.length ? lores.map(b => `<label class="switch"><input type="checkbox" class="f-lore" value="${b.id}" ${(ch.loreIds || []).includes(b.id) ? 'checked' : ''}> ${esc(b.name)} <span class="muted">(항목 ${b.entries?.length || 0}개)</span></label>`).join('') : '<span class="hint">아직 개별 로어북이 없어요. 로어북 메뉴에서 만들 수 있어요. (‘모든 캐릭터에 적용’ 로어북은 자동으로 들어가요)</span>'}
    </div>
    <div class="row" style="margin:8px 0 40px"><button class="btn grow" data-act="saveChar">저장</button>
      ${isNew ? '' : `<button class="btn ghost" data-act="exportChar" data-id="${ch.id}">카드 내보내기</button><button class="btn danger" data-act="delChar" data-id="${ch.id}">삭제</button>`}</div>
  </div></div>`;
}
function readCharForm() {
  const o = {}; for (const [k] of CHAR_FIELDS) o[k] = $('#f-' + k).value;
  o.loreIds = $$('.f-lore').filter(x => x.checked).map(x => x.value); o.avatar = S.params.avatar || '';
  return o;
}
async function saveChar() {
  const f = readCharForm(); if (!f.name.trim()) { toast('이름을 입력해 주세요', true); return; }
  if (S.params.id) { const ch = charById(S.params.id); Object.assign(ch, f); await put('characters', ch); navBack(); toast('저장했어요'); }
  else {
    const ch = { id: uid(), createdAt: Date.now(), ...f }; S.chars.push(ch); await put('characters', ch);
    const c = makeChat(ch); S.chats.push(c); await saveChat(c);
    S.view = 'chat'; S.params = { chatId: c.id }; render(); toast('캐릭터를 만들었어요');
  }
}

// ---------------- 로어북 ----------------
function renderLores(m) {
  m.innerHTML = `${bar('로어북 (세계관)', `<button class="ib" data-act="newLore" aria-label="새 로어북">${I.plus}</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <p class="muted">대화에 <b>키워드</b>가 나오면 해당 설정이 자동으로 프롬프트에 들어가요. 캐릭터 편집 화면에서 연결하거나, ‘모든 캐릭터에 적용’을 켜세요.</p>
    ${S.lores.map(b => `<div class="card" style="cursor:pointer" data-act="editLore" data-id="${b.id}"><b>${esc(b.name)}</b> ${b.global ? '<span class="tag mint">모든 캐릭터</span>' : ''}
      <div class="muted">항목 ${b.entries?.length || 0}개 · 연결된 캐릭터 ${S.chars.filter(c => (c.loreIds || []).includes(b.id)).map(c => esc(c.name)).join(', ') || '없음'}</div></div>`).join('') || '<div class="empty"><div class="big">📖</div>로어북이 없어요.<br><br><button class="btn" data-act="newLore">새 로어북</button></div>'}
  </div></div>`;
}
function renderLoreEdit(m) {
  const d = S.params.draft;
  m.innerHTML = `${bar(S.params.id ? '로어북 수정' : '새 로어북', `<button class="btn sm" data-act="saveLore">저장</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <div class="field"><label for="l-name">로어북 이름</label><input type="text" id="l-name" value="${esc(d.name)}"></div>
    <label class="switch" style="margin-bottom:16px"><input type="checkbox" id="l-global" ${d.global ? 'checked' : ''}> 모든 캐릭터에 적용</label>
    ${d.entries.map((e, i) => `<div class="card lore-entry" data-eid="${e.id}">
      <div class="row" style="margin-bottom:8px"><b class="grow">항목 ${i + 1}</b>
        <label class="switch"><input type="checkbox" class="e-on" ${e.enabled !== false ? 'checked' : ''}> 사용</label>
        <label class="switch"><input type="checkbox" class="e-const" ${e.constant ? 'checked' : ''}> 항상 포함</label>
        <button class="btn sm danger" data-act="delEntry" data-id="${e.id}">삭제</button></div>
      <div class="field"><label>키워드 (쉼표로 구분)</label><input type="text" class="e-keys" value="${esc(e.keys)}" placeholder="예: 마탑, 마법탑, 탑주"></div>
      <div class="field" style="margin:0"><label>내용</label><textarea class="e-content" rows="4">${escT(e.content)}</textarea></div>
    </div>`).join('')}
    <button class="btn sub" style="width:100%" data-act="addEntry">${I.plus} 항목 추가</button>
    <div class="row" style="margin:20px 0 40px"><button class="btn grow" data-act="saveLore">저장</button>${S.params.id ? `<button class="btn danger" data-act="delLore">로어북 삭제</button>` : ''}</div>
  </div></div>`;
}
function readLoreForm() {
  const d = S.params.draft;
  d.name = $('#l-name').value; d.global = $('#l-global').checked;
  d.entries = $$('.lore-entry').map(c => ({ id: c.dataset.eid, keys: $('.e-keys', c).value, content: $('.e-content', c).value, enabled: $('.e-on', c).checked, constant: $('.e-const', c).checked, order: d.entries.find(e => e.id === c.dataset.eid)?.order ?? 100 }));
  return d;
}

// ---------------- 페르소나 ----------------
function renderPersonas(m) {
  const act = S.settings.activePersona;
  m.innerHTML = `${bar('내 페르소나', `<button class="ib" data-act="newPersona" aria-label="새 페르소나">${I.plus}</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <p class="muted">대화할 때 ‘나’의 이름과 설정이에요. 선택한 페르소나가 모든 대화에 적용돼요.</p>
    <div class="card row" style="cursor:pointer" data-act="usePersona" data-id="">${avatar({ name: '나' })}<div class="grow"><b>기본 (나)</b><div class="muted">설정 없이 ‘나’로 대화</div></div>${!act ? '<span class="tag mint">사용 중</span>' : ''}</div>
    ${S.personas.map(p => `<div class="card"><div class="row" style="cursor:pointer" data-act="usePersona" data-id="${p.id}">${avatar(p)}<div class="grow" style="min-width:0"><b>${esc(p.name)}</b><div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.desc || '')}</div></div>${act === p.id ? '<span class="tag mint">사용 중</span>' : ''}</div>
      <div class="row" style="margin-top:8px"><button class="btn sm sub" data-act="usePersona" data-id="${p.id}">이걸로 대화</button><button class="btn sm ghost" data-act="editPersona" data-id="${p.id}">수정</button></div></div>`).join('')}
  </div></div>`;
}
function renderPersonaEdit(m) {
  const p = S.params.id ? S.personas.find(x => x.id === S.params.id) : { name: '', desc: '' };
  if (S.params.avatar === undefined) S.params.avatar = p.avatar || '';
  m.innerHTML = `${bar(S.params.id ? '페르소나 수정' : '새 페르소나', `<button class="btn sm" data-act="savePersona">저장</button>`)}
  <div class="scroll"><div class="form-wrap pad">
    <div class="hero"><div id="avPrev">${avatar({ name: p.name, avatar: S.params.avatar }, 'lg')}</div><button class="btn sm sub" data-act="pickAvatar">이미지 선택</button></div>
    <div class="field"><label for="p-name">이름</label><input type="text" id="p-name" value="${esc(p.name)}"></div>
    <div class="field"><label for="p-desc">설정</label><textarea id="p-desc" rows="6" placeholder="외모, 성격, 캐릭터와의 관계 등">${escT(p.desc || '')}</textarea></div>
    <div class="row" style="margin:8px 0 40px"><button class="btn grow" data-act="savePersona">저장</button>${S.params.id ? '<button class="btn danger" data-act="delPersona">삭제</button>' : ''}</div>
  </div></div>`;
}

// ---------------- 설정 ----------------
function renderSettings(m) {
  const st = S.settings, prov = st.provider, P = PROVIDERS[prov];
  m.innerHTML = `${bar('설정')}
  <div class="scroll"><div class="form-wrap pad">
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
      <div class="field"><label for="s-temp">창의성 (temperature): <span id="tempv">${st.temperature}</span></label><input type="range" id="s-temp" min="0" max="2" step="0.05" value="${st.temperature}"><span class="hint">높을수록 다양하고 낮을수록 안정적이에요. Claude는 최대 1로 적용돼요.</span></div>
      <div class="field"><label for="s-max">최대 응답 길이 (토큰)</label><input type="number" id="s-max" min="64" max="64000" value="${st.maxTokens}"><span class="hint">추론형 모델은 생각하는 데도 토큰을 써서, 답이 비거나 잘리면 늘려 주세요.</span></div>
      <div class="field"><label for="s-ctx">기억할 최근 메시지 수</label><input type="number" id="s-ctx" min="2" max="500" value="${st.contextCount}"></div>
      <div class="field"><label for="s-scan">로어북 키워드 검사 범위 (최근 메시지 수)</label><input type="number" id="s-scan" min="1" max="50" value="${st.loreScan}"></div>
      <div class="field"><label for="s-gp">공통 진행 지침 (모든 캐릭터)</label><textarea id="s-gp" rows="6">${escT(st.globalPrompt)}</textarea></div>
      <div class="row"><button class="btn grow" data-act="saveSettings">설정 저장</button><button class="btn ghost" data-act="resetPrompt">지침 기본값</button></div>
    </div>
    <div class="card">
      <b>백업 · 기기 간 옮기기</b><p class="muted">웹과 폰 앱은 저장 공간이 따로예요. 한쪽에서 백업을 내보내고 다른 쪽에서 가져오면 똑같이 옮겨져요.</p>
      <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="s-withkey"> 백업에 API 키 포함</label>
      <div class="row"><button class="btn sub" data-act="exportAll">백업 내보내기</button><button class="btn sub" data-act="importAll">백업 가져오기</button><button class="btn danger" data-act="wipeAll">전체 삭제</button></div>
    </div>
    <p class="muted" style="text-align:center;margin-bottom:40px">민트챗 · 모든 데이터는 이 기기에만 저장돼요</p>
  </div></div>`;
}
function readSettingsForm() {
  const st = S.settings, prov = st.provider;
  st.keys[prov] = $('#s-key').value.trim(); st.models[prov] = $('#s-model').value.trim();
  if ($('#s-base')) st.baseUrl = $('#s-base').value.trim();
  st.temperature = +$('#s-temp').value; st.maxTokens = Math.max(64, +$('#s-max').value || 1500);
  st.contextCount = Math.max(2, +$('#s-ctx').value || 40); st.loreScan = Math.max(1, +$('#s-scan').value || 6);
  st.globalPrompt = $('#s-gp').value;
}
const saveSettings = () => put('meta', S.settings);

// ---------------- 캐릭터 카드 가져오기/내보내기 ----------------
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
      card = JSON.parse(b64utf8(raw)); av = await fileToAvatar(f);
    } else card = JSON.parse(await f.text());
    let ch, book = null;
    if (card.mintchat === 'character') { ch = { ...card.character }; book = card.lorebooks?.[0] || null; }
    else {
      const d = card.data || card, alts = d.alternate_greetings || [];
      ch = { name: d.name || d.char_name || '이름 없음', tagline: '', description: d.description || d.char_persona || '', personality: d.personality || '', speech: '',
        scenario: d.scenario || d.world_scenario || '', firstMes: d.first_mes || d.char_greeting || '', altGreetings: alts.join('\n---\n'), examples: d.mes_example || d.example_dialogue || '',
        extra: [d.system_prompt, d.post_history_instructions].filter(Boolean).join('\n') };
      const cb = d.character_book;
      if (cb?.entries?.length) book = { name: `${ch.name} 로어북`, global: false, entries: cb.entries.map(e => ({ id: uid(), keys: (e.keys || []).join(', '), content: e.content || '', constant: !!e.constant, enabled: e.enabled !== false, order: e.insertion_order ?? 100 })) };
    }
    ch.id = uid(); ch.createdAt = Date.now(); ch.avatar = ch.avatar || av; ch.loreIds = [];
    if (book) { const b = { ...book, id: uid() }; S.lores.push(b); await put('lorebooks', b); ch.loreIds = [b.id]; }
    S.chars.push(ch); await put('characters', ch);
    renderSide(); toast(`‘${ch.name}’ 캐릭터를 가져왔어요${book ? ' (로어북 포함)' : ''}`);
  } catch (e) { toast('가져오기 실패: ' + e.message, true); }
}

// ---------------- 액션 ----------------
const A = {
  back: () => navBack(),
  nav: d => go(d.v),
  newChar: () => go('char', {}),
  editChar: d => go('char', { id: d.id }),
  importChar: () => importCharFile(),
  openChar: async d => {
    const ch = charById(d.id); let c = S.chats.filter(x => x.charId === ch.id).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!c) { c = makeChat(ch); S.chats.push(c); await saveChat(c); }
    if (S.view === 'chat') { S.params = { chatId: c.id }; S.selMsg = S.editMsg = null; render(); } else go('chat', { chatId: c.id });
  },
  openChat: d => go('chat', { chatId: d.id }),
  chatMenu: () => {
    const chat = chatById(S.params.chatId);
    sheet('대화 메뉴', `<div class="list">
      <button class="item" data-act="newChatHere">✨ 새 대화 시작</button>
      <button class="item" data-act="chatList" data-id="${chat.charId}">🗂 이 캐릭터의 대화 목록</button>
      <button class="item" data-act="editChar" data-id="${chat.charId}">✏️ 캐릭터 수정</button>
      <button class="item" data-act="previewPrompt">🔍 이번에 보낼 프롬프트 보기</button>
      <button class="item" data-act="renameChat" data-id="${chat.id}">🏷 대화 이름 변경</button></div>`);
  },
  chatList: d => { closeSheet(); go('chats', { charId: d.id }); },
  newChatHere: async () => { closeSheet(); const chat = chatById(S.params.chatId); if (confirm('새 대화를 시작할까요? 지금 대화는 대화 목록에 남아요.')) await startNewChat(charById(chat.charId), true); },
  newChatFor: async d => { await startNewChat(charById(d.id), false); },
  previewPrompt: () => {
    const chat = chatById(S.params.chatId); const p = buildPrompt(chat, chat.messages.length);
    sheet('프롬프트 미리보기', `<div class="pad"><div class="muted">적용된 로어북 항목: ${p.lore.length ? p.lore.map(e => `<span class="tag">${esc(String(e.keys || '항상').split(',')[0])}</span>`).join('') : '없음'} · 보낼 메시지 ${p.messages.length}개</div>
      <pre style="white-space:pre-wrap;font-size:13px;background:var(--mint-xl);padding:12px;border-radius:10px">${escT(p.system)}</pre></div>`);
  },
  renameChat: async d => {
    closeSheet(); const c = chatById(d.id); const t = prompt('대화 이름', c.title); if (t == null) return;
    c.title = t.trim() || c.title; await put('chats', c); renderMain();
  },
  delChat: async d => {
    if (!confirm('이 대화를 삭제할까요? 되돌릴 수 없어요.')) return;
    S.chats = S.chats.filter(c => c.id !== d.id); await del('chats', d.id); render();
  },
  exportChat: d => {
    const c = chatById(d.id), ch = charById(c.charId);
    download(`${ch.name}_${c.title}.txt`.replace(/[\\/:*?"<>|]/g, '_'), c.messages.map(m => `${m.role === 'user' ? userName() : ch.name}: ${sub(m.swipes[m.sel], ch)}`).join('\n\n'), 'text/plain');
  },
  send: () => sendMessage(),
  stop: () => S.gen?.ctrl.abort(),
  regen: () => regenerate(),
  swipe: async d => {
    const chat = chatById(S.params.chatId), msg = chat.messages.at(-1); const n = msg.sel + (+d.d);
    if (n < 0) return;
    if (n >= msg.swipes.length) { if (chat.messages.length > 1) return regenerate(); return; }
    msg.sel = n; await saveChat(chat); renderMsgs(false);
  },
  selMsg: d => { if (S.gen) return; S.selMsg = S.selMsg === d.id ? null : d.id; renderMsgs(false); },
  editMsg: d => { S.editMsg = d.id; renderMsgs(false); },
  cancelEdit: () => { S.editMsg = null; renderMsgs(false); },
  saveEdit: async d => {
    const chat = chatById(S.params.chatId), msg = chat.messages.find(m => m.id === d.id);
    msg.swipes[msg.sel] = $('#editTa').value; S.editMsg = null; S.selMsg = null; await saveChat(chat); renderMsgs(false);
  },
  copyMsg: async d => {
    const chat = chatById(S.params.chatId), msg = chat.messages.find(m => m.id === d.id);
    try { await navigator.clipboard.writeText(sub(msg.swipes[msg.sel], charById(chat.charId))); toast('복사했어요'); } catch { toast('복사하지 못했어요', true); }
  },
  delMsg: async d => {
    const chat = chatById(S.params.chatId); const i = chat.messages.findIndex(m => m.id === d.id);
    const after = chat.messages.length - 1 - i;
    const ans = after > 0 ? prompt(`삭제 방법을 골라 주세요.\n1 = 이 메시지만 삭제\n2 = 이 메시지부터 아래 ${after}개까지 모두 삭제`, '1') : (confirm('이 메시지를 삭제할까요?') ? '1' : null);
    if (ans === '1') chat.messages.splice(i, 1); else if (ans === '2') chat.messages.splice(i); else return;
    S.selMsg = null; await saveChat(chat); renderMsgs(false);
  },
  branch: async d => {
    const chat = chatById(S.params.chatId); const i = chat.messages.findIndex(m => m.id === d.id);
    const c = { ...clone(chat), id: uid(), title: `${chat.title} (분기)`, createdAt: Date.now(), messages: clone(chat.messages.slice(0, i + 1)) };
    S.chats.push(c); await saveChat(c); S.params = { chatId: c.id }; S.selMsg = null; render(); toast('여기서 새 갈래를 만들었어요. 원래 대화는 대화 목록에 남아 있어요.');
  },
  pickAvatar: async () => {
    const f = await pickFile('image/*'); if (!f) return;
    try { S.params.avatar = await fileToAvatar(f); const n = ($('#f-name') || $('#p-name'))?.value; $('#avPrev').innerHTML = avatar({ name: n, avatar: S.params.avatar }, 'lg'); } catch (e) { toast(e.message, true); }
  },
  clearAvatar: () => { S.params.avatar = ''; $('#avPrev').innerHTML = avatar({ name: $('#f-name')?.value }, 'lg'); },
  saveChar: () => saveChar(),
  delChar: async d => {
    const ch = charById(d.id); if (!confirm(`‘${ch.name}’와 이 캐릭터의 모든 대화를 삭제할까요?`)) return;
    for (const c of S.chats.filter(c => c.charId === d.id)) await del('chats', c.id);
    S.chats = S.chats.filter(c => c.charId !== d.id); S.chars = S.chars.filter(c => c.id !== d.id); await del('characters', d.id);
    S.stack = []; S.view = 'home'; S.params = {}; render(); toast('삭제했어요');
  },
  exportChar: d => {
    const ch = charById(d.id); const books = S.lores.filter(b => (ch.loreIds || []).includes(b.id));
    download(`${ch.name}.mintchat.json`, JSON.stringify({ mintchat: 'character', version: 1, character: ch, lorebooks: books }, null, 2));
  },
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
  toggleKey: (d, el) => { const i = $('#s-key'); i.type = i.type === 'password' ? 'text' : 'password'; el.textContent = i.type === 'password' ? '보기' : '숨기기'; },
  saveSettings: async () => { readSettingsForm(); await saveSettings(); toast('설정을 저장했어요'); },
  resetPrompt: () => { $('#s-gp').value = DEFAULT_SETTINGS.globalPrompt; },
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
      let out = ''; for await (const t of streamChat({ system: '짧게 대답해.', messages: [{ role: 'user', content: '연결 테스트야. "연결 성공"이라고만 말해줘.' }] }, undefined)) out += t;
      toast('응답: ' + (out.trim().slice(0, 60) || '(빈 응답)'));
    } catch (e) { toast(e.message, true); }
    finally { el.disabled = false; el.textContent = '연결 테스트'; }
  },
  exportAll: async () => {
    const st = clone(S.settings); if (!$('#s-withkey').checked) st.keys = {};
    const data = { mintchat: 'backup', version: 1, exportedAt: new Date().toISOString(), characters: S.chars, lorebooks: S.lores, personas: S.personas, chats: S.chats, settings: st };
    const d = new Date(); download(`mintchat-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`, JSON.stringify(data));
  },
  importAll: async () => {
    const f = await pickFile('.json,application/json'); if (!f) return;
    try {
      const data = JSON.parse(await f.text()); if (data.mintchat !== 'backup') throw new Error('민트챗 백업 파일이 아니에요');
      const mode = prompt('가져오기 방식\n1 = 합치기 (지금 데이터 유지 + 백업 추가/덮어쓰기)\n2 = 전부 바꾸기 (지금 데이터 삭제)', '1'); if (!['1', '2'].includes(mode)) return;
      if (mode === '2') for (const s of ['characters', 'lorebooks', 'personas', 'chats']) await clearStore(s);
      for (const [s, arr] of [['characters', data.characters], ['lorebooks', data.lorebooks], ['personas', data.personas], ['chats', data.chats]]) for (const x of arr || []) await put(s, x);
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

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const fn = A[el.dataset.act]; if (fn) { e.preventDefault(); fn(el.dataset, el); }
});
document.addEventListener('keydown', e => {
  if (e.target.id === 'inp' && e.key === 'Enter' && !e.shiftKey && !e.isComposing && isFinePointer) { e.preventDefault(); sendMessage(); }
});
document.addEventListener('input', e => {
  if (e.target.id === 'inp') { e.target.style.height = 'auto'; e.target.style.height = Math.min(160, e.target.scrollHeight) + 'px'; }
  if (e.target.id === 's-temp') $('#tempv').textContent = e.target.value;
});
document.addEventListener('change', async e => {
  if (e.target.id === 's-prov') { readSettingsForm(); S.settings.provider = e.target.value; await saveSettings(); renderMain(); }
});

// ---------------- 시작 ----------------
async function loadAll() {
  [S.chars, S.lores, S.personas, S.chats] = await Promise.all(['characters', 'lorebooks', 'personas', 'chats'].map(all));
  const meta = await all('meta'); const st = meta.find(x => x.id === 'settings');
  S.settings = { ...DEFAULT_SETTINGS, ...(st || {}), keys: { ...(st?.keys || {}) }, models: { ...(st?.models || {}) } };
}
(async () => {
  try { if (navigator.storage?.persist) navigator.storage.persist(); } catch { }
  await loadAll();
  history.replaceState({ d: 0 }, '');
  render();
  if (!window.Capacitor && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
})();
