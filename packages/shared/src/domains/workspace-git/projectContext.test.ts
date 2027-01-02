import assert from "node:assert/strict";
import test from "node:test";
import { buildProjectContextSnapshot, formatProjectContextSnapshot } from "./projectContext.js";
import { projectDefinitionSchema, supportsProjectCombinationRule } from "./projectDefinitions.js";
import { buildRemoteWorkspaceIdentity } from "../runtime-environment/remote-workspace-identity.js";
import {
  resolveWorktreeBindingHealthKind,
  worktreeBindingFaultSchema,
  worktreeExecutionBindingSchema,
} from "../../lcode-protocol/index.js";

test("the discard journal validates a preserved branch and commit together and still reads legacy records", () => {
  const journal = worktreeExecutionBindingSchema.shape.deletion;
  const old = { requestId: "delete" };
  assert.deepEqual(journal.parse(old), old);
  const frozen = { ...old, preservedCheckout: { branch: "topic", head: "abc123" } };
  assert.deepEqual(journal.parse(frozen), frozen);
  assert.equal(
    journal.safeParse({ ...old, preservedCheckout: { branch: "topic" } }).success,
    false,
  );
});

test("only known single-worktree health faults cross project admission", () => {
  const message = "Check the registered branch";
  for (const kind of ["branch-changed", "missing", "ownership-changed", "unavailable"]) {
    const reasonCode = `guard.worktreeBinding.${kind}`;
    assert.equal(resolveWorktreeBindingHealthKind(reasonCode), kind);
    assert.ok(worktreeBindingFaultSchema.safeParse({ reasonCode, message }).success);
  }
  for (const reasonCode of [
    undefined,
    "guard.worktreeRecoveryRequired",
    "guard.worktreeBinding.other",
  ]) {
    assert.equal(resolveWorktreeBindingHealthKind(reasonCode), undefined);
    assert.equal(worktreeBindingFaultSchema.safeParse({ reasonCode, message }).success, false);
  }
  const reasonCode = "guard.worktreeBinding.missing";
  assert.equal(
    worktreeBindingFaultSchema.safeParse({ reasonCode, message, extra: true }).success,
    false,
  );
  assert.equal(worktreeBindingFaultSchema.safeParse({ reasonCode, message: "" }).success, false);
});

test("primary execution member is frozen separately from the historical project anchor", () => {
  const project = {
    id: "p",
    name: "Project",
    primaryFolderPath: "/anchor",
    sourceFolderPaths: ["/anchor", "/api"],
    primaryMemberId: "api",
    members: [
      { id: "anchor", path: "/anchor", role: "", label: "", description: "", enabled: true },
      { id: "api", path: "/api", role: "", label: "", description: "", enabled: true },
    ],
  };
  const first = buildProjectContextSnapshot(
    { localProjects: [project] },
    { workspacePath: "/anchor" },
  )!;
  assert.equal(first.execution.workspacePath, "/api");
  assert.equal(first.origin.workspacePath, "/anchor");
  project.primaryMemberId = "anchor";
  assert.equal(first.execution.workspacePath, "/api");
  assert.equal(
    buildProjectContextSnapshot({ localProjects: [project] }, { workspacePath: "/anchor" })!
      .execution.workspacePath,
    "/anchor",
  );
});

test("execution sets retain project identity after removing the historical primary, without crossing Hosts", () => {
  const origin = { workspacePath: "/old" };
  const project = {
    id: "p",
    name: "Project",
    revision: 3,
    primaryFolderPath: "/kept",
    sourceFolderPaths: ["/kept"],
  };
  const workspace = { workspacePath: "/old/checkout", executionSetRef: { projectId: "p", origin } };
  const current = buildProjectContextSnapshot({ localProjects: [project] }, workspace)!;
  assert.equal(current.origin.workspacePath, "/old");
  assert.equal(current.execution.workspacePath, "/kept");
  assert.equal(current.members.length, 1);
  assert.equal(
    buildProjectContextSnapshot(
      {
        localProjects: [],
        projectDefinitions: {
          version: 1,
          projects: [
            {
              ...project,
              workspaceIdentity: buildRemoteWorkspaceIdentity("/kept", {
                kind: "ssh",
                host: "other.invalid",
                username: "fixture",
              }),
            },
          ],
        },
      },
      workspace,
    ),
    null,
  );
  assert.equal(
    buildProjectContextSnapshot(
      { localProjects: [project] },
      { ...workspace, executionSetRef: { ...workspace.executionSetRef, projectId: "another" } },
    ),
    null,
  );
});

