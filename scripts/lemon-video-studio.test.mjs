import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  resolveLCodePlugins,
  setLCodePluginEnabled,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import { createNodeCustomCommandAdapter } from "../apps/lcode-cli/packages/adapters/src/commands/index.ts";
import { collectSeaOfficialPluginAssets } from "../apps/lcode-cli/packages/cli/scripts/sea-official-plugin-assets.mjs";

const cli = fileURLToPath(
  new URL(
    "../apps/lcode-cli/packages/lemon-video-studio-plugin/scripts/video-studio.mjs",
    import.meta.url,
  ),
);
const manifest = new URL(
  "../apps/lcode-cli/packages/lemon-video-studio-plugin/.lcode-plugin/plugin.json",
  import.meta.url,
);
const run = (cwd, ...args) =>
  JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" }));
function hasFfmpeg() {
  try {
    for (const tool of ["ffmpeg", "ffprobe"]) execFileSync(tool, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("Lemon video studio seeds disabled and exposes its command only after enabling", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lemon-video-plugin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    workingDirectory: root,
    userConfigPath: join(root, "config.json"),
    pluginStorageRoot: join(root, "plugins"),
    env: {},
  };
  const id = "lemon-video-studio@lcode-plugins-official";
  const metadata = JSON.parse(await readFile(manifest, "utf8"));
  assert.equal(metadata.author.name, "Lemon");
  const disabled = resolveLCodePlugins(options);
  const plugin = disabled.plugins.find((entry) => entry.id === id);
  assert.equal(plugin?.enabled, false);
  assert.ok(
    !disabled.commandRoots.some((entry) => JSON.stringify(entry).includes("lemon-video-studio")),
  );
  await setLCodePluginEnabled({ ...options, plugin: id, enabled: true });
  const enabled = resolveLCodePlugins(options);
  assert.equal(enabled.plugins.find((entry) => entry.id === id)?.enabled, true);
  const command = await createNodeCustomCommandAdapter({ includeLcodeCommands: false }).loadCommand(
    {
      name: "video-studio",
      roots: enabled.commandRoots,
      workingDirectory: root,
    },
  );
  assert.deepEqual(command.metadata.skills, ["lemon-video-studio:video-studio"]);
  await setLCodePluginEnabled({ ...options, plugin: id, enabled: false });
  assert.equal(
    resolveLCodePlugins(options).plugins.find((entry) => entry.id === id)?.enabled,
    false,
  );
});

test("SEA stages the video studio command, skill and renderer together", async (t) => {
  const stagingDirectory = await mkdtemp(join(tmpdir(), "lemon-video-sea-"));
  t.after(() => rm(stagingDirectory, { recursive: true, force: true }));
  const { manifest } = await collectSeaOfficialPluginAssets({
    root: fileURLToPath(new URL("../apps/lcode-cli", import.meta.url)),
    stagingDirectory,
  });
  const video = manifest.plugins.find((entry) => entry.name === "lemon-video-studio");
  assert.equal(video?.version, "0.1.1");
  for (const path of [
    "commands/video-studio.md",
    "skills/video-studio/SKILL.md",
    "scripts/video-studio.mjs",
  ]) {
    assert.ok(
      video.files.some((file) => file.path === path),
      path,
    );
  }
});

test("timeline rejection precedes media execution", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "lemon-video-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(
    join(cwd, "timeline.json"),
    JSON.stringify({
      aspect: "9:16",
      clips: [{ source: "../outside.mp4", duration: 1 }],
    }),
  );
  assert.throws(() => run(cwd, "render", "timeline.json", "out.mp4"), /workspace/u);
  await writeFile(
    join(cwd, "timeline.json"),
    JSON.stringify({
      aspect: "9:16",
      clips: [{ source: "inside.mp4", duration: 0 }],
    }),
  );
  assert.throws(() => run(cwd, "render", "timeline.json", "out.mp4"), /duration/u);
});

test(
  "renders stills and video into a verified vertical MP4 without overwriting",
  { skip: !hasFfmpeg() },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), "lemon-video-test-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=blue:s=64x64:r=30:d=1",
        "-c:v",
        "libx264",
        "clip.mp4",
      ],
      { cwd },
    );
    await writeFile(
      join(cwd, "still.ppm"),
      Buffer.concat([Buffer.from("P6\n2 2\n255\n"), Buffer.alloc(12, 255)]),
    );
    await writeFile(
      join(cwd, "timeline.json"),
      JSON.stringify({
        aspect: "9:16",
        clips: [
          { source: "still.ppm", duration: 0.5 },
          { source: "clip.mp4", start: 0.25, duration: 0.5 },
        ],
      }),
    );
    const result = run(cwd, "render", "timeline.json", "output.mp4");
    assert.equal(result.video.width, 720);
    assert.equal(result.video.height, 1280);
    assert.equal(result.audio.codec_name, "aac");
    assert.ok(Math.abs(result.duration - 1) < 0.1);
    const original = await readFile(join(cwd, "output.mp4"));
    const verified = run(cwd, "verify", "output.mp4", "timeline.json");
    assert.equal(verified.verified, true);
    assert.equal(verified.bytes, original.length);
    assert.match(verified.sha256, /^[a-f0-9]{64}$/);
    const corrupted = Buffer.from(original);
    const mdat = corrupted.indexOf(Buffer.from("mdat"));
    assert.ok(mdat > 4);
    const end = mdat - 4 + corrupted.readUInt32BE(mdat - 4);
    corrupted.fill(255, end - Math.min(128, Math.floor((end - mdat - 4) / 4)), end);
    await writeFile(join(cwd, "corrupted.mp4"), corrupted);
    assert.equal(run(cwd, "inspect", "corrupted.mp4").video.width, 720);
    assert.throws(() => run(cwd, "verify", "corrupted.mp4", "timeline.json"), /ffmpeg failed/);
    await writeFile(
      join(cwd, "wrong-timeline.json"),
      JSON.stringify({ aspect: "16:9", clips: [{ source: "clip.mp4", duration: 1 }] }),
    );
    assert.throws(() => run(cwd, "verify", "output.mp4", "wrong-timeline.json"), /validation/);
    assert.throws(() => run(cwd, "render", "timeline.json", "output.mp4"), /exists/u);
    assert.deepEqual(await readFile(join(cwd, "output.mp4")), original);
  },
);
