# Local plugin manager

Manages the local DSH plugins installed into the current profile through `link:` / `file:` dependencies. It folds the manual loop — paste a GitHub URL, `git pull`, disable/enable to reload — into one settings page.

## What it does

- **Discovery**: reads the profile `package.json` for local dependencies and scans the configured roots (default `/opt/dsh-plugins`), so a directory that exists but is not installed is listed and can be installed in one click.
- **Update check**: runs `git fetch` per surviving repository, compares local and remote commits, and reports local version, remote version and pending commits. States: up to date, update available, local commits ahead, diverged, local changes, no remote, not a Git repository, path missing, check failed.
- **Update**: only for `update-available` rows with a clean working tree, via `git merge --ff-only`. When `package.json` or the lockfile changed and the directory keeps its own `node_modules` / `pnpm-lock.yaml`, it runs `pnpm install` there (rolling back to the previous commit on failure), then disables and re-enables the bundle through the plugin manager so no DSH restart is needed. Updating itself answers the browser first, then reloads after a short delay and asks for a page refresh.
- **Uninstall and cleanup**: the panel no longer offers an inline uninstall; uninstall from DSH's plugin manager (same effect). Only when a dependency points at a missing directory does the row offer **Clean up entry**, which removes the stale dependency from the profile. The agent tool keeps a full `remove` action, including an optional directory delete (off by default).
- **Periodic check and auto update**: intervals of 6, 12 or 24 hours (6 by default). With auto update on, each due check applies the available updates. It only touches clean, fast-forwardable repositories; dirty, diverged, ahead and non-Git rows are skipped.
- **Agent tool**: `local_plugin_update` exposes `list` / `check` / `update` / `install` / `remove`.

The **Use proxy** switch sends checks and updates through the configured proxy first and retries once over a direct connection when the proxy fails (timeout, TLS, refused connection), noting it on the row. The proxy row holds protocol (Direct / http / https / socks5), server and port, with no separate switch; choosing Direct turns the proxy off. The server defaults to and is hinted as `127.0.0.1` and may be left empty; a malformed host or port is silently corrected to `127.0.0.1` / `7890` on blur. Dropdowns are drawn by the panel itself, never native selects.

## Entry point

Settings → Local plugin manager.

## Compatibility

Declares `engines.dsh` `>=0.2.2-rc.5` and is verified on DSH `0.3.0-rc.1`: the Host row mounts as `active`, the settings page registers under `settings.section`, and both the tool's `list` / `check` actions and the `git fetch` check path work. The plugin uses only public surfaces — `ctx.pluginManager` (`listBundles`, `listPlugins`, `setBundleEnabled`, `installBundle`, `removeBundle`), `ctx.connection.fetch.register`, the client's `ctx.connection.rpc.call`, and the `settings.section` slot — none of which this release renamed or removed.

## Limitations

- GitHub repositories only; private repositories rely on the machine's Git credentials, which the manager does not manage.
- Fast-forward updates only; no merge, rebase or forced overwrite.
- Package-root plugins only; no monorepo subpaths or Git submodules.
- Client-side code changes need a page refresh; Host-side changes are reloaded.
- Deleting a directory is irreversible and limited to direct children of a scan root.
