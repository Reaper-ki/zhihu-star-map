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
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  // 只接受 Authorization 头：URL 令牌会泄漏进浏览器历史与第三方日志
  return null;
}

/** 强制登录 */
function requireAuth(req, res, next) {
  const token = readToken(req);
  if (!token) return next(unauthorized('缺少访问令牌'));

  let payload;
  try {
    payload = jwt.verify(token, config.auth.jwtSecret, { issuer: config.auth.issuer });
  } catch (err) {
    const message = err.name === 'TokenExpiredError' ? '登录状态已过期，请重新进入' : '访问令牌无效';
    return next(unauthorized(message, err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID'));
  }

  const user = userRepository.findById(payload.sub);
  if (!user) return next(unauthorized('用户不存在或已失效'));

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
