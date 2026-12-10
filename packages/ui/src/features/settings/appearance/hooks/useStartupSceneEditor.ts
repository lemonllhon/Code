import { useEffect, useRef, useState } from "react";
import {
  getDefaultStartupScene,
  getStartupScene,
  startupSceneSchema,
  sceneTiming,
  type StartupAnimationSettings,
  type StartupAnimationUpdate,
  type StartupAnimationUpdateResult,
  type StartupScenePreview,
  type StartupSceneSettings,
} from "@lcode/shared/startup-animation";
import { usePlatform } from "@/shared/hooks/usePlatform.js";

interface SceneDraft {
  scene: StartupSceneSettings;
  media?: { file?: File; name: string };
  saved: boolean;
  resetVersion: number;
}

/** 编辑配置与图片都是未提交草稿；仅保存操作写入现有设置 owner。 */
export function useStartupSceneEditor(
  value: StartupAnimationSettings,
  save: (request: StartupAnimationUpdate) => Promise<StartupAnimationUpdateResult | undefined>,
) {
  const platform = usePlatform();
  const [editing, setEditing] = useState<SceneDraft>(() => ({
    scene: getStartupScene(value) ?? getDefaultStartupScene(value.preset),
    saved: false,
    resetVersion: 0,
  }));
  const { scene: draft, media, saved, resetVersion } = editing;
  const image = media?.file;
  const [time, setTime] = useState(4.7),
    [validating, setValidating] = useState(false),
    [saving, setSaving] = useState(false),
    [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState<{
    currentScene: StartupSceneSettings | null;
    original: boolean;
  }>();
  // 外部设置刷新只更新已保存配置，不能替换草稿所基于的预设版本。
  const baseScene = useRef(value.scenes?.[value.preset] ?? null);
  const container = useRef<HTMLDivElement>(null),
    player = useRef<StartupScenePreview>(undefined),
    currentTime = useRef(time),
    savingRef = useRef(false),
    mediaValidation = useRef<symbol>(undefined),
    initial = useRef(draft),
    lastUpdate = useRef(0);
  useEffect(() => {
    if (!container.current || !platform.mountStartupScenePreview) return;
    const preview = platform.mountStartupScenePreview(
      container.current,
      initial.current,
      (seconds) => {
        currentTime.current = seconds;
        if (performance.now() - lastUpdate.current > 50) {
          lastUpdate.current = performance.now();
          setTime(seconds);
        }
      },
      value.preset,
    );
    player.current = preview;
    return () => {
      preview.dispose();
      player.current = undefined;
    };
  }, [platform, value.preset]);
  useEffect(() => {
    player.current?.update(draft, image);
    // 改短时长或恢复模板后，先应用配置再定位，避免旧时长夹住新时间或显示越界时钟。
    const seconds = Math.min(currentTime.current, sceneTiming(draft).duration);
    player.current?.seek(seconds);
    currentTime.current = seconds;
    setTime(seconds);
  }, [draft, image]);
  const change = (next: StartupSceneSettings) => {
    setEditing((current) => ({ ...current, scene: next, saved: false }));
  };
  const seek = (seconds: number) => {
    player.current?.pause();
    player.current?.seek(seconds);
    currentTime.current = seconds;
    setTime(seconds);
  };
  const importImage = async (file: File) => {
    const request = Symbol();
    mediaValidation.current = request;
    setValidating(true);
    setFailed(false);
    setEditing((current) => ({ ...current, saved: false }));
    try {
      if (!platform.validateStartupSceneMedia) throw new Error("Unsupported media validation");
      await platform.validateStartupSceneMedia(file);
      if (mediaValidation.current !== request) return;
      // 只补写校验通过的媒体字段，保留等待期间新增的配置。
      setEditing((current) => ({
        ...current,
        scene: { ...current.scene, image: "custom" },
        media: { file, name: file.name },
        saved: false,
      }));
    } catch {
      if (mediaValidation.current === request) setFailed(true);
    } finally {
      if (mediaValidation.current === request) {
        mediaValidation.current = undefined;
        setValidating(false);
      }
    }
  };
  const commit = async (original = false, expectedScene = baseScene.current) => {
    if (savingRef.current || mediaValidation.current) return;
    savingRef.current = true;
    setSaving(true);
    setFailed(false);
    try {
      let scene = original ? getDefaultStartupScene(value.preset) : startupSceneSchema.parse(draft);
      if (!original && scene.image === "custom" && image) {
        if (!platform.saveStartupSceneImage) throw new Error("Unsupported image storage");
        scene = { ...scene, imageId: await platform.saveStartupSceneImage(image) };
      }
      const request: StartupAnimationUpdate =
        original && value.preset === "baili"
          ? { type: "restoreBaili", expectedScene }
          : { type: "saveScene", preset: value.preset, scene, expectedScene };
      const result = await save(request);
      if (!result) throw new Error("Save failed");
      const applied = result.status === "applied";
      if (applied) {
        baseScene.current = result.settings.scenes?.[value.preset] ?? null;
        setConflict(undefined);
      } else {
        setConflict({ currentScene: result.currentScene, original });
      }
      const savedMedia =
        !original && scene.image === "custom" && media ? { name: media.name } : undefined;
      setEditing((current) => {
        if (applied && current === editing)
          return {
            scene,
            media: savedMedia,
            saved: true,
            resetVersion: current.resetVersion + Number(original),
          };
        // 草稿有新编辑或保存遭遇冲突时，只回填同一图片的资源 ID，重试无需重传。
        if (current.media === media && image && savedMedia) {
          return {
            ...current,
            scene: { ...current.scene, imageId: scene.imageId },
            media: savedMedia,
          };
        }
        return current;
      });
    } catch {
      setFailed(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const clearMedia = (replacement?: StartupSceneSettings) => {
    mediaValidation.current = undefined;
    setValidating(false);
    setFailed(false);
    setEditing((current) => ({
      scene: replacement ?? { ...current.scene, image: "builtin" },
      saved: false,
      resetVersion: current.resetVersion + Number(Boolean(replacement)),
    }));
  };
  return {
    container,
    draft,
    change,
    time,
    duration: sceneTiming(draft).duration,
    busy: saving || validating,
    failed,
    saved: saved && !conflict,
    conflict,
    resetVersion,
    imageName: media?.name,
    seek,
    importImage,
    commit,
    restoreOriginal: () => commit(true),
    resolveConflictByReplacing: () => conflict && commit(conflict.original, conflict.currentScene),
    resolveConflictByLoading: () => {
      if (!conflict) return;
      baseScene.current = conflict.currentScene;
      clearMedia(conflict.currentScene ?? getDefaultStartupScene(value.preset));
      setConflict(undefined);
      seek(4.7);
    },
    play: () => player.current?.play(),
    pause: () => player.current?.pause(),
    preview: () => {
      player.current?.pause();
      platform.previewStartupAnimation?.(
        {
          ...value,
          mode: "cinematic",
          scenes: { ...value.scenes, [value.preset]: startupSceneSchema.parse(draft) },
        },
        image,
      );
    },
    reset: () => {
      clearMedia(getDefaultStartupScene(value.preset));
      seek(4.7);
    },
    useBuiltinImage: () => clearMedia(),
  };
}
