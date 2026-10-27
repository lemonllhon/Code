import assert from "node:assert/strict";

export async function assertPetActionFrames(preview) {
  const frames = await preview.getByTestId("pet-action-preview").evaluateAll((nodes) =>
    nodes.map((node) => {
      const sprite = node.querySelector('[data-testid="pet-sprite"]');
      const strip = sprite.firstElementChild;
      const animation = strip.getAnimations()[0];
      const duration = Number(animation.effect.getTiming().duration);
      animation.pause();
      const observed = new Set();
      for (let step = 0; step < 200; step++) {
        animation.currentTime = (step / 200) * duration;
        const offset = new DOMMatrix(getComputedStyle(strip).transform).m41;
        observed.add(Math.round(-offset / sprite.getBoundingClientRect().width));
      }
      animation.play();
      return [...observed].sort((a, b) => a - b);
    }),
  );
  for (const [row, count] of [6, 8, 8, 4, 5, 8, 6, 6, 6].entries())
    assert.deepEqual(
      frames[row],
      Array.from({ length: count }, (_, index) => index),
      `第 ${row + 1} 行只能播放有效帧，不能进入空白格`,
    );
}

export async function assertPetRunway(page, compact = false, owner = page) {
  // 当前会话不在近期列表，列表仍有等待和完成未读任务，不能盖住当前 running。
  await owner.evaluate(() => globalThis.__sendFixture.activity("running"));
  const companion = page.getByTestId("pet-companion");
  const runner = page.getByTestId("pet-patrol-runner");
  await runner.waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="pet-companion"]')?.dataset.status === "running",
  );
  await page.mouse.move(0, 0);
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector('[data-testid="pet-patrol-runner"]'))
        .animationPlayState === "running",
  );
  await runner.evaluate((node) => {
    const animation = node.getAnimations()[0];
    animation.currentTime = 4000;
  });
  await companion.hover({ force: true });
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="pet-companion"] [data-action]')
        .getAttribute("data-action") === "waving",
  );
  assert.equal(
    await runner.evaluate((node) => getComputedStyle(node).animationPlayState),
    "paused",
  );
  const progress = (await runner.boundingBox()).x;
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.ok(Math.abs((await runner.boundingBox()).x - progress) <= 2);
  await page.mouse.move(0, 0);
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="pet-companion"] [data-action]')
        .getAttribute("data-action") !== "waving",
  );
  await runner.evaluate((node) => {
    const animation = node.getAnimations()[0];
    animation.currentTime = 12000;
    // 不调用 WAAPI play/pause，避免覆盖真实 CSS 悬停暂停策略。
    node.dispatchEvent(new AnimationEvent("animationiteration", { bubbles: true, elapsedTime: 8 }));
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="pet-companion"] [data-action]')
        .getAttribute("data-action") === "runningLeft",
  );
  if (!compact) {
    assert.equal(await page.getByTestId("quick-conversation-open").count(), 0);
    await page.getByTestId("conversation-pet-bar").hover();
    const icons = page.getByTestId("pet-runway-controls");
    assert.equal(await icons.evaluate((node) => getComputedStyle(node).flexDirection), "column");
  }
}

