'use strict';

const { createApp } = require('./app');
const { config } = require('./config');
const db = require('./db');
const corpusRepository = require('./db/repositories/corpusRepository');
const { logger } = require('./utils/logger');

/**
 * 服务入口：初始化数据库 → 灌入语料 → 启动 HTTP → 注册优雅停机。
 */

async function bootstrap() {
  if (config.db.autoMigrate) {
    const applied = db.runMigrations();
    if (applied.length) {
      logger.info('[boot] 数据库迁移完成', { applied });
    }
  }

  const seeded = corpusRepository.seedCorpus();
  if (seeded > 0) {
    logger.info('[boot] 知乎语料灌入完成', { inserted: seeded, total: corpusRepository.countCorpus() });
  }

  const app = createApp();

  const server = app.listen(config.server.port, config.server.host, () => {
    logger.info('[boot] 知乎星图 API 已启动', {
      url: `http://localhost:${config.server.port}`,
      env: config.env,
      pid: process.pid,
    });
  });

  server.headersTimeout = config.server.shutdownTimeoutMs + 5000;
  server.requestTimeout = 120_000;

  /* ------------------------------ 优雅停机 ------------------------------ */
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('[boot] 收到停机信号，开始优雅退出', { signal });

    const timer = setTimeout(() => {
      logger.warn('[boot] 等待超时，强制退出');
      process.exit(1);
    }, config.server.shutdownTimeoutMs);
    timer.unref();

    server.close(() => {
      db.closeDb();
      logger.info('[boot] 服务已停止');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error('[boot] 未处理的 Promise rejection', { reason: String(reason) });
  });
  process.on('uncaughtException', (err) => {
    logger.error('[boot] 未捕获异常，准备退出', { error: err.message });
    db.closeDb();
    process.exit(1);
  });

  return server;
}

if (require.main === module) {
  bootstrap().catch((err) => {
    logger.error('[boot] 启动失败', { error: err.message, stack: err.stack });
    process.exit(1);
  });
}

module.exports = { bootstrap };
