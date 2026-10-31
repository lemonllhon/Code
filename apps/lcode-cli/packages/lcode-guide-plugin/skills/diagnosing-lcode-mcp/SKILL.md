---
name: diagnosing-lcode-mcp
description: Use when LCode MCP servers are missing, disconnected, failing handshake/authentication or not exposing tools; diagnose the actual Host and configuration source before repairing it.
---

# LCode mcp 诊断

读取 [mcp 配置与排障](../lcode-configuration-guide/references/mcp.md)，只在范围或覆盖规则不清楚时补读 [配置范围](../lcode-configuration-guide/references/configuration.md)。

先确认目标 Host、User/Workspace 范围和去敏后的实际错误。围绕连接阶段、stdio command/args/cwd、实际环境、HTTP endpoint/认证、协议和工具枚举查找第一个失败阶段；先报告已确认事实，再区分待验证假设。

用户只要求调查时不改配置；已授权修复时复用原有入口完成最小修改，并验证发现/加载/连接/执行的实际结果。保留其他配置、凭据和插件数据。没有运行时验证时明确说明，不把文件存在或开关已保存当成故障已解决。
