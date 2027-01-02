import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "composer lists all projects in sidebar order and scrolls past the fifth search result",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({
        viewport: { width, height: width === 390 ? 360 : 640 },
        hasTouch: width === 390,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => {
        const projects = Array.from({ length: 14 }, (_, index) => {
          const path = index ? `/fixture/app-${index}` : "/fixture/repo";
          return {
            id: index ? `app-${index}` : "project",
            name: `App ${index}`,
            primaryFolderPath: path,
            sourceFolderPaths: [path],
          };
        });
        projects.push({
          id: "suite",
          name: "Lcode",
          primaryFolderPath: "/fixture/suite",
          sourceFolderPaths: ["/fixture/suite", "/fixture/docs"],
        });
        localStorage.setItem(
          "sidebar-fixture-projects",
          JSON.stringify({
            localProjects: projects,
            projectDefinitions: { version: 1, projects },
            lastWorkspaceSession: [{ kind: "local", workspacePath: "/fixture/repo" }],
            recentProjects: ["/fixture/repo"],
            remoteWorkspaceSessions: [],
          }),
        );
        localStorage.setItem(
          "sidebar-fixture-organization",
          JSON.stringify({
            version: 1,
            revision: 1,
            sections: [],
            importedSources: [],
            rootOrders: [
              { kind: "project", workspacePath: "/fixture/suite", localProjectId: "suite" },
            ],
          }),
        );
      });
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?saved-history&project-navigation&project-lifecycle`,
      );
      const sidebar = page.getByTestId("unified-sidebar-tree");
      await sidebar.getByText("Lcode", { exact: true }).waitFor();
      assert.equal(
        await sidebar
          .getByText(/^(Lcode|App 0)$/)
          .first()
          .innerText(),
        "Lcode",
      );
      const trigger = page.getByTestId("composer-workspace-trigger");
      await trigger.click();
      const menu = page.getByRole("menu");
      const rows = menu.getByRole("menuitemcheckbox");
      await rows.first().waitFor();
      assert.equal(await rows.count(), 15);
      assert.equal(await rows.first().innerText(), "Lcode");
      const search = menu.getByPlaceholder("搜索项目");
      await search.fill("APP");
      assert.equal(await rows.count(), 14);
      const last = menu.getByText("App 13", { exact: true });
      const list = menu.locator('[data-slot="dropdown-menu-group"]');
      if (width === 390) {
        await menu.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
        const { x, y, width, height } = await list.boundingBox();
        const client = await page.context().newCDPSession(page);
        for (let swipe = 0; swipe < 2; swipe++) {
          // 滚动惯性未结束时，首次轻触只会停止滚动。等实际滚动结束后再滑动或选择。
          const scroll = await list.evaluateHandle((el) => ({
            done: new Promise((resolve) =>
              el.addEventListener("scrollend", () => resolve(), { once: true }),
            ),
          }));
          for (const [type, fraction] of [
            ["touchStart", 0.9],
            ["touchMove", 0.5],
            ["touchMove", 0.1],
          ]) {
            await client.send("Input.dispatchTouchEvent", {
              type,
              touchPoints: [{ x: x + width / 2, y: y + height * fraction }],
            });
          }
          await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await scroll.evaluate(({ done }) => done);
          await scroll.dispose();
          if (await list.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1))
            break;
        }
        await client.detach();
      } else {
        await list.hover();
        await page.mouse.wheel(0, 1000);
      }
      await page.waitForFunction(
        (el) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
        await list.elementHandle(),
      );
      const create = menu.getByRole("menuitem", { name: "新建项目" });
      for (const item of [search, last, create]) {
        assert.ok(
          await item.evaluate((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          }),
        );
      }
      if (width === 390) await last.tap();
      else await last.click();
      await menu.waitFor({ state: "detached" });
      await page.waitForFunction(
        () => globalThis.__sidebarOrganization.tabState().activeWorkspacePath === "/fixture/app-13",
      );
      await trigger.click();
      await rows.first().waitFor();
      assert.equal(await search.inputValue(), "");
      assert.equal(await rows.count(), 15);
      await rows.first().click();
      await page.waitForFunction(
        () => globalThis.__sidebarOrganization.tabState().activeWorkspacePath === "/fixture/suite",
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
