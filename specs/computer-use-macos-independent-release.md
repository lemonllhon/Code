# macOS 电脑控制组件独立发行

> 说明：自 Helper `1.0.7` 起，独立发行已扩展至全六平台（`darwin` / `win32` / `linux` × `arm64` / `x64`），且 Helper 源码已解耦至独立分支 `cua-helper`。最新跨分支契约、收据 `schemaVersion: 2`（`cua-helper-release.json`）与本地回退规范以 [cua-helper-decoupled-branch-and-multiplatform-release.md](./cua-helper-decoupled-branch-and-multiplatform-release.md) 为准。

用户仍下载一个 LCode 安装包。桌面应用版本和电脑控制 Helper 版本分别推进。Helper 发行产物的所有者是源码仓库，同一版本分别为 Apple Silicon 和 Intel 保存已完成签名的应用归档。首次独立版本为 1.0.0，维护者先发布组件标签 `cua-helper-v1.0.0`，随后可以多次发布引用它的桌面版本。

```text
组件版本及构建输入 → 组件标签 → 两个架构分别构建、签名、归档
                           → 同一发行中发布两个 ZIP 和含 SHA-256 的收据
桌面标签 → 按指定组件版本和架构取回收据及 ZIP → 验证源码指纹与归档 → 原样嵌入
         → 主应用签名 → 再验证嵌入副本 → DMG / ZIP → 安装器复用或事务替换
```

- `packages/desktop/resources/macos-cua-helper-release.json` 持有独立版本。源码指纹包含 Helper 运行入口的本地模块依赖、随包依赖锁定信息、Node 输入、打包签名代码、图标和 PiP 源码。改动聊天 UI、应用版本、发行时间或根 Git 提交不会导致组件指纹变化。
- 组件标签的版本须与配置一致。两个架构的结果齐备后发布，已发布的同版本归档禁止覆盖。收据记录版本、源码指纹和各架构的归档摘要。独立组件支持现行免费 ad-hoc 发行。签名策略与配置不相容时须明确报错。
- 正式桌面包从独立发行导入，先核对本次源码指纹、归档摘要、架构、bundle ID 和签名。缺件、源与组件不一致、改动或签名损坏都会中止打包。主应用完成签名时再次检查组件内容，保持独立发行的签名身份。
- 继续使用现有安装位置、授权主体和安装事务。升级主程序并继续使用相同组件时保留原副本。组件版本变化时校验并替换，失败时回滚。从旧版随主程序编号的 Helper 迁移到 1.0.0 会发生一次替换，届时系统可能再次要求授权。
- 验收覆盖两个桌面版本复用一个组件、真正的组件升级及回滚、输入漂移、错误架构或摘要、缺少组件、重复发布、以及外层签名保持嵌入组件的字节。系统权限继承由用户授权后的 macOS 实机升级验证。

### 维护者发版步骤

1. 首次发行或更新组件时，提交独立版本配置和对应代码，然后在源码仓库推送同版本标签（如 `cua-helper-v1.0.0`）。组件工作流在 Intel 和 Apple Silicon 原生 runner 上分别测试、签名和归档。需要重新授权的变更只随新的组件版本交付。
2. 两个架构通过后，组件工作流在该源码仓库发布同名的 GitHub Release。草稿绑定源提交和输入指纹。重试继续已完成的归档上传，用 GitHub 返回的文件摘要生成收据，再一并公开两个归档与收据。重复运行已完成的发行只核对原有文件。组件使用 prerelease 并关闭 latest 标记，避免影响桌面版本的最新发行入口。
3. 组件发行成功后，按原流程推送桌面 `v*` 标签。macOS 构建用只读凭据从同仓精确版本的 Release 获取相应架构 ZIP，核对组件标签指向的实际提交、收据、GitHub 资源摘要和下载内容。若 Helper 输入已有变化，则先以新组件版本完成前两步。用户下载的桌面包已包含组件，可以离线安装。

在本地 macOS 打包时，安装仓库依赖并让 `gh` 可读取源码仓库。在根目录运行以下命令，将 `OWNER/REPO` 替换为保存组件 Release 的源码仓库。Intel 机器将 `arm64` 改为 `x64`。下载脚本校验已发布收据与 ZIP，输出本地归档路径和 SHA-256。

```bash
export GITHUB_REPOSITORY=OWNER/REPO
arch=arm64
verified=$(node scripts/macos-cua-release-registry.mjs fetch "$arch" "$TMPDIR/lcode-cua")
export LCODE_CUA_MAC_HELPER_ARCHIVE=$(jq -er .path <<< "$verified")
export LCODE_CUA_MAC_HELPER_SHA256=$(jq -er .sha256 <<< "$verified")
pnpm bundle:desktop -- --os mac --arch "$arch"
```
