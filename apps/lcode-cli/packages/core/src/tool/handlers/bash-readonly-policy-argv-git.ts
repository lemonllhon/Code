import {
  GIT_GLOBAL_DANGEROUS_FLAGS,
  GIT_GLOBAL_NO_VALUE_FLAGS,
  GIT_GLOBAL_VALUE_FLAGS,
  GIT_READONLY_SUBCOMMAND_POLICIES,
} from "./bash-readonly-policy-commands.js";
import {
  isTrustedInWorkspaceGitDirChain,
  type BashReadonlyRuntimeContext,
} from "./bash-git-runtime-safety.js";
import type { BashReadonlyCommandPolicy } from "./bash-readonly-policy-types.js";
import { isArgvAllowedByPolicy } from "./bash-readonly-policy-argv-flags.js";

const GIT_ATTACHED_DANGEROUS_SHORT_FLAGS = ["-c", "-C"];

export function isGitReadOnlyCommand(
  argv: readonly string[],
  context?: BashReadonlyRuntimeContext,
): boolean {
  const normalized = normalizeGitArgv(argv, context);
  if (!normalized) return false;

  for (const [commandPrefix, policy] of sortedGitPolicies()) {
    const prefixWords = commandPrefix.split(" ");
    if (!prefixWords.every((word, index) => normalized[index] === word)) continue;
    if (
      policy.additionalCommandIsDangerousCallback?.(
        commandPrefix,
        normalized.slice(prefixWords.length),
      )
    )
      return false;
    return isArgvAllowedByPolicy(normalized, policy, "git", prefixWords.length);
  }

  return false;
}

function normalizeGitArgv(
  argv: readonly string[],
  context?: BashReadonlyRuntimeContext,
): readonly string[] | undefined {
  const normalized = ["git"];
  const cDirs: string[] = [];
  for (let index = 1; index < argv.length; index += 1) {
    const word = argv[index];
    if (!word) continue;
    if (GIT_GLOBAL_NO_VALUE_FLAGS.has(word)) continue;
    if (word === "-C") {
      const dir = argv[++index];
      if (!dir) return undefined;
      cDirs.push(dir);
      continue;
    }
    if (word.startsWith("-C") && word.length > 2) {
      cDirs.push(word.slice(2));
      continue;
    }
    if (hasDangerousGitGlobalOptionWord(word)) return undefined;
    if (GIT_GLOBAL_VALUE_FLAGS.has(word)) {
      index += 1;
      if (!argv[index]) return undefined;
      continue;
    }
    if (word.startsWith("-")) return undefined;
    if (cDirs.length > 0 && !isTrustedInWorkspaceGitDirChain(cDirs, context)) return undefined;
    normalized.push(...argv.slice(index));
    return normalized;
  }

  return undefined;
}

export function hasDangerousGitGlobalOption(
  argv: readonly string[],
  context?: BashReadonlyRuntimeContext,
): boolean {
  const cDirs: string[] = [];
  let inGlobalOptions = true;
  for (let index = 1; index < argv.length; index += 1) {
    const word = argv[index];
    if (!word) continue;
    if (inGlobalOptions) {
      if (word === "-C") {
        const dir = argv[++index];
        if (!dir) return true;
        cDirs.push(dir);
        continue;
      }
      if (word.startsWith("-C") && word.length > 2) {
        cDirs.push(word.slice(2));
        continue;
      }
      if (GIT_GLOBAL_NO_VALUE_FLAGS.has(word)) continue;
      if (GIT_GLOBAL_VALUE_FLAGS.has(word)) {
        index += 1;
        continue;
      }
      if (!word.startsWith("-")) {
        inGlobalOptions = false;
        continue;
      }
    }
    if (hasDangerousGitGlobalOptionWord(word)) return true;
  }
  return cDirs.length > 0 && !isTrustedInWorkspaceGitDirChain(cDirs, context);
}

function hasDangerousGitGlobalOptionWord(word: string): boolean {
  if (hasDangerousAttachedGitShortOptionWord(word)) return true;
  if (GIT_GLOBAL_DANGEROUS_FLAGS.has(word)) return true;
  return [...GIT_GLOBAL_DANGEROUS_FLAGS].some((flag) => word.startsWith(`${flag}=`));
}

function hasDangerousAttachedGitShortOptionWord(word: string): boolean {
  return GIT_ATTACHED_DANGEROUS_SHORT_FLAGS.some((flag) => {
    return (
      word.length > flag.length &&
      word.startsWith(flag) &&
      (flag === "-C" || word[flag.length] !== "-")
    );
  });
}

let gitPoliciesByLength: Array<[string, BashReadonlyCommandPolicy]> | undefined;

function sortedGitPolicies(): Array<[string, BashReadonlyCommandPolicy]> {
  gitPoliciesByLength ??= [...GIT_READONLY_SUBCOMMAND_POLICIES.entries()].sort((left, right) => {
    return right[0].split(" ").length - left[0].split(" ").length;
  });
  return gitPoliciesByLength;
}
