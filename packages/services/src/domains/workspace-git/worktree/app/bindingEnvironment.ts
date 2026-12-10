import type { CheckoutLease, WorktreeBinding } from "../contract.js";
import type { WorktreePreparationRequest } from "../ownedBindingContract.js";
import type { WorktreeContext } from "./ports.js";
import { prepareBindingRuntime } from "./runtimeEnvironment.js";
import { assertPreparationActive } from "./preparation.js";
import { prepareWorktreeEnvironment } from "./setup.js";

/** 环境 owner 收据与显式 setup 共用原绑定的独占 writer，不认领检出状态。 */
export async function prepareBindingEnvironment(
  context: WorktreeContext,
  binding: WorktreeBinding,
  params: WorktreePreparationRequest,
  writer: CheckoutLease,
) {
  const prepared = await prepareBindingRuntime(context, binding, writer);
  binding = prepared.binding;
  await assertPreparationActive(context, binding);
  if (
    params.setupCommands === undefined &&
    binding.setup?.status === "pending" &&
    !binding.setup.commands.length &&
    binding.preparation?.environmentSource !== "explicit"
  ) {
    // 本机模式不因锁文件存在而擅自安装；托管依赖只认环境 owner 的收据。
    const commands =
      prepared.environment?.dependenciesPrepared ||
      (binding.recovery && binding.environmentPolicy === "local")
        ? []
        : await context.detectSetup(binding.checkoutPath);
    binding = {
      ...binding,
      setup: { ...binding.setup, commands },
      preparation: {
        ...binding.preparation!,
        environmentSource: commands.length ? "detected" : "none",
      },
    };
    await context.store.saveBinding(binding);
  }
  if (params.retrySetup && binding.setup && binding.setup.status !== "completed") {
    const commands = params.setupCommands ?? binding.setup.commands;
    const copyIgnoredPaths = params.copyIgnoredPaths ?? binding.setup.copyIgnoredPaths;
    const changedCommands = JSON.stringify(commands) !== JSON.stringify(binding.setup.commands);
    const changedPaths =
      JSON.stringify(copyIgnoredPaths) !== JSON.stringify(binding.setup.copyIgnoredPaths);
    binding = {
      ...binding,
      setup: {
        ...binding.setup,
        commands,
        copyIgnoredPaths,
        copied: binding.setup.copied && !changedPaths,
        nextCommand: changedCommands ? 0 : binding.setup.nextCommand,
        results: changedCommands ? [] : binding.setup.results,
      },
    };
    await context.store.saveBinding(binding);
  }
  return prepareWorktreeEnvironment(
    context,
    binding,
    Boolean(params.retrySetup),
    prepared.environment?.env,
  );
}
