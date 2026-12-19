import assert from "node:assert/strict";
import test from "node:test";
import { ConfigKey, DefaultRuntimeConfig } from "@lcode/contracts";
import { createConfigPort, LCodeConfigFileSchema } from "./index.js";

test("memory observations default on while ranking experiments stay opt-in and independent", () => {
  assert.equal(DefaultRuntimeConfig.memory.observationEnabled, true);
  assert.equal(DefaultRuntimeConfig.memory.rankingExperimentEnabled, false);
  const defaults = createConfigPort();
  assert.equal(defaults.get(ConfigKey.MemoryObservationEnabled), true);
  assert.equal(defaults.get(ConfigKey.MemoryRankingExperimentEnabled), false);
  assert.equal(defaults.getAll().memory.observationEnabled, true);
  const disabledConfig = {
    memory: { use: true, observationEnabled: false, rankingExperimentEnabled: false },
  };
  assert.deepEqual(LCodeConfigFileSchema.parse(disabledConfig), disabledConfig);
  const disabled = createConfigPort(disabledConfig);
  assert.equal(disabled.getAll().memory.observationEnabled, false);
  assert.equal(disabled.getAll().memory.rankingExperimentEnabled, false);
});
