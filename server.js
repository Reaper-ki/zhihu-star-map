'use strict';

/**
 * 单端口部署入口。
 * 生产/线上部署时由本文件启动后端（后端同时托管 frontend/dist 静态资源）。
 * 本地开发仍走 backend/src/server.js + Vite 双进程代理。
 */
const { bootstrap } = require('./backend/src/server.js');

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[startup] 启动失败:', err.message);
  process.exit(1);
});
