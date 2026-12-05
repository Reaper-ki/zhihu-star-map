'use strict';

/**
 * 统一错误类型。
 * 业务错误携带 HTTP 状态码与机器可读 code；未预期的异常统一落到 500，
 * 不把内部堆栈暴露给客户端。
 */

class AppError extends Error {
  /**
   * @param {number} status HTTP 状态码
   * @param {string} code   机器可读错误码，如 STARMAP_NOT_FOUND
   * @param {string} message 面向用户的中文提示
   * @param {object} [details] 附加信息
   */
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = true;
  }
}

const badRequest = (message, code = 'BAD_REQUEST', details) =>
  new AppError(400, code, message, details);
const unauthorized = (message = '请先完成身份验证', code = 'UNAUTHORIZED') =>
  new AppError(401, code, message);
const forbidden = (message = '没有访问权限', code = 'FORBIDDEN') =>
  new AppError(403, code, message);
const notFound = (message = '资源不存在', code = 'NOT_FOUND') =>
  new AppError(404, code, message);
const conflict = (message, code = 'CONFLICT') => new AppError(409, code, message);
const tooManyRequests = (message = '请求过于频繁，请稍后再试', code = 'RATE_LIMITED') =>
  new AppError(429, code, message);
const upstreamError = (message, code = 'UPSTREAM_ERROR', details) =>
  new AppError(502, code, message, details);
const serviceUnavailable = (message = '服务暂时不可用', code = 'SERVICE_UNAVAILABLE') =>
  new AppError(503, code, message);

module.exports = {
  AppError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  tooManyRequests,
  upstreamError,
  serviceUnavailable,
};
