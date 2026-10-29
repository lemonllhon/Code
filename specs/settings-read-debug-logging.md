# 设置读取的开发日志求值

## 行为与所有者

- `packages/services/src/setting/settingService.ts` 继续作为设置文件读写的唯一服务入口。本次只调整读取成功后的开发日志，不新增缓存、状态或跨包接口。
- 日志内容的构造与输出都以既有 `isEffectiveDevelopmentNodeEnv()` 为准：只有 `LCODE_RUNTIME_ENV=development` 才为 `read result` 序列化完整设置。
- 生产、测试及未声明运行环境时，读取成功不得为该开发日志执行 `JSON.stringify`；用户 shell 的 `NODE_ENV=development` 不能打开该行为。
- 开发环境保留原有 `read result` JSON 日志，即使 shell 的 `NODE_ENV=production` 也遵循 LCode 自身运行环境。
- 设置的解析、校验、迁移、返回值、文件路径与实际写盘序列化保持原语义，不修改协议、持久化格式或数据库迁移。

## 修复依据与边界

函数参数会在进入 `debugLog` 前求值，因此仅在日志函数内部返回仍会在生产读取时序列化整份设置。必须在调用处先判断运行环境，再构造 JSON 日志参数。

该修复消除已确认的无效序列化；原 macOS Host OOM 的具体输入尚未确认，不将这一处修复视为全部崩溃原因已排除。

## 验收

1. 通过真实设置服务读取已完成迁移的合法设置两次，生产、测试及缺省环境的日志序列化调用均为零，且无 `read result` 输出。
2. 开发环境每次成功读取保留一次 JSON 序列化及对应日志，内容与读取结果一致。
3. 上述场景显式设置相反的 `NODE_ENV`，验证使用 LCode 运行环境开关。
4. 所有环境下返回值正确，纯读取不改写设置文件；既有设置读取与迁移测试继续通过。

## 实际验证（2026-10-29）

- 修复前新增测试在生产、测试和缺省环境均失败：每个场景的两次读取共产生两次完整设置序列化；开发场景通过。修复后四个场景全部通过。
- `node --import tsx --test packages/services/src/setting/*.test.ts`：29 通过，无失败或跳过。
- 根 `pnpm typecheck`、`pnpm lint` 与修改文件的 oxfmt 检查通过。
- 架构检查 baseline / new / violations 均为 0，变更归既有 services 模块；设置 owner 与异步读写顺序不变，生产源码净增 1 行。
- 未在原 macOS 环境验证重开，安装包需重新构建才能包含修复。
