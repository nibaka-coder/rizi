# 时间管理局

个人自托管的时间事件管理应用。手机和桌面共用同一服务端，支持独立访问及 LifeHub 内嵌。默认独立登录，统一认证需要另行配置并验收。

[手机首页](docs/screenshots/live-390.png) · [桌面首页](docs/screenshots/live-1440.png) · [日历](docs/screenshots/live-calendar.png) · [时间轴](docs/screenshots/live-timeline.png)

## 功能

- 生日：公历、农历、未知出生年、当前周岁及下次生日年龄。闰月按同名平月提醒。
- 物品：拥有天数、保修、保养历史、出售和报废归档。
- 订阅：购买周期或直接填写到期日，支持续费预览、历史及自动续费标记。标记不会实际扣款。
- 重要日期：单次或每年重复、正计时与倒计时。
- [提醒中心](docs/REMINDERS.md)：站内查看、按日期预览隐私摘要。默认 Compose 关闭后台外发。
- 在线同步：前台每 10 秒检查，重新联网和聚焦时复核。[冲突](docs/screenshots/sync-conflict.png)时保留输入，离线遮挡页面。草稿仅存在于当前登录页面，不提供离线写入。
- [编辑保护](docs/screenshots/qa-draft.png)和[删除影响说明](docs/screenshots/qa-delete.png)。有关联历史的记录使用归档。

## 固定部署流程

本地开发并验证 → 提交并推送原 GitHub 仓库 `nibaka-coder/rizi` → VPS 通过 Git 同步 → VPS 使用 Docker Compose 构建、验证并启动。只有用户明确指定其他方式时才可更改。规则见 [AGENTS.md](AGENTS.md)。

**首次升级前请先阅读[宝塔与 Compose 部署说明](部署-宝塔面板.md)。** 新版使用 SQLite `user_version=2`，拒绝直接升级旧库。保全原有目录、配置和一致性备份后再使用独立新库或经验证的迁移副本。原有站点请勿直接运行 `docker compose up`。

## 运行与备份

Node.js 22、Express、better-sqlite3（SQLite WAL）、lunar-javascript、React 18 和 Vite 6。保持单实例。后端提供静态资源及 API。新建数据目录必须持久化，置于公开站点之外。

默认每日自动快照保留 7 份，手动快照和导入前快照单独保存。整库快照含认证信息，需私有保管。JSON v2 导出六张业务表；恢复前先预览和核对影响，旧版 JSON 仅支持合并。禁止直接用快照覆盖在用数据库。发送记录需另行保全。

可设置 `RIZI_LIFEHUB_URL` 为固定 HTTPS 门户地址。独立模式提供返回入口，内嵌模式使用门户返回栏。设置页支持手动检查更新，后台在首次成功同步及距离上次检查满 6 小时后的下次同步时检查。只有登记的版本与首页摘要相符才能提示更新。

## 本地复验

使用 Node 22 和已安装的锁定依赖。仅使用新建的模拟目录，加载后端前设置全新 `DB_PATH` 和 `BACKUP_DIR`。不要在真实数据路径上运行测试。

- `server/`：`npm test`
- `web/`：`npm run build -- --outDir ../<全新临时目录>`
- 仓库根目录：`node server/scripts/verify-compat.cjs`、`node server/scripts/verify-gateway.cjs`、`node server/scripts/verify-release.cjs`。
- 浏览器回归：`node server/scripts/verify-ui.cjs <全新构建目录> [Chrome路径]`，使用独立 Chrome 配置及模拟数据。

旧版快照迁移工具 `server/scripts/migrate-copy.cjs` 只适用于已保全、停止写入且结构匹配的原版快照，只能输出到新文件。迁移、恢复和生产切换分别确认。
