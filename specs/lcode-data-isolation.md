# LCode 数据独立

## 产品规则

- Desktop、CLI 和 Server 只初始化 LCode 数据。启动时不扫描、复制或补写 ZCode 的用户目录、工作区配置、插件目录、Electron 用户数据或 Chromium 分区。已有 LCode 数据直接继续使用。
- 自动配置发现和应用存储恢复只使用 LCode 目录、LCode 数据路径环境变量及 LCode 存储键。已安装产品的身份、外部供应商授权协议和用户明确发起的集成按各自契约运行。
- LCode 凭据使用自己的密钥与规范键名。历史 LCode 凭据可在原文件内升级加密。未知密文与无法用已知 LCode 旧密钥认证的旧条目保留原值，既不参与升级也不被当成明文；其他有效条目可以继续使用。直接读取这些不可用条目时返回解密错误。远端凭据同步的范围与失败语义见独立密钥规格。

## 状态所有者与顺序

Desktop Main 负责 Electron 自身路径，服务和 CLI 负责解析各自的 LCode 数据路径。Shared Node 凭据存储在原有文件锁内完成 LCode 凭据升级。Renderer 使用自己的存储命名空间启动。

```mermaid
sequenceDiagram
    participant E as Desktop / CLI / Server
    participant L as LCode 数据目录
    participant C as Shared Node 凭据存储
    E->>L: 解析路径并加载 LCode 配置
    E->>C: 准备已存在的 LCode 凭据存储
    C->>L: 文件锁内读取凭据和 LCode 密钥
    C->>L: 如有有效旧条目，原子升级其密文
    C-->>E: 提供 LCode cipher
```

## 验收

- 并列安装时，即使 ZCode 有设置、会话、未知密文和 Chromium 数据，首次启动 LCode 也从自身数据开始，源数据保持完整。
- 工作区仅有 ZCode 配置时，LCode 自动发现不载入它。显式访问第三方集成继续走原有入口。
- 已有 LCode 配置和可用凭据可以继续读取。与供应商列表无关的遗留未知密文保留原值，列表仍可加载。直接使用不可用的凭据需要重新授权。当前 LCode 密钥丢失或密文认证失败仍报错。