export async function assertPetMenu(app, pet, owner) {
  await owner.evaluate(() => globalThis.__sendFixture.activity("completedSuccess"));
  await pet.mouse.move(-10, -10);
  await pet.waitForFunction(
    () => getComputedStyle(document.querySelector(".desktop-pet-status")).opacity === "0",
  );
  await pet.getByTestId("desktop-pet-surface").hover();
  await pet.waitForFunction(
    () => getComputedStyle(document.querySelector(".desktop-pet-status")).opacity === "1",
  );
  await app.evaluate(({ Menu }) => {
    globalThis.petOriginalPopup = Menu.prototype.popup;
    Menu.prototype.popup = function (options) {
      globalThis.petMenuLabels = this.items.map((item) => item.label);
      const selected = this.items.find((item) => item.label === globalThis.petMenuChoice);
      selected?.click(selected, options.window, {});
      options.callback();
    };
  });
  try {
    for (const scale of [0.5, 0.75, 1.5, 2, 1]) {
      await app.evaluate((_electron, value) => {
        globalThis.petMenuChoice = `${value}×`;
      }, scale);
      await pet.getByTestId("desktop-pet-body").click({ button: "right" });
      await pet.waitForFunction(
        (value) =>
          Math.abs(
            Number(document.querySelector('[data-testid="desktop-pet-surface"]').dataset.scale) -
              value,
          ) < 0.001,
        scale,
      );
      const geometry = await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((w) => w !== globalThis.owner);
        return {
          zoom: win.webContents.getZoomFactor(),
          bounds: win.getBounds(),
          labels: globalThis.petMenuLabels,
        };
      });
      assert.ok(Math.abs(geometry.zoom - scale) < 0.001);
      assert.ok(Math.abs(geometry.bounds.width - 280 * scale) <= 1);
      assert.ok(Math.abs(geometry.bounds.height - 320 * scale) <= 1);
      assert.ok(geometry.labels.includes("管理宠物"));
    }
    await app.evaluate(() => {
      globalThis.petMenuChoice = "关闭";
    });
    await pet.getByTestId("desktop-pet-body").click({ button: "right" });
    await pet.getByTestId("desktop-pet-surface").waitFor({ state: "hidden" });
    await owner.getByTestId("conversation-pet-bar").hover();
    await owner.getByTestId("desktop-pet-toggle").click();
    await pet.getByTestId("desktop-pet-surface").waitFor();
    await app.evaluate(() => {
      globalThis.petMenuChoice = "管理宠物";
    });
    await pet.getByTestId("desktop-pet-body").click({ button: "right" });
    await owner.getByTestId("pet-market-dialog").waitFor();
    assert.equal(await app.evaluate(() => globalThis.owner.isVisible()), true);
    await owner.getByTestId("pet-market-dialog").locator('[data-slot="dialog-close"]').click();
  } finally {
    await app.evaluate(({ Menu }) => {
      Menu.prototype.popup = globalThis.petOriginalPopup;
    });
  }
}

export async function assertDesktopPetRest(owner, pet) {
  await owner.evaluate(() => globalThis.__sendFixture.activity("running", true));
  await owner.mouse.move(0, 0);
  await pet.mouse.move(0, 0);
  await owner.waitForFunction(() => {
    const pet = document.querySelector('[data-testid="pet-companion"] [data-action]');
    return pet?.dataset.action === "idle";
  });
  await pet.waitForFunction(
    () =>
      document.querySelector('[data-testid="desktop-pet-body"] [data-action]')?.dataset.action ===
      "idle",
  );
  await pet.getByTestId("desktop-pet-body").hover();
  await pet.waitForFunction(
    () =>
      document.querySelector('[data-testid="desktop-pet-body"] [data-action]')?.dataset.action ===
      "waving",
  );
  assert.equal(
    await pet
      .locator(
        'header, [data-testid="desktop-pet-drag"], [data-testid="desktop-pet-pin"], [data-testid="desktop-pet-hide"]',
      )
      .count(),
    0,
  );
  await pet.mouse.move(0, 0);
  await pet.waitForFunction(
    () =>
      document.querySelector('[data-testid="desktop-pet-body"] [data-action]')?.dataset.action ===
      "idle",
  );
  await owner.evaluate(() => globalThis.__sendFixture.activity("completedSuccess"));
  await pet.waitForFunction(
    () => document.querySelector('[data-testid="desktop-pet-body"]')?.dataset.status === "ready",
  );
  await pet.waitForFunction(
    () =>
      document.querySelector('[data-testid="desktop-pet-body"] [data-action]')?.dataset.action ===
      "idle",
  );
  await owner.evaluate(() => globalThis.__sendFixture.activity("running"));
}

