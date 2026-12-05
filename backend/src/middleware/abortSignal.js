'use strict';

/**
 * 客户端断开检测。
 *
 * Express 4 没有 req.abortSignal（Express 5 才引入），
 * 这里统一注入一个：客户端断开时 abort，路由层即可把信号传给 LLM 请求，
 * 避免用户关掉页面后服务端还在傻等 AI 生成。
 */
function attachAbortSignal(req, res, next) {
  const controller = new AbortController();

  req.abortSignal = controller.signal;

  res.on('close', () => {
    // writableEnded 为 true 表示响应正常结束，不算异常断开
    if (!res.writableEnded) {
      controller.abort(new Error('client disconnected'));
    }
  });

  next();
}

module.exports = { attachAbortSignal };
