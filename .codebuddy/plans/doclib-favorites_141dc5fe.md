---
name: doclib-favorites
overview: 在 hi-buddy-doclib-kit 文档库客户端补齐收藏能力：左侧导航新增「我的收藏」聚合节点，主列表所有文档行支持星标收藏/取消，收藏时间持久化并展示，详情弹窗支持切换收藏。
todos:
  - id: favorites-store
    content: 升级收藏存储为 key 到时间戳的 Map，兼容旧数组并回写
    status: completed
  - id: favorites-list
    content: 主列表所有行增加星标切换，收藏视图显示收藏时间列
    status: completed
    dependencies:
      - favorites-store
  - id: favorites-view
    content: 新增左侧「我的收藏」节点、倒序收藏列表与空状态
    status: completed
    dependencies:
      - favorites-store
  - id: favorites-dialog
    content: 详情弹窗增加星标切换按钮与收藏状态展示
    status: completed
    dependencies:
      - favorites-store
  - id: favorites-style-build
    content: 补充星标样式并重建 client.js bundle
    status: completed
    dependencies:
      - favorites-list
      - favorites-view
      - favorites-dialog
  - id: favorites-test
    content: 扩展 doclib e2e 验证收藏切换与持久化并运行定向测试
    status: completed
    dependencies:
      - favorites-style-build
---

## Product Overview

在现有文档库中加入个人收藏能力，让用户能标记常用资料，并在独立视图中集中查看和管理。

## Core Features

- 文档库主列表（最近、工作区、搜索结果）每行名称后提供星标按钮，可收藏/取消收藏；已收藏显示金色星标，未收藏在悬停时显示
- 左侧导航在「最近 / 本地产物」同级新增「我的收藏」节点，集中展示所有收藏文档，按收藏时间倒序
- 「我的收藏」列表表头显示「收藏时间」，其余视图保持原「时间」列
- 收藏状态持久保存，重新打开文档库或刷新页面后仍保留
- 文档详情弹窗内提供星标按钮，可直接收藏/取消，并展示「已收藏/未收藏」状态
- 本地产物视图原有的行内星标与「我的收藏」复选框行为保持不变
- 收藏视图沿用类型筛选、搜索、勾选与批量添加到任务；无收藏时显示引导文案

## 技术栈

- 现有插件客户端：`haiercash/builtin-plugins/hi-buddy-doclib-kit/src/client/index.js`（React 18 `h()` 函数式组件，`window.__ModuleLoader__.load` 模块）
- 样式：`src/client/styles.css`，仅使用 `--dsw-alias-*` 主题变量与 `dsh-dl-` 前缀类名
- 构建：esbuild 脚本 `scripts/build-doclib-client.ts`，`pnpm run build:doclib-client` 生成仓库内 `client.js`；`verify:doclib-client` 校验新鲜度
- 持久化：沿用浏览器 `localStorage`（键 `dsh-doclib-favorites`），索引保持只读，不改 Host HTTP 路由与 `doc-record` 结构
- 测试：Playwright + vitest web lane（`vitest.web.config.ts` 收集 `apps/web/tests/**/*.e2e.ts`）

## 实现方案

### 1. 收藏数据模型（index.js 约 123-135、1067-1079 行）

- 存储格式由 `string[]` 升级为对象映射，key 为文档 key，value 为收藏时间戳；`readFavorites()` 返回 `Map`，读到旧数组时按序赋时间戳并回写迁移结果，解析失败返回空 Map
- 新增 `writeFavorites(map)` 统一写回；`toggleFavorite` 使用 `new Map(current)` 增删并写入 `Date.now()`
- 组件状态 `favorites` 由 `Set` 改为 `Map`；`localGroups`、`localRow` 的 `favorites.has` 调用保持兼容
- 旧收藏项若文档已不在索引中则保留于存储，但视图与计数只使用当前文档树中的 key

### 2. 主列表星标与收藏时间列（documentRow 约 1563-1601 行、表头约 1861-1880 行）

- `documentRow` 名称单元格末尾追加 `.dsh-dl-fav` 星标按钮，`data-on` 绑定收藏状态，`aria-label` 为「收藏 文件名 / 取消收藏 文件名」，点击 `stopPropagation` 后调用 `toggleFavorite`
- 新增 `favoritedView = node === 'favorites' && !isSearching`；该视图表头第四列标签为「收藏时间」，行内时间取 `relativeTime(favorites.get(doc.key))`，其余视图沿用 `updatedAt`
- 搜索结果同样复用 `documentRow`，因此搜索命中行也可收藏

### 3. 「我的收藏」节点与视图（railButton 约 1753-1768 行、body 约 1718-1751 行）

