import { setupComputerUseRuntime } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";

export const ref = { pid: 412, window_id: 29 };
export const pointer = { role: "button", name: "设置", description: null };
export async function fixture({ read, write, describe } = {}) {
  let seq = 0;
  const writes = [],
    calls = [],
    output = [],
    media = [];
  const globals = {
    nodeRepl: {
      write: (text) => output.push(text),
      emitStructuredResult: (msg) => media.push(msg),
    },
    [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
      async call(method, args, options) {
        calls.push([method, args]);
        if (method === "stop_computer_control") return { content: [] };
        if (method !== "get_app_state") {
          writes.push(options ? [method, args, options] : [method, args]);
          return write?.(args) ?? { content: [], structuredContent: { action_sent: true } };
        }
        if (args.pointer_only) {
          const body = { app: { pid: ref.pid }, window: { window_id: ref.window_id }, pointer };
          return describe?.(body) ?? { structuredContent: body, content: [] };
        }
        const state = {
          state_id: "s" + ++seq,
          app: { pid: ref.pid },
          window: { window_id: ref.window_id, bounds: [0, 0, 100, 200], focused: true },
          text: "private",
          elements: [
            { index: 0, role: "window", stable_id: "win" },
            { index: 1, role: "button", stable_id: "send", name: "发送", visible: true },
            { index: 2, role: "text_field", stable_id: "field", focused: true, editable: true },
          ],
        };
        await read?.(state, seq, writes.length);
        return {
          structuredContent: state,
          content: args.include_screenshot
            ? [{ type: "image", mimeType: "image/png", data: "aW1hZ2U=" }]
            : [],
        };
      },
    },
  };
  const sdk = await setupComputerUseRuntime({ globals });
  return { sdk, calls, writes, output, media };
}
