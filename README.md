# 知乎星图 · Zhihu Star Map

> 把一次搜索，重构为一条可探索、可追问、可延续的知识路径。
> 知乎黑客松「AI × 知识与探索」赛道作品。

深空宇宙风 UI，知乎 IP「刘看山」作为向导。PC 打开时呈现为 iPhone 尺寸的手机模拟器壳，移动端为原生全屏 H5。

**这不是 Demo** —— 它具备真实 LLM 生成、SQLite 持久化、设备级身份认证、多轮上下文对话、个性化路径推荐、知乎内容接入（可插拔 Provider）、分层降级链、单元与集成测试、端到端验收。

---

## 快速开始

```bash
# 1. 安装依赖
npm run install:all

# 2. 配置 LLM（至少配置一个可用 Provider）
cp backend/.env.example backend/.env
# 编辑 backend/.env，填入 ZHIPU_API_KEY 等

# 3. 初始化数据库
npm run migrate

# 4. 启动
npm run dev:backend     # 终端 1：后端 :3001
npm run dev:frontend    # 终端 2：前端 :5173
```

浏览器打开 **http://localhost:5173**。

Windows 用户可直接双击 `启动知乎星图.bat`。

> **要求**：Node.js ≥ 22.5（使用内置 `node:sqlite`，零外部数据库依赖）

---

## 架构

```text
知乎星图/
├── backend/                       后端服务（Node + Express，端口 3001）
│   ├── src/
│   │   ├── server.js              入口：迁移 → 灌语料 → 启动 → 优雅停机
│   │   ├── app.js                 Express 装配：CORS / 日志 / 路由 / 错误处理
│   │   ├── config/index.js        环境配置中心（唯一读取 process.env 的地方）
│   │   ├── db/
│   │   │   ├── index.js           node:sqlite 连接 + 迁移 + 事务
│   │   │   └── repositories/      数据访问层（只暴露领域方法，不泄漏 SQL）
│   │   │       ├── userRepository.js       用户 / 会话 / token 版本
│   │   │       ├── journeyRepository.js    旅程 / 星图 / 进度 / 对话 / 延伸
│   │   │       └── corpusRepository.js     知乎语料库
│   │   ├── middleware/
│   │   │   ├── auth.js            JWT 签发与校验
│   │   │   ├── abortSignal.js     客户端断开检测（Express 4 兼容层）
│   │   │   ├── errorHandler.js    统一错误信封
│   │   │   ├── rateLimit.js       滑动窗口限流
│   │   │   └── requestLogger.js   请求 ID + 结构化日志
│   │   ├── routes/
│   │   │   ├── index.js           REST 路由（分 auth/starmaps/journeys/content）
│   │   │   └── stream.js          SSE 流式生成
│   │   ├── services/
│   │   │   ├── llm/
│   │   │   │   ├── client.js      降级链 + 重试 + 熔断 + 时间预算
│   │   │   │   ├── providers.js   Provider 抽象（智谱/硅基流动/DeepSeek/Ollama）
│   │   │   │   └── prompts.js     提示词 + Zod 契约 + 质量闸门
│   │   │   ├── starmapService.js  星图生成 / 追问 / 推荐
│   │   │   ├── contentService.js  知乎内容 Provider（实时 API ↔ 内置语料）
│   │   │   └── container.js       依赖容器
│   │   └── utils/                 logger / errors / id
│   ├── tests/                     单元测试 + API 集成测试
│   └── scripts/                   migrate / seed / debug-llm
├── frontend/                      前端（React 18 + Vite + TS + Tailwind）
│   └── src/
│       ├── api/client.ts          API 客户端（令牌注入、错误规范化、SSE 解析）
│       ├── state/store.ts         轻量状态管理（发布订阅 + 乐观更新）
│       ├── components/
│       │   ├── CustomNode.tsx     三态节点（locked / unlocked / completed）
│       │   ├── DetailDrawer.tsx   抽屉：要点 / 链接 / 辩论 / 追问 / 推荐
│       │   └── HistoryPanel.tsx   探索历史与断点续玩
│       ├── types.ts               前后端共享数据契约
│       └── App.tsx                手机壳容器 + 画布 + Tab 栏
├── tests/e2e.cjs                  Playwright 端到端验收（33 项断言）
└── screenshots/                   截图与视频产物
```

