import { RoutingScheduler } from "./scheduler.js";

/** 调度契约示例：原 owner 提供快照，原 adapter 在唯一物理尝试前取得租约。
 * 跨进程使用 SharedQuotaCoordinator 的 reserve → dispatch → usage/finish 窄端口；
 * 本地 createdAt 冻结 admission 有效期，文件 owner 的 sequence/fence 不能换成本地序号。
 * 缺省策略为 reliable-first；OAuth invocation 携带 Token 上界和兼容键，未确认流不按 TTL 淘汰。
 * 完整事件顺序见 specs/provider-routing-hardening.md，domain 不实现文件锁或 HTTP。
 * 冷却到期只允许同资源一个 probe，finish 与归一 success 共同确认恢复。
 * HTTP 失败沿 RoutingRecovery.failHttp 传入原始限流范围、重试延迟及明确额度事实。
 * 未指定范围的普通 429 仍阻断整条渠道，首次最多 30 秒，由同一个 owner 记录探测失败次数。
 * 未启用调度的兼容窗口可用 providerCooldownDelay(feedback) 计算首次等待时长。
 * 对有明确归属的额度拒绝，把 quotaRecoveryHint(windows, now) 随失败传入。
 * 原调度器只对同一身份的可信新窗口调用 observeQuotaRecovery，不能借此清空消费或切换账号。
 * 私有 Key 和模型窗口通过独立字段流转，文件 owner 只作恢复比对，不把私有额度记入共享账本。
 * adapter 可在 fail 中提供有界恢复证明基线；更新的权威事实才能用 recoveryHint/recover 提前解除对应冷却。
 * recover 按证明和版本 CAS，拒绝迟到故障；不改变 ledger 或未知消费，混合故障使证明失效。
 * 已确认物理结束的取消退回 cooling 并保留未知借记；unknown/未结束仍阻断，不按 TTL 清除。
 * 同机文件 adapter 证实原进程实例退出时可退休健康探测；不确认上游终态、不改额度、不重放旧 attempt。
 * SharedQuotaCoordinator.finish 传递 cancelled/unknown 物理结果，错误返回安全 recoveryState。
 * 十万 Key 的原 adapter 在 outsideTicket 内迭代 prepareIndexed，每片段后让出 IO；
 * 重新获得 admission 后检查 indexReady，再同步 reserveIndexed。取消只撤销当前等待者。
 * 评分以完整可比窗口向量、真实在途和按模型衰减历史为投影，不拥有第二份额度。
 * readDiagnostics 是原 owner 的只读有界投影；共享 API 另读 SharedQuotaCoordinator.inspect，不能把本地 available 当成全局余额。
 * 在途动态登记且不设连接并发上限，transport 物理结束后幂等回收；冷却、真实额度和强绑定仍由原 owner 校验。
 * 主/子会话共享连接时继续独立派发，不进入固定槽位等待或消耗模型重试预算。
 */
export function routingContractExample() {
  const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" });
  const lease = owner.reserve(
    [{ id: "example", generation: "1", windows: [], portability: "portable" }],
    { attemptId: "example-attempt", scopeKey: "example-scope", workUnits: 10 },
  );
  lease.dispatch();
  lease.finish({ workUnits: 8 });
  owner.dispose();
}
