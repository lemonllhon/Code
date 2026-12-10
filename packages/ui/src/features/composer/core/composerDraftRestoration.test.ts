import assert from "node:assert/strict";
import test from "node:test";
import {
  restorePersistedComposerDraftIntoInput,
  shouldOptimisticallyClearComposerOnSubmit,
} from "./composerDraftRestoration.js";

test("新会话与已有会话在非首次暂停队列 choice 路由下均立即乐观清空输入框", () => {
  assert.equal(shouldOptimisticallyClearComposerOnSubmit({ draftMode: true }), true);
  assert.equal(
    shouldOptimisticallyClearComposerOnSubmit({ draftMode: false, inputRoutingMode: "startNow" }),
    true,
  );
  assert.equal(
    shouldOptimisticallyClearComposerOnSubmit({ draftMode: false, inputRoutingMode: "enqueue" }),
    true,
  );
  assert.equal(
    shouldOptimisticallyClearComposerOnSubmit({ draftMode: false, inputRoutingMode: "guide" }),
    true,
  );
  // 暂停队列首次提交需要先弹出确认框，确认前不预先清空
  assert.equal(
    shouldOptimisticallyClearComposerOnSubmit({ draftMode: false, inputRoutingMode: "choice" }),
    false,
  );
  // 用户在弹窗中已选清空或保留队列再次提交时，允许立即清空
  assert.equal(
    shouldOptimisticallyClearComposerOnSubmit({
      draftMode: false,
      inputRoutingMode: "choice",
      heldQueueDisposition: "keepQueueAndSend",
    }),
    true,
  );
});

test("恢复持久化草稿优先还原 editorStateJson，损坏时回退纯文本", () => {
  const calls: string[] = [];
  const restored = restorePersistedComposerDraftIntoInput({
    draft: { text: "回退文本", editorStateJson: '{"root":{}}' },
    inputApi: {
      getMarkdown: () => "富文本还原结果",
      setEditorStateJson: () => {
        calls.push("json");
      },
      setMention: () => {
        calls.push("mention");
      },
      setText: () => {
        calls.push("text");
      },
    },
  });
  assert.equal(restored, "富文本还原结果");
  assert.deepEqual(calls, ["json"]);

  const fallbackCalls: string[] = [];
  const fallback = restorePersistedComposerDraftIntoInput({
    draft: { text: "回退纯文本", editorStateJson: "invalid" },
    inputApi: {
      getMarkdown: () => "",
      setEditorStateJson: () => {
        throw new Error("invalid json");
      },
      setMention: () => {
        fallbackCalls.push("mention");
      },
      setText: (value) => {
        fallbackCalls.push(`text:${value}`);
      },
    },
  });
  assert.equal(fallback, "回退纯文本");
  assert.deepEqual(fallbackCalls, ["text:回退纯文本"]);
});