### 分层原则

```
routes  →  services  →  repositories  →  db
（HTTP）    （业务）      （数据访问）    （存储）
```

- **routes** 只做参数校验、调用服务、组装响应，不含业务逻辑
- **services** 承载业务规则与外部依赖编排，不直接写 SQL
- **repositories** 唯一接触 SQL 的地方，可整体替换为 Postgres 实现
- **db** 负责连接、迁移、事务，不含业务语义

---

## 核心能力

### 1. 真实 LLM 生成（多 Provider 自动降级）

Provider 降级链按配置顺序尝试，前一个彻底失败才落到下一个：

```
zhipu → siliconflow → deepseek → ollama
```

每个 Provider 具备：**超时控制 → 指数退避重试 → 熔断器（连续失败 3 次打开，冷却 60s）→ 总时间预算（120s 封顶）**。

任一环节失败，系统降级到内置模板路径，**绝不返回空白星图**。

### 2. 双层质量保障

```
LLM 输出 → Zod Schema 校验 → 质量闸门 → 修复 → 降级
```

- **Schema 校验**：节点数、链接协议（仅 https）、辩论结构、要点数量
- **质量闸门**：辩论解析需 ≥ 120 字、要点需 ≥ 10 字，不达标则**带具体反馈重试一次**
- **结构修复**：模型漏字段时不丢弃整份输出，而是用节点要点兜底补齐 debate / links

### 3. 流式生成（SSE）

实测智谱生成一条星图需 30–70 秒。流式接口把黑屏等待变成可感知进度：

```
POST /api/starmaps/generate/stream   →  text/event-stream
  { type: 'status',  stage, message }     阶段：检索 / 规划
  { type: 'progress', chars }             已生成字符数
  { type: 'result',  data }               完整星图
  { type: 'error',   code, message }
```

客户端断开时通过 `AbortSignal` 中断服务端请求，不做无用功。

### 4. 身份与持久化

- 首访自动生成 `deviceId` + `deviceSecret`（设备凭证，服务端只存哈希）→ 换取 JWT，**无需登录即可使用**
- 可选绑定手机号（演示环境验证码走日志，生产需接短信网关）
- 绑定手机号时 `token_version` 自增，**一次性作废此前所有令牌**
- 所有进度、对话、历史落 SQLite，刷新页面 / 换浏览器均可续玩

### 5. 多轮上下文追问

追问会把「当前节点要点 + 正在辩论的问题 + 用户已选立场 + 历史对话」一起交给模型，回答因此是连贯的，而不是一问一答。

### 6. 个性化推荐与路径延伸

基于已点亮节点生成 3 个不同角度的后续方向（更深入 / 更应用 / 更跨界），每个带知识承接关系说明；点击可即时生成子路径并落库，形成探索网络而非一次性流程。

### 7. 知乎内容接入（可插拔 Provider）

知乎没有公开搜索 API，未登录请求会被风控拦截（实测 HTTP 403）。因此内容层做成两级：

| Provider | 条件 | 行为 |
|---|---|---|
| `ZhihuApiProvider` | 配置 `ZHIHU_COOKIE` | 走官方 `search_v3` 接口实时检索 |
| `SeedCorpusProvider` | 默认 | 内置 16 条精选知乎问题语料，永远可用 |

两者接口一致，实时接口失败自动回落，保证内容层不是单点故障。

