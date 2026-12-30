import type { TuiSubmitPromptResult } from "@lcode/tui";
import { buildCustomCommandPrompt } from "../../command-center-custom.js";
import { attachCurrentSessionMetadata } from "../metadata.js";
import type { SlashCommand } from "../slash-command-types.js";
import type { CommandCenterDeps, TuiSubmitOptions } from "../types.js";

export async function handleCustomCommand(
  command: Extract<SlashCommand, { type: "unknown" }>,
  deps: CommandCenterDeps,
  options: TuiSubmitOptions,
  originalSlashCommand: string,
): Promise<TuiSubmitPromptResult | undefined> {
  const prompt = await buildCustomCommandPrompt(command.rawName, command.args, deps);
  if (!prompt) return undefined;
  const app = await deps.getApp();
  const result = await app.submitPrompt(prompt, { ...options, originalSlashCommand });
  return attachCurrentSessionMetadata(result, deps, app);
}