export async function assertPetRunwayTaskStates(owner, surface) {
  await owner.mouse.move(0, 0);
  await surface.mouse.move(0, 0);
  const runner = surface.getByTestId("pet-patrol-runner");
  for (const [phase, pending, expected, action] of [
    ["running", false, "running", null],
    ["running", true, "needsInput", "idle"],
    ["running", false, "running", null],
    ["error", false, "error", "idle"],
    ["completedInterrupted", false, "idle", "idle"],
    ["completedSuccess", false, "ready", "idle"],
    ["prewarming", false, "running", null],
  ]) {
    await owner.evaluate(
      ([phase, pending]) => globalThis.__sendFixture.activity(phase, pending),
      [phase, pending],
    );
    await surface.waitForFunction(
      ([status, action]) => {
        const pet = document.querySelector('[data-testid="pet-companion"]');
        const runner = document.querySelector('[data-testid="pet-patrol-runner"]');
        const currentAction = pet?.querySelector("[data-action]")?.dataset.action;
        return (
          pet?.dataset.status === status &&
          getComputedStyle(runner).animationPlayState ===
            (status === "running" ? "running" : "paused") &&
          (action
            ? currentAction === action
            : ["runningLeft", "runningRight"].includes(currentAction))
        );
      },
      [expected, action],
    );
    if (expected !== "running") {
      const x = (await runner.boundingBox()).x;
      await surface.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      assert.ok(Math.abs((await runner.boundingBox()).x - x) <= 1, `${expected} 时不能走动`);
    }
  }
  // 其他会话的错误/等待/未读完成都不能覆盖当前会话，更不能被列表截断影响。
  for (const state of ["error", "waiting", "completed", "idle"]) {
    await owner.evaluate((state) => globalThis.__quickFixture.update("waiting", state), state);
    await surface.waitForFunction(
      () => document.querySelector('[data-testid="pet-companion"]')?.dataset.status === "running",
    );
  }
  await owner.evaluate(() => globalThis.__sendFixture.projectionStatus("connecting"));
  await surface.waitForFunction(
    () => document.querySelector('[data-testid="pet-companion"]')?.dataset.status === "offline",
  );
  assert.equal(
    await runner.evaluate((node) => getComputedStyle(node).animationPlayState),
    "paused",
  );
  await owner.evaluate(() => {
    globalThis.__sendFixture.projectionStatus("live");
    globalThis.__sendFixture.activity("running");
    globalThis.__quickFixture.update("waiting", "waiting");
  });
  await surface.waitForFunction(
    () => document.querySelector('[data-testid="pet-companion"]')?.dataset.status === "running",
  );
}

export async function assertQuickPetExclusive(app, owner, pet, chat) {
  await pet.getByTestId("desktop-pet-surface").waitFor({ state: "hidden" });
  await owner.getByTestId("conversation-pet-bar").waitFor({ state: "hidden" });
  assert.equal(await owner.getByTestId("pet-companion").count(), 0);
  assert.equal(await chat.getByTestId("pet-companion").count(), 1);
  const window = await app.browserWindow(pet);
  assert.equal(await window.evaluate((win) => win.isVisible()), false, "桌宠原生窗口必须隐藏");
}

export async function assertPetDismissalPreserved(app, owner, pet, chat) {
  await owner.getByTestId("conversation-pet-bar").hover();
  await owner.getByTestId("desktop-pet-toggle").click();
  await pet.getByTestId("desktop-pet-surface").waitFor({ state: "hidden" });
  await owner.getByTestId("pet-companion").hover({ force: true });
  await owner.getByTestId("pet-companion").click();
  await chat.getByTestId("v4-composer-input").waitFor();
  await assertQuickPetExclusive(app, owner, pet, chat);
  await chat.getByTestId("quick-conversation-hide").click();
  await owner.getByTestId("v4-composer-input").waitFor();
  assert.equal(await pet.getByTestId("desktop-pet-surface").count(), 0);
  const window = await app.browserWindow(pet);
  assert.equal(
    await window.evaluate((win) => win.isVisible()),
    false,
    "临时暂停不能重置用户隐藏偏好",
  );
  await owner.getByTestId("conversation-pet-bar").hover();
  await owner.getByTestId("desktop-pet-toggle").click();
  await pet.getByTestId("desktop-pet-surface").waitFor();
}
