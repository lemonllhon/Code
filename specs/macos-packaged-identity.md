# macOS 打包身份隔离与 ad-hoc 签名

## 产品规则与边界

- 正式版使用 `dev.lcode.app`，Preview 使用 `dev.lcode.app.preview`；唯一身份来源为
  `packages/desktop/scripts/desktop-product-identity.mjs`。后端环境不另建身份规则。
- 默认保持离线 ad-hoc 签名（`identity: "-"`），不需要 Apple 证书、Team ID、时间戳或公证。
  `identity: null` 会跳过签名并留下 Electron 原版身份，不再作为默认配置。
  保留显式开启的证书签名模式；声明开启却没有证书名称时拒绝打包。
- 主启动器和四类 Electron Helper 的签名 Identifier 必须分别等于其实际 Bundle ID。
  正式版与 Preview 的每个启动器均有独立 LC_UUID；不修改 Electron Framework、第三方
  动态库、Agent、mise 或 CUA Helper 的 UUID，也不复用其签名写入路径。
- UUID 使用带版本的命名空间、主应用 Bundle ID、启动器 Bundle ID、CPU 类型/子类型
  及未被 codesign 修改的原生 section 内容派生（SHA-256，UUID v8）。相同输入可重复构建，
  重跑准备步骤不改变 UUID；原生代码、架构、产品身份或启动器角色变化会产生不同 UUID。
  不使用时间、随机数、目录路径或已有 LC_UUID 派生，避免重复打包时身份漂移。
- 支持当前 x64、arm64 的 64 位 Mach-O，以及由这两种 slice 组成的 universal 容器。
  缺失/重复 LC_UUID、截断或越界 load command/section、无可用原生 section、重复 CPU slice
  或容器重叠均拒绝处理。对所有启动器先完成读取及校验，再写 UUID，不能修改一半才发现坏输入。

## 所有者、接口与顺序

- 打包写入的唯一入口为 electron-builder `afterPack`：已有资源处理完成后，调用
  `prepareMacAppIdentity` 检查实际 plist 并修改启动器 UUID；随后交给 builder 原有签名链路，
  按嵌套代码在内、主应用在外的顺序重新签名，保留已有 entitlement 和工具忽略规则。
- `afterSign` 调用 `verifyMacAppIdentity`，最终 bundle 验收再复用同一只读检查。
  检查实际 plist、每个 CPU slice 的派生 UUID、CodeDirectory Identifier、默认模式的 ad-hoc
  标志及整个 app 的 `codesign --verify --deep --strict`。读失败、签名缺失/不符或验签失败
  立即中止；未通过的产物不能生成并发布更新清单。
- 新逻辑属于 `packages/desktop/scripts` 构建工具（架构策略未托管目录），不引入运行时依赖。
  文件及进程 IO 均异步；Mach-O 解析和 UUID 派生为无 IO 的纯函数。
- Windows/Linux 跳过 Mac 准备和验收，不调用 plutil/codesign、不改产物字节。
- macOS 仍是本地网络权限的唯一所有者。应用不自动授权，不保存权限状态，不创建额外 Host，
  不修改 SSH 协议、手机恢复链路或更新安装交接。

```mermaid
sequenceDiagram
  participant Build as 本地或 tag 打包 owner
  participant Identity as Mac 身份准备
  participant Sign as builder 签名链路
  participant Verify as 产物只读校验
  participant OS as macOS 权限 owner
  Build->>Identity: 资源处理完成；正式或 Preview 身份
  Identity->>Identity: 读取全部启动器 → 校验 → 派生并写入 LC_UUID
  Identity-->>Build: 准备完成，失败则终止
  Build->>Sign: 先嵌套代码，再主 app；ad-hoc 默认
  Sign->>Verify: afterSign 检查实际 UUID、签名标识和完整性
  Verify-->>Build: 成功后才生成归档及更新清单；最终 bundle 再验收
  Build->>OS: 安装新产物，用户允许局域网访问后主动重试 SSH
```

## 迁移与限制

- 不修改已发布安装包、不移动旧 tag、不修改用户安装目录或重置系统权限。
  新包同时修正 Bundle ID、签名标识和 UUID 的对应关系；正式/Preview 不共享启动器身份。
- 修改启动器 LC_UUID 后不能直接使用 Electron 原版启动器 dSYM；框架 UUID 保持原样，
  框架符号映射不受此次改动影响。ad-hoc 不代表 Apple 发行签名、Gatekeeper 信任或公证，
  也不承诺升级后授权自动保留。
- 已确认旧 3.21.9 ARM64 启动器与 Electron 41.10.7 原版文件 SHA-256/UUID 相同；尚未用
  macOS 系统日志确认受影响用户被错归属到哪个应用。修复后仍须在受影响 Mac 上验证 SSH。

## 验收场景

1. 同一原生输入分别生成正式/Preview 主程序及 Helper UUID，身份之间和角色之间不重合；
   重跑、移动构建目录、签名区域变化均不改变同一输入的 UUID；原生 section 改变会改变 UUID。
2. x64/arm64、fat/universal 多 slice 均正确修改；非 UUID 字节不变。坏 magic、截断、缺失/
   重复 UUID、越界 section、重复或重叠 slice 均失败且不写入其他启动器。
3. 实际 plist 的身份或可执行文件名不符、原版 Electron UUID、缺失/错误签名 Identifier、
   证书签名冒充默认 ad-hoc、codesign 验证失败均阻止产物验收。
4. 默认配置正式/Preview 均启用 ad-hoc；显式证书模式继续可用；未配置证书时不访问 Apple
   凭据或公证接口。全部新回归纳入 `pnpm test:release`。
5. macOS 原生集成夹具实际编译 Mach-O、准备两个产品身份、ad-hoc 签名并验签；在其他平台
   明确跳过。配置回归检查 afterPack → afterSign → 最终 bundle 验收的接线，Windows/Linux
   夹具证明不会调用 Mac 工具。
6. Mac 实机复测首次授权、拒绝后允许、正式/Preview 并存及应用内 SSH。Windows 上的纯函数、
   模拟命令和静态产物检查不能代替这一验收，也不得记录成已通过。

依据：[Apple TN3178](https://developer.apple.com/documentation/technotes/tn3178-checking-for-and-resolving-build-uuid-problems)、
[Apple TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)。

## 本轮验证（2026-10-29）

- Windows / Node 24.21.0：相关回归 29 项，28 通过、1 项 Mac 原生签名集成按平台跳过；
  `pnpm typecheck`、`pnpm lint`、改动文件格式检查与 `git diff --check` 通过。
  `pnpm architecture:check --changed` 的 baseline/new/violations 均为 0。
- 首次完整回归发现内嵌 OAuth worker 未随共享协议新增的缓存覆盖字段重新生成。后续按
  现有生成入口更新 worker 与三方库存后，完整 `pnpm test:release` 为 195 项、193 通过、
  2 项按平台跳过、0 失败；同步回归单独执行 7/7 通过，生成器与 vendor pin 未改动。
- 使用旧 3.21.9 发布包中提取的主启动器和四类 Helper 验证了 UUID 准备的幂等性；修改后
  UUID 校验通过，旧 Electron Identifier 被拒绝。未将未重新签名的样本记录为有效安装包。
- 新的 macOS 原生测试已接入两个 Mac CI 构建任务，并位于实际打包之前。本机未运行
  Mac 原生 codesign、完整 Mac 安装包启动、网络授权或真实 SSH，仍须在 Mac 上验收。
