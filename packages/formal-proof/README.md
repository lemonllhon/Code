# Formal Proof

这是 LCode 的产品行为状态空间枚举器。当前版本聚焦对话场景里的 compact、fork、goal、消息队列和 query 编辑组合。

启动：

```sh
pnpm --filter @lcode/formal-proof dev
```

打开：

```text
http://127.0.0.1:4176/
```

## 严格目标迟到完成

从仓库根目录运行以下命令。

```sh
pnpm --dir packages/formal-proof check:goal
pnpm --dir packages/formal-proof test:goal
pnpm --dir packages/formal-proof replay:goal
```

`check:goal` 列出正常模型、删除版本判断后的最短反例、实现位置及重审状态。
`test:goal` 检查枚举结果、变体和源码漂移检测。变体只修改模型。
`replay:goal` 先构建 CLI 的 core 和 adapters，再把反例交给真实 Runtime 与临时 SQLite，
同时核对正常提交和仅暂停两种对照。测试使用固定语义复核回复，不需要线上账号。

模型只覆盖单个严格目标的版本判断。适用范围和来源维护见[验证说明](../../specs/strict-goal-revision-proof.md)。
