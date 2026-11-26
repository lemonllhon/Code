import type { TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSidebarOrganizationService } from "./node.js";

export async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "lcode-sidebar-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "organization.json");
  return { path, service: createSidebarOrganizationService(path) };
}
