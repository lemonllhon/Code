---
description: "固定有效工作量，交替比较基线与候选的端到端耗时"
argument-hint: "[现场采样或离线记录路径，以及要验证的假设]"
skills: lemon-workflow:verifiable-delivery
---

处理本次性能问题 $ARGUMENTS。按 verifiable-delivery 的目录定位同一插件的
`../../scripts/experiment.mjs`。从用户工作区经原工具审批执行脚本。它只分析本地
JSON，不启动被测应用。按下列方式组织实验。

1. 区分现场取样与离线诊断。用户提供了日志或 trace 时只分析授权记录，标明时间、
   版本、采样窗口和缺项。区分排队、模型、工具、渲染、CPU、内存及 I/O 时间。
   单份记录只用于提出假设。没有对照数据时，不声称提速或因果成立。
2. 一轮只改变一个条件。写清可推翻的假设、端到端完成条件、同一输入和验收、
   预热、计时精度、重复次数及最小关心差异。预先限制总时间、请求数、内存、
   并发、写入范围与费用。需要付费调用、改代码或运行正式实例时，先核对用户授权。
   只用隔离的测试资源。发现错误、超限、取消或没有可检验的新假设时停止，保留失败。
3. 将真实计划保存到可用的新文件。下面是示例结构，不能充当实测。

```json
{
  "workload": "cursor-v1",
  "environment": "local-isolated-1",
  "hypothesis": "合并重绘能减少一次输入到最终界面稳定的耗时",
  "expectedUnits": 20,
  "pairs": 5,
  "maxMeasuredMs": 5000
}
```

4. 执行 `node "<插件脚本路径>/experiment.mjs" --plan experiment.json`，先把路径换成
   已定位的 scripts 目录和真实文件名。A 为基线，B 为候选。按输出顺序串行交替
   测量 5–50 对。相同环境、相同预热策略和完成条件。分别记录真实构建、配置、
   负载标识、预热和证据引用。正式耗时是墙钟毫秒，不能把重叠阶段直接求和。
   `maxMeasuredMs` 只核对正式计时总量，现场还要独立控制含预热的总资源消耗。
5. 在计划副本的 `samples` 数组中依原顺序填写每次观测。单项格式示意如下。

```json
{
  "id": "sample-01",
  "variant": "A",
  "workload": "cursor-v1",
  "environment": "local-isolated-1",
  "completed": 20,
  "errors": 0,
  "accepted": true,
  "elapsedMs": 160
}
```

6. 用 `node "<插件脚本路径>/experiment.mjs" measurements.json` 比较原始样本。
   不能删去慢样本、失败和顺序异常。报告有效工作量、错误、每对耗时、范围、
   中位数与未覆盖项。负数 `changePct` 表示候选耗时下降。若 `blocked`，列出
   `issues` 和原始失败位置。两组范围相接或重叠时 `inconclusive`，不报告收益。
   范围分离仅作探索性判断。给出测量精度、资源取舍和下一项反证，不推断显著性、
   稳定 p95 或生产性能。用户已有记录时不要篡改其文件或补造缺失观测。
