'use strict';

const { AppError } = require('../utils/errors');
const { logger } = require('../utils/logger');

/**
 * 统一错误处理。
 * - 业务错误（AppError）：返回结构化错误码与用户可读信息
 * - 未知错误：记录堆栈，只返回通用提示，不泄漏内部细节
 */
function notFoundHandler(req, res) {
  res.status(404).json({
    ok: false,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `接口不存在：${req.method} ${req.path}`,
    },
  });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) return;

  if (err instanceof AppError) {
    logger.warn('[http] 业务错误', {
      path: req.path,
      method: req.method,
      code: err.code,
      status: err.status,
      message: err.message,
    });
    return res.status(err.status).json({
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
  }

  // Express JSON 解析错误
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_JSON', message: '请求体不是合法的 JSON' },
    });
  }

  logger.error('[http] 未处理异常', {
    path: req.path,
    method: req.method,
    error: err?.message,
    stack: err?.stack?.split('\n').slice(0, 6).join(' | '),
  });

  return res.status(500).json({
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: '服务出现异常，请稍后重试',
    },
  });
}

/** 包装 async 路由，把 rejection 交给 errorHandler */
function asyncHandler(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { notFoundHandler, errorHandler, asyncHandler };
