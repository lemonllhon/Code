import test from "node:test";
import assert from "node:assert/strict";
import { createDesktopChannel } from "./desktop-channel.js";
import { createPasteAdapter } from "../helper/helper-permissions.js";

const context = { sessionId: "s", turnId: "t" };
const request = { format: "html", text: "<b>Test</b>", context };
test("desktop bridge binds frames and leases to one opted-in writer", async () => {
  const messages = [];
  const writer = {
    write(line) {
      messages.push(JSON.parse(line));
    },
  };
  const channel = createDesktopChannel();
  await channel.presenter.show({ ...context, data: "png" });
  assert.equal(messages.length, 0);
  channel.attach(writer);
  assert.equal(messages[0].command.kind, "preview");
  const pending = channel.acquire(request);
  const { id } = messages.at(-1);
  assert.equal(channel.ack({}, id, true), false);
  assert.equal(channel.ack(writer, id, true), true);
  const lease = await pending;
  channel.detach(writer);
  assert.equal(await lease.verify(), false);
  lease.release();
  channel.attach(writer);
  const second = channel.acquire(request);
  channel.detach(writer);
  await assert.rejects(second);
});
test("HTML and markdown paste require verified lease, focus and per-platform shortcut with restoration", async () => {
  for (const platform of ["win32", "linux", "darwin"]) {
    const calls = [];
    const api = {
      inputSim: () => ({
        chord: async (key, mods) => calls.push([key, mods]),
        typeText: () => assert.fail("plain text fallback"),
      }),
    };
    const paste = createPasteAdapter(api, {
      platform,
      desktop: {
        acquire: async () => ({ verify: async () => true, release: () => calls.push("release") }),
      },
    });
    await paste({
      ...request,
      format: platform === "linux" ? "md" : "html",
      checkActive: async () => calls.push("checked"),
      readFocus: async () => (calls.length > 1 ? "Test" : ""),
    });
    assert.deepEqual(calls, [
      "checked",
      ["v", [platform === "darwin" ? "Meta" : "Ctrl"]],
      "release",
    ]);
    await assert.rejects(
      paste({
        ...request,
        checkActive: async () => {
          throw Error("lost focus");
        },
      }),
    );
    assert.equal(calls.at(-1), "release");
    await assert.rejects(createPasteAdapter(api)(request));
  }
});
test("focus changes while verifying the clipboard prevent dispatch", async () => {
  let focused = true,
    dispatched = false,
    released = false;
  const paste = createPasteAdapter(
    {
      inputSim: () => ({
        chord: () => {
          dispatched = true;
        },
      }),
    },
    {
      desktop: {
        acquire: async () => ({
          verify: async () => {
            focused = false;
            return true;
          },
          release: () => {
            released = true;
          },
        }),
      },
    },
  );
  await assert.rejects(
    paste({
      ...request,
      checkActive: async () => {
        if (!focused) throw new Error("focus changed");
      },
    }),
    { possiblySent: false },
  );
  assert.equal(dispatched, false);
  assert.equal(released, true);
});
test("lost lease or cancellation must never dispatch", async () => {
  const paste = createPasteAdapter(
    { inputSim: () => ({ chord: () => assert.fail("input executed") }) },
    { desktop: { acquire: async () => ({ verify: async () => false, release() {} }) } },
  );
  await assert.rejects(paste({ ...request, checkActive: async () => {} }), { possiblySent: false });
});
