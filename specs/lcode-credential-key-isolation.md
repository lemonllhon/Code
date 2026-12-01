# LCode 独立随机凭据密钥与历史格式升级

## 产品规则

- LCode 的默认密钥是由操作系统 CSPRNG 生成的 32 字节随机值，不再由平台、用户名、主目录等公开信息派生。加密继续使用 AES-256-GCM，每次写入使用独立的随机 12 字节 IV 和 16 字节认证标签。
- 每个 LCode 凭据目录拥有自己的 `credentials.key`，内容为版本化 JSON，使用私有文件原子写入（POSIX mode 0600；Windows 继承用户目录 ACL）。密钥不进入日志、RPC、远端同步、导出日志或仓库。不同机器及数据目录独立生成密钥。
- `LCODE_CREDENTIAL_SECRET` 是显式覆盖入口，要求至少 32 字节，按 LCode v2 专用域标识与完整原值计算 SHA-256 后作为 AES key。长度校验不等于熵保证，默认随机密钥是推荐方式。弱配置报稳定错误，不降级到可预测密钥。
- 新密文采用 `enc:lcode:v2:`，日常 cipher 只接受该格式及历史明文，不接受旧 `enc:v1:`。已有 v2 密文对应的 key 丢失、损坏或覆盖不匹配时必须失败，不能生成新 key 掩盖丢失。
- 同步给远端的是原有 allowlist 中的凭据内容，远端凭据服务再使用远端 LCode 自己的密钥加密。密钥文件从不跨 Environment 传输。Desktop continuous 与手机 replayable 的投递语义不变。
- LCode 使用规范凭据键。历史 `zcodejwttoken` 保留原值，常规保存、删除和远端同步均使用 `lcodejwttoken`。

## 唯一所有者与接口

- `packages/shared/src/node/` 的 Node-only 凭据入口唯一负责密钥生成、格式验证和一次性迁移；通过 `@lcode/shared/node` 供 services 与 CLI adapter 使用。
- `prepareLCodeCredentialStore(filePath, { env? })` 异步获取独立 cipher，并在返回前完成该凭据文件迁移。使用与现有 Credential Store 相同的 `withFileLock(filePath)`，锁内重读，完整转换成功后原子替换。
- 密钥文件初始化再按 `withFileLock(keyFile)` 串行执行，锁序固定为凭据文件 → key 文件，防止自定义的不同凭据文件名在同一目录竞争生成并覆盖 key；保留的 `credentials.key` 不得作为凭据文件传入。
- services CredentialService、Provider Provisioning Source 和 CLI SharedLCodeCredentialStore 必须等待 prepare，然后才读取或写入。prepare 必须在其正常写事务加锁前完成，避免嵌套锁。
- cipher 是内存能力，仅执行同步加解密；密钥文件 IO 与迁移全部异步。CLI 无调用者的同步凭据读取导出随本改动移除，禁止另建同步密钥读取路径。

## 迁移与失败边界

1. 只处理调用方明确传入的 LCode 凭据文件，拒绝 `.zcode` 目录路径。已有 LCode v2 凭据原样读取。
2. 锁内读取凭据副本及 LCode key。无 key 且无 v2 密文时生成随机 key；有 v2 且 key 丢失则停止。
3. 对旧 `enc:v1:` 仅按既有 LCode 显式 secret 和 LCode 机器派生规则尝试认证解密。成功认证的旧条目和历史 LCode 明文用独立密钥重加密。
4. 未知 `enc:` 格式、用已知 LCode 旧密钥无法认证的条目和未知非字符串值保留原值。有效条目仍可提交。直接读取不可用密文返回 `LCODE_CREDENTIAL_FORMAT_UNSUPPORTED`。OAuth 登录态恢复将该条目视为不可用，保留其原值和其他登录凭据。Provisioning 只检查 allowlist 内的条目，入选项解密失败时中止同步。
5. 当前 v2 密文必须通过格式和认证校验。v2 校验失败、密钥错误或无效 JSON 使本次准备失败，凭据文件保持原样。当前密文通过校验后保留原值。任何失败均不记录凭据内容。
6. 并发 Host/CLI 共用文件锁，新 writer 等待准备完成，锁内重读并原子替换。仅跳过或验证条目时无须写入。后续准备可再次尝试认证保留的 `enc:v1:` 条目；进程中断若仅留下新 key，下一次仍可继续。
7. 后续更改显式 secret 不属于自动轮换。与已有 v2 不匹配时保留文件并失败。

```mermaid
sequenceDiagram
    participant H as Desktop/CLI/Provisioning
    participant P as shared Node 凭据入口
    participant F as LCode 凭据文件锁
    participant K as LCode credentials.key
    H->>P: prepare(filePath)
    P->>F: 获锁并重读 LCode 副本
    P->>K: 读取或独立生成 256 位随机 key
    P->>P: 校验 v2，升级可用旧条目，保留不可用条目
    P->>F: 校验成功且有升级时原子替换
    P-->>H: 仅持有 LCode key 的 cipher
    H->>H: 按原有 Credential 接口读写
```

## 验收

- 相同明文在两个 LCode 数据目录下由不同随机 key 加密，彼此不能解密；公开机器信息及旧 ZCode key 不能解密 v2。
- 此前 LCode 派生密文可以升级。重复准备保留已升级密文、不可用条目和现有密钥。
- 支持显式强 secret，弱 secret 报错。旧品牌凭据原样保留，LCode 只读写规范键名。
- 未知格式及旧密文认证失败只影响相应条目。损坏或丢失 key、错误 JSON、非法或被篡改的当前 v2 密文均不得覆盖原凭据文件。
- 并发首次准备得到同一 key，迁移与正常写入不丢条目；缺失凭据文件保持为空，不凭空导入 ZCode 数据。
- services 与 CLI 双向互读。供应商设置可加载与不可用条目无关的账号；Provider Provisioning 可读取有效 allowlist 条目，遇到 allowlist 内的不可用条目时失败，信封不含 key 文件内容。
- 日志导出排除 `credentials.key`。运行相关 Node 测试、根 typecheck/lint、CLI typecheck/lint 及 architecture check；真实安装包的 SSH 重连需使用新构建验证。

## 验证入口

- `node --import tsx --test packages/shared/src/node/lcodeCredentialStore.test.ts packages/shared/src/provider-provisioning-diagnostics.test.ts scripts/lcode-credential-isolation.test.mjs` 覆盖独立进程并发、损坏密钥与文件隔离、供应商设置读取、OAuth 恢复及远端分发。
- 启动时的品牌目录隔离由 `scripts/lcode-data-isolation.test.mjs` 覆盖。
