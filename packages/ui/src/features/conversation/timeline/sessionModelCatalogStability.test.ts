import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const v4Dir = resolve(import.meta.dirname);

test("SessionPane 时间线 rowContext 与工具条展示态消费稳定 modelCatalogView，避免滑档 loading 引起模型切换分隔线闪烁", () => {
  const sessionPane = readFileSync(resolve(v4Dir, "SessionPane.tsx"), "utf8");
  const draftControl = readFileSync(
    resolve(v4Dir, "../../composer/core/useDraftConfigControl.ts"),
    "utf8",
  );

  // useDraftConfigControl 必须同时暴露稳定目录读状态（modelCatalogRead）与视图（modelCatalogView）。
  assert.match(draftControl, /modelCatalogRead:\s*ModelSelectionRead;/u);
  assert.match(draftControl, /return\s*\{[\s\S]*?\bmodelCatalogRead,[\s\S]*?\bmodelCatalogView,/u);

  // rowContext 必须传入稳定的 modelCatalogView，避免滑动思考滑块期间 modelSelectionView 短暂变 null。
  const rowContextMatch = sessionPane.match(
    /const rowContext = useMemo<ConversationRowRenderContext>\([\s\S]*?\[([\s\S]*?)\],\s*\);/u,
  );
  assert.ok(rowContextMatch, "应能定位 SessionPane rowContext 定义");
  assert.match(rowContextMatch[0]!, /modelSelectionView:\s*modelCatalogView,/u);
  assert.match(rowContextMatch[1]!, /\bmodelCatalogView,/u);
  assert.doesNotMatch(rowContextMatch[1]!, /\bmodelSelectionView,/u);

  // Composer 工具条展示态与重试复用 modelCatalogRead，不因滑档瞬态 loading 禁用按钮；提交门禁仍保留 modelSelectionView。
  assert.match(sessionPane, /modelSelectionState=\{modelCatalogRead\.state\}/u);
  assert.match(sessionPane, /modelSelectionReload=\{modelCatalogRead\.reload\}/u);
  assert.match(sessionPane, /createComposerSubmissionConfig\(draftConfig,\s*modelSelectionView\)/u);
});
