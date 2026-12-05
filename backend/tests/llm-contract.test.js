'use strict';

/**
 * 单元测试：LLM 输出契约与修复逻辑。
 * 运行：node --test backend/tests/
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  RawPathSchema,
  extractJson,
  checkQuality,
  MIN_DEBATE_LENGTH,
} = require('../src/services/llm/prompts');

/* ------------------------------ extractJson ------------------------------ */

test('extractJson 解析纯净 JSON', () => {
  const parsed = extractJson('{"topic":"测试","nodes":[]}');
  assert.strictEqual(parsed.topic, '测试');
});

test('extractJson 剥离 ```json 包裹', () => {
  const parsed = extractJson('```json\n{"topic":"测试"}\n```');
  assert.strictEqual(parsed.topic, '测试');
});

test('extractJson 剥离前后多余文字', () => {
  const parsed = extractJson('好的，这是结果：{"topic":"测试"} 希望有帮助');
  assert.strictEqual(parsed.topic, '测试');
});

test('extractJson 对非法输入抛错', () => {
  assert.throws(() => extractJson('完全不是 JSON'));
  assert.throws(() => extractJson(''));
});

/* ------------------------------ Schema 校验 ------------------------------ */

const validNode = (overrides = {}) => ({
  title: '起点 · 明确问题',
  desc: '先确认你想解决什么具体问题',
  keyPoints: ['写下 3 个让你困惑的具体瞬间', '区分讨厌环境与真的喜欢'],
  links: [{ title: '相关问题', url: 'https://www.zhihu.com/question/123' }],
  debate: {
    topic: '应该先收集信息还是先动手？',
    optionA: '先收集信息',
    optionB: '先动手试',
    explanation: 'x'.repeat(150),
  },
  ...overrides,
});

test('Schema 接受合规节点', () => {
  const result = RawPathSchema.safeParse({
    topic: '转行产品经理',
    summary: '四步路径',
    nodes: [validNode(), validNode({ title: '拆解 · 建立框架' }), validNode({ title: '实践 · 做出样本' })],
    edges: [
      { source: '0', target: '1' },
      { source: '1', target: '2' },
    ],
  });
  assert.strictEqual(result.success, true, JSON.stringify(result.error?.issues));
});

test('Schema 拒绝缺少 debate 的节点', () => {
  const broken = validNode();
  delete broken.debate;
  const result = RawPathSchema.safeParse({
    topic: '测试',
    nodes: [validNode(), broken, validNode()],
    edges: [{ source: '0', target: '1' }],
  });
  assert.strictEqual(result.success, false);
});

test('Schema 拒绝非 https 链接', () => {
  const result = RawPathSchema.safeParse({
    topic: '测试',
    nodes: [
      validNode({ links: [{ title: '恶意链接', url: 'javascript:alert(1)' }] }),
      validNode(),
      validNode(),
    ],
    edges: [{ source: '0', target: '1' }],
  });
  assert.strictEqual(result.success, false);
});

test('Schema 拒绝节点数不足', () => {
  const result = RawPathSchema.safeParse({
    topic: '测试',
    nodes: [validNode(), validNode()],
    edges: [{ source: '0', target: '1' }],
  });
  assert.strictEqual(result.success, false);
});

/* ------------------------------ 质量闸门 ------------------------------ */

test('checkQuality 检出过短的解析', () => {
  const issues = checkQuality({
    nodes: [
      {
        title: 't',
        desc: 'd',
        keyPoints: ['这是一条足够长的要点内容'],
        debate: { explanation: '太短了' },
      },
    ],
  });
  assert.ok(issues.length > 0);
  assert.ok(issues.some((i) => i.includes('debate.explanation')));
});

test('checkQuality 检出过短的要点', () => {
  const issues = checkQuality({
    nodes: [
      {
        title: 't',
        desc: 'd',
        keyPoints: ['短'],
        debate: { explanation: 'x'.repeat(200) },
      },
    ],
  });
  assert.ok(issues.some((i) => i.includes('keyPoints')));
});

test('checkQuality 对合规内容不报错', () => {
  const issues = checkQuality({
    nodes: [
      {
        title: 't',
        desc: 'd',
        keyPoints: ['这是一条足够长且具体的要点内容', '另一条同样足够长的要点说明'],
        debate: { explanation: 'x'.repeat(MIN_DEBATE_LENGTH + 10) },
      },
    ],
  });
  assert.deepStrictEqual(issues, []);
});

/* ------------------------------ 输出净化 ------------------------------ */

const { sanitizeAnswer, repairRawPath } = require('../src/services/starmapService');

test('sanitizeAnswer 清除指令性残留', () => {
  const cleaned = sanitizeAnswer('这是正文内容。\n\n结尾给出一个可立刻执行的动作：现在就去做。');
  assert.ok(!cleaned.includes('可立刻执行的动作'), '残留已被清除');
  assert.ok(cleaned.includes('现在就去做'), '正文内容被保留');
});

test('sanitizeAnswer 清除元叙述开头', () => {
  const cleaned = sanitizeAnswer('回答要求：\n只输出回答正文\n\n真正的回答在这里。');
  assert.ok(!cleaned.includes('回答要求'), '元叙述已被清除');
  assert.ok(cleaned.includes('真正的回答在这里'), '正文被保留');
});

test('sanitizeAnswer 对干净文本原样返回', () => {
  const text = '这是正常的回答，没有任何杂质。';
  assert.strictEqual(sanitizeAnswer(text), text);
});

/* ------------------------------ 结构修复 ------------------------------ */

test('repairRawPath 补齐缺失的 debate 字段', () => {
  const broken = {
    topic: '测试主题',
    summary: '摘要',
    nodes: [
      { title: '节点一', desc: '描述一', keyPoints: ['这是第一条足够长的要点说明'], links: [] },
      { title: '节点二', desc: '描述二', keyPoints: ['这是第二条足够长的要点说明'], links: [] },
      { title: '节点三', desc: '描述三', keyPoints: ['这是第三条足够长的要点说明'], links: [] },
    ],
    edges: [{ source: '0', target: '1' }],
  };

  const repaired = repairRawPath(broken, '测试主题');
  assert.ok(repaired, '修复成功');
  assert.strictEqual(repaired.nodes.length, 3);
  repaired.nodes.forEach((n) => {
    assert.ok(n.debate, 'debate 已补齐');
    assert.ok(n.debate.explanation.length >= 40, '解析有实质内容');
    assert.ok(n.links.length >= 1, 'links 已补齐');
    assert.ok(/^https:\/\//.test(n.links[0].url), '链接是 https');
  });
});

test('repairRawPath 对节点数不足返回 null', () => {
  assert.strictEqual(repairRawPath({ nodes: [{ title: 'x' }] }, 'q'), null);
});
