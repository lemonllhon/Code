import assert from "node:assert/strict";
import test from "node:test";
import { createAuthDriver } from "@lcode/provider-node";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";
test(
  "PC-05 all configured account channels negotiate single-attempt dispatch without OAuth/API configuration fallbacks",
  { timeout: 15000, concurrency: 4 },
  async (t) => {
    // 生产渠道枚举本就是并发；保留总期限和全部断言，避免把 25 次串行冷启动当成功能协商门槛。
    await Promise.all(
      PROVIDER_AUTH_CHANNELS.map((channel) =>
        t.test(channel.id, async () => {
          const driver = await createAuthDriver(channel.id);
          try {
            assert.equal(driver.routingSingleAttempt, true, channel.id);
            assert.ok((await driver.methods()).length, channel.id);
          } finally {
            await driver.dispose?.();
          }
        }),
      ),
    );
  },
);
