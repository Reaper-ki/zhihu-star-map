'use strict';

const express = require('express');
const cors = require('cors');
const fs = require('node:fs');
const path = require('node:path');

const { config } = require('./config');
const { requestLogger } = require('./middleware/requestLogger');
const { attachAbortSignal } = require('./middleware/abortSignal');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const apiRoutes = require('./routes');
const streamRoutes = require('./routes/stream');
const starmapService = require('./services/starmapService');
const corpusRepository = require('./db/repositories/corpusRepository');
const db = require('./db');
const { logger } = require('./utils/logger');

function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    cors({
      origin(origin, callback) {
        // 无 origin（移动端 WebView / curl）直接放行
        if (!origin) return callback(null, true);
        if (config.server.corsOrigins.includes('*') || config.server.corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error(`CORS 拒绝来源：${origin}`));
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: config.server.bodyLimit }));
  app.use(express.urlencoded({ extended: false, limit: config.server.bodyLimit }));
  app.use(requestLogger);
  app.use(attachAbortSignal);

  // 演示环境的短信验证码存储（生产应替换为 Redis）
  app.locals.smsCodes = new Map();

  /* -------------------------------- 健康检查 -------------------------------- */

  app.get('/api/health', (req, res) => {
    let dbOk = true;
    try {
      db.get('SELECT 1');
    } catch {
      dbOk = false;
    }
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      service: 'zhihu-star-map',
      version: require('../package.json').version,
      env: config.env,
      db: dbOk ? 'ok' : 'down',
      llm: starmapService.llmStatus(),
      corpus: corpusRepository.countCorpus(),
      time: new Date().toISOString(),
    });
  });

  /* --------------------------------- 业务路由 -------------------------------- */

  app.use('/api', apiRoutes);
  app.use('/api', streamRoutes);

  /* ------------------------- 生产环境：托管前端构建产物 ------------------------- */
  // 单端口部署时由后端同时服务前端静态资源。
  // 依次尝试：环境变量 → 构建产物同级 dist → 开发时 frontend/dist。
  const candidates = [
    process.env.FRONTEND_DIST,
    path.resolve(__dirname, 'public'),
    path.resolve(__dirname, 'dist'),
    path.resolve(__dirname, '..', '..', 'frontend', 'dist'),
  ].filter(Boolean);
  const frontendDist = candidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
  if (frontendDist) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