---

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查（含 LLM Provider 状态、语料量） |
| POST | `/api/auth/session` | 换取会话令牌（首次调用创建匿名用户） |
| POST | `/api/auth/phone/request-code` | 获取手机绑定验证码 |
| POST | `/api/auth/phone/bind` | 绑定手机号并换发令牌 |
| POST | `/api/starmaps/generate` | 生成星图（同步） |
| POST | `/api/starmaps/generate/stream` | 生成星图（SSE 流式） |
| GET | `/api/journeys` | 探索历史列表 |
| GET | `/api/journeys/:id` | 旅程详情（星图 + 进度） |
| DELETE | `/api/journeys/:id` | 删除旅程 |
| POST | `/api/journeys/:id/nodes/:nodeId/progress` | 更新节点进度并解锁下游 |
| POST | `/api/journeys/:id/nodes/:nodeId/ask` | 向答主追问（带上下文） |
| GET | `/api/journeys/:id/nodes/:nodeId/messages` | 追问历史 |
| POST | `/api/journeys/:id/recommend` | 生成后续推荐 |
| POST | `/api/journeys/:id/extend` | 从推荐延伸出新路径 |
| GET | `/api/content/search?q=` | 知乎内容检索 |

统一响应信封：

```jsonc
// 成功
{ "ok": true, "data": { /* ... */ } }

// 失败
{ "ok": false, "error": { "code": "STARMAP_NOT_FOUND", "message": "……" } }
```

错误码：`BAD_REQUEST` `UNAUTHORIZED` `TOKEN_EXPIRED` `TOKEN_REVOKED` `NOT_FOUND` `ROUTE_NOT_FOUND` `RATE_LIMITED` `LLM_UNAVAILABLE` `UPSTREAM_ERROR` `INTERNAL_ERROR`

---

## 测试

```bash
npm run test:unit     # 后端单元 + 集成测试（31 项）
npm run test:e2e      # Playwright 端到端（36 项断言）
```

后端测试覆盖：JSON 提取容错、Schema 校验、质量闸门、鉴权与设备凭证校验、租户隔离、状态机防跳级、旅程生命周期、删除后不可访问、链接协议校验。

端到端覆盖：手机壳尺寸、Tab 栏、匿名身份、真实 LLM 生成、流式进度、抽屉交互、辩论解析、追问回复、点亮流转、历史持久化、刷新后恢复、断点续玩、推荐生成、路径延伸闭环、零控制台错误。

---

## 配置

所有配置集中在 `backend/.env`，完整清单见 `backend/.env.example`。

**关键项**：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ZHIPU_API_KEY` | 空 | 智谱密钥（默认主用 Provider） |
| `LLM_PROVIDER_CHAIN` | `zhipu,siliconflow,deepseek,ollama` | 降级链顺序 |
| `LLM_TIMEOUT_MS` | 90000 | 单次请求超时 |
| `LLM_TOTAL_BUDGET_MS` | 120000 | 降级链总预算 |
| `JWT_SECRET` | dev 占位值 | **生产必须修改**，否则拒绝启动 |
| `ZHIHU_COOKIE` | 空 | 配置后启用知乎实时检索 |
| `DB_FILE` | `data/starmap.db` | 数据库文件位置 |

---

## 部署

```bash
# 生产构建
npm run build                    # 前端产物在 frontend/dist

# 启动生产服务
cd backend && NODE_ENV=production JWT_SECRET=<随机串> npm start
```

前端产物可由任意静态服务器托管，并把 `/api` 反向代理到后端 3001 端口。

---

## 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 前端 | React 18 + Vite 5 + TypeScript（strict）+ Tailwind v3 | `strict: true`，零类型错误 |
| 图谱 | reactflow v11 | 节点渲染与布局 |
| 动画 | framer-motion | 抽屉滑入、节点状态过渡 |
| 后端 | Node 22 + Express 4 | 分层架构 |
| 存储 | node:sqlite（内置） | 零外部依赖，Repository 抽象便于换 Postgres |
| 校验 | Zod | LLM 输出契约 + API 入参 |
| 鉴权 | jsonwebtoken | JWT + deviceSecret 设备凭证 + token_version 撤销机制 |
| 测试 | node:test + Playwright | 31 项后端 + 36 项 E2E |

---

## 已知边界

- 知乎未登录接口被风控拦截，实时检索需配置登录 Cookie；默认使用内置精选语料
- 智谱 `glm-4-flash` 生成一条星图实测 30–70 秒，已通过 SSE 流式进度缓解等待体验
- 短信通道在演示环境以日志形式签发验证码，生产需接入短信网关
- 限流为单实例内存实现，多实例部署需替换为 Redis

---

*刘看山在星河里等你。*
