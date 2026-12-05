'use strict';

const { config } = require('../config');
const { tooManyRequests } = require('../utils/errors');
const { logger } = require('../utils/logger');

/**
 * 内存滑动窗口限流。
 * 生产多实例部署时应换成 Redis；此处单实例足够，且无外部依赖。
 */

const buckets = new Map();

function prune(now) {
  for (const [key, entry] of buckets) {
    if (entry.resetAt <= now) buckets.delete(key);
  }
}

let lastPrune = 0;

function middleware(options = {}) {
  const windowMs = options.windowMs ?? config.rateLimit.windowMs;
  const max = options.max ?? config.rateLimit.maxRequests;
  const keyPrefix = options.keyPrefix || 'default';
  const enabled = options.enabled ?? config.rateLimit.enabled;

  return function rateLimit(req, res, next) {
    if (!enabled) return next();

    const now = Date.now();
    if (now - lastPrune > 60_000) {
      prune(now);
      lastPrune = now;
    }

    // 用户维度优先（登录后按 userId），未登录按 IP
    const identity = req.user?.id || req.ip || 'unknown';
    const key = `${keyPrefix}:${identity}`;

    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;

    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      logger.warn('[ratelimit] 触发限流', { key, count: entry.count, max });
      return next(tooManyRequests(`请求过于频繁，请 ${retryAfter} 秒后再试`));
    }

    return next();
  };
}

/** 测试用：清空计数 */
function resetBuckets() {
  buckets.clear();
}

module.exports = middleware;
module.exports.resetBuckets = resetBuckets;
module.exports.buckets = buckets;
