import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { computeModelCatalogDiff } from "./syncModelOperations.js";
import { SyncModelsDiffDisclosure } from "./SyncModelsDiffDisclosure.js";

test("X03 computeModelCatalogDiff and SyncModelsDiffDisclosure report added and remotely removed models", () => {
  const diff = computeModelCatalogDiff({
    catalogIds: ["gpt-5", "gpt-5-mini", "o4-mini"],
    configuredIds: ["gpt-5", "gpt-4-legacy"],
  });
  assert.deepEqual(diff, {
    added: ["gpt-5-mini", "o4-mini"],
    removed: ["gpt-4-legacy"],
    unchanged: ["gpt-5"],
  });

  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <SyncModelsDiffDisclosure
        catalogIds={["gpt-5", "gpt-5-mini", "o4-mini"]}
        configuredIds={["gpt-5", "gpt-4-legacy"]}
      />
    </LCodeIntlProvider>,
  );
  assert.ok(html.includes("+2 新增"));
  assert.ok(html.includes("-1 远端已下架"));
  assert.ok(html.includes("1 保持不变"));
});
