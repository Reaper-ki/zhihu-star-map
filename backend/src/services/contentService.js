'use strict';

const { logger } = require('../utils/logger');
const corpusRepository = require('../db/repositories/corpusRepository');

/**
 * 知乎内容 Provider 抽象。
 *
 * 现实约束：知乎没有公开的搜索 API，未登录调用会被风控（实测 HTTP 403）。
 * 所以这里提供两种实现：
 *   1. SeedCorpusProvider —— 内置精选语料，永远可用，是默认实现；
 *   2. ZhihuApiProvider   —— 配置 ZHIHU_COOKIE 后启用，走官方接口实时检索。
 *
 * 两者接口一致，服务层不需要知道数据从哪来。
 */

/** @typedef {{title:string, url:string, excerpt?:string, questionId?:string, answerId?:string}} ContentItem */

class SeedCorpusProvider {
  constructor() {
    this.name = 'seed';
  }

  isAvailable() {
    return true;
  }

  async search(query, limit = 6) {
    return corpusRepository.searchCorpus(query, limit);
  }
}

class ZhihuApiProvider {
  constructor({ cookie, apiBase, timeoutMs, searchLimit }) {
    this.name = 'zhihu-api';
    this.cookie = cookie;
    this.apiBase = apiBase;
    this.timeoutMs = timeoutMs;
    this.searchLimit = searchLimit;
  }

  isAvailable() {
    return Boolean(this.cookie);
  }

  async search(query, limit = 6, signal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const url = new URL(`${this.apiBase}/search_v3`);
      url.searchParams.set('t', 'general');
      url.searchParams.set('q', query);
      url.searchParams.set('correction', '1');
      url.searchParams.set('offset', '0');
      url.searchParams.set('limit', String(Math.min(limit * 2, this.searchLimit)));
      url.searchParams.set('show_all_topics', '0');

      const res = await fetch(url, {
        headers: {
          Cookie: this.cookie,
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
          Referer: 'https://www.zhihu.com/search',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`知乎接口 HTTP ${res.status}`);
      }
      const payload = await res.json();
      const list = payload?.data ?? [];
      const items = [];
      for (const entry of list) {
        const obj = entry?.object ?? {};
        if (!obj.id || !obj.title) continue;
        items.push({
          questionId: String(obj.id),
          title: stripHtml(obj.title),
          url: `https://www.zhihu.com/question/${obj.id}`,
          excerpt: stripHtml(obj.description || obj.excerpt || ''),
          answerId: obj.answer_id ? String(obj.answer_id) : undefined,
        });
        if (items.length >= limit) break;
      }
      return items;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
}

function stripHtml(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 组合 Provider：优先实时接口，失败自动回落到内置语料。
 * 保证任何情况下都能返回内容，不让内容层成为单点故障。
 */
class ContentService {
  constructor({ zhihuConfig }) {
    this.providers = [
      new ZhihuApiProvider(zhihuConfig),
      new SeedCorpusProvider(),
    ];
  }

  async search(query, limit = 6, signal) {
    const errors = [];
    for (const provider of this.providers) {
      if (!provider.isAvailable()) continue;
      try {
        const items = await provider.search(query, limit, signal);
        if (items.length) {
          logger.debug('[content] 命中 Provider', { provider: provider.name, count: items.length });
          return { items, provider: provider.name };
        }
      } catch (err) {
        if (signal?.aborted || err.code === 'ABORTED') throw err;
        errors.push(`${provider.name}: ${err.message}`);
        logger.warn('[content] Provider 失败，尝试下一个', {
          provider: provider.name,
          error: err.message?.slice(0, 160),
        });
      }
    }
    if (errors.length) {
      logger.warn('[content] 全部 Provider 失败，返回空结果', { errors });
    }
    return { items: [], provider: 'none' };
  }
}

module.exports = { ContentService, SeedCorpusProvider, ZhihuApiProvider };
