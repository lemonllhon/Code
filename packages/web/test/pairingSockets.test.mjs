import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";
import {
  buildPairingSocketUrl,
  readHostClientDeviceName,
} from "../src/features/remote-pairing/pairingSockets.ts";

describe("pairingSockets client device name forwarding", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  it("清洗控制字符、合并多余空白并限制 64 字符上限", () => {
    assert.equal(readHostClientDeviceName(undefined), undefined);
    assert.equal(readHostClientDeviceName({ __lremoteClientDeviceName: "  \u0000 " }), undefined);
    assert.equal(
      readHostClientDeviceName({ __lremoteClientDeviceName: "  Mobile   Phone \u0007 " }),
      "Mobile Phone",
    );
    assert.equal(
      readHostClientDeviceName({ __lremoteClientDeviceName: "A".repeat(80) }),
      "A".repeat(64),
    );
  });

  it("buildPairingSocketUrl 在存在本机名称时附加 deviceName 查询参数，缺省保持原 URL", () => {
    globalThis.window = {
      location: { protocol: "https:", host: "relay.example.com" },
    };
    assert.equal(
      buildPairingSocketUrl("room_12345678", "cap_secret"),
      "wss://relay.example.com/ws/pair?roomId=room_12345678&auth=cap_secret",
    );

    globalThis.window = {
      location: { protocol: "https:", host: "relay.example.com" },
      __lremoteClientDeviceName: "Primary Phone",
    };
    assert.equal(
      buildPairingSocketUrl("room_12345678", "cap_secret"),
      `wss://relay.example.com/ws/pair?roomId=room_12345678&auth=cap_secret&deviceName=${encodeURIComponent("Primary Phone")}`,
    );
  });
});
