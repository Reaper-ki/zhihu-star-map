'use strict';

/**
 * 数据访问层：node:sqlite（Node 22 内置，零外部依赖）。
 *
 * 设计要点：
 * 1. 单例连接 + WAL 模式，读写不互斥；
 * 2. 迁移基于 schema_migrations 表，按版本号顺序执行，只跑一次；
 * 3. Repository 层只暴露领域方法，不泄漏 SQL 细节给 service 层。
 */

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('../config');

let db = null;

/** 把相对路径解析到 backend/data/ 下 */
function resolveDbFile(file) {
  if (file === ':memory:') return file;
  if (path.isAbsolute(file)) return file;
  return path.join(__dirname, '..', '..', file);
}

function getDb() {
  if (db) return db;

  const file = resolveDbFile(config.db.file);
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }

  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`PRAGMA busy_timeout = ${config.db.busyTimeoutMs};`);
  return db;
}

/* -------------------------------------------------------------------------- */
/*                                   迁移                                     */
/* -------------------------------------------------------------------------- */

/** 迁移脚本：按版本号升序执行 */
const MIGRATIONS = [
  {
    version: 1,
    name: 'init_core',
    up: `
      CREATE TABLE IF NOT EXISTS users (
        id            TEXT PRIMARY KEY,
        device_id     TEXT NOT NULL UNIQUE,
        phone         TEXT UNIQUE,
        nickname      TEXT,
        -- 绑定手机号时自增，用于一次性作废此前签发的所有 JWT
        token_version INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        last_seen_at  TEXT NOT NULL
      );

      -- 会话审计表：记录每次签发的令牌，不参与鉴权判定
      CREATE TABLE IF NOT EXISTS sessions (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_version INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        expires_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS journeys (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        topic         TEXT NOT NULL,
        query         TEXT NOT NULL,
        status        TEXT NOT NULL DEFAULT 'active',
        progress      INTEGER NOT NULL DEFAULT 0,
        total_nodes   INTEGER NOT NULL DEFAULT 0,
        source        TEXT NOT NULL DEFAULT 'llm',
        provider      TEXT,
        model         TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_journeys_user ON journeys(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS star_maps (
        id            TEXT PRIMARY KEY,
        journey_id    TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        topic         TEXT NOT NULL,
        nodes_json    TEXT NOT NULL,
        edges_json    TEXT NOT NULL,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_starmaps_journey ON star_maps(journey_id);

      CREATE TABLE IF NOT EXISTS node_progress (
        id            TEXT PRIMARY KEY,
        journey_id    TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        node_id       TEXT NOT NULL,
        status        TEXT NOT NULL,
        debate_choice TEXT,
        updated_at    TEXT NOT NULL,
        UNIQUE (journey_id, node_id)
      );
      CREATE INDEX IF NOT EXISTS idx_progress_journey ON node_progress(journey_id);

      CREATE TABLE IF NOT EXISTS messages (
        id            TEXT PRIMARY KEY,
        journey_id    TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        node_id       TEXT NOT NULL,
        role          TEXT NOT NULL,
        content       TEXT NOT NULL,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_journey_node ON messages(journey_id, node_id, created_at);

      CREATE TABLE IF NOT EXISTS corpus_items (
        id            TEXT PRIMARY KEY,
        question_id   TEXT NOT NULL UNIQUE,
        title         TEXT NOT NULL,
        answer_id     TEXT,
        url           TEXT NOT NULL,
        excerpt       TEXT NOT NULL,
        topics_json   TEXT NOT NULL DEFAULT '[]',
        upvotes       INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_corpus_topics ON corpus_items(topics_json);
    `,
  },
  {
    version: 2,
    name: 'add_extend_paths',
    up: `
      -- 记录用户在某条星图上「延伸」出来的子路径（个性化推荐落地）
      CREATE TABLE IF NOT EXISTS journey_extensions (
        id                TEXT PRIMARY KEY,
        parent_journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        child_journey_id  TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        from_node_id      TEXT,
        reason            TEXT NOT NULL,
        created_at        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_extensions_parent ON journey_extensions(parent_journey_id);
    `,
  },
  {
    version: 3,
    name: 'add_device_secret_and_summary',
    up: `
      -- 设备身份与设备凭证分离：deviceId 用于定位账号，secret 用于证明归属
      ALTER TABLE users ADD COLUMN device_secret_hash TEXT;
      -- 星图摘要：让历史恢复时能还原「总体逻辑」这一段
      ALTER TABLE star_maps ADD COLUMN summary TEXT NOT NULL DEFAULT '';
    `,
  },
];

function ensureMigrationsTable(conn) {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

function runMigrations() {
  const conn = getDb();
  ensureMigrationsTable(conn);

  const applied = new Set(
    conn.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version),
  );

  const done = [];
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    conn.exec('BEGIN');
    try {
      conn.exec(migration.up);
      conn
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, new Date().toISOString());
      conn.exec('COMMIT');
      done.push(`${migration.version}:${migration.name}`);
    } catch (err) {
      conn.exec('ROLLBACK');
      throw new Error(`[db] 迁移 ${migration.version} (${migration.name}) 失败: ${err.message}`);
    }
  }
  return done;
}

/* -------------------------------------------------------------------------- */
/*                             轻量查询辅助                                     */
/* -------------------------------------------------------------------------- */

/** 执行写操作，返回 { changes, lastInsertRowid } */
function run(sql, ...params) {
  return getDb().prepare(sql).run(...params);
}

/** 查询单行 */
function get(sql, ...params) {
  return getDb().prepare(sql).get(...params) ?? null;
}

/** 查询多行 */
function all(sql, ...params) {
  return getDb().prepare(sql).all(...params);
}

/** 事务包装：回调抛错则回滚 */
function transaction(fn) {
  const conn = getDb();
  conn.exec('BEGIN');
  try {
    const result = fn(conn);
    conn.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      conn.exec('ROLLBACK');
    } catch {
      /* rollback 失败时不覆盖原始错误 */
    }
    throw err;
  }
}

function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

module.exports = {
  getDb,
  run,
  get,
  all,
  transaction,
  runMigrations,
  closeDb,
  MIGRATIONS,
};
