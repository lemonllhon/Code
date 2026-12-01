# LCode 产品身份与外部契约

LCode 以独立产品安装和运行。用户目录、工作区、Electron 数据路径和凭据边界遵循[LCode 数据独立](lcode-data-isolation.md)。

## 并列安装

- Electron Builder 的 `desktop-product-identity.mjs` 统一定义产品名、应用 ID、可执行文件和系统包名称。正式身份为 LCode 与 `dev.lcode.app`，预览包使用独立身份。
- Windows 安装和升级只关闭属于同一产品安装目录的进程。默认安装目录、注册表、互斥锁和快捷方式按安装身份隔离。卸载流程保留检测到的其他产品数据。
- macOS 使用 `LCode.app` 与 `dev.lcode.app`。Linux 使用 `lcode` 可执行文件和原生包名称。各平台打包校验应检查实际产物和内部身份。

## 外部契约

- 应用深链使用 `lcode://`，解析层保留已发布 `zcode://` 链接的兼容。该协议不参与应用数据路径选择。Web Lite 根据既有认证契约验证 Cookie。
- 供应商端点、OAuth 客户端标识、MCP 命名空间、第三方包与授权协议名称采用其发布者定义的值。
- 已发布 LCode 数据中的历史字段、插件标识和遥测 schema 按各自接口保留。插件的本地来源、缓存身份和装载规则见 [Computer Use 插件身份](computer-use-plugin-identity.md)。
- 上游来源与归属说明遵循 README、NOTICE 和第三方许可证。
