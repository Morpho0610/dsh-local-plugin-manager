/**
 * Browser half of 本地插件管理器: the settings page that lists linked local
 * plugins, checks them against their Git remotes, updates them with one click,
 * and adds or removes them without editing the profile by hand.
 *
 * Every read and write goes through the authenticated `/api` RPC carrier, so the
 * Host's browser authentication and Host/Origin fence run before our handler.
 * Long work runs as a Host-side operation; this page polls `opStatus` instead of
 * holding one request open.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-local-plugin-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dshLocalPluginManager'
    const RPC_ENDPOINT = 'dsh-local-plugin-manager/rpc'
    /** Bumped whenever the page needs a fresh browser bundle; visible in the footer. */
    const BUILD = 9
    try { console.info('[local-plugin-manager] client bundle loaded, build', BUILD) } catch {}

    const CSS = `
      .lpm-page{font-family:"Source Han Sans SC","Source Han Sans CN","Noto Sans CJK SC","Noto Sans SC","思源黑体","PingFang SC","Microsoft YaHei",var(--dsw-font-family, sans-serif),sans-serif;display:flex;flex-direction:column;gap:16px;padding:4px 0;font-size:13px;color:var(--dsw-alias-label-primary)}
      .lpm-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;display:flex;flex-direction:column;gap:12px}
      .lpm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
      .lpm-title{font-size:16px;font-weight:600;margin:0}
      .lpm-hint{margin:2px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.6}
      .lpm-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-top:1px solid var(--dsw-alias-border-l1);padding-top:12px}
      .lpm-controls.proxy{padding-top:10px;gap:8px 14px}
      .lpm-control{display:flex;align-items:center;gap:8px}
      .lpm-control-label{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
      .lpm-dd{position:relative;flex:none}
      .lpm-dd-trigger{font-family:inherit;display:flex;align-items:center;justify-content:space-between;gap:8px;width:118px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:5px 10px;font-size:13px;cursor:pointer}
      .lpm-dd-trigger:disabled{opacity:.5;cursor:default}
      .lpm-dd-value{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .lpm-dd-caret{flex:none;font-size:10px;line-height:1;color:var(--dsw-alias-label-secondary)}
      .lpm-dd-menu{position:absolute;z-index:40;top:calc(100% + 6px);left:0;min-width:132px;margin:0;padding:6px;list-style:none;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.16)}
      .lpm-dd-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 10px;border-radius:8px;font-size:13px;cursor:pointer;color:var(--dsw-alias-label-primary);white-space:nowrap}
      .lpm-dd-item:hover{background:var(--dsw-alias-bg-layer-2)}
      .lpm-dd-item.selected{color:var(--dsw-alias-brand-primary);font-weight:600}
      .lpm-dd-check{font-size:12px}
      .lpm-input{font-family:inherit;width:138px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:5px 8px;font-size:12px;outline:none}
      .lpm-input:focus{border-color:var(--dsw-alias-brand-primary)}
      .lpm-input:disabled{opacity:.55}
      .lpm-input.port{width:64px}
      .lpm-btn{font-family:inherit;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:6px 12px;font-size:13px;cursor:pointer;white-space:nowrap}
      .lpm-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}
      .lpm-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground);font-weight:600}
      .lpm-btn.danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
      .lpm-btn.small{padding:3px 9px;font-size:12px;border-radius:7px}
      .lpm-btn:disabled{opacity:.5;cursor:default}
      .lpm-switch{position:relative;width:38px;height:22px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);cursor:pointer;padding:0;flex:none}
      .lpm-switch.on{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
      .lpm-switch-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-secondary);transition:left .12s ease;box-shadow:0 1px 3px rgba(0,0,0,.25)}
      .lpm-switch.on .lpm-switch-knob{left:18px;background:var(--dsw-alias-label-primary-foreground)}
      .lpm-rows{display:flex;flex-direction:column;gap:8px}
      .lpm-row{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);padding:10px 12px;display:flex;flex-direction:column;gap:8px}
      .lpm-row-main{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
      .lpm-row-name{font-weight:600;font-size:13px}
      .lpm-row-ver{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--dsw-alias-label-secondary)}
      .lpm-row-dir{font-size:11px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 220px;min-width:0}
      .lpm-row-actions{margin-left:auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
      .lpm-badge{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap}
      .lpm-badge.update{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
      .lpm-badge.warn{color:var(--dsw-alias-state-warning-primary);border-color:var(--dsw-alias-state-warning-primary)}
      .lpm-badge.err{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
      .lpm-badge.muted{opacity:.75}
      .lpm-commits{margin:0;padding:6px 0 0 0;list-style:none;display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--dsw-alias-label-secondary);border-top:1px dashed var(--dsw-alias-border-l1)}
      .lpm-commits code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-primary);opacity:.85;margin-right:6px}
      .lpm-empty{padding:18px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12px}
      .lpm-progress{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:10px 12px;display:flex;flex-direction:column;gap:6px}
      .lpm-bar{height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
      .lpm-bar-fill{height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s ease}
      .lpm-notice{font-size:12px;line-height:1.6;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1)}
      .lpm-notice.ok{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
      .lpm-notice.error{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
      .lpm-results{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px;font-size:12px}
      .lpm-input{font-family:inherit;flex:1 1 320px;min-width:0;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:6px 10px;font-size:13px;outline:none}
      .lpm-input:focus{border-color:var(--dsw-alias-brand-primary)}
      .lpm-link{color:var(--dsw-alias-brand-primary);text-decoration:none;font-size:11px}
      .lpm-link:hover{text-decoration:underline}
      .lpm-overlay{position:fixed;inset:0;background:rgba(0,0,0,.38);display:flex;align-items:center;justify-content:center;z-index:1000;padding:24px}
      .lpm-dialog{width:min(460px,100%);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:12px;box-shadow:0 18px 48px rgba(0,0,0,.28)}
      .lpm-dialog-title{font-size:15px;font-weight:600;margin:0}
      .lpm-dialog-text{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);margin:0}
      .lpm-dialog-actions{display:flex;justify-content:flex-end;gap:8px}
      .lpm-check{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:1.5}
      .lpm-check input{margin-top:2px}
    `

    const DICT = {
      zh: {
        title: '本地插件管理器',
        intro: '管理 /opt 下的本地插件：检查 Git 远端、一键更新并重载。',
        autoUpdate: '自动更新',
        autoUpdateHint: '开启后按周期检查并自动应用可更新项（仅快进，跳过本地改动与分叉）',
        interval: '检查周期',
        intervalOff: '关闭定时检查',
        intervalUnit: '分钟',
        hourUnit: '小时',
        proxy: '代理',
        proxyHint: '开启后检查与更新先走代理；代理连不上时自动回退直连。',
        proxyProtocol: '协议',
        proxyDirect: '直接连接',
        proxyHost: '服务器',
        proxyPort: '端口',
        proxyHostPlaceholder: '127.0.0.1',
        proxyApplied: '代理已保存',
        proxyFallbackNote: '代理不可用，本次已改走直连',
        viaProxy: '经代理',
        retry: '重试',
        checkNow: '立即检查',
        updateAll: '全部更新',
        updateTo: '更新到 v{version}',
        noUpdates: '没有可更新项，所有插件都是最新',
        summary: '共 {total} 个本地插件 · 可更新 {updatable} 个',
        rescan: '重新扫描',
        lastCheck: '上次检查',
        never: '从未',
        autoRun: '上次自动运行',
        updatedCount: '更新 {n} 个',
        noRows: '没有发现本地插件。把插件目录放到扫描目录后点「立即检查」。',
        loading: '加载中…',
        loadFailed: '加载失败',
        update: '更新',
        install: '安装',
        remove: '移除',
        cleanup: '清理条目',
        commits: '落后提交',
        showCommits: '查看提交',
        hideCommits: '收起提交',
        repo: '仓库',
        opCheck: '检查更新',
        opUpdate: '更新插件',
        opAdd: '克隆并安装',
        opInstall: '安装插件',
        opRemove: '移除插件',
        running: '正在{kind}：{done}/{total} {current}',
        done: '{kind}完成',
        failedOp: '{kind}失败：{error}',
        refreshNote: '客户端代码有变化时需刷新页面生效。',
        selfNote: '管理器自身已更新，页面即将刷新。',
        confirmTitle: '移除插件',
        cleanupTitle: '清理条目',
        confirmText: '将从 profile 中移除「{name}」并停用。默认保留 /opt 下的目录，可以随时重新安装。',
        cleanupText: '依赖「{name}」指向的目录已不存在，清理后该条目会从 profile 中移除。',
        confirmDelete: '同时删除本地目录（不可恢复）',
        confirmDeleteWarn: '该目录会被永久删除；有未提交改动时管理器会拒绝删除。',
        confirmButton: '确认移除',
        cancel: '取消',
        prefsSaved: '设置已保存',
        statusUnknown: '未检查',
        statusChecking: '检查中…',
        statusUpToDate: '已是最新',
        statusUpdate: '有更新',
        statusAhead: '本地领先',
        statusDiverged: '已分叉',
        statusDirty: '本地有改动',
        statusDetached: '分离 HEAD',
        statusNoRemote: '无远程',
        statusNoGit: '非 Git 仓库',
        statusNotInstalled: '未安装',
        statusMissing: '路径缺失',
        statusError: '检查失败',
        noGitHint: '该目录没有 Git 仓库，无法自动更新；可移除或手动维护。',
        missingHint: '依赖指向的目录不存在，可清理该条目。',
      },
      en: {
        title: 'Local plugin manager',
        intro: 'Manage the local plugins under /opt: check their Git remotes, update and reload in one click.',
        autoUpdate: 'Auto update',
        autoUpdateHint: 'When on, the periodic check also applies available updates (fast-forward only; dirty or diverged repos are skipped).',
        interval: 'Check interval',
        intervalOff: 'Disable periodic checks',
        intervalUnit: 'min',
        hourUnit: 'h',
        proxy: 'Proxy',
        proxyHint: 'When on, checks and updates try the proxy first and fall back to a direct connection.',
        proxyProtocol: 'Protocol',
        proxyDirect: 'Direct',
        proxyHost: 'Server',
        proxyPort: 'Port',
        proxyHostPlaceholder: '127.0.0.1',
        proxyApplied: 'Proxy saved',
        proxyFallbackNote: 'The proxy was unreachable; this run used a direct connection',
        viaProxy: 'via proxy',
        retry: 'Retry',
        checkNow: 'Check now',
        updateAll: 'Update all',
        updateTo: 'Update to v{version}',
        noUpdates: 'Nothing to update; every plugin is current',
        summary: '{total} local plugins · {updatable} updatable',
        rescan: 'Rescan',
        lastCheck: 'Last check',
        never: 'never',
        autoRun: 'Last automatic run',
        updatedCount: '{n} updated',
        noRows: 'No local plugins found. Put a plugin directory under a scan root and press Check now.',
        loading: 'Loading…',
        loadFailed: 'Failed to load',
        update: 'Update',
        install: 'Install',
        remove: 'Remove',
        cleanup: 'Clean up entry',
        commits: 'Pending commits',
        showCommits: 'Show commits',
        hideCommits: 'Hide commits',
        repo: 'Repository',
        opCheck: 'Checking updates',
        opUpdate: 'Updating plugins',
        opAdd: 'Cloning and installing',
        opInstall: 'Installing plugin',
        opRemove: 'Removing plugin',
        running: '{kind}: {done}/{total} {current}',
        done: '{kind} finished',
        failedOp: '{kind} failed: {error}',
        refreshNote: 'Refresh the page when client-side code changed.',
        selfNote: 'The manager itself was updated; the page is about to refresh.',
        confirmTitle: 'Remove plugin',
        cleanupTitle: 'Clean up entry',
        confirmText: 'Removes "{name}" from the profile and disables it. The directory under /opt is kept by default, so it can be reinstalled later.',
        cleanupText: 'The directory "{name}" points at is gone; cleaning up removes the entry from the profile.',
        confirmDelete: 'Also delete the local directory (irreversible)',
        confirmDeleteWarn: 'The directory is permanently deleted; the manager refuses when it has uncommitted changes.',
        confirmButton: 'Remove',
        cancel: 'Cancel',
        prefsSaved: 'Settings saved',
        statusUnknown: 'Not checked',
        statusChecking: 'Checking…',
        statusUpToDate: 'Up to date',
        statusUpdate: 'Update available',
        statusAhead: 'Local commits ahead',
        statusDiverged: 'Diverged',
        statusDirty: 'Local changes',
        statusDetached: 'Detached HEAD',
        statusNoRemote: 'No remote',
        statusNoGit: 'Not a Git repo',
        statusNotInstalled: 'Not installed',
        statusMissing: 'Path missing',
        statusError: 'Check failed',
        noGitHint: 'This directory has no Git repository, so it cannot be updated automatically; remove it or maintain it by hand.',
        missingHint: 'The directory the dependency points at is gone; clean up the entry.',
      },
    }

    /** Empty host is allowed; a malformed one becomes 127.0.0.1. */
    function normalizeHostField(value) {
      const host = typeof value === 'string' ? value.trim() : ''
      if (host === '') return ''
      if (/^[A-Za-z0-9_.:-]+$/.test(host)) {
        if (host.includes(':')) return host
        if (/^[0-9.]+$/.test(host)) {
          const parts = host.split('.')
          if (parts.length === 4 && parts.every(part => part !== '' && Number(part) <= 255)) return host
          return '127.0.0.1'
        }
        return host
      }
      return '127.0.0.1'
    }

    /** Empty or malformed port means "use 7890": null, shown as the grey placeholder. */
    function normalizePortField(value) {
      const text = String(value ?? '').trim()
      if (text === '') return null
      const port = Number.parseInt(text, 10)
      return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
    }

    /** Label for one periodic-check choice, shown in hours. */
    function intervalLabel(t, minutes) {
      return minutes % 60 === 0 ? `${minutes / 60} ${t('hourUnit')}` : `${minutes} ${t('intervalUnit')}`
    }

    /** Badge text and tone for one row status. */
    function badgeFor(t, row) {
      const map = {
        unknown: ['statusUnknown', 'muted'],
        'up-to-date': ['statusUpToDate', ''],
        'update-available': ['statusUpdate', 'update'],
        ahead: ['statusAhead', 'muted'],
        diverged: ['statusDiverged', 'warn'],
        dirty: ['statusDirty', 'warn'],
        detached: ['statusDetached', 'warn'],
        'no-remote': ['statusNoRemote', 'warn'],
        'no-git': ['statusNoGit', 'warn'],
        'not-installed': ['statusNotInstalled', 'warn'],
        'missing-path': ['statusMissing', 'err'],
        error: ['statusError', 'err'],
      }
      const entry = map[row.status] ?? ['statusUnknown', 'muted']
      return { label: t(entry[0]), tone: entry[1] }
    }

    /** Call one RPC method and unwrap the Host value. */
    async function callRpc(ctx, method, payload) {
      const result = await ctx.connection.rpc.call('/api', RPC_ENDPOINT, { method, payload })
      if (result === null || typeof result !== 'object' || result.ok !== true) {
        const message = result?.error?.message
        throw new Error(typeof message === 'string' && message !== '' ? message : 'Host 拒绝了请求')
      }
      return result.value
    }

    /** Format a timestamp for display; empty for "never". */
    function formatTime(t, value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return t('never')
      try {
        return new Date(value).toLocaleString('zh-CN', { hour12: false })
      } catch {
        return String(value)
      }
    }

    /** Version transition text for one row. */
    function versionText(row) {
      const local = typeof row.localVersion === 'string' ? row.localVersion : ''
      const remote = typeof row.remoteVersion === 'string' ? row.remoteVersion : ''
      const from = local !== '' ? `v${local}` : 'v?'
      if (remote === '' || `v${remote}` === from) return from
      return `${from} → v${remote}`
    }

    /**
     * One dropdown that follows the panel's dropdown rule: a pill trigger with a
     * caret, and a rounded menu whose selected row is tinted and carries a check.
     * Native <select> is not used anywhere in this page.
     * @param {object} props - open state, ref, current label, options and select handler.
     * @returns {object} a React element.
     */
    function menuDropdown(props) {
      const width = Number.isFinite(props.width) ? props.width : 118
      return h('div', { className: 'lpm-dd', ref: props.nodeRef },
        h('button', {
          type: 'button',
          className: 'lpm-dd-trigger',
          style: { width },
          disabled: props.disabled === true,
          'aria-haspopup': 'listbox',
          'aria-expanded': props.open === true,
          onClick: props.onToggle,
        },
          h('span', { className: 'lpm-dd-value' }, props.label),
          h('span', { className: 'lpm-dd-caret' }, '▾')),
        props.open === true
          ? h('ul', { className: 'lpm-dd-menu', role: 'listbox', style: { minWidth: Math.max(132, width) } },
            props.options.map(option => h('li', {
              key: String(option.value),
              role: 'option',
              'aria-selected': option.value === props.value,
              className: `lpm-dd-item${option.value === props.value ? ' selected' : ''}`,
              onClick: () => props.onSelect(option.value),
            },
              h('span', null, option.label),
              option.value === props.value ? h('span', { className: 'lpm-dd-check' }, '✓') : null)))
          : null)
    }

    /** One status badge. */
    function Badge({ t, row, checking }) {
      if (checking && row.status === 'unknown') {
        return h('span', { className: 'lpm-badge muted' }, t('statusChecking'))
      }
      const badge = badgeFor(t, row)
      return h('span', { className: `lpm-badge ${badge.tone}`.trim() }, badge.label)
    }

    /** An accessible toggle switch. */
    function Switch({ checked, disabled, onChange, label }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        className: `lpm-switch${checked ? ' on' : ''}`,
        disabled,
        onClick: () => onChange(!checked),
      }, h('span', { className: 'lpm-switch-knob' }))
    }

    /** The management page. */
    function ManagerPage({ ctx, t }) {
      const [phase, setPhase] = React.useState('loading')
      const [error, setError] = React.useState(null)
      const [rows, setRows] = React.useState([])
      const [prefs, setPrefs] = React.useState({ autoUpdate: false, checkIntervalMinutes: 360 })
      const [intervals, setIntervals] = React.useState([360, 720, 1440])
      const [lastCheckAt, setLastCheckAt] = React.useState(null)
      const [lastAutoRun, setLastAutoRun] = React.useState(null)
      const [op, setOp] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [expanded, setExpanded] = React.useState({})
      const [confirm, setConfirm] = React.useState(null)
      const [deleteDir, setDeleteDir] = React.useState(false)
      const [ddOpen, setDdOpen] = React.useState(false)
      const [pdOpen, setPdOpen] = React.useState(false)
      const [proxyProtocols, setProxyProtocols] = React.useState(['http', 'https', 'socks5'])
      const [proxyHostDraft, setProxyHostDraft] = React.useState('')
      const [proxyPortDraft, setProxyPortDraft] = React.useState('')
      const ddRef = React.useRef(null)
      const pdRef = React.useRef(null)
      const autoChecked = React.useRef(false)
      const pollRef = React.useRef(null)

      const stopPolling = () => {
        if (pollRef.current !== null) {
          clearInterval(pollRef.current)
          pollRef.current = null
        }
      }

      React.useEffect(() => stopPolling, [])

      React.useEffect(() => {
        if (!ddOpen && !pdOpen) return undefined
        const onDown = event => {
          if (ddRef.current !== null && !ddRef.current.contains(event.target)) setDdOpen(false)
          if (pdRef.current !== null && !pdRef.current.contains(event.target)) setPdOpen(false)
        }
        const onKey = event => {
          if (event.key !== 'Escape') return
          setDdOpen(false)
          setPdOpen(false)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [ddOpen, pdOpen])

      const load = React.useCallback(async () => {
        try {
          const value = await callRpc(ctx, 'describe')
          setRows(Array.isArray(value.rows) ? value.rows : [])
          setPrefs(value.prefs ?? { autoUpdate: false, checkIntervalMinutes: 360 })
          setProxyHostDraft(value.prefs?.proxyHost ?? '')
          setProxyPortDraft(value.prefs?.proxyPort === null || value.prefs?.proxyPort === undefined ? '' : String(value.prefs.proxyPort))
          setProxyProtocols(Array.isArray(value.proxyProtocols) ? value.proxyProtocols : ['http', 'https', 'socks5'])
          setIntervals(Array.isArray(value.intervals) ? value.intervals : [360, 720, 1440])
          setLastCheckAt(value.lastCheckAt ?? null)
          setLastAutoRun(value.lastAutoRun ?? null)
          setPhase('ready')
          setError(null)
        } catch (failure) {
          setPhase('error')
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      }, [ctx])

      React.useEffect(() => { void load() }, [load])

      // A freshly opened panel has no statuses yet; run one check so rows are not all "未检查".
      React.useEffect(() => {
        if (phase !== 'ready' || lastCheckAt !== null || op !== null || autoChecked.current) return
        autoChecked.current = true
        void start('startCheck', {})
      }, [phase, lastCheckAt])

      const kindLabel = kind => {
        const map = { check: 'opCheck', update: 'opUpdate', add: 'opAdd', install: 'opInstall', remove: 'opRemove' }
        return t(map[kind] ?? 'opCheck')
      }

      /** Poll one operation to completion, then refresh the row list. */
      const watch = React.useCallback(opId => {
        stopPolling()
        pollRef.current = setInterval(async () => {
          try {
            const value = await callRpc(ctx, 'opStatus', { opId })
            setOp(value)
            if (Array.isArray(value.rows) && value.rows.length > 0) setRows(value.rows)
            if (value.state === 'done' || value.state === 'failed') {
              stopPolling()
              if (value.state === 'failed') {
                setNotice({ kind: 'error', text: t('failedOp').replace('{kind}', kindLabel(value.kind)).replace('{error}', value.error ?? '') })
              } else if (value.kind === 'update' && Array.isArray(value.results) && value.results.length === 0) {
                setNotice({ kind: 'ok', text: t('noUpdates') })
              } else {
                setNotice({ kind: 'ok', text: t('done').replace('{kind}', kindLabel(value.kind)) })
              }
              await load()
            }
          } catch (failure) {
            stopPolling()
            setNotice({ kind: 'error', text: failure instanceof Error ? failure.message : String(failure) })
          }
        }, 800)
      }, [ctx, load])

      /** Start one operation and begin polling. */
      const start = async (method, payload) => {
        setNotice(null)
        try {
          const value = await callRpc(ctx, method, payload)
          if (typeof value?.opId === 'string') {
            setOp({ id: value.opId, kind: method.replace('start', '').toLowerCase(), state: 'running', progress: { total: 0, done: 0, current: '' }, results: [], rows: [] })
            watch(value.opId)
          }
        } catch (failure) {
          setNotice({ kind: 'error', text: failure instanceof Error ? failure.message : String(failure) })
        }
      }

      const savePrefs = async patch => {
        try {
          const value = await callRpc(ctx, 'savePrefs', patch)
          setPrefs(value.prefs)
          setNotice(null)
        } catch (failure) {
          setNotice({ kind: 'error', text: failure instanceof Error ? failure.message : String(failure) })
        }
      }

      const running = op !== null && (op.state === 'running' || op.state === 'queued')
      const checking = running && op.kind === 'check'
      const disabled = running
      const updateCount = rows.filter(row => row.installed && row.exists && row.status === 'update-available').length

      if (phase === 'loading') {
        return h('div', { className: 'lpm-page' }, h('style', null, CSS), h('div', { className: 'lpm-card' }, t('loading')))
      }
      if (phase === 'error') {
        return h('div', { className: 'lpm-page' }, h('style', null, CSS),
          h('div', { className: 'lpm-card' },
            h('div', { className: 'lpm-title' }, t('title')),
            h('div', { className: 'lpm-notice error' }, `${t('loadFailed')}：${error}`),
            h('div', { className: 'lpm-controls' }, h('button', { className: 'lpm-btn', onClick: () => void load() }, t('retry')))))
      }

      const progress = op?.progress ?? { total: 0, done: 0, current: '' }
      const percent = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0

      return h('div', { className: 'lpm-page' },
        h('style', null, CSS),
        h('div', { className: 'lpm-card' },
          h('div', { className: 'lpm-head' },
            h('div', null,
              h('h3', { className: 'lpm-title' }, t('title')),
              h('p', { className: 'lpm-hint' }, t('intro'))),
            h('div', { className: 'lpm-row-actions' },
              h('button', { className: 'lpm-btn', disabled, onClick: () => void start('startCheck', {}) }, t('checkNow')),
              h('button', { className: 'lpm-btn primary', disabled, title: updateCount === 0 ? t('noUpdates') : '', onClick: () => void start('startUpdate', { all: true }) }, `${t('updateAll')}${updateCount > 0 ? ` (${updateCount})` : ''}`))),
          h('div', { className: 'lpm-controls' },
            h('div', { className: 'lpm-control' },
              h('span', { className: 'lpm-control-label' }, t('autoUpdate')),
              h(Switch, {
                checked: prefs.autoUpdate === true,
                disabled,
                label: t('autoUpdate'),
                onChange: value => void savePrefs({ autoUpdate: value }),
              })),
            h('div', { className: 'lpm-control' },
              h('span', { className: 'lpm-control-label' }, t('interval')),
              menuDropdown({
                nodeRef: ddRef,
                open: ddOpen,
                disabled,
                width: 118,
                label: intervalLabel(t, prefs.checkIntervalMinutes),
                value: prefs.checkIntervalMinutes,
                options: intervals.map(minutes => ({ value: minutes, label: intervalLabel(t, minutes) })),
                onToggle: () => setDdOpen(open => !open),
                onSelect: value => {
                  setDdOpen(false)
                  void savePrefs({ checkIntervalMinutes: value })
                },
              })),
            h('div', { className: 'lpm-control' },
              h('span', { className: 'lpm-control-label' }, `${t('lastCheck')}：${formatTime(t, lastCheckAt)}`)),
            lastAutoRun === null ? null : h('div', { className: 'lpm-control' },
              h('span', { className: 'lpm-control-label' },
                `${t('autoRun')}：${formatTime(t, lastAutoRun.at)} · ${t('updatedCount').replace('{n}', String(lastAutoRun.updated ?? 0))}`))),
          h('div', { className: 'lpm-controls proxy' },
            h('div', { className: 'lpm-control' },
              h('span', { className: 'lpm-control-label' }, t('proxy')),
              menuDropdown({
                nodeRef: pdRef,
                open: pdOpen,
                disabled,
                width: 110,
                label: prefs.useProxy === true ? (prefs.proxyProtocol ?? 'http') : t('proxyDirect'),
                value: prefs.useProxy === true ? (prefs.proxyProtocol ?? 'http') : 'direct',
                options: [
                  { value: 'direct', label: t('proxyDirect') },
                  ...proxyProtocols.map(protocol => ({ value: protocol, label: protocol })),
                ],
                onToggle: () => setPdOpen(open => !open),
                onSelect: value => {
                  setPdOpen(false)
                  void savePrefs(value === 'direct' ? { useProxy: false } : { useProxy: true, proxyProtocol: value })
                },
              })),
            h('div', { className: 'lpm-control' },
              h('span', { className: 'lpm-control-label' }, t('proxyHost')),
              h('input', {
                className: 'lpm-input',
                value: proxyHostDraft,
                placeholder: t('proxyHostPlaceholder'),
                disabled: disabled || prefs.useProxy !== true,
                onChange: event => setProxyHostDraft(event.target.value),
                onBlur: () => {
                  // Empty stays empty; anything malformed silently becomes the loopback default.
                  const normalized = normalizeHostField(proxyHostDraft)
                  setProxyHostDraft(normalized)
                  if (normalized !== (prefs.proxyHost ?? '')) void savePrefs({ proxyHost: normalized })
                },
                onKeyDown: event => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  const normalized = normalizeHostField(proxyHostDraft)
                  setProxyHostDraft(normalized)
                  if (normalized !== (prefs.proxyHost ?? '')) void savePrefs({ proxyHost: normalized })
                },
              })),
            h('div', { className: 'lpm-control' },
              h('span', { className: 'lpm-control-label' }, t('proxyPort')),
              h('input', {
                className: 'lpm-input port',
                value: proxyPortDraft,
                placeholder: '7890',
                inputMode: 'numeric',
                disabled: disabled || prefs.useProxy !== true,
                onChange: event => setProxyPortDraft(event.target.value.replace(/[^0-9]/g, '')),
                onBlur: () => {
                  // Empty or malformed clears the field: it then shows the grey 7890 and means 7890.
                  const normalized = normalizePortField(proxyPortDraft)
                  setProxyPortDraft(normalized === null ? '' : String(normalized))
                  if (normalized !== (prefs.proxyPort ?? null)) void savePrefs({ proxyPort: normalized })
                },
                onKeyDown: event => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  const normalized = normalizePortField(proxyPortDraft)
                  setProxyPortDraft(normalized === null ? '' : String(normalized))
                  if (normalized !== (prefs.proxyPort ?? null)) void savePrefs({ proxyPort: normalized })
                },
              }))),
          h('p', { className: 'lpm-hint' }, t('autoUpdateHint')),
          h('p', { className: 'lpm-hint' }, t('summary').replace('{total}', String(rows.filter(row => row.installed && row.exists).length)).replace('{updatable}', String(updateCount))),

          running ? h('div', { className: 'lpm-progress' },
            h('div', null, t('running').replace('{kind}', kindLabel(op.kind)).replace('{done}', String(progress.done)).replace('{total}', String(progress.total)).replace('{current}', progress.current ?? '')),
            h('div', { className: 'lpm-bar' }, h('div', { className: 'lpm-bar-fill', style: { width: `${percent}%` } }))) : null,
          notice === null ? null : h('div', { className: `lpm-notice ${notice.kind}` }, notice.text),
          op !== null && Array.isArray(op.results) && op.results.length > 0
            ? h('ul', { className: 'lpm-results' }, op.results.map((result, index) => h('li', { key: `${result.name}-${index}` },
              result.ok === false
                ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, `${result.name}：${result.error ?? '失败'}`)
                : h('span', { style: { color: 'var(--dsw-alias-state-success-primary)' } },
                  `${result.name}${result.fromVersion !== undefined ? ` v${result.fromVersion} → v${result.toVersion}` : ''}${result.note !== undefined && result.note !== '' ? `（${result.note}）` : ''}`))))
            : null,
          h('p', { className: 'lpm-hint' }, t('refreshNote')),

          h('div', { className: 'lpm-rows' },
            rows.length === 0
              ? h('div', { className: 'lpm-empty' }, t('noRows'))
              : rows.map(row => {
                const key = row.name !== '' ? row.name : row.alias
                const isOpen = expanded[key] === true
                const canUpdate = row.installed && row.exists && row.status === 'update-available'
                const canInstall = row.installed === false && row.exists === true
                return h('div', { className: 'lpm-row', key },
                  h('div', { className: 'lpm-row-main' },
                    h('span', { className: 'lpm-row-name' }, row.name !== '' ? row.name : row.alias),
                    h('span', { className: 'lpm-row-ver' }, versionText(row)),
                    h(Badge, { t, row, checking }),
                    row.repoUrl !== '' && row.repoUrl !== undefined
                      ? h('a', { className: 'lpm-link', href: row.repoUrl, target: '_blank', rel: 'noreferrer' }, t('repo'))
                      : null,
                    h('span', { className: 'lpm-row-dir', title: row.dir }, row.dir),
                    h('div', { className: 'lpm-row-actions' },
                      row.behind > 0
                        ? h('button', { className: 'lpm-btn small', onClick: () => setExpanded({ ...expanded, [key]: !isOpen }) },
                          isOpen ? t('hideCommits') : `${t('showCommits')} (${row.behind})`)
                        : null,
                      canUpdate
                        ? h('button', { className: 'lpm-btn small primary', disabled, onClick: () => void start('startUpdate', { names: [key] }) }, row.remoteVersion !== undefined && row.remoteVersion !== '' ? t('updateTo').replace('{version}', row.remoteVersion) : t('update'))
                        : null,
                      canInstall
                        ? h('button', { className: 'lpm-btn small', disabled, onClick: () => void start('startInstall', { dir: row.dir }) }, t('install'))
                        : null,
                      row.status === 'missing-path'
                        ? h('button', { className: 'lpm-btn small danger', disabled, onClick: () => { setDeleteDir(false); setConfirm(row) } }, t('cleanup'))
                        : null)),
                  row.status === 'no-git' || row.status === 'no-remote' ? h('p', { className: 'lpm-hint' }, t('noGitHint')) : null,
                  row.status === 'missing-path' ? h('p', { className: 'lpm-hint' }, t('missingHint')) : null,
                  row.error !== undefined && row.error !== '' ? h('p', { className: 'lpm-hint' }, row.error) : null,
                  row.proxyFallback === true ? h('p', { className: 'lpm-hint' }, t('proxyFallbackNote')) : null,
                  isOpen && Array.isArray(row.commits) && row.commits.length > 0
                    ? h('ul', { className: 'lpm-commits' }, row.commits.map(commit => h('li', { key: commit.sha },
                      h('code', null, commit.sha), commit.subject)))
                    : null)
              })),
        ),

        confirm === null ? null : h('div', { className: 'lpm-overlay', onClick: () => setConfirm(null) },
          h('div', { className: 'lpm-dialog', onClick: event => event.stopPropagation() },
            h('h4', { className: 'lpm-dialog-title' }, confirm.exists ? t('confirmTitle') : t('cleanupTitle')),
            h('p', { className: 'lpm-dialog-text' }, (confirm.exists ? t('confirmText') : t('cleanupText')).replace('{name}', confirm.name !== '' ? confirm.name : confirm.alias)),
            confirm.exists
              ? h('label', { className: 'lpm-check' },
                h('input', {
                  type: 'checkbox',
                  checked: deleteDir,
                  onChange: event => setDeleteDir(event.target.checked),
                }),
                h('span', null, t('confirmDelete')))
              : null,
            deleteDir ? h('p', { className: 'lpm-notice error' }, t('confirmDeleteWarn')) : null,
            h('div', { className: 'lpm-dialog-actions' },
              h('button', { className: 'lpm-btn', onClick: () => setConfirm(null) }, t('cancel')),
              h('button', {
                className: 'lpm-btn danger',
                onClick: () => {
                  const key = confirm.name !== '' ? confirm.name : confirm.alias
                  setConfirm(null)
                  void start('startRemove', { names: [key], deleteDir })
                },
              }, t('confirmButton'))))))
    }

    function ErrorBoundary(props) {
      const [failure, setFailure] = React.useState(null)
      React.useEffect(() => {
        const onError = event => setFailure(event?.error ?? event)
        window.addEventListener('error', onError)
        return () => window.removeEventListener('error', onError)
      }, [])
      if (failure !== null) {
        return h('div', { className: 'lpm-page' }, h('style', null, CSS),
          h('div', { className: 'lpm-card' }, h('div', { className: 'lpm-notice error' }, String(failure?.message ?? failure))))
      }
      return props.children
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        try { console.info('[local-plugin-manager] settings section registering, build', BUILD) } catch {}
        ctx.effect(() => ctx.locale.register(NS, DICT), 'local-plugin-manager: dictionaries')
        const t = key => ctx.locale.bind(NS)(key)
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-local-plugin-manager',
          order: 27,
          label: () => t('title'),
        }, () => h(ErrorBoundary, null, h(ManagerPage, { ctx, t })))), 'local-plugin-manager: settings page')
      },
      /** Test seam: the pure page view. */
      __internals: { DICT, badgeFor, versionText },
    }
  },
})
