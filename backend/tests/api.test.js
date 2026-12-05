'use strict';

/**
 * 集成测试：API 端到端（真实 HTTP + 真实 SQLite）。
 * 使用独立的内存数据库，不污染开发数据。
 *
 * 运行：node --test backend/tests/
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

// 必须在加载 app 之前指定数据库与环境
process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.RATE_LIMIT_ENABLED = 'false';

const { createApp } = require('../src/app');
const db = require('../src/db');

let server;
let baseUrl;

/** 启动测试服务器 */
test.before(async () => {
  db.runMigrations();
  corpusSeed();
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

function corpusSeed() {
  const corpusRepository = require('../src/db/repositories/corpusRepository');
  corpusRepository.seedCorpus();
}

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.closeDb();
});

async function call(method, urlPath, { token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON 响应 */
  }
  return { status: res.status, body: json, raw: text };
}

/* ------------------------------- 健康检查 ------------------------------- */

test('GET /api/health 返回服务状态', async () => {
  const res = await call('GET', '/api/health');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.ok, true);
  assert.strictEqual(res.body.service, 'zhihu-star-map');
  assert.ok(res.body.corpus > 0, '语料库非空');
  assert.ok(Array.isArray(res.body.llm.providers), 'Provider 列表存在');
});

/* --------------------------------- 鉴权 --------------------------------- */

test('POST /api/auth/session 创建匿名会话并返回令牌', async () => {
  const res = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0001' } });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.ok, true);
  assert.ok(res.body.data.token.length > 20);
  assert.strictEqual(res.body.data.user.phone, null);
});

test('同一 deviceId 重复请求返回同一用户', async () => {
  const first = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0002' } });
  const secret = first.body.data.deviceSecret;
  assert.ok(secret, '首次会话返回 deviceSecret');
  const second = await call('POST', '/api/auth/session', {
    body: { deviceId: 'dev_unit_test_0002', deviceSecret: secret },
  });
  assert.strictEqual(first.body.data.user.id, second.body.data.user.id);
});

test('缺少或错误的 deviceSecret 无法换取已有账号令牌', async () => {
  const first = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0011' } });
  assert.ok(first.body.data.deviceSecret);

  const missing = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0011' } });
  assert.strictEqual(missing.status, 401);
  assert.strictEqual(missing.body.error.code, 'DEVICE_SECRET_MISMATCH');

  const wrong = await call('POST', '/api/auth/session', {
    body: { deviceId: 'dev_unit_test_0011', deviceSecret: 'a'.repeat(64) },
  });
  assert.strictEqual(wrong.status, 401);
});

test('无令牌访问受保护接口返回 401', async () => {
  const res = await call('GET', '/api/journeys');
  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.body.error.code, 'UNAUTHORIZED');
});

test('伪造令牌返回 401', async () => {
  const res = await call('GET', '/api/journeys', { token: 'not.a.real.token' });
  assert.strictEqual(res.status, 401);
});

/* -------------------------------- 星图生成 -------------------------------- */

test('POST /api/starmaps/generate 生成并落库', async () => {
  const session = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0003' } });
  const token = session.body.data.token;

  const res = await call('POST', '/api/starmaps/generate', {
    token,
    body: { query: '转行产品经理' },
  });

  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.ok, true);
  assert.ok(res.body.data.journeyId, '返回 journeyId');
  assert.ok(res.body.data.nodes.length >= 3, '至少 3 个节点');
  assert.ok(res.body.data.edges.length >= 2, '至少 2 条边');

  const first = res.body.data.nodes[0];
  assert.strictEqual(first.data.status, 'unlocked');
  assert.ok(first.data.details.keyPoints.length >= 2);
  assert.ok(first.data.details.links.length >= 1);
  assert.ok(first.data.details.debate.topic.length > 0);

  // 其余节点应为 locked
  res.body.data.nodes.slice(1).forEach((n) => {
    assert.strictEqual(n.data.status, 'locked');
  });
});

test('空查询返回 400', async () => {
  const session = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0004' } });
  const res = await call('POST', '/api/starmaps/generate', {
    token: session.body.data.token,
    body: { query: '' },
  });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(res.body.error.code, 'INVALID_BODY');
});

/* ------------------------------- 旅程与进度 ------------------------------- */

test('旅程可列出、点亮、可断点续玩', async () => {
  const session = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0005' } });
  const token = session.body.data.token;

  const generated = await call('POST', '/api/starmaps/generate', {
    token,
    body: { query: '线性代数入门' },
  });
  const journeyId = generated.body.data.journeyId;
  const firstNodeId = generated.body.data.nodes[0].id;

  // 列出历史
  const list = await call('GET', '/api/journeys', { token });
  assert.strictEqual(list.status, 200);
  assert.ok(list.body.data.items.some((j) => j.id === journeyId));

  // 点亮首个节点
  const progress = await call(
    'POST',
    `/api/journeys/${journeyId}/nodes/${firstNodeId}/progress`,
    { token, body: { status: 'completed', debateChoice: 'A' } },
  );
  assert.strictEqual(progress.status, 200);
  assert.strictEqual(progress.body.data.progress, 1);
  assert.ok(progress.body.data.unlocked, '下游节点被解锁');

  // 再次读取详情，状态应被持久化
  const detail = await call('GET', `/api/journeys/${journeyId}`, { token });
  assert.strictEqual(detail.status, 200);
  const record = detail.body.data.progress.find((p) => p.nodeId === firstNodeId);
  assert.strictEqual(record.status, 'completed');
  assert.strictEqual(record.debateChoice, 'A');
});

