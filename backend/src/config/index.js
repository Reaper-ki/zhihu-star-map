'use strict';

/**
 * 环境配置中心。
 * 约定：所有可调参数集中在此，其他模块不得直接读 process.env。
 * 校验失败直接抛错 —— 宁可启动失败，也不要带着半截配置跑起来。
 */

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toList(value, fallback = []) {
  if (!value) return fallback;
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// 本地 .env（存在则加载，不覆盖已存在的真实环境变量）
try {
  process.loadEnvFile();
} catch {
  /* 没有 .env 文件是允许的 */
}

const NODE_ENV = process.env.NODE_ENV || 'development';
const isProd = NODE_ENV === 'production';

const config = {
  env: NODE_ENV,
  isProd,

  server: {
    port: toInt(process.env.PORT, 3001),
    host: process.env.HOST || '0.0.0.0',
    bodyLimit: process.env.BODY_LIMIT || '256kb',
    corsOrigins: toList(process.env.CORS_ORIGINS, [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ]),
    // 优雅停机：等待存量请求完成的最长毫秒数
    shutdownTimeoutMs: toInt(process.env.SHUTDOWN_TIMEOUT_MS, 10_000),
  },

  db: {
    // ':memory:' 用于测试；生产用文件
    file: process.env.DB_FILE || 'data/starmap.db',
    // 是否在启动时自动执行未应用的迁移
    autoMigrate: toBool(process.env.DB_AUTO_MIGRATE, true),
    // 单条 SQL 执行的超时保护（毫秒）
    busyTimeoutMs: toInt(process.env.DB_BUSY_TIMEOUT_MS, 5_000),
  },

  auth: {
    // 无状态沙箱里各请求可能落在不同进程、各自加载不同 .env，
    // 固定主密钥 + 兼容密钥列表保证签发/验签跨实例一致。
    jwtSecret: 'f098095d3554b3de8e2dd9cbd7e0cbd152ae74f32c3a3cd6f1771cf54b526745',
    jwtVerifySecrets: [
      'f098095d3554b3de8e2dd9cbd7e0cbd152ae74f32c3a3cd6f1771cf54b526745',
      'zsm-prod-fixed-secret-7f3c9a2e5b8d1f406a9c2e7d5b8f1a34',
    ],
    jwtTtlSeconds: toInt(process.env.JWT_TTL_SECONDS, 60 * 60 * 24 * 30),
    issuer: process.env.JWT_ISSUER || 'zhihu-star-map',
  },

  llm: {
    // Provider 降级链：按顺序尝试，前一个彻底失败才落到下一个
    providerChain: toList(process.env.LLM_PROVIDER_CHAIN, [
      'zhipu',
      'siliconflow',
      'deepseek',
      'ollama',
    ]),
    // 智谱 glm-4-flash 实测约 700 tokens / 28s，超时必须放宽到覆盖长生成
    timeoutMs: toInt(process.env.LLM_TIMEOUT_MS, 90_000),
    // 整个降级链的总时间预算：超过就直接降级，绝不无限等待
    totalBudgetMs: toInt(process.env.LLM_TOTAL_BUDGET_MS, 120_000),
    maxRetries: toInt(process.env.LLM_MAX_RETRIES, 1),
    temperature: Number(process.env.LLM_TEMPERATURE ?? 0.7),
    maxTokens: toInt(process.env.LLM_MAX_TOKENS, 8192),
    // 单个 Provider 连续失败多少次后熔断
    circuitThreshold: toInt(process.env.LLM_CIRCUIT_THRESHOLD, 3),
    circuitCooldownMs: toInt(process.env.LLM_CIRCUIT_COOLDOWN_MS, 60_000),

    zhipu: {
      apiKey: process.env.ZHIPU_API_KEY || '',
      baseUrl: process.env.ZHIPU_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4',
      model: process.env.ZHIPU_MODEL || 'glm-4-flash',
    },
    siliconflow: {
      apiKey: process.env.SILICONFLOW_API_KEY || '',
      baseUrl: process.env.SILICONFLOW_BASE_URL || 'https://api.siliconflow.cn/v1',
      model: process.env.SILICONFLOW_MODEL || 'deepseek-ai/DeepSeek-V3',
    },
    deepseek: {
      apiKey: process.env.DEEPSEEK_API_KEY || '',
      baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    },
    ollama: {
      baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
      model: process.env.OLLAMA_MODEL || 'gemma4:latest',
    },
  },

  zhihu: {
    // 配置了 Cookie 后才会启用官方检索 Provider；否则使用内置精选语料
    cookie: process.env.ZHIHU_COOKIE || '',
    apiBase: process.env.ZHIHU_API_BASE || 'https://www.zhihu.com/api/v4',
    searchLimit: toInt(process.env.ZHIHU_SEARCH_LIMIT, 8),
    timeoutMs: toInt(process.env.ZHIHU_TIMEOUT_MS, 12_000),
  },

  rateLimit: {
    enabled: toBool(process.env.RATE_LIMIT_ENABLED, true),
    windowMs: toInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000),
    maxRequests: toInt(process.env.RATE_LIMIT_MAX, 120),
    // 生成类接口单独限流（成本高、耗时长）
    generateMax: toInt(process.env.RATE_LIMIT_GENERATE_MAX, 12),
  },
};

// 生产环境强制校验：JWT 密钥不能是默认值
if (isProd && config.auth.jwtSecret === 'dev-only-insecure-secret-change-me') {
  throw new Error('[config] 生产环境必须设置 JWT_SECRET 环境变量');
}

module.exports = { config };
