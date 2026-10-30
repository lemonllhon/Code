import type { WorktreeBinding } from "../contract.js";
import type { WorktreeContext } from "./ports.js";
import { assertPreparationActive, preparationProgress } from "./preparation.js";

export async function prepareWorktreeEnvironment(
  context: WorktreeContext,
  binding: WorktreeBinding,
  retry: boolean,
  /** 冻结上下文覆盖键值（spec §9.2）；spawn 时合并进宿主环境，不改 Host process.env。 */
  frozenEnv?: Record<string, string>,
) {
  if (!binding.setup || binding.setup.status === "completed") return binding;
  if (["running", "failed"].includes(binding.setup.status) && !retry)
    throw new Error("Worktree setup needs explicit retry after failure or interrupted execution");
  let value = binding;
  await assertPreparationActive(context, value);
  let setup = { ...binding.setup, status: "pending" as const };
  if (!setup.copied) {
    try {
      await context.copyIgnoredFiles(
        value.repositoryRoot,
        value.checkoutPath,
        setup.copyIgnoredPaths,
      );
    } catch (error) {
      await context.store.saveBinding({
        ...value,
        status: "failed",
        setup: { ...setup, status: "failed" },
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString(),
      });
      throw error;
    }
    setup = { ...setup, copied: true };
    value = { ...value, setup, updatedAt: new Date().toISOString() };
    await context.store.saveBinding(value);
  }
  for (let index = setup.nextCommand; index < setup.commands.length; index += 1) {
    await assertPreparationActive(context, value);
    const command = setup.commands[index]!;
    // P2-07a：依赖阶段投影（spec §15.1）——首条 setup 命令前标记，五阶段卡消费。
    value = {
      ...value,
      preparation: value.preparation
        ? { ...value.preparation, runtimeStage: "preparingDependencies" }
        : value.preparation,
      setup: { ...setup, status: "running", nextCommand: index },
      updatedAt: new Date().toISOString(),
    };
    await context.store.saveBinding(value);
    value = await preparationProgress(context, value, "environment", `$ ${command}\n`);
    let result;
    let streamed = false;
    try {
      result = await context.runSetup(
        value.checkoutPath,
        command,
        async (output) => {
          streamed = true;
          value = await preparationProgress(context, value, "environment", output);
        },
        frozenEnv,
      );
    } catch (error) {
      result = { exitCode: 1, output: error instanceof Error ? error.message : String(error) };
      // 执行异常不是已推送的 stdout/stderr；即使此前有流式输出，也必须补写最终失败原因。
      streamed = false;
    }
    const results = [
      ...setup.results,
      { command, exitCode: result.exitCode, output: result.output.slice(-65536) },
    ];
    value = await preparationProgress(
      context,
      value,
      "environment",
      `${streamed ? "" : result.output.slice(-65536)}\nExit code: ${result.exitCode}\n`,
    );
    await assertPreparationActive(context, value);
    if (result.exitCode !== 0) {
      // 原先只返回命令名，CLI/会话无法看到 npm 等工具的实际报错；持久记录与调用方共用有界诊断。
      const output = result.output.trim();
      const truncated = result.outputTruncated || output.length > 4096;
      const head =
        "outputHead" in result && typeof result.outputHead === "string"
          ? result.outputHead.trim()
          : "";
      const diagnostic = output
        ? truncated && head
          ? `[Output truncated; showing the beginning and end]\n${head.slice(0, 2048)}\n[... middle output omitted ...]\n${output.slice(-2048)}`
          : `${truncated ? "[Output truncated; showing the end]\n" : ""}${output.slice(-4096)}`
        : "No diagnostic output was produced.";
      const message = `Worktree setup failed: ${command} (exit code ${result.exitCode})\n${diagnostic}`;
      await context.store.saveBinding({
        ...value,
        status: "failed",
        setup: { ...setup, status: "failed", nextCommand: index, results },
        error: message,
        updatedAt: new Date().toISOString(),
      });
      throw new Error(message);
    }
    setup = { ...setup, nextCommand: index + 1, results };
    value = { ...value, setup, updatedAt: new Date().toISOString() };
    await context.store.saveBinding(value);
  }
  if (!setup.commands.length)
    value = await preparationProgress(
      context,
      value,
      "environment",
      "No dependency setup selected; project preparation remains part of the task.\n",
    );
  return { ...value, setup: { ...setup, status: "completed" as const } };
}
