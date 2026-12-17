-- 민트챗 동기화 저장소
-- items: 항목마다 한 줄 (캐릭터·대화·세계관 등). 내용은 parts에 나눠 저장 (D1 한 줄 최대 2MB)
CREATE TABLE IF NOT EXISTS items (
  store   TEXT    NOT NULL,
  id      TEXT    NOT NULL,
  t       INTEGER NOT NULL,          -- 기기에서 마지막으로 고친 시각(ms)
  rev     INTEGER NOT NULL,          -- 서버 변경 번호 (늘어나기만 함)
  deleted INTEGER NOT NULL DEFAULT 0,
  parts   INTEGER NOT NULL DEFAULT 0,
  size    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store, id)
);
CREATE INDEX IF NOT EXISTS items_rev ON items (rev);

CREATE TABLE IF NOT EXISTS parts (
  store TEXT    NOT NULL,
  id    TEXT    NOT NULL,
  n     INTEGER NOT NULL,
  data  TEXT    NOT NULL,
  PRIMARY KEY (store, id, n)
);

CREATE TABLE IF NOT EXISTS counters (
  k TEXT PRIMARY KEY,
  v INTEGER NOT NULL
);
INSERT OR IGNORE INTO counters (k, v) VALUES ('rev', 0);
