# 上游吸收轮次记录：2026-12-11 / OpenAI 模型速度档位

## 任务与基线

用户提供 `magpie-codex-aeon` 0.1.0 的本地快照作为行为参考，要求恢复 API、OpenAI Codex 和 ChatGPT API 的会话速度档位。本轮范围为指定能力的实现。L-GO 起始 `912194f5`。远端 SSH 断开，按本地跟踪基线检查通过。使用 Node 24.21.0 和 pnpm 10.34.6。

| 上游    | 本地 HEAD                                  | 实际审阅区间                               |
| ------- | ------------------------------------------ | ------------------------------------------ |
| Magpie  | `b3e630da34e51796df85927b1f8668e97504aa57` | 提供的插件快照及本仓库现行原生适配，无拉取 |
| plugins | `e4dce39f5dd2fd561b15d5af894b396a2f02611f` | 同上，无新增 vendor pin                    |

插件快照没有 Git 元数据。定位指纹为 `lib/translator.mjs` SHA-256 `5c37d5cbb00e25dbd82957a273bfa5afa302cd207c56f28e616c75eac399dd42`，`lib/aeon-client.mjs` SHA-256 `8aabf3996d2ac7603f0062bc8fc3184fe7b8bb1d3172c9d822c8c24fb8cd750b`。

## 完整审阅与候选处置

| 候选                                      | 来源                                        | 处置                                                          |
| ----------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| 目录发布额外服务档位                      | `lib/aeon-client.mjs`、`lib/translator.mjs` | 在原 API 目录解析和 OAuth 模型投影中接入                      |
| `service_tier`、默认退出加速和协议映射    | `lib/translator.mjs`、`lib/constants.mjs`   | 沿用原 Option Map，API 显式默认值可覆盖网关默认；保留声明档位 |
| `priority` 跟随插件默认升级为 `ultrafast` | `lib/translator.mjs`                        | 会话明确选择应稳定保留，插件自己的升级规则由网关执行          |
| 线程池、预热、登录与其他供应商            | 插件独立运行时                              | 超出本轮范围                                                  |

## 实施边界与行为 spec

见[会话模型推理与速度](composer-model-reasoning-and-speed.md#openai-模型目录的速度档位2026-12-11)。沿用 Provider 写队列、账号目录、Registry 及 Runtime，无新 vendor、凭据、账号权限或 Worker 运行依赖。

## 实际验证

- 本地目录夹具覆盖未知模型、API 两种 OpenAI 协议，以及 OAuth 的 OpenAI Codex 和 ChatGPT API。首轮探测复现 API 档位缺失及 OAuth 识别不全。修复后 80 项定向测试通过，包括个人配置编解码、手动推理规则保留、`ultrafast` 与 `default` 的真实本地 HTTP 请求及 `high` 推理。
- 8 项 Chrome 浏览器测试通过。桌面与 390px 窄屏验证同步新增和已有模型、重载和会话选择。启停保护场景同时通过。
- 架构检查新增和基线违规均为 0。Worker 已重建，8 项 Agent 交付输入回归通过，许可证及清单核验通过。

## 延续到下一轮

实际档位是否被已授权账号或真实网关接受，仍需在使用方环境核对。无插件版本升级或其他供应商吸收项。
