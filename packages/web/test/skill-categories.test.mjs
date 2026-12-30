import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createSkillsService } from "../../services/src/domains/extensions/skills/skillsService.ts";
import { join } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
test(
  "skills settings groups, filters, assigns, creates, renames and removes categories without deleting skills",
  { timeout: 150000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const previous = process.env.LCODE_DATA_BASE_DIR;
    const root = await mkdtemp(join(tmpdir(), "skills-browser-"));
    t.after(async () => {
      if (previous === undefined) delete process.env.LCODE_DATA_BASE_DIR;
      else process.env.LCODE_DATA_BASE_DIR = previous;
      await rm(root, { recursive: true, force: true });
    });
    for (const width of [1280, 320]) {
      const en = width === 320;
      const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: en });
      const data = join(root, String(width));
      process.env.LCODE_DATA_BASE_DIR = data;
      const workspacePath = join(data, "project");
      const personal = width === 1280;
      const service = createSkillsService({ isDesktopRuntime: true });
      await mkdir(workspacePath, { recursive: true });
      const seed = async (name, description, plugin) => {
        const base = plugin
          ? join(
              data,
              ".lcode",
              "cli",
              "plugins",
              "cache",
              "lcode-plugins-official",
              plugin,
              "0.1.0",
            )
          : join(personal ? data : workspacePath, ".lcode");
        if (plugin) {
          await mkdir(join(base, ".lcode-plugin"), { recursive: true });
          await writeFile(
            join(base, ".lcode-plugin", "plugin.json"),
            JSON.stringify({ name: plugin }),
          );
        }
        const dir = join(base, "skills", name);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, "SKILL.md"),
          plugin
            ? await readFile(
                new URL(
                  `../../../apps/lcode-cli/plugins/${plugin}-plugin/skills/${name}/SKILL.md`,
                  import.meta.url,
                ),
              )
            : [
                "---",
                "name: " + name,
                "description: " + description,
                "disable-model-invocation: true",
                "---",
                "",
                "Sample",
              ].join("\n"),
        );
      };
      await seed("chatcut-video-editor", "Edit a short video.");
      await seed("sample", "Example for this workspace.");
      await seed("verifiable-delivery", "Prepare checks.", "lemon-workflow");
      await seed("web-gui-tester", "Test websites.", "browser-use");
      await seed("skill-creator", "Create a skill.", "skill-creator");
      await page.exposeFunction("listSkills", async () => ({
        ...(await service.list({ workspacePath })),
        watchPaths: [],
      }));
      await page.exposeFunction("setSkillMode", ({ skillId, mode }) =>
        service.setMode({ workspacePath, skillId, mode }),
      );
      await page.exposeFunction("updateSkillCategories", ({ action, expectedRevision }) =>
        service.updateCategories({ workspacePath, action, expectedRevision }),
      );
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      page.setDefaultTimeout(8000);
      const url =
        "http://127.0.0.1:" +
        port +
        "/test/fixtures/skill-categories.html?categories" +
        (en ? "&english" : "&personal");
      await page.goto(url, { timeout: 30000 });
      const id = (name) => page.getByTestId("skill-" + name);
      const noOverflow = async () =>
        assert.equal(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth > innerWidth + 1 ||
              [...document.querySelectorAll('[role="dialog"]')].some(
                (n) => n.scrollWidth > n.clientWidth + 2,
              ),
          ),
          false,
        );
      const screenshot = async (name) => {
        if (process.env.LCODE_CHECK_SCREENSHOTS) {
          await mkdir(process.env.LCODE_CHECK_SCREENSHOTS, { recursive: true });
          await page.screenshot({
            animations: "disabled",
            path: join(process.env.LCODE_CHECK_SCREENSHOTS, width + "-" + name + ".png"),
          });
        }
      };
      await id("categories-manage").waitFor();
      await id("group-verification").getByText("verifiable-delivery").waitFor();
      await noOverflow();
      await screenshot("list");
      const demandLabel = en ? "On demand" : "按需使用";
      for (const [name, label] of [
        ["skill-creator", demandLabel],
        ["web-gui-tester", en ? "Automatic" : "自动使用"],
        ["verifiable-delivery", en ? "Automatic" : "自动使用"],
      ]) {
        await page
          .getByRole("combobox", { name: (en ? "Usage mode: " : "使用模式：") + name, exact: true })
          .getByText(label, { exact: true })
          .waitFor();
      }
      const editorMode = page.getByRole("combobox", {
        name: en ? "Usage mode: chatcut-video-editor" : "使用模式：chatcut-video-editor",
        exact: true,
      });
      await editorMode.click();
      const demandOption = page.getByRole("option", { name: demandLabel, exact: true });
      await demandOption.waitFor();
      await screenshot("switch-mode");
      await demandOption.click();
      await editorMode.getByText(demandLabel, { exact: true }).waitFor();
      await id("filter-verification").click();
      assert.equal(await id("group-media").count(), 0);
      await id("by-source").click();
      await id("group-direct").waitFor({ state: "hidden" });
      await id("search").fill(en ? "Design & media" : "设计与媒体");
      await id("filter-all").click();
      await id("group-direct").getByText("chatcut-video-editor", { exact: true }).waitFor();
      await id("search").fill("");
      await id("by-category").click();
      await id("categories-manage").click();
      await id("category-name").fill("  ALL  ");
      assert.ok(await id("category-add").isDisabled());
      await id("category-name").fill("Delivery");
      await id("category-add").click();
      const first = page.locator('[data-testid^="skill-category-rename-custom:"]').first();
      await first.waitFor();
      const category = (await service.list({ workspacePath })).categories.custom[0].id;
      await noOverflow();
      await screenshot("manage");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      const delivery = id("group-" + category);
      await id("category-select-verifiable-delivery").click();
      await page.getByRole("menuitemradio", { name: "Delivery", exact: true }).click();
      await delivery.getByText("verifiable-delivery", { exact: true }).waitFor();
      await delivery.getByRole("heading").click();
      await delivery.getByText("verifiable-delivery", { exact: true }).waitFor({ state: "hidden" });
      await delivery.getByRole("heading").click();
      await delivery.getByText("verifiable-delivery", { exact: true }).click();
      assert.match(await id("category-detail").textContent(), /Delivery/);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await id("categories-manage").click();
      await id("category-rename-" + category).click();
      await id("category-edit-name").fill("Shipping");
      await service.updateCategories({
        workspacePath,
        expectedRevision: (await service.list({ workspacePath })).categories.revision,
        action: { type: "rename", id: category, name: "External change" },
      });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page
        .getByRole("dialog")
        .getByRole("alert")
        .filter({ hasText: "External change" })
        .waitFor();
      assert.equal(await id("category-edit-name").inputValue(), "Shipping");
      assert.ok(await id("category-edit-save").isDisabled());
      await id("category-acknowledge").click();
      await id("category-edit-save").click();
      await id("category-rename-" + category).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.match(await delivery.getByRole("heading").textContent(), /Shipping/);
      await id("filter-" + category).click();
      await id("categories-new-skill").click();
      assert.match(await id("create-category").textContent(), /Shipping/);
      await id("create-name").fill("sample");
      await id("create-description").fill("Sample");
      await id("create-body").fill("测".repeat(34000));
      assert.ok(await id("create-submit").isDisabled());
      await page.getByRole("alert").first().waitFor();
      await id("create-body").fill("Saved instructions");
      await id("create-submit").click();
      await page.getByRole("dialog").getByRole("alert").waitFor();
      assert.equal(await id("create-body").inputValue(), "Saved instructions");
      await id("create-name").fill("ship-it");
      await id("create-mode").click();
      await page.getByRole("option", { name: en ? "Manual only" : "仅手动", exact: true }).click();
      await id("create-submit").click();
      await delivery.getByText("ship-it", { exact: true }).waitFor();
      const created = (await service.list({ workspacePath })).skills.find(
        (skill) => skill.name === "ship-it",
      );
      assert.equal(created.categoryId, category);
      assert.equal(created.mode, "manual");
      await id("categories-new-skill").click();
      await id("create-name").fill("deploy-guide");
      await id("create-description").fill("Reusable deployment instructions");
      await id("create-body").fill("Read the deployment guide.");
      await id("create-category").click();
      await page
        .getByRole("option", { name: en ? "New category" : "新建分类", exact: true })
        .click();
      await id("create-new-category").fill("Releases");
      await id("create-mode").click();
      await page.getByRole("option").first().waitFor();
      assert.equal(await page.getByRole("option").count(), 3);
      await noOverflow();
      assert.ok(
        await page
          .getByRole("listbox")
          .evaluate((list) => list.scrollWidth <= list.clientWidth + 1),
      );
      await screenshot("usage-modes");
      await demandOption.click();
      await noOverflow();
      await screenshot("create");
      const revision = (await service.list({ workspacePath })).categories.revision;
      await service.updateCategories({
        workspacePath,
        expectedRevision: revision,
        action: { type: "create", name: "New window" },
      });
      await id("create-submit").click();
      await page
        .getByRole("dialog")
        .getByRole("alert")
        .filter({ hasText: en ? /elsewhere/ : /别处/ })
        .waitFor();
      assert.equal(await id("create-new-category").inputValue(), "Releases");
      assert.equal(await id("create-mode").innerText(), demandLabel);
      await id("create-submit").click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.getByText("deploy-guide", { exact: true }).first().waitFor();
      await page.reload({ timeout: 30000 });
      await editorMode.getByText(demandLabel, { exact: true }).waitFor();
      await page.getByText("deploy-guide", { exact: true }).first().waitFor();
      await delivery.getByText("ship-it", { exact: true }).waitFor();
      const releaseSkill = (await service.list({ workspacePath })).skills.find(
        (skill) => skill.name === "deploy-guide",
      );
      assert.equal(releaseSkill.mode, "on-demand");
      const release = (await service.list({ workspacePath })).categories.custom.find(
        (c) => c.name === "Releases",
      );
      await id("group-" + release.id)
        .getByText("deploy-guide", { exact: true })
        .waitFor();
      await id("categories-manage").click();
      await id("category-delete-" + category).click();
      await id("category-delete-confirm").click();
      await id("category-delete-confirm").waitFor({ state: "hidden" });
      await id("category-add").waitFor();
      await id("group-uncategorized").getByText("ship-it", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await id("group-verification").getByText("verifiable-delivery", { exact: true }).waitFor();
      await id("group-uncategorized").getByText("ship-it", { exact: true }).waitFor();
      await id("categories-new-skill").click();
      await id("create-ai").click();
      assert.match(await id("ai-prompt").textContent(), /skill-creator/);
      assert.deepEqual(JSON.parse(await id("ai-target").textContent()), [
        "/fixture/repo",
        { workspacePath: "/fixture/repo", localProjectId: "project-B" },
      ]);
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
