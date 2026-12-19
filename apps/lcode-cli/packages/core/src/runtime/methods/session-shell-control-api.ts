import {
  getSessionShellSelection,
  initializeSessionShellEnvironmentIfNeeded,
  prepareSessionShellEnvironment,
} from "./config.js";
import { syncLspToolAvailability } from "./embedded-search-branch.js";
import { setMutedMemoryRecall } from "./memory-recall-mute.js";

export function installSessionShellControlApi(proto: Record<string, unknown>): void {
  proto.getSessionShellSelection = getSessionShellSelection;
  proto.initializeSessionShellEnvironmentIfNeeded = initializeSessionShellEnvironmentIfNeeded;
  proto.prepareSessionShellEnvironment = prepareSessionShellEnvironment;
  proto.syncLspToolAvailability = syncLspToolAvailability;
  proto.setMutedMemoryRecall = setMutedMemoryRecall;
}
