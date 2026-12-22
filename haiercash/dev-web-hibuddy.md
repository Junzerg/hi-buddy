# Runbook: dev:web --hibuddy（Web 端 hiBuddyLogin 开发/自测）

适用：需要在浏览器 Web Host 上跑 hi-buddy 登录流（`deepseek-account` 的 `hiBuddyLogin: true`）、connector kit 或账号页联调的同事。桌面打包版不适用本手册（桌面走 electron 启动链，登录路径不同）。

## 一句话启动

```
pnpm run dev:web --hibuddy
```

二次启动（复用上次产物树，省掉几分钟的 `build:artifacts`）：

```
pnpm run dev:web --hibuddy --skip-build
```

`--skip-build` 要求之前跑过一次完整 `build` 或 `build:artifacts`；watcher 全是增量的，不会自举缺失的产物树。

## 前置条件

- 依赖已安装（`pnpm install` 成功过；若见 `ERR_PNPM_PATCH_FAILED` 是 install 被截断留下的残缺 virtual store，重跑一次 install 即自愈）。
- **兄弟仓库 `../hi-buddy-kit-packages` 已 checkout 与本仓库匹配的分支，且 kit 开发依赖已安装**。`--hibuddy` 会链接 5 个 kit（标准 3 个 + `hi-buddy-connector-kit` + `hi-buddy-account-platform`），每次启动都对每个 kit 跑一次 `pnpm run build`；kit 仓库缺失或分支不对会报 `local-kits: cannot read ... Check out the matching hi-buddy-kit-packages branch`。
- hibuddy-server 可达。启动时脚本会探测 `<endpoint>/v1/connectors`（8s 超时），默认端点是 `https://ai-mate-hibuddy.haierxj.cn`。要指向本地/其他部署，设环境变量：
  ```
  HIBUDDY_ENDPOINT=http://127.0.0.1:18881   # 本地 server: cd ../hi-buddy-kit-packages/hibuddy-server && npm run dev
  ```

## `--hibuddy` 帮你做了什么

- 以 `hi-buddy` 登录模式生成一份隔离的 Web profile，`DSH_HOME` 固定为 `.artifacts/local-kits-hi-buddy/home`（不动真实用户 home，release pin 也不受影响）。profile 配置在 `home/profiles/web/cordis.patch.yml`，关键字段：
  - `deepseek-account.hiBuddyLogin: true`（登录委托给 `hi-buddy-account-platform` kit）
  - `hi-buddy-account-platform.endpoint` / `hi-buddy-connector-kit.apiBaseUrl` = hibuddy-server 地址
  - 该 profile 的配置与禁用行在多次启动间保留，手工改过会被记住
- **Web 地址固定为 `127.0.0.1:3080`**（登录回调依赖），因此 `--hibuddy` 与 `--no-serve`、`--host/--port` 覆盖互斥；`--haier` 与 `--hibuddy` 也互斥。
- 启动顺序：`build:artifacts`（除非 `--skip-build`）→ 三个 watcher（tsc 类型 emit、tsdown bundle、vite build）→ `dsh web` 起服。全部就绪后终端打印一行：

  ```
  dsh web: http://127.0.0.1:3080/?token=<...>
  ```

  **token 每次重启都换新，旧链接作废**；默认自动打开浏览器，加 `--no-open` 可关。

## 日常开发循环

- watcher 常驻：改 client 侧源码会自动重建并触发页面 reload，不需要重启 dev:web。
- watcher 缺了不会报错，只会"改了没反应"（页面一直显示旧产物）——任何 stage 自己退出时脚本会带退出码 1 停掉其余 stage，看到 `dev-web: <stage> exited` 就重启。
- 改了 kit 包或共享源码后如需重建 local kits，按提示重跑 `pnpm run prepare:local-kits`（host 侧 watcher 不受影响）。
- 网络挂载盘（weka 等）收不到 inotify 事件时用 `--poll`（或 `dev:web:poll`），否则源码改动永远不被看到。
- **不要与 `pnpm run build` / `build:artifacts` 并行跑**：写同一批 `lib/` 与 `apps/web/dist` 树。

## 停止与重启

- 正常停止：在启动终端 **Ctrl+C**（信号直达整个进程组）；SIGTERM 由脚本转发一次。退出码：130 = SIGINT，0 = SIGTERM，1 = 有 stage 自行退出。
- Windows 下重启前建议核对一遍（watcher 偶尔残留为孤儿进程，占 CPU/占 3080）：
  1. `tasklist | findstr node.exe` —— 应无残留 node 进程；
  2. `netstat -ano | findstr :3080` —— 应无 LISTEN。
  有残留就 `taskkill /PID <pid> /T /F` 逐个清掉再重启。
- 重启后 URL/token 已换新，重新用终端里打印的那行。

## 快速故障排查

| 现象 | 处理 |
| --- | --- |
| 启动即报 `hibuddy-server is not reachable at ...` | 网络不通或端点错；核对 HIBUDDY_ENDPOINT，或本地起 hibuddy-server |
| 启动即报 `local-kits: cannot read ...package.json` | kit 仓库未 checkout 或分支不匹配；按报错提示对齐 `../hi-buddy-kit-packages` 分支 |
| kit 构建阶段失败 | kit 依赖未装全；在 `../hi-buddy-kit-packages` 对应 kit 目录跑 `pnpm install` |
| 3080 端口被占 | 上节"停止与重启"清孤儿进程 |
| `--skip-build` 后页面空白/旧产物 | 产物树缺失或被并行 build 破坏；去掉 `--skip-build` 完整重建一次 |
| 改源码没反应 | watcher 挂了（看终端有无 `exited` 行）或网络盘没开 `--poll` |
| 登录页报 account 错误 | 确认是经 `--hibuddy` 启动（看日志 `local kits use isolated DSH_HOME=...local-kits-hi-buddy...`），而不是裸 `dev:web`/`--kits` |

## 相关文档

- `scripts/dev-web.ts` 头部注释：stages、shutdown 语义、`--poll` 的必要性的权威说明。
- `haiercash/haier-simulator/profile.ts`：`--haier`/`--hibuddy` 的 profile 生成与端点探测实现。
- `docs/development.md`：通用 dev 循环与 `--kits` 模式（不含 hiBuddyLogin 接线）。
