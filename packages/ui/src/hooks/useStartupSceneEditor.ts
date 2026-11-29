import { useEffect, useRef, useState } from "react";
import {
  getDefaultStartupScene,
  getStartupScene,
  startupSceneSchema,
  sceneTiming,
  type StartupAnimationSettings,
  type StartupScenePreview,
  type StartupSceneSettings,
} from "@lcode/shared/startup-animation";
import { usePlatform } from "./usePlatform.js";

interface SceneDraft {
  scene: StartupSceneSettings;
  media?: { file?: File; name: string };
  saved: boolean;
  resetVersion: number;
}

/** 编辑配置与图片都是未提交草稿；仅保存操作写入现有设置 owner。 */
export function useStartupSceneEditor(
  value: StartupAnimationSettings,
  save: (patch: Partial<StartupAnimationSettings>) => Promise<boolean>,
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
  const commit = async (original = false) => {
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
      const scenes = { ...value.scenes };
      if (original && value.preset === "baili") delete scenes.baili;
      else scenes[value.preset] = scene;
      if (!(await save({ scenes, mode: "cinematic" }))) throw new Error("Save failed");
      const savedMedia =
        !original && scene.image === "custom" && media ? { name: media.name } : undefined;
      setEditing((current) => {
        if (current === editing)
          return {
            scene,
            media: savedMedia,
            saved: true,
            resetVersion: current.resetVersion + Number(original),
          };
        // 请求发出后的草稿仍待保存。同一图片已入库时只回填资源 ID，避免重传。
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
    saved,
    resetVersion,
    imageName: media?.name,
    seek,
    importImage,
    commit,
    restoreOriginal: () => commit(true),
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
