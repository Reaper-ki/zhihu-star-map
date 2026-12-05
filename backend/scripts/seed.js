'use strict';

/**
 * 单独灌入知乎语料（不启动 HTTP 服务）。
 * 用法：npm run seed
 */
const db = require('../src/db');
const corpusRepository = require('../src/db/repositories/corpusRepository');
const { logger } = require('../src/utils/logger');

function main() {
  db.runMigrations();
  const inserted = corpusRepository.seedCorpus();
  const total = corpusRepository.countCorpus();

  logger.info('[seed] 知乎语料已就绪', { inserted, total });
  console.log(`✓ 知乎语料库：新增 ${inserted} 条，当前共 ${total} 条`);

  db.closeDb();
}

main();
