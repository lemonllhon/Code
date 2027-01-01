import { createXa11yProducer } from "./xa11y-producer.js";

export const app_ref = { pid: 410, window_id: 920 };
export const context = { workspaceKey: "fixture", sessionId: "tabs", requireForeground: true };
export function node(role, bounds, options = {}) {
  return {
    role,
    pid: app_ref.pid,
    bounds,
    visible: true,
    enabled: true,
    nodes: [],
    raw: {},
    async children() {
      return this.nodes;
    },
    ...options,
  };
}

// 每次采树都返回新句柄。Chrome 复用 view_20，且同一窗口中有多个无 ID、名称相同的关闭按钮。
export function fixture(
  t,
  {
    platform = "win32",
    mutate = () => {},
    browser = "Chrome",
    background = false,
    appActive = !background,
  } = {},
) {
  let read = 0;
  const sent = [];
  const abort = new AbortController();
  const root = node(
    "window",
    { x: 61, y: -11, width: 2510, height: 1462 },
    {
      active: !background,
      name: "Keep - Google Chrome",
      raw: { window_id: app_ref.window_id, class_name: "Chrome_WidgetWin_1" },
      async children() {
        const seq = ++read;
        const tabs = ["One", "Two", "Keep"].map((name, i) => {
          const x = 114 + 357 * i;
          return node(
            "tab",
            { x, y: 0, width: 384, height: 62 },
            {
              stableId: "view_20",
              name,
              selected: i === 2,
              actions: ["focus", "press", "select"],
              nodes: [
                node("image", null),
                node(
                  "button",
                  { x: x + 324, y: 11, width: 39, height: 40 },
                  {
                    name: "关闭",
                    actions: ["focus", "press"],
                    seq,
                    async press() {
                      sent.push(["press", name, seq]);
                    },
                  },
                ),
              ],
            },
          );
        });
        const strip = node("tab_group", { x: 114, y: 0, width: 1098, height: 62 }, { nodes: tabs });
        let parent = strip;
        for (let n = 0; n < 6; n++) parent = node("group", null, { nodes: [parent] });
        const children = [
          parent,
          node("tab_group", null),
          node("document", null, { name: "Dynamic " + seq }),
        ];
        mutate({ seq, root, tabs, strip, parent, children, app, abort });
        return children;
      },
    },
  );
  const app = {
    pid: app_ref.pid,
    name: browser,
    isForeground: appActive,
    windows: async () => [root],
  };
  const producer = createXa11yProducer({
    platform,
    loadXa11y: async () => ({
      App: { list: async () => [app] },
      inputSim: async () => {
        if (background) sent.push(["unexpected simulator"]);
        return { click: async (target) => sent.push(["click", target.seq]) };
      },
    }),
  });
  t.after(() => producer.dispose());
  return {
    sent,
    stop: () => producer.dispatch("stop_computer_control", {}, context),
    observe: (shown = true) =>
      producer.dispatch("get_app_state", { app_ref, tree_shown_to_model: shown }, context),
    click: (options = {}, ctx = context) =>
      producer.dispatch("left_click", { app_ref, strategy: "event", target: 10, ...options }, ctx, {
        signal: abort.signal,
      }),
  };
}
