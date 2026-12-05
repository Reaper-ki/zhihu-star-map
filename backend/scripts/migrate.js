'use strict';

/**
 * 独立执行迁移与语料灌入（不启动 HTTP 服务）。
 * 用法：npm run migrate
 */
const db = require('../src/db');
const corpusRepository = require('../src/db/repositories/corpusRepository');
const { logger } = require('../src/utils/logger');

function main() {
  const applied = db.runMigrations();
  logger.info('[migrate] 迁移完成', { applied: applied.length ? applied : '无需迁移' });

  const seeded = corpusRepository.seedCorpus();
  logger.info('[migrate] 语料就绪', {
    inserted: seeded,
    total: corpusRepository.countCorpus(),
  });

  db.closeDb();
}

main();
