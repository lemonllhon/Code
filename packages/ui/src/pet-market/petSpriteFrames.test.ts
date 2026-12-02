import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  PET_SPRITE_FRAME_DURATIONS_MS,
  getNextPetSpriteFrameIndex,
  getPetSpriteFrameDurationMs,
  getPetSpriteFrameTransform,
  petActions,
} from "./petSpriteFrames.js";

const petMarketDir = import.meta.dirname;

test("离散帧时长表与 petSprite.css 周期及各帧百分比完全对齐", () => {
  const css = readFileSync(resolve(petMarketDir, "petSprite.css"), "utf8");
  for (const action of petActions) {
    const durations = PET_SPRITE_FRAME_DURATIONS_MS[action];
    const total = durations.reduce((sum, ms) => sum + ms, 0);
    const blockMatch = css.match(
      new RegExp(
        `\\[data-action="${action}"\\]\\s*>\\s*\\.pet-market-sprite\\s*\\{([^}]*)\\}`,
        "u",
      ),
    );
    assert.ok(blockMatch, `petSprite.css 应定义 ${action} 规则`);
    const durationMatch = blockMatch[1]!.match(/--pet-frame-duration:\s*(\d+)ms;/u);
    assert.ok(durationMatch, `${action} 应包含 --pet-frame-duration`);
    assert.equal(total, Number(durationMatch[1]), `${action} 总周期必须与 CSS 对齐`);

    const animMatch = blockMatch[1]!.match(/--pet-frame-animation:\s*([\w-]+);/u);
    assert.ok(animMatch, `${action} 应包含 --pet-frame-animation`);
    const keyframeMatch = css.match(
      new RegExp(`@keyframes\\s+${animMatch[1]}\\s*\\{([\\s\\S]*?)\\n\\}`, "u"),
    );
    assert.ok(keyframeMatch, `应存在 @keyframes ${animMatch[1]}`);
    const stops = [...keyframeMatch[1]!.matchAll(/([\d.]+)%\s*\{/gu)].map((m) => Number(m[1]));
    // 最后一个 stop 是 100% 保持末帧，前面应与 durations.length 帧起点一一对应。
    assert.equal(stops.length, durations.length + 1, `${action} 关键帧数量应对齐`);
    let acc = 0;
    for (let index = 0; index < durations.length; index++) {
      const expectedPercent = (acc / total) * 100;
      assert.ok(
        Math.abs(stops[index]! - expectedPercent) < 0.001,
        `${action} 第 ${index} 帧起点应为 ${expectedPercent}%，实际 ${stops[index]}%`,
      );
      assert.equal(getPetSpriteFrameDurationMs(action, index), durations[index]);
      acc += durations[index]!;
    }
    assert.equal(getNextPetSpriteFrameIndex(action, durations.length - 1), 0);
    assert.equal(getPetSpriteFrameTransform(3), "translate3d(-37.5%, 0, 0)");
  }
});

test("实时桌宠表面启用 discrete 离散帧模式，预览网格默认维持 css 模式", () => {
  const spriteSrc = readFileSync(resolve(petMarketDir, "PetSprite.tsx"), "utf8");
  const surfaceSrc = readFileSync(resolve(petMarketDir, "DesktopPetSurface.tsx"), "utf8");
  const companionSrc = readFileSync(resolve(petMarketDir, "PetCompanion.tsx"), "utf8");
  const previewSrc = readFileSync(resolve(petMarketDir, "PetActionPreviewGrid.tsx"), "utf8");

  assert.match(spriteSrc, /steppingMode\s*=\s*"css"/u);
  assert.match(
    spriteSrc,
    /data-animated=\{animated \? \(discrete \? "discrete" : "true"\) : "false"\}/u,
  );
  assert.match(spriteSrc, /setTimeout\(/u);
  assert.match(surfaceSrc, /steppingMode="discrete"/u);
  assert.match(companionSrc, /steppingMode="discrete"/u);
  assert.doesNotMatch(previewSrc, /steppingMode="discrete"/u);
});
