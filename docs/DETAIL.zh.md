# 本地插件管理器（Local plugin manager）

管理以 `link:` / `file:` 方式安装在当前 profile 里的本地 DSH 插件。它把「git pull → 停用/启用重载」这套手工流程收进设置页一个面板。

## 能做什么

- **发现**：读取 profile 的 `package.json`，列出所有本地依赖；同时扫描配置目录（默认 `/opt/dsh-plugins`），把「目录存在但未安装」也列出来，可一键安装。
- **检查更新**：对每个仍存在的仓库执行 `git fetch`，比较本地与远端提交，显示本地版本、远端版本、落后提交列表。状态包括：已是最新、有更新、本地领先、已分叉、本地有改动、无远程、非 Git 仓库、路径缺失、检查失败。
- **更新**：仅对「有更新」且工作树干净的行执行 `git merge --ff-only`；如果 `package.json` 或锁文件变化且该目录有自己的 `node_modules` / `pnpm-lock.yaml`，会在该目录执行 `pnpm install`（失败则回滚到更新前提交）；随后通过插件管理层停用并重新启用该 bundle，无需重启 DSH。管理器更新自身时先返回结果，再延迟重载自己并提示刷新页面。
- **卸载与清理**：面板不再提供行内卸载，卸载请用 DSH 插件管理（效果相同）。只有依赖指向的目录已不存在时，该行出现「清理条目」，把失效依赖从 profile 摘掉。智能体工具的 `remove` 动作仍保留完整移除能力（含可选的删目录，默认不动目录）。
- **周期检查与自动更新**：检查周期 6 / 12 / 24 小时（默认 6 小时）；「自动更新」开启时，每次周期检查发现可更新项就自动应用。自动更新只处理可快进的干净仓库，`dirty` / `diverged` / `ahead` / 非 Git 一律跳过。
- **智能体工具**：`local_plugin_update` 提供 `list` / `check` / `update` / `install` / `remove`，可在对话里直接让 agent 操作。

## 入口

设置 → 本地插件管理器。

## 兼容性

`engines.dsh` 声明 `>=0.2.2-rc.5`，已在 DSH `0.3.0-rc.1` 上验证：Host 行挂载为 `active`，设置页在 `settings.section` 注册生效，工具的 `list` / `check` 与 `git fetch` 检查流程均正常。插件只用到公开接口——`ctx.pluginManager`（`listBundles`、`listPlugins`、`setBundleEnabled`、`installBundle`、`removeBundle`）、`ctx.connection.fetch.register`、客户端的 `ctx.connection.rpc.call` 与 `settings.section` 槽位——本次版本没有移除或改名它们。

## 限制

- 只处理 GitHub 仓库地址；私有仓库需要本机 Git 凭据，管理器不管理凭据。
- 只做快进更新，不做 merge / rebase / 强制覆盖。
- 只支持包根目录的插件，不支持 monorepo 子路径与 Git 子模块。
- 更新后若浏览器端代码有变化，需要刷新页面才生效；Host 端由重载处理。
- 删除目录不可恢复，且仅允许扫描根下的直接子目录。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `directories` | `['/opt/dsh-plugins']` | 扫描目录，同时作为安装/删除白名单 |
| `gitTimeoutMs` | `30000` | 单条 git 命令超时 |
| `installTimeoutMs` | `180000` | pnpm install 超时 |
| `checkConcurrency` | `3` | 检查并发 |
| `runPnpmInstall` | `true` | 依赖变化时自动安装 |
| `autoRollback` | `true` | 安装失败回滚提交 |

「走代理」开关控制检查与更新是否先走代理：代理失败（超时/TLS/连接被拒）时自动用直连重试一次，并在行内注明「代理不可用，本次已改走直连」。代理独立一行：协议（直接连接 / http / https / socks5）+ 服务器 + 端口，无单独开关；选「直接连接」即关闭代理。服务器占位与默认值为 `127.0.0.1`，端口占位与默认值为 `7890`。两者都允许留空：留空时显示灰字占位、实际按默认值使用；服务器填错会自动纠正为 `127.0.0.1`，端口填错则清空回落到灰字 7890，都不弹错误提示。下拉统一为自绘菜单样式。

面板里的「自动更新」「检查周期」「走代理」与代理地址存在 `<DSH_HOME>/integrations/dsh-local-plugin-manager/settings.json`，即时生效。