test("execution set sessions resolve latest settings through their original project scope", () => {
  const project = {
    id: "p",
    name: "Project",
    revision: 2,
    primaryFolderPath: "/project",
    sourceFolderPaths: ["/project", "/api", "/edge"],
  };
  const context = buildProjectContextSnapshot(
    { localProjects: [project] },
    {
      workspacePath: "/project/.lcode/worktree",
      executionSetRef: { origin: { workspacePath: "/project" } },
    },
  );
  assert.equal(context?.revision, 2);
  assert.equal(context?.members.length, 3);
  assert.equal(context?.origin.workspacePath, "/project");
  assert.match(
    formatProjectContextSnapshot(context!),
    /Earlier conversation and summaries may describe an older project scope/,
  );
});
test("project scope is explicit without MCP and does not confuse same-path remote projects", () => {
  const local = {
    id: "local",
    name: "Shop",
    primaryFolderPath: "/web",
    sourceFolderPaths: ["/web", "/api"],
  };
  const remote = { ...local, id: "remote", workspaceIdentity: "remote-scope" };
  const settings = {
    localProjects: [local],
    projectDefinitions: { version: 1 as const, projects: [local, remote] },
  };
  const snapshot = buildProjectContextSnapshot(settings, {
    workspacePath: "/web",
    workspaceIdentity: "remote-scope",
  })!;
  assert.equal(snapshot.projectId, "remote");
  assert.deepEqual(
    snapshot.members.map((member) => member.workspacePath),
    ["/web", "/api"],
  );
  const formatted = formatProjectContextSnapshot(snapshot);
  assert.match(formatted, /\/api/);
  const members = JSON.parse(
    formatted.slice(formatted.indexOf("{"), formatted.lastIndexOf("}") + 1),
  ).members;
  assert.equal(members.filter((member: { primary: boolean }) => member.primary).length, 1);
  assert.equal(
    buildProjectContextSnapshot(settings, {
      workspacePath: "/web",
      workspaceIdentity: "other-source",
    }),
    null,
  );
  remote.name = "Changed";
  assert.equal(snapshot.name, "Shop");
});

test("model context names the logical project and explicit local and remote targets in either direction", () => {
  const workspaceIdentity = buildRemoteWorkspaceIdentity("/srv/app", {
    kind: "ssh",
    host: "device.example.test",
    username: "dev",
  });
  const project = {
    id: "mixed",
    name: "Unified project",
    primaryFolderPath: "/srv/app",
    sourceFolderPaths: ["/srv/app"],
    workspaceIdentity,
    primaryMemberId: "remote",
    members: [
      {
        id: "remote",
        path: "/srv/app",
        role: "deployment",
        label: "Server",
        description: "Remote deployment",
        enabled: true,
        source: { kind: "remote" as const, deviceId: "device", workspaceIdentity },
      },
      {
        id: "local",
        path: "E:/work/app",
        role: "development",
        label: "Development",
        description: "Local development",
        enabled: true,
        source: { kind: "local" as const },
      },
    ],
  };
  const snapshot = buildProjectContextSnapshot(
    { localProjects: [], projectDefinitions: { version: 1, projects: [project] } },
    { workspacePath: "/srv/app", workspaceIdentity },
  )!;
  snapshot.members.forEach((member) => {
    member.routeToken = "private-capability";
  });
  const text = formatProjectContextSnapshot(snapshot);
  const data = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  assert.equal(data.name, "Unified project");
  assert.equal(data.members[0].environment, "remote");
  assert.equal(data.members[0].primary, true);
  assert.equal(data.members[1].environment, "local");
  assert.equal(data.members[1].primary, false);
  assert.match(text, /either direction/);
  assert.doesNotMatch(text, /private-capability/);
});

test("direct and derived projects share rule eligibility, including legacy source folders", () => {
  const direct = {
    id: "base",
    name: "Base",
    primaryFolderPath: "/a",
    sourceFolderPaths: ["/a", "/b"],
  };
  const rule = { content: "Direct coordination", members: [{ id: "legacy-1", key: "/b" }] };
  const single = { ...direct, sourceFolderPaths: ["/a"] };
  const derived = { ...single, id: "project-combination:only", baseProjectId: direct.id };
  assert.ok(supportsProjectCombinationRule(direct));
  assert.ok(supportsProjectCombinationRule(derived));
  assert.equal(supportsProjectCombinationRule(single), false);
  assert.ok(projectDefinitionSchema.safeParse({ ...derived, combinationRule: rule }).success);
  assert.equal(
    projectDefinitionSchema.safeParse({ ...single, combinationRule: rule }).success,
    false,
  );
  const project = projectDefinitionSchema.parse({ ...direct, combinationRule: rule });
  const context = buildProjectContextSnapshot(
    { localProjects: [project] },
    { workspacePath: "/a" },
  )!;
  assert.equal(context.combinationRule, rule.content);
  assert.match(formatProjectContextSnapshot(context), /Direct coordination/);
  assert.doesNotMatch(
    formatProjectContextSnapshot({ ...context, members: context.members.slice(0, 1) }),
    /Direct coordination/,
  );
});

test("combination text requires the saved members at model delivery", () => {
  const context = buildProjectContextSnapshot(
    {
      localProjects: [],
      projectDefinitions: {
        version: 1,
        projects: [
          {
            id: "project-combination:test",
            baseProjectId: "base",
            name: "mixed",
            primaryFolderPath: "/a",
            sourceFolderPaths: ["/a", "/b"],
            combinationRule: {
              content: "Private joint policy",
              members: [{ id: "legacy-1", key: "/b" }],
            },
          },
        ],
      },
    },
    { workspacePath: "/a", projectCombinationId: "project-combination:test" },
  )!;
  assert.match(formatProjectContextSnapshot(context), /Private joint policy/);
  const subset = { ...context, members: context.members.slice(0, 1) };
  assert.doesNotMatch(formatProjectContextSnapshot(subset), /Private joint policy/);
});
