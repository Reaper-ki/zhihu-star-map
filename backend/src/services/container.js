'use strict';

const { config } = require('../config');
const { ContentService } = require('./contentService');

/**
 * 服务容器：集中创建单例依赖，避免各模块重复实例化。
 * 这里是唯一的「new」入口，测试时可以整体替换。
 */

const contentService = new ContentService({
  zhihuConfig: {
    cookie: config.zhihu.cookie,
    apiBase: config.zhihu.apiBase,
    timeoutMs: config.zhihu.timeoutMs,
    searchLimit: config.zhihu.searchLimit,
  },
});

module.exports = { contentService };
