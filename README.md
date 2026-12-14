# 本地插件管理器

管理当前 profile 中以 `link:` / `file:` 安装的本地 DSH 插件：检查 Git 远端、一键快进更新并重载、按周期自动检查（可选自动更新），以及安装扫描到的已有目录；卸载仍走 DSH 插件管理，面板只为「路径缺失」提供清理。全程不需要每次粘贴仓库地址。

## 安装

```sh
# 以本地目录链接安装（开发目录即安装目录）
dsh plugin install /opt/dsh-plugins/dsh-local-plugin-manager
```

或在 DSH 的插件管理里对该绝对路径执行 `install_bundle`。

安装后在 **设置 → 本地插件管理器** 打开面板。

## 兼容性

适配 `engines.dsh` 声明的 `>=0.2.2-rc.5`；已在 DSH `0.3.0-rc.1` 上验证：Host 行正常挂载（`plugin_manager` 显示 `active`），设置页在 `settings.section` 注册生效，`local_plugin_update` 的 `list` / `check` 与 `git fetch` 检查流程均正常。插件只依赖公开接口（`ctx.pluginManager` 的 `listBundles` / `listPlugins` / `setBundleEnabled` / `installBundle` / `removeBundle`、`ctx.connection.fetch.register`、客户端 `ctx.connection.rpc.call`、`settings.section` 槽位），不触达本次版本移除或改名的表面。

## 使用

| 操作 | 说明 |
|---|---|
| 立即检查 | 对所有已安装的本地插件执行 `git fetch`，刷新版本与可更新状态 |
| 更新 | 对单行执行快进更新并重载该 bundle |
| 全部更新 | 串行更新所有「有更新」的行 |
| 自动更新 | 开关；开启后周期检查发现可更新项自动应用（仅快进、跳过本地改动与分叉） |
| 检查周期 | 6 / 12 / 24 小时（默认 6 小时） |
| 代理 | 协议（直接连接 / http / https / socks5）+ 服务器 + 端口，独立一行；服务器默认/占位 `127.0.0.1`、端口占位 `7890`，两者允许留空（留空即按默认值），格式不对时失焦自动纠正；选「直接连接」即关闭代理，选协议即开启。走代理时检查与更新先走代理，连不上自动回退直连 |
| 安装 | 对「目录已存在但未安装」的行直接安装 |
| 清理条目 | 仅对「路径缺失」的行出现：把失效依赖从 profile 摘掉 |

对话里也可以让 agent 调用工具 `local_plugin_update`：

```
action=list
action=check
action=update name=@local/dsh-siyuan-mcp
action=update all=true
action=install dir=/opt/dsh-plugins/dsh-xxx
action=remove name=dsh-xxx
```

## 配置

行配置（`cordis.patch.yml`，可被 profile 覆盖）：

| 键 | 默认 | 说明 |
|---|---|---|
| `directories` | `['/opt/dsh-plugins']` | 扫描目录，同时是安装/删除白名单 |
| `gitTimeoutMs` | `30000` | 单条 git 命令超时（毫秒） |
| `installTimeoutMs` | `180000` | `pnpm install` 超时（毫秒） |
| `checkConcurrency` | `3` | 检查并发仓库数 |
| `runPnpmInstall` | `true` | 依赖/锁文件变化时在插件目录执行 `pnpm install` |
| `autoRollback` | `true` | 依赖安装失败时回滚到更新前提交 |

面板偏好存于 `<DSH_HOME>/integrations/dsh-local-plugin-manager/settings.json`：

```json
{
  "autoUpdate": false,
  "checkIntervalMinutes": 360,
  "useProxy": false,
  "proxyProtocol": "http",
  "proxyHost": "127.0.0.1",
  "proxyPort": 7890
}
```

## 自测

```sh
node scripts/self-test.mjs
```

在 `/tmp` 建裸远端与工作副本，覆盖检查、快进、脏工作树、领先、分叉、发现与偏好校验，不会接触真实 profile 或插件目录。

## 限制

- 只接受 `github.com` 仓库地址；私有仓库依赖本机 Git 凭据。
- 只做快进更新，不做 merge / rebase / 强制覆盖。
- 只支持包根目录插件，不支持 monorepo 子路径、Git 子模块。
- 浏览器端代码更新后需刷新页面；删除目录不可恢复。

## UI 规则

- 所有下拉使用自绘菜单（`menuDropdown`）：胶囊触发按钮 + 右箭头，圆角菜单，选中项高亮并在右侧显示 `✓`；不使用原生 `<select>`。
- 控件行默认允许换行；需要单行时用 `lpm-controls inline`，横向溢出可滚动。

## 许可

MIT