test('状态机：跳过未解锁节点会被拒绝', async () => {
  const session = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0012' } });
  const token = session.body.data.token;

  const generated = await call('POST', '/api/starmaps/generate', {
    token,
    body: { query: '机器学习入门' },
  });
  const journeyId = generated.body.data.journeyId;
  const secondNodeId = generated.body.data.nodes[1].id;

  // 未点亮首节点，直接点亮第二个节点应被拒绝
  const res = await call('POST', `/api/journeys/${journeyId}/nodes/${secondNodeId}/progress`, {
    token,
    body: { status: 'completed' },
  });
  assert.strictEqual(res.status, 409);
  assert.strictEqual(res.body.error.code, 'INVALID_NODE_TRANSITION');
});

test('不能访问他人的旅程', async () => {
  const owner = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0006' } });
  const other = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0007' } });

  const generated = await call('POST', '/api/starmaps/generate', {
    token: owner.body.data.token,
    body: { query: '考研决策' },
  });
  const journeyId = generated.body.data.journeyId;

  const res = await call('GET', `/api/journeys/${journeyId}`, { token: other.body.data.token });
  assert.strictEqual(res.status, 404);

  // 越权写操作同样返回 404 且无副作用
  const del = await call('DELETE', `/api/journeys/${journeyId}`, { token: other.body.data.token });
  assert.strictEqual(del.status, 404);

  const ownerAfter = await call('GET', `/api/journeys/${journeyId}`, { token: owner.body.data.token });
  assert.strictEqual(ownerAfter.status, 200, '他人删除不影响所有者数据');
});

test('删除旅程后不可再访问', async () => {
  const session = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0008' } });
  const token = session.body.data.token;

  const generated = await call('POST', '/api/starmaps/generate', {
    token,
    body: { query: '自媒体入门' },
  });
  const journeyId = generated.body.data.journeyId;

  const del = await call('DELETE', `/api/journeys/${journeyId}`, { token });
  assert.strictEqual(del.status, 200);

  const res = await call('GET', `/api/journeys/${journeyId}`, { token });
  assert.strictEqual(res.status, 404);
});

/* --------------------------------- 内容检索 -------------------------------- */

test('GET /api/content/search 返回知乎语料', async () => {
  const session = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0009' } });
  const res = await call('GET', '/api/content/search?q=机器学习', {
    token: session.body.data.token,
  });
  assert.strictEqual(res.status, 200);
  assert.ok(Array.isArray(res.body.data.items));
  res.body.data.items.forEach((item) => {
    assert.ok(/^https:\/\//.test(item.url), '链接必须是 https');
  });
});

/* -------------------------------- 未知路由 -------------------------------- */

test('未知接口返回结构化 404', async () => {
  const res = await call('GET', '/api/not-exist');
  assert.strictEqual(res.status, 404);
  assert.strictEqual(res.body.error.code, 'ROUTE_NOT_FOUND');
  assert.strictEqual(res.body.ok, false);
});

/* --------------------------- 追问的上下文正确性 --------------------------- */

test('追问时节点上下文正确传入（不得出现 undefined）', async () => {
  const session = await call('POST', '/api/auth/session', { body: { deviceId: 'dev_unit_test_0010' } });
  const token = session.body.data.token;

  const generated = await call('POST', '/api/starmaps/generate', {
    token,
    body: { query: '产品经理入门' },
  });
  const journeyId = generated.body.data.journeyId;
  const node = generated.body.data.nodes[0];

  const res = await call('POST', `/api/journeys/${journeyId}/nodes/${node.id}/ask`, {
    token,
    body: { question: '这一步最难的是什么？' },
  });

  assert.strictEqual(res.status, 200);
  const answer = res.body.data.answer;
  assert.ok(answer.length > 30, '追问返回了实质内容');

  // 回归防护：曾经因为取值层级错误，把 undefined 当成知识点标题喂给模型
  assert.ok(
    !answer.includes('undefined'),
    `回复中不应出现 undefined（实际出现：${answer.includes('undefined') ? answer.slice(0, 120) : '无'}）`,
  );
  // 回答应当围绕当前节点的主题
  const nodeTitle = node.data.title;
  const topicWord = nodeTitle.split(/[·\s]/).filter((w) => w.length >= 2)[0];
  assert.ok(
    !topicWord || answer.includes(topicWord) || answer.length > 100,
    '回复内容与当前节点相关',
  );
});
