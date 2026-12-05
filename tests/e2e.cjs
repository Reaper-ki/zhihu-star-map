/**
 * 知乎星图 · 端到端验收
 *
 * 覆盖企业级链路的每个关键环节：
 *   1. 手机壳与底部 Tab 渲染
 *   2. 匿名设备身份自动建立（无需登录即可用）
 *   3. 真实 LLM 生成星图（流式，带进度）
 *   4. 节点解锁/点亮状态流转
 *   5. 辩论选择与解析展示
 *   6. 向答主追问并收到回复
 *   7. 探索历史持久化与断点续玩
 *   8. 个性化推荐与路径延伸
 *   9. 截图与视频录制
 *
 * 用法：node tests/e2e.cjs [--fast] [--headed]
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const OUT_DIR = path.resolve(__dirname, '..');
const SHOT = path.join(OUT_DIR, 'screenshots', 'starmap-mobile.png');
const SHOT_DRAWER = path.join(OUT_DIR, 'screenshots', 'starmap-drawer.png');
const SHOT_HISTORY = path.join(OUT_DIR, 'screenshots', 'starmap-history.png');
const VIDEO = path.join(OUT_DIR, 'screenshots', 'starmap-interaction.webm');

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:5173';
const FAST = process.argv.includes('--fast');
const HEADED = process.argv.includes('--headed');

// 生成耗时可达 90s（实测智谱 ~65s），测试等待需放宽
const GENERATE_TIMEOUT = 180_000;

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${msg}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${msg}`);
    throw new Error(`断言失败: ${msg}`);
  }
}

function section(title) {
  console.log(`\n▌${title}`);
}

/** 找到本地可用的 Chromium */
function resolveChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = path.join(
    process.env.USERPROFILE || process.env.HOME || '',
    'AppData/Local/ms-playwright',
  );
  if (!fs.existsSync(base)) return undefined;
  const dirs = fs
    .readdirSync(base)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const dir of dirs) {
    const exe = path.join(base, dir, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

async function main() {
  fs.mkdirSync(path.join(OUT_DIR, 'screenshots'), { recursive: true });

  const executablePath = resolveChromium();
  console.log('知乎星图 · E2E 验收');
  console.log('目标地址:', BASE_URL);
  console.log('浏览器:', executablePath || 'Playwright 内置');

  const browser = await chromium.launch({
    executablePath,
    headless: !HEADED,
    args: ['--disable-gpu', '--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
    recordVideo: { dir: path.join(OUT_DIR, 'screenshots'), size: { width: 1280, height: 900 } },
  });

  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];

  page.on('pageerror', (e) => {
    pageErrors.push(e.message);
    console.log('  [pageerror]', e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') {
      consoleErrors.push(m.text());
      console.log('  [console.error]', m.text());
    }
  });

  try {
    /* ------------------------- 1. 首屏渲染 ------------------------- */
    section('1. 首屏与手机壳');
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForSelector('[data-testid="phone-shell"]', { timeout: 20_000 });

    const shell = await page.locator('[data-testid="phone-shell"]').boundingBox();
    assert(shell && Math.round(shell.width) === 375, `手机壳宽度 375px（实际 ${shell && Math.round(shell.width)}）`);
    assert(shell && Math.round(shell.height) === 812, `手机壳高度 812px（实际 ${shell && Math.round(shell.height)}）`);

    assert(await page.locator('[data-testid="tab-bar"]').isVisible(), '底部 Tab 栏可见');
    const tabs = await page.locator('[data-testid="tab-bar"] button').count();
    assert(tabs === 5, `Tab 栏有 5 个按钮（实际 ${tabs}）`);
    assert(await page.locator('[data-testid="empty-state"]').isVisible(), '空态引导可见');
    assert(await page.locator('[data-testid="search-input"]').isVisible(), '搜索框可见');

    /* ---------------------- 2. 匿名身份自动建立 ---------------------- */
    section('2. 匿名设备身份');
    await page.waitForFunction(
      () => Boolean(localStorage.getItem('zsm.token')),
      { timeout: 15_000 },
    );
    const token = await page.evaluate(() => localStorage.getItem('zsm.token'));
    assert(typeof token === 'string' && token.length > 20, '已自动获取访问令牌');

    /* ------------------------ 3. 生成星图 ------------------------ */
    section('3. 真实 LLM 生成星图');
    const query = FAST ? '线性代数入门' : '转行产品经理';
    await page.fill('[data-testid="search-input"]', query);
    await page.press('[data-testid="search-input"]', 'Enter');

    // 生成中覆盖层出现 + 进度条推进
    await page.waitForSelector('[data-testid="generating-overlay"]', { timeout: 20_000 });
    assert(true, '生成中覆盖层出现');
    await page.waitForSelector('[data-testid="generating-progress"]', { timeout: 10_000 });
    assert(true, '进度条已渲染');

    // 等节点出现
    await page.waitForSelector('[data-testid="star-node-unlocked"]', { timeout: GENERATE_TIMEOUT });

    const nodeCount = await page.locator('.react-flow__node').count();
    assert(nodeCount >= 3, `星图生成了 ${nodeCount} 个节点（至少 3 个）`);

    const unlocked = await page.locator('[data-testid="star-node-unlocked"]').count();
    const locked = await page.locator('[data-testid="star-node-locked"]').count();
    assert(unlocked === 1, `首个节点为可探索状态（实际 unlocked=${unlocked}）`);
    assert(locked >= 1, `其余节点为锁定状态（实际 locked=${locked}）`);

    const summary = await page.locator('[data-testid="starmap-summary"]').textContent().catch(() => null);
    assert(summary && summary.trim().length > 5, `星图摘要已显示：${(summary || '').slice(0, 40)}…`);

    // 判断是真实 LLM 还是模板降级
    const isFallback = await page.locator('text=离线').count();
    console.log(
      `  ℹ 生成来源: ${isFallback ? '模板降级（AI 不可达）' : '真实 LLM 生成'}`,
    );

    await page.screenshot({ path: SHOT });

    /* ------------------------ 4. 打开节点 ------------------------ */
    section('4. 节点详情抽屉');
    await page.locator('[data-testid="star-node-unlocked"]').first().click();
    await page.waitForSelector('[data-testid="detail-drawer"]', { timeout: 10_000 });
    assert(true, '抽屉滑出');

    const drawerBox = await page.locator('[data-testid="detail-drawer"]').boundingBox();
    // 手机壳有 8px 边框，内容区宽度 = 375 - 16 = 359
    assert(drawerBox && Math.round(drawerBox.width) === 359, `抽屉宽度贴合手机壳内容区 359px（实际 ${drawerBox && Math.round(drawerBox.width)}）`);
    assert(drawerBox && drawerBox.height > 400, `抽屉高度 ${drawerBox && Math.round(drawerBox.height)}px`);

    const keyPoints = await page.locator('[data-testid="detail-drawer"] li').count();
    assert(keyPoints >= 2, `核心要点 ${keyPoints} 条`);

    const linkCount = await page.locator('[data-testid="detail-drawer"] a[href^="https://www.zhihu.com"]').count();
    assert(linkCount >= 1, `延伸阅读含 ${linkCount} 条知乎链接`);

    /* ------------------------ 5. 辩论交互 ------------------------ */
    section('5. 答主辩论');
    await page.locator('[data-testid="debate-option-A"]').click();
    await page.waitForSelector('[data-testid="debate-explanation"]', { timeout: 5000 });
    const explanation = await page.locator('[data-testid="debate-explanation"]').textContent();
    const explanationLength = (explanation || '').trim().length;
    assert(explanationLength > 30, `解析已展开（${explanationLength} 字）`);
    // 质量闸门：解析需达到最小深度，否则说明降级到了模板
    assert(explanationLength >= 100, `解析深度达标（${explanationLength} 字 ≥ 100 字）`);

    /* ------------------------ 6. 向答主追问 ------------------------ */
    section('6. 向答主追问');
    await page.fill('[data-testid="followup-input"]', '这一步最难的地方是什么？');
    await page.locator('[data-testid="followup-send"]').click();

    await page.waitForSelector('[data-testid="followup-item"]', { timeout: 15_000 });
    const items = await page.locator('[data-testid="followup-item"]').count();
    assert(items >= 1, `追问线程渲染 ${items} 条`);

    // 等 AI 回复（assistant 侧）
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="followup-thread"]');
        return el && el.children.length >= 2;
      },
      { timeout: 120_000 },
    );
    const thread = await page.locator('[data-testid="followup-thread"]').textContent();
    assert(thread && thread.trim().length > 40, `答主已回复（线程 ${(thread || '').trim().length} 字）`);

    await page.screenshot({ path: SHOT_DRAWER });

    /* ------------------------ 7. 点亮节点 ------------------------ */
    section('7. 点亮星图与状态流转');
    await page.locator('[data-testid="complete-button"]').click();
    await page.waitForSelector('[data-testid="detail-drawer"]', { state: 'detached', timeout: 10_000 });
    assert(true, '抽屉已关闭');

    await page.waitForSelector('[data-testid="star-node-completed"]', { timeout: 10_000 });
    assert(true, '当前节点变为已点亮（金色）');

    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="star-node-unlocked"]').length >= 1,
      { timeout: 10_000 },
    );
    assert(true, '下一节点解锁（蓝色呼吸）');

    /* ------------------------ 8. 探索历史 ------------------------ */
    section('8. 探索历史与断点续玩');
    await page.locator('[data-testid="history-button"]').click();
    await page.waitForSelector('[data-testid="history-panel"]', { timeout: 10_000 });
    assert(true, '历史面板滑出');

    const historyItems = await page.locator('[data-testid="history-item"]').count();
    assert(historyItems >= 1, `历史里有 ${historyItems} 条记录`);

    const historyText = await page.locator('[data-testid="history-panel"]').textContent();
    assert(historyText && historyText.includes(query), `历史记录包含主题「${query}」`);
    await page.screenshot({ path: SHOT_HISTORY });

    await page.locator('[data-testid="history-close"]').click();
    await page.waitForSelector('[data-testid="history-panel"]', { state: 'detached', timeout: 5000 });

    // 刷新页面后进度应仍在（持久化验证）
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="phone-shell"]', { timeout: 15_000 });
    // 等会话重新建立 + 首屏渲染完成，再操作，避免 reload 后的竞态
    await page.waitForFunction(
      () => Boolean(localStorage.getItem('zsm.token')),
      { timeout: 15_000 },
    );
    await page.waitForSelector('[data-testid="empty-state"], [data-testid="star-node-unlocked"]', {
      timeout: 15_000,
    });
    await page.waitForTimeout(300);
    await page.locator('[data-testid="history-button"]').click();
    await page.waitForSelector('[data-testid="history-item"]', { timeout: 10_000 });
    const afterReload = await page.locator('[data-testid="history-item"]').count();
    assert(afterReload >= 1, `刷新后历史仍有 ${afterReload} 条（持久化生效）`);

    // 断点续玩
    await page.locator('[data-testid="history-item"] button').first().click();
    await page.waitForSelector('[data-testid="star-node-completed"]', { timeout: 10_000 });
    assert(true, '断点续玩：已点亮的节点状态被还原');

    /* ------------------------ 9. 个性化推荐 ------------------------ */
    section('9. 个性化推荐与路径延伸');
    const unlockedNode = page.locator('[data-testid="star-node-unlocked"]').first();
    if (await unlockedNode.count()) {
      await unlockedNode.click();
      await page.waitForSelector('[data-testid="detail-drawer"]', { timeout: 10_000 });
      await page.locator('[data-testid="toggle-recommend"]').click();
      await page.waitForSelector('[data-testid="recommend-item-0"]', { timeout: 120_000 });
      // 用属性前缀选择器统计全部推荐项（只数第 0 个会漏）
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid^="recommend-item-"]').length >= 3,
        { timeout: 120_000 },
      );
      const recCount = await page.locator('[data-testid^="recommend-item-"]').count();
      assert(recCount === 3, `生成了 ${recCount} 条后续推荐（要求 3 条）`);

      const recText = await page.locator('[data-testid="recommend-list"]').textContent();
      assert(recText && recText.trim().length > 20, '推荐带有理由说明');

      // 真正点击第一条推荐，验证「延伸成子路径」闭环
      await page.locator('[data-testid="recommend-item-0"]').click();
      await page.waitForSelector('[data-testid="generating-overlay"]', { timeout: 20_000 });
      // 等生成完成（覆盖层消失）——注意：延伸期间旧星图仍显示旧节点，不能只看 star-node-unlocked
      await page.waitForSelector('[data-testid="generating-overlay"]', {
        state: 'detached',
        timeout: GENERATE_TIMEOUT,
      });
      assert(true, '延伸生成完成');
      // 等抽屉完全退出，否则遮罩会挡住历史按钮
      await page.waitForSelector('[data-testid="detail-drawer"]', { state: 'detached', timeout: 10_000 });

      // 历史里应新增一条记录
      await page.locator('[data-testid="history-button"]').click();
      await page.waitForSelector('[data-testid="history-panel"]', { timeout: 10_000 });
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="history-item"]').length >= 2,
        { timeout: 15_000 },
      );
      assert(true, '延伸出的子路径已进入探索历史');
      await page.locator('[data-testid="history-close"]').click();
    } else {
      console.log('  ℹ 无可探索节点，跳过推荐验证');
    }

    /* ------------------------ 10. 无致命错误 ------------------------ */
    section('10. 运行时健康检查');
    const fatalConsole = consoleErrors.filter(
      (msg) => !/favicon|ResizeObserver|Download the React DevTools/i.test(msg),
    );
    assert(pageErrors.length === 0, `无未捕获异常（${pageErrors.length} 个）`);
    assert(fatalConsole.length === 0, `无致命控制台错误（${fatalConsole.length} 个）`);

    /* ------------------------ 11. 产物 ------------------------ */
    section('11. 产物');
    const video = page.video();
    await context.close();
    if (video) {
      const videoPath = await video.path();
      if (videoPath && fs.existsSync(videoPath)) {
        fs.copyFileSync(videoPath, VIDEO);
        console.log(`  ✓ 视频: ${VIDEO}`);
      }
    }
    for (const shot of [SHOT, SHOT_DRAWER, SHOT_HISTORY]) {
      if (fs.existsSync(shot)) console.log(`  ✓ 截图: ${shot}`);
    }

    // 清理 Playwright 录制产生的临时文件（只保留最终交付的那份）
    const shotDir = path.join(OUT_DIR, 'screenshots');
    for (const file of fs.readdirSync(shotDir)) {
      if (file.startsWith('page@') || file === 'failure.png') {
        try {
          fs.unlinkSync(path.join(shotDir, file));
        } catch {
          /* 清理失败不影响结论 */
        }
      }
    }
  } catch (err) {
    failed += 1;
    console.error('\n✗ E2E 失败:', err.message);
    try {
      await page.screenshot({ path: path.join(OUT_DIR, 'screenshots', 'failure.png') });
      console.error('  失败截图: screenshots/failure.png');
    } catch {
      /* 截图失败不影响结论 */
    }
  } finally {
    await browser.close();
  }

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  console.log('─'.repeat(46));
  process.exit(failed > 0 ? 1 : 0);
}

main();
