import assert from "node:assert/strict";

export function addCompletedTodos(apply) {
  const previousTodos = ["核对配置", "检查产物", "确认版本"].map((content) => ({
    content,
    status: "completed",
  }));
  apply("tool_call_scheduled", {
    toolCallId: "todo-previous",
    toolName: "TodoWrite",
    input: { todos: previousTodos },
  });
  apply("tool_call_result", {
    toolCallId: "todo-previous",
    duration: 1,
    result: { success: true, content: JSON.stringify({ todos: previousTodos }) },
  });
  apply("tool_call_scheduled", {
    toolCallId: "read-previous",
    toolName: "Read",
    input: { file_path: "package.json" },
  });
  apply("tool_call_result", {
    toolCallId: "read-previous",
    duration: 1,
    result: { success: true, content: "{}" },
  });
  return previousTodos;
}

export async function checkSettledTodos(card, todos, tap) {
  const trigger = card.getByTestId("conversation-work-card-settled-todo-summary");
  const details = card.getByTestId("conversation-work-card-checklist");
  const history = card.locator("button[data-history-open]");
  assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth));
  assert.equal(await trigger.evaluate((node) => node.tagName), "BUTTON");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.equal(await details.isVisible(), false);
  if (tap) await trigger.tap();
  else await trigger.click();
  await details.waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.equal(await history.getAttribute("data-history-open"), "false");
  const rows = details.locator("[data-plan-step-status]");
  assert.deepEqual(
    await rows.evaluateAll((items) => items.map((row) => row.dataset.planStepStatus)),
    todos.map((todo) => todo.status),
  );
  for (const [index, todo] of todos.entries()) {
    const title = rows.nth(index).getByText(todo.content, { exact: true });
    assert.ok(await title.isVisible(), todo.content);
    assert.ok(await title.evaluate((el) => el.scrollWidth <= el.clientWidth), todo.content);
  }
  assert.equal(await details.locator(".animate-spin").count(), 0);
  assert.ok(await details.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth));
  await trigger.press("Space");
  await details.waitFor({ state: "hidden" });
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  await history.click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  await trigger.press("Enter");
  await details.waitFor();
  assert.equal(await history.getAttribute("data-history-open"), "true");
  await history.click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  await trigger.click();
  await details.waitFor({ state: "hidden" });
}

export async function checkCompletedTodos(restored, previousTodos, width) {
  const previous = restored.getByTestId("conversation-work-card").first();
  assert.match(
    await previous.getByTestId("conversation-work-card-settled-todo-summary").innerText(),
    /Todos 3\/3/,
  );
  await checkSettledTodos(previous, previousTodos, width === 390);
}
