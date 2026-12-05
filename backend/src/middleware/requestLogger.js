'use strict';

const { randomUUID } = require('node:crypto');
const { logger } = require('../utils/logger');

/**
 * 请求日志 + 请求 ID。
 * 每个请求分配 requestId，贯穿日志与响应头，方便排查。
 */
function requestLogger(req, res, next) {
  const requestId = req.headers['x-request-id'] || randomUUID();
  req.requestId = String(requestId);
  res.setHeader('X-Request-Id', req.requestId);

  const started = Date.now();

  res.on('finish', () => {
    const duration = Date.now() - started;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[level]('[http] 请求完成', {
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl?.split('?')[0],
      status: res.statusCode,
      durationMs: duration,
      userId: req.user?.id,
    });
  });

  next();
}

module.exports = { requestLogger };
