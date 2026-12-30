import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { runCli } from "./skill-files.mjs";
import { validateEvalCases } from "./validate-evals.mjs";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;

function checkObservation(observation, expected) {
  if (observation == null) return "incomplete";
  if (typeof observation.triggered !== "boolean" || typeof observation.passed !== "boolean") {
    throw new Error("Each observation requires boolean triggered and passed");
  }
  if (!observation.passed || observation.triggered !== expected) return "failed";
  return nonempty(observation.output) ? "passed" : "incomplete";
}

function comparePair(item, states, other, version, rounds) {
  const candidate = states.candidate;
  const reference = states[other];
  if (candidate === "incomplete" || reference === "incomplete") return "incomplete";
  if (candidate === "failed") return reference === "failed" ? "both-failed" : other;
  if (reference === "failed") return "candidate";
  if (item.candidate.output === item[other].output) return "tie";

  // 票与输入版本、样例、对照和顺序绑定，不能把旧评审票套在修订后的输出上。
  const key = digest([version, item.id, other]);
  const first = Number.parseInt(key[0], 16) % 2;
  const ballots = rounds.map((round, index) => {
    const [a, b] = index === first ? ["candidate", other] : [other, "candidate"];
    const id = digest([key, index]);
    round.push({
      id,
      prompt: item.prompt,
      expected: item.expected,
      a: item[a].output,
      b: item[b].output,
    });
    return { id, a, b };
  });
  return ballots;
}

function readVotes(votes, rounds) {
  if (!Array.isArray(votes)) throw new Error("Votes must be an array");
  const ids = new Set(rounds.flat().map((item) => item.id));
  const choices = new Map();
  for (const vote of votes) {
    if (!ids.has(vote?.id)) throw new Error("Unknown or stale ballot");
    if (choices.has(vote.id)) throw new Error("Duplicate ballot");
    if (!["a", "b", "tie"].includes(vote.choice)) throw new Error("Expected a, b or tie");
    choices.set(vote.id, vote.choice);
  }
  return choices;
}

function verdict(pair, choices) {
  if (typeof pair === "string") return pair;
  const [first, second] = pair.map((ballot) => {
    const choice = choices.get(ballot.id);
    if (choice === "tie") return "tie";
    return choice && ballot[choice];
  });
  // 两个次序都选中同一份输出才算偏好一致，单票或位置偏差不判胜负。
  return first && first === second ? first : "inconclusive";
}

function compareTrials(data, votes) {
  const validation = validateEvalCases(data);
  if (!validation.valid) throw new Error(validation.errors.join("\n"));
  if (new Set(data.cases.map((item) => item.shouldTrigger)).size !== 2) {
    throw new Error("Include positive and negative trigger cases");
  }
  const ablate = data.rule !== undefined || data.cases.some((item) => "withoutRule" in item);
  if (ablate && !nonempty(data.rule)) throw new Error("Name the single removed rule");
  const version = digest(data);
  const rounds = [[], []];
  const pairs = data.cases.map((item) => {
    const roles = ablate ? ["baseline", "candidate", "withoutRule"] : ["baseline", "candidate"];
    const states = Object.fromEntries(
      roles.map((role) => [role, checkObservation(item[role], item.shouldTrigger)]),
    );
    return {
      id: item.id,
      failed: roles.filter((role) => states[role] === "failed"),
      incomplete: roles.filter((role) => states[role] === "incomplete"),
      baseline: comparePair(item, states, "baseline", version, rounds),
      ...(ablate ? { withoutRule: comparePair(item, states, "withoutRule", version, rounds) } : {}),
    };
  });
  if (votes === undefined) {
    for (const round of rounds) round.sort((left, right) => left.id.localeCompare(right.id));
    return { modelEvaluated: false, rounds };
  }
  const choices = readVotes(votes, rounds);
  return {
    modelEvaluated: false,
    cases: pairs.map(({ id, failed, incomplete, baseline, withoutRule }) => ({
      id,
      failed,
      incomplete,
      vsBaseline: verdict(baseline, choices),
      ...(ablate ? { vsWithoutRule: verdict(withoutRule, choices) } : {}),
    })),
  };
}

runCli(import.meta.url, async () => {
  const { positionals } = parseArgs({ allowPositionals: true });
  const [action, results, votes] = positionals;
  if (action === "prepare" && positionals.length === 2) {
    console.log(JSON.stringify(compareTrials(await readJson(results))));
  } else if (action === "score" && positionals.length === 3) {
    console.log(JSON.stringify(compareTrials(await readJson(results), await readJson(votes))));
  } else {
    throw new Error(
      "Usage: node compare-evals.mjs prepare <results.json> or score <results.json> <votes.json>",
    );
  }
});
