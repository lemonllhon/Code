import assert from "node:assert/strict";
import test from "node:test";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";

test("only limited Java diagnostics qualify for read-only execution", () => {
  for (const cmd of ["java -version", "jps", "jps -l"]) {
    assert.equal(isRuntimeReadOnlyBashCommand(cmd), true, cmd);
  }
  for (const cmd of [
    "mvn -v",
    "mvn --version",
    "jps -m",
    "jps -v",
    "jps -lm",
    "jps -lv",
    "jps -lvm",
  ]) {
    assert.equal(isRuntimeReadOnlyBashCommand(cmd), false, cmd);
  }
});
