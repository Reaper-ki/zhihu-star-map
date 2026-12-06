'use strict';

const jwt = require('jsonwebtoken');
const { config } = require('../config');
const userRepository = require('../db/repositories/userRepository');
const { unauthorized } = require('../utils/errors');

/**
 * 鉴权中间件。
 *
 * 设计：设备身份 + JWT。
 * 首次访问前端会生成 deviceId，调用 /api/auth/session 换取 JWT；
 * JWT 中携带 token_version，用户绑定手机号时自增即可一次性作废旧令牌。
 */

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      did: user.deviceId,
      tv: user.tokenVersion,
      typ: 'access',
    },
    config.auth.jwtSecret,
    {
      expiresIn: config.auth.jwtTtlSeconds,
      issuer: config.auth.issuer,
    },
  );
}

function readToken(req) {
  // 反代网关可能注入/覆盖 Authorization 头（如 sit_xxx），
  // 因此优先读自定义头；自托管环境仍兼容标准 Bearer。
  const custom = req.headers['x-zsm-token'];
  if (typeof custom === 'string' && custom.trim()) return custom.trim();
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ') && !header.slice(7).startsWith('sit_')) {
    return header.slice(7).trim();
  }
  return null;
}

/** 强制登录 */
function requireAuth(req, res, next) {
  const token = readToken(req);
  if (!token) return next(unauthorized('缺少访问令牌'));

  let payload;
  let lastErr = null;
  // 沙箱多实例环境下，签发/验签可能落在不同进程、各自加载不同密钥。
  // 依次尝试主密钥与兼容密钥，任何一个验过即视为有效。
  for (const secret of [config.auth.jwtSecret, ...(config.auth.jwtVerifySecrets || [])]) {
    try {
      payload = jwt.verify(token, secret, { issuer: config.auth.issuer });
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!payload) {
    const message = lastErr?.name === 'TokenExpiredError' ? '登录状态已过期，请重新进入' : '访问令牌无效';
    return next(unauthorized(message, lastErr?.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID'));
  }

  // 优先查库（自托管/持久化环境）；查不到时从 JWT 声明构造用户。
  // 无状态沙箱部署中每次请求可能是独立实例、SQLite 文件不共享，
  // 此时必须信任已验签的 JWT 声明，否则所有鉴权接口都会因查不到用户而失败。
  let user = userRepository.findById(payload.sub);
  if (!user) {
    if (!payload.sub || !payload.did) {
      return next(unauthorized('用户不存在或已失效'));
    }
    user = {
      id: payload.sub,
      deviceId: payload.did,
      phone: null,
      nickname: null,
      tokenVersion: payload.tv,
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    };
  }

  // token_version 不匹配 => 已被作废
  if (user.tokenVersion !== payload.tv) {
    return next(unauthorized('登录状态已失效，请重新进入', 'TOKEN_REVOKED'));
  }

  req.user = user;
  req.token = token;
  return next();
}

/** 可选登录：有令牌就解析，没有也放行（用于匿名可访问但登录后有更多能力的接口） */
function optionalAuth(req, res, next) {
  const token = readToken(req);
  if (!token) return next();
  try {
    const payload = jwt.verify(token, config.auth.jwtSecret, { issuer: config.auth.issuer });
    const user = userRepository.findById(payload.sub);
    if (user && user.tokenVersion === payload.tv) {
      req.user = user;
    }
  } catch {
    /* 忽略无效令牌 */
  }
  return next();
}

module.exports = { signToken, requireAuth, optionalAuth };
