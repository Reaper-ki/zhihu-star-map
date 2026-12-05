'use strict';

/**
 * 调试脚本：直接调用 LLM，打印原始输出与校验结果。
 * 用法：node scripts/debug-llm.js "转行产品经理"
 */
const { LLMClient } = require('../src/services/llm/client');
const {
  PATH_SYSTEM,
  buildPathUserPrompt,
  extractJson,
  RawPathSchema,
} = require('../src/services/llm/prompts');

const query = process.argv[2] || '转行产品经理';

(async () => {
  const llm = new LLMClient();
  const t0 = Date.now();
  const result = await llm.chat({
    system: PATH_SYSTEM,
    user: buildPathUserPrompt(query, []),
    temperature: 0.7,
  });
  console.log('=== 耗时', ((Date.now() - t0) / 1000).toFixed(1), 's ===');
  console.log('=== provider:', result.provider, result.model, '===');
  console.log('=== usage:', JSON.stringify(result.usage), '===');
  console.log('=== RAW (前 4000 字符) ===');
  console.log(result.text.slice(0, 4000));
  console.log('\n=== 解析与校验 ===');
  try {
    const parsed = extractJson(result.text);
    console.log('顶层字段:', Object.keys(parsed));
    if (Array.isArray(parsed.nodes)) {
      parsed.nodes.forEach((n, i) => {
        console.log(`  node[${i}] keys=`, Object.keys(n), 'hasDebate=', !!n.debate);
      });
    }
    const v = RawPathSchema.safeParse(parsed);
    console.log('校验:', v.success ? 'PASS' : 'FAIL');
    if (!v.success) {
      console.log(JSON.stringify(v.error.issues, null, 2));
    }
  } catch (e) {
    console.log('JSON 解析失败:', e.message);
  }
  process.exit(0);
})();
