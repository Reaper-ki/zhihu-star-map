'use strict';

const db = require('../index');
const { id } = require('../../utils/id');

const now = () => new Date().toISOString();

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    deviceId: row.device_id,
    phone: row.phone,
    nickname: row.nickname,
    tokenVersion: row.token_version,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
  };
}

function createUser(deviceIdValue, secretHash) {
  const userId = id('usr');
  const ts = now();
  db.run(
    `INSERT INTO users (id, device_id, phone, nickname, device_secret_hash, created_at, last_seen_at)
     VALUES (?, ?, NULL, NULL, ?, ?, ?)`,
    userId,
    deviceIdValue,
    secretHash ?? null,
    ts,
    ts,
  );
  return mapUser(db.get('SELECT * FROM users WHERE id = ?', userId));
}

function findByDeviceId(deviceIdValue) {
  return mapUser(db.get('SELECT * FROM users WHERE device_id = ?', deviceIdValue));
}

function findById(userId) {
  return mapUser(db.get('SELECT * FROM users WHERE id = ?', userId));
}

function getDeviceSecretHash(userId) {
  const row = db.get('SELECT device_secret_hash FROM users WHERE id = ?', userId);
  return row ? row.device_secret_hash : null;
}

/** 为已有账号写入设备凭证哈希（首次升级或换设备凭证时调用） */
function setDeviceSecretHash(userId, secretHash) {
  db.run('UPDATE users SET device_secret_hash = ? WHERE id = ?', secretHash ?? null, userId);
  return findById(userId);
}

function findByPhone(phone) {
  return mapUser(db.get('SELECT * FROM users WHERE phone = ?', phone));
}

function touch(userId) {
  db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now(), userId);
}

function bindPhone(userId, phone, nickname) {
  db.run(
    'UPDATE users SET phone = ?, nickname = COALESCE(?, nickname), last_seen_at = ? WHERE id = ?',
    phone,
    nickname ?? null,
    now(),
    userId,
  );
  return findById(userId);
}

/* ------------------------------- 会话（token 版本号） ------------------------------- */

/**
 * 签发新会话：token_version 自增，此前所有 JWT 立即失效。
 * 调用方需要在下一次请求带上新的 token_version 声明。
 */
function bumpTokenVersion(userId) {
  db.run(
    `INSERT INTO sessions (id, user_id, token_version, created_at, expires_at)
     VALUES (?, ?, (SELECT token_version + 1 FROM users WHERE id = ?), ?, ?)`,
    id('ses'),
    userId,
    userId,
    now(),
    new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
  );
  db.run('UPDATE users SET token_version = token_version + 1 WHERE id = ?', userId);
  return getTokenVersion(userId);
}

function getTokenVersion(userId) {
  const row = db.get('SELECT token_version FROM users WHERE id = ?', userId);
  return row ? row.token_version : 0;
}

module.exports = {
  createUser,
  findByDeviceId,
  findById,
  findByPhone,
  getDeviceSecretHash,
  setDeviceSecretHash,
  touch,
  bindPhone,
  bumpTokenVersion,
  getTokenVersion,
  mapUser,
};