- 新增 `StarIcon` 轮廓星形图标，与 `ClockIcon`/`FolderIcon` 同风格
- 左栏顺序：最近、我的收藏、本地产物、分组；节点 `id='favorites'`，计数为当前文档树中收藏文档数
- 新增 `favoriteDocs` memo：`flattenTree(tree)` 过滤 `favorites.has(doc.key)`，按收藏时间戳倒序；渲染时再叠加 `visible` 类型筛选
- body 增加 `node === 'favorites'` 分支：有数据显示行，无收藏显示引导空状态，有筛选但无匹配显示「当前类型筛选下没有文档。」
- `allDocs`/`visibleKeys` 在全选时纳入当前视图范围：收藏视图仅统计可视收藏文档，避免全选到未显示的行

### 4. 详情弹窗收藏切换（DocumentDialog 约 789-911 行）

- 扩展 props：`favorite`、`onToggleFavorite`
- 卡片头部在关闭按钮前增加 `.dsh-dl-iconbtn` 星标按钮，`data-on` 控制金色态，`aria-label` 为「收藏 / 取消收藏」
- KV 信息追加「收藏：已收藏/未收藏」，与星标共用同一状态源
- 两处调用（主面板约 1893-1899 行、本地产物约 1552-1558 行）传入 `favorites.has(activeDoc.key)` 与切换回调

### 5. 样式（styles.css）

- 扩展现有规则：`.dsh-dl-row:hover .dsh-dl-fav` 与 `.dsh-dl-fav[data-on='true']` 显示；保持金色 `#d99b2b`
- 新增 `.dsh-dl-iconbtn[data-on='true'] { color:#d99b2b; }`；星标按钮设 `flex:none`，避免长文件名挤压
- 复用现有网格列（`28px minmax(0,1fr) 58px minmax(0,112px) 78px 66px`），星标放入名称单元格，不新增表格列，避免布局回归

### 6. 构建与产物

- 修改源码后执行 `pnpm run build:doclib-client` 重新生成 `client.js`（勿手改），再执行 `pnpm run verify:doclib-client`
- e2e 在构建之后运行，确保脚手架加载到新 bundle

## 性能与可靠性

- `favorites` 使用 Map，`has/get` 为 O(1)；`favoriteDocs` 仅在 `tree` 或 `favorites` 变化时排序一次，复杂度 O(n log n)，n 为文档数
- 收藏切换只触发一次状态更新与一次 localStorage 写入；写入失败（容量或隐私模式）保留内存状态，不阻断交互
- 迁移逻辑只读取一次，旧数据回写失败不抛错
- 不新增网络请求，不触碰索引与搜索排序

## 关键实现注意

- 搜索激活时不得显示「收藏时间」列，避免与搜索结果时间语义冲突
- 「我的收藏」为空与「筛选后为空」使用不同文案
- 保持本地产物视图 `starOnly` 复选框与行内星标行为不变；`backToLibrary` 仍重置该复选框
- 收藏状态按 `doc.key` 关联，文件移动导致 key 变化时收藏自然失效（与现有实现一致），不在本次变更处理
- 无批量收藏、无后端同步，符合原型范围

## 目录结构

```
hi-buddy/
├── haiercash/builtin-plugins/hi-buddy-doclib-kit/
│   ├── src/client/index.js    # [MODIFY] 收藏 Map 存储与迁移、toggleFavorite、StarIcon、favoriteDocs memo、documentRow 星标、收藏视图分支、DocumentDialog props 与星标按钮、rail 节点、表头条件
│   ├── src/client/styles.css  # [MODIFY] 主列表行星标显隐、弹窗星标金色态与尺寸约束
│   └── client.js              # [MODIFY] 由 pnpm run build:doclib-client 生成的 IIFE bundle，勿手改
└── apps/web/tests/
    └── doclib-defaults.e2e.ts # [MODIFY] 增加收藏切换、我的收藏节点、收藏时间表头、刷新后持久化、弹窗切换的断言
```

## 关键代码结构

存储契约（`dsh-doclib-favorites`）：

```
{ "docKeyA": 1730000000000, "docKeyB": 1730000123456 }
```

收藏 API 形态：

```
readFavorites(): Map<docKey, number>
writeFavorites(map): void
toggleFavorite(docKey): void  // 有则删，无则写入 Date.now()
```

## 验证

- `pnpm run build:doclib-client` 后 `pnpm run verify:doclib-client`
- 定向 web 测试：`pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/doclib-defaults.e2e.ts`（需先有可用 web 构建产物）
- 手工核对：最近视图星标收藏、我的收藏节点展示与计数、收藏时间列、刷新后保留、详情弹窗切换、本地产物 starOnly 无回归