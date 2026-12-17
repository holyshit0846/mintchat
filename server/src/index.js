// 민트챗 서버 (Cloudflare Workers + D1)
// 지금은 기기 간 동기화만 담당. 이후 캐릭터 자율 행동(예약 실행)도 여기에 붙는다.
//
// 인증: Authorization: Bearer <SYNC_TOKEN>  (Worker 비밀값)
// GET    /ping                       연결·비밀번호 확인
// GET    /changes?since=<rev>        since 이후 바뀐 항목 목록 (내용 제외)
// GET    /item/:store/:id            항목 내용 (JSON 문자열 그대로)
// PUT    /item/:store/:id?t=<ms>     항목 저장 (본문 = JSON 문자열). 서버 쪽이 더 최신이면 409
// DELETE /item/:store/:id?t=<ms>     항목 삭제 표시

const STORES = new Set(['characters', 'lorebooks', 'personas', 'chats', 'worlds', 'settings']);
const PART = 500000;          // 글자 수 기준. 한글 3바이트여도 1.5MB라 D1 한 줄 한도(2MB) 안
const MAX_BODY = 40_000_000;  // 항목 하나 최대 약 40MB
const PAGE = 1000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Expose-Headers': 'X-T, X-Rev',
  'Access-Control-Max-Age': '86400',
};
const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra } });
const err = (status, message) => json({ error: message }, status);

function authorized(req, env) {
  const want = env.SYNC_TOKEN || '';
  const got = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!want || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

const nextRev = env => env.DB.prepare("UPDATE counters SET v = v + 1 WHERE k = 'rev' RETURNING v");

async function putItem(env, store, id, t, body) {
  const cur = await env.DB.prepare('SELECT t FROM items WHERE store = ? AND id = ?').bind(store, id).first();
  if (cur && cur.t >= t) return json({ ok: false, reason: 'newer', t: cur.t }, 409);
  const chunks = [];
  for (let i = 0; i < body.length; i += PART) chunks.push(body.slice(i, i + PART));
  if (!chunks.length) chunks.push('');
  const stmts = [
    nextRev(env),
    env.DB.prepare('DELETE FROM parts WHERE store = ? AND id = ?').bind(store, id),
    ...chunks.map((c, n) => env.DB.prepare('INSERT INTO parts (store, id, n, data) VALUES (?, ?, ?, ?)').bind(store, id, n, c)),
    env.DB.prepare(`INSERT INTO items (store, id, t, rev, deleted, parts, size)
      VALUES (?, ?, ?, (SELECT v FROM counters WHERE k = 'rev'), 0, ?, ?)
      ON CONFLICT (store, id) DO UPDATE SET t = excluded.t, rev = excluded.rev, deleted = 0, parts = excluded.parts, size = excluded.size`)
      .bind(store, id, t, chunks.length, body.length),
  ];
  const res = await env.DB.batch(stmts);
  return json({ ok: true, rev: res[0].results[0].v, t });
}

async function deleteItem(env, store, id, t) {
  const cur = await env.DB.prepare('SELECT t FROM items WHERE store = ? AND id = ?').bind(store, id).first();
  if (cur && cur.t > t) return json({ ok: false, reason: 'newer', t: cur.t }, 409);
  const res = await env.DB.batch([
    nextRev(env),
    env.DB.prepare('DELETE FROM parts WHERE store = ? AND id = ?').bind(store, id),
    env.DB.prepare(`INSERT INTO items (store, id, t, rev, deleted, parts, size)
      VALUES (?, ?, ?, (SELECT v FROM counters WHERE k = 'rev'), 1, 0, 0)
      ON CONFLICT (store, id) DO UPDATE SET t = excluded.t, rev = excluded.rev, deleted = 1, parts = 0, size = 0`)
      .bind(store, id, t),
  ]);
  return json({ ok: true, rev: res[0].results[0].v, t });
}

async function getItem(env, store, id) {
  const it = await env.DB.prepare('SELECT t, rev, deleted, parts FROM items WHERE store = ? AND id = ?').bind(store, id).first();
  if (!it || it.deleted) return err(404, 'not found');
  const { results } = await env.DB.prepare('SELECT data FROM parts WHERE store = ? AND id = ? ORDER BY n').bind(store, id).all();
  if (results.length !== it.parts) return err(409, 'item is being written, retry');
  return new Response(results.map(r => r.data).join(''), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-T': String(it.t), 'X-Rev': String(it.rev), ...CORS },
  });
}

async function changes(env, since) {
  const { results } = await env.DB.prepare('SELECT store, id, t, rev, deleted, size FROM items WHERE rev > ? ORDER BY rev LIMIT ?')
    .bind(since, PAGE + 1).all();
  const more = results.length > PAGE;
  const list = more ? results.slice(0, PAGE) : results;
  const rev = list.length ? list[list.length - 1].rev : since;
  return json({ changes: list, rev, more });
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);
    if (url.pathname === '/' ) return json({ app: 'mintchat-server', ok: true });
    if (!authorized(req, env)) return err(401, 'unauthorized');
    try {
      if (url.pathname === '/ping') return json({ ok: true, time: Date.now() });
      if (url.pathname === '/changes' && req.method === 'GET') {
        const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
        return changes(env, since);
      }
      const m = url.pathname.match(/^\/item\/([a-z]+)\/(.+)$/);
      if (m) {
        const store = m[1], id = decodeURIComponent(m[2]);
        if (!STORES.has(store)) return err(400, 'unknown store');
        if (!id || id.length > 200) return err(400, 'bad id');
        if (req.method === 'GET') return getItem(env, store, id);
        const t = parseInt(url.searchParams.get('t') || '', 10);
        if (!Number.isFinite(t) || t <= 0) return err(400, 'missing t');
        if (req.method === 'DELETE') return deleteItem(env, store, id, t);
        if (req.method === 'PUT') {
          const len = +(req.headers.get('Content-Length') || 0);
          if (len > MAX_BODY) return err(413, 'too large');
          const body = await req.text();
          if (body.length > MAX_BODY) return err(413, 'too large');
          return putItem(env, store, id, t, body);
        }
      }
      return err(404, 'no route');
    } catch (e) {
      return err(500, String(e?.message || e));
    }
  },
};
