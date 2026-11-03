---
name: video-studio
description: Assemble short portrait or landscape MP4 videos from local workspace images and footage.
---

1. Identify the workspace media named by the user. Use VideoInspect when you need to see the contents of video frames.
2. Resolve the script path relative to this skill file as `../../scripts/video-studio.mjs`. Run it using Node from the target workspace through the normal shell tool. The execution environment needs FFmpeg and ffprobe with H.264 and AAC encoders. Report missing dependencies.
3. Inspect source media with `node "<script>" inspect "media/clip.mp4"`. Write a timeline JSON in the workspace using the format below.
4. Run `node "<script>" render "timeline.json" "short.mp4"`. Choose an unused MP4 output in an existing workspace directory. Read the JSON result and report the actual size, duration and workspace link. Keep the timeline so it can be edited and rendered again under a new filename.

```json
{
  "aspect": "9:16",
  "clips": [
    { "source": "media/cover.png", "duration": 2 },
    { "source": "media/clip.mp4", "start": 1, "duration": 4 }
  ]
}
```

Use `16:9` for landscape. Durations are in seconds and must be at least one 30 fps frame. Keep the sum within 120 seconds and the clip count within 20. For still images, omit `start`.
