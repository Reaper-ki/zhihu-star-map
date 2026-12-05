'use strict';

/** 结构化日志：生产输出 JSON，开发输出可读文本。 */
const { config } = require('../config');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;

const COLORS = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  reset: '\x1b[0m',
};

function emit(level, message, meta) {
  if (LEVELS[level] < threshold) return;
  const time = new Date().toISOString();

  if (config.isProd) {
    const payload = { time, level, msg: message, ...(meta || {}) };
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    return;
  }

  const color = COLORS[level] || '';
  const extra = meta && Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
  process.stdout.write(`${color}[${level.toUpperCase()}]${COLORS.reset} ${time} ${message}${extra}\n`);
}

const logger = {
  debug: (msg, meta) => emit('debug', msg, meta),
  info: (msg, meta) => emit('info', msg, meta),
  warn: (msg, meta) => emit('warn', msg, meta),
  error: (msg, meta) => emit('error', msg, meta),
  child(base) {
    return {
      debug: (msg, meta) => emit('debug', msg, { ...base, ...meta }),
      info: (msg, meta) => emit('info', msg, { ...base, ...meta }),
      warn: (msg, meta) => emit('warn', msg, { ...base, ...meta }),
      error: (msg, meta) => emit('error', msg, { ...base, ...meta }),
    };
  },
};

module.exports = { logger };
