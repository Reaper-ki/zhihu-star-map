'use strict';

const crypto = require('node:crypto');

/** 生成带前缀的业务 ID，便于日志与调试时一眼分辨类型 */
function id(prefix) {
  const raw = crypto.randomUUID().replace(/-/g, '');
  return prefix ? `${prefix}_${raw.slice(0, 24)}` : raw;
}

/** 设备标识：浏览器本地生成，非 PII */
function deviceId() {
  return `dev_${crypto.randomUUID().replace(/-/g, '').slice(0, 32)}`;
}

/** 稳定哈希（用于缓存键、限流分桶） */
function stableHash(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

/** 定长安全比较，避免时序侧信道 */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = { id, deviceId, stableHash, safeEqual };
