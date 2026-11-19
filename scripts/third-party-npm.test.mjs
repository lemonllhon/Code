import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import YAML from "yaml";
import { assertProductionGraphs, missingProductionPackages } from "./third-party-npm.mjs";

const workspace = YAML.parse(
  await readFile(new URL("../pnpm-workspace.yaml", import.meta.url), "utf8"),
);
const lockfile = YAML.parse(await readFile(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"));
const current = { os: "linux", cpu: "x64", libc: "glibc" };
const policy = { supportedArchitectures: workspace.supportedArchitectures, current };
const canvas = "@napi-rs/canvas";
const gnu = "@napi-rs/canvas-linux-arm64-gnu";
const musl = "@napi-rs/canvas-linux-arm64-musl";
const version = "0.1.100";
const key = (name) => `${name}@${version}`;
const edges = (...names) => Object.fromEntries(names.map((name) => [name, version]));
const importEdges = (refs) =>
  Object.fromEntries(Object.entries(refs).map(([name, version]) => [name, { version }]));
const installed = (...names) => new Map(names.map((name) => [key(name), {}]));
const fixture = (
  { dependencies = {}, optionalDependencies = {}, devDependencies = {} } = {},
  snapshots = {},
  packages = {},
) => ({
  lockfileVersion: "9.0",
  importers: {
    ".": {
      dependencies: importEdges(dependencies),
      optionalDependencies: importEdges(optionalDependencies),
      devDependencies: importEdges(devDependencies),
    },
  },
  snapshots,
  packages: Object.fromEntries(
    Object.keys(snapshots).map((id) => {
      const base = id.split("(")[0];
      return [base, packages[base] ?? {}];
    }),
  ),
});

function canvasGraph(optional = [gnu, musl]) {
  const names = [canvas, ...optional];
  return fixture(
    { dependencies: edges(canvas) },
    {
      ...Object.fromEntries(names.map((name) => [key(name), {}])),
      [key(canvas)]: { optionalDependencies: edges(...optional) },
    },
    lockfile.packages,
  );
}

test("Linux glibc may omit musl, but the configured arm64 glibc dependency is required", () => {
  const graph = canvasGraph();
  for (const actual of [graph, canvasGraph([gnu])]) {
    const required = assertProductionGraphs(graph, actual, policy);
    assert.deepEqual(missingProductionPackages(required, installed(canvas, gnu)), [
      { name: musl, version },
    ]);
    assert.deepEqual(missingProductionPackages(required, installed(canvas, gnu, musl)), []);
    assert.throws(
      () => missingProductionPackages(required, installed(canvas)),
      /canvas-linux-arm64-gnu/u,
    );
  }
  assert.throws(
    () => assertProductionGraphs(graph, canvasGraph([]), policy),
    /Missing:.*canvas-linux-arm64-gnu/u,
  );
  for (const settings of [
    { current: { ...current, libc: "musl" } },
    {
      supportedArchitectures: {
        ...policy.supportedArchitectures,
        libc: ["current", "glibc", "musl"],
      },
    },
  ]) {
    assert.throws(
      () => assertProductionGraphs(graph, canvasGraph([gnu]), { ...policy, ...settings }),
      /Missing:.*canvas-linux-arm64-musl/u,
    );
  }
});

test("an excluded subtree is required when a second path reaches a package on a supported or required edge", () => {
  const child = "portable-child";
  const snapshots = { [key(musl)]: { dependencies: edges(child) }, [key(child)]: {} };
  const graph = fixture({ optionalDependencies: edges(musl) }, snapshots, lockfile.packages);
  const required = assertProductionGraphs(graph, fixture(), policy);
  assert.deepEqual(missingProductionPackages(required, installed()), [
    { name: musl, version },
    { name: child, version },
  ]);
  for (const dependencies of [edges(child), edges(musl)]) {
    const mixed = fixture(
      { dependencies, optionalDependencies: edges(musl) },
      snapshots,
      lockfile.packages,
    );
    assert.throws(() => assertProductionGraphs(mixed, fixture(), policy), /Missing:/u);
    assert.throws(
      () => missingProductionPackages(assertProductionGraphs(mixed, mixed, policy), installed()),
      /Missing installed dependency/u,
    );
  }
});

test("optional packages of unknown applicability and required platform packages fail closed", () => {
  for (const name of ["portable-package", "unknown-platform-package"]) {
    const graph = fixture({ optionalDependencies: edges(name) }, { [key(name)]: {} });
    assert.throws(() => assertProductionGraphs(graph, fixture(), policy), /Missing:/u);
  }
  const android = "@napi-rs/canvas-android-arm64";
  const graph = fixture(
    { dependencies: edges(android) },
    { [key(android)]: {} },
    lockfile.packages,
  );
  assert.throws(() => assertProductionGraphs(graph, fixture(), policy), /Missing:/u);
});

test("optional platform constraints honor configured targets, negative conditions, and unknown libc", () => {
  const name = "native-fixture";
  for (const [constraints, supportedArchitectures, host, excluded] of [
    [{ os: ["!linux"] }, {}, current, true],
    [{ cpu: ["!x64"] }, {}, current, true],
    [{ os: ["darwin"], cpu: ["arm64"] }, {}, current, true],
    [{ os: ["any"] }, {}, current, false],
    [{ os: "linux" }, {}, current, false],
    [{ cpu: ["!arm64"] }, { cpu: ["x64", "arm64"] }, current, true],
    [{ os: ["!win32"] }, {}, { os: "darwin", cpu: "arm64" }, false],
    [{ os: ["win32"], cpu: ["arm64"] }, {}, { os: "win32", cpu: "arm64" }, false],
    [{ cpu: ["arm64"] }, { cpu: ["current", "arm64"] }, current, false],
    [{ libc: ["musl"] }, {}, { os: "win32", cpu: "x64" }, false],
    [{ libc: ["musl"] }, { libc: ["glibc"] }, { os: "win32", cpu: "x64" }, false],
  ]) {
    const graph = fixture(
      { optionalDependencies: edges(name) },
      { [key(name)]: {} },
      { [key(name)]: constraints },
    );
    const required = assertProductionGraphs(graph, graph, {
      supportedArchitectures,
      current: host,
    });
    if (excluded) assert.equal(missingProductionPackages(required, installed()).length, 1);
    else
      assert.throws(
        () => missingProductionPackages(required, installed()),
        /Missing installed dependency/u,
      );
  }
});

test("stale installed versions remain blocking even on excluded optional paths", () => {
  const actual = canvasGraph([gnu]);
  actual.importers["."].optionalDependencies[musl] = { version: "0.0.1" };
  actual.snapshots[`${musl}@0.0.1`] = {};
  actual.packages[`${musl}@0.0.1`] = { libc: ["musl"] };
  assert.throws(() => assertProductionGraphs(canvasGraph(), actual, policy), /Stale:.*0\.0\.1/u);
});

test("alias and peer snapshot identities retain exact edge kinds and omit dev and workspace links", () => {
  const parent = "fixture-parent";
  const optionalRef = `${key(parent)}(peer@1)`;
  const requiredRef = `${key(parent)}(peer@2)`;
  const graph = fixture(
    {
      dependencies: {
        "alias-a": optionalRef,
        "alias-b": requiredRef,
        local: "link:packages/local",
      },
      devDependencies: edges("build-tool"),
    },
    {
      [optionalRef]: { optionalDependencies: edges(musl) },
      [requiredRef]: { dependencies: edges(musl) },
      [key(musl)]: {},
      [key("build-tool")]: {},
    },
    lockfile.packages,
  );
  const required = assertProductionGraphs(graph, graph, policy);
  assert.deepEqual([...required.keys()].sort(), [key(musl), key(parent)].sort());
  assert.throws(
    () => missingProductionPackages(required, installed(parent)),
    /Missing installed dependency/u,
  );
});

test("snapshot traversal does not expand repeated references or recursive cycles", () => {
  const snapshots = { [key("top")]: { dependencies: edges("a0", "b0") } };
  for (let level = 0; level < 28; level++) {
    const dependencies = level === 27 ? edges("top") : edges(`a${level + 1}`, `b${level + 1}`);
    snapshots[key(`a${level}`)] = { dependencies };
    snapshots[key(`b${level}`)] = { dependencies };
  }
  const graph = fixture({ dependencies: edges("top") }, snapshots);
  assert.equal(assertProductionGraphs(graph, graph, policy).size, 57);
});

test("unsupported locks, missing workspace importers and dangling snapshot references fail", () => {
  const graph = canvasGraph();
  assert.throws(
    () => assertProductionGraphs({ ...graph, lockfileVersion: "8.0" }, graph),
    /Unsupported pnpm lockfile/u,
  );
  assert.throws(
    () => assertProductionGraphs(graph, { ...graph, importers: {} }),
    /workspace importer/u,
  );
  delete graph.snapshots[key(gnu)];
  assert.throws(() => assertProductionGraphs(graph, graph, policy), /Missing pnpm snapshot/u);
});
