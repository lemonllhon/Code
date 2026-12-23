import type { TaskNotificationPayload } from "@lcode/shared";
import pop from "@/shared/assets/notification-sounds/task-notification-pop.mp3";
import bell from "@/shared/assets/notification-sounds/bell.wav?url";
import chime from "@/shared/assets/notification-sounds/chime.wav?url";
import fall from "@/shared/assets/notification-sounds/fall.wav?url";
import knock from "@/shared/assets/notification-sounds/knock.wav?url";
import ripple from "@/shared/assets/notification-sounds/ripple.wav?url";
import { isTaskNotificationSoundEnabled } from "./taskNotificationPreferences.js";
import { TaskSoundPlayer } from "./taskNotificationSoundPlayer.js";
import { readSoundLibrary } from "./taskNotificationSoundStorage.js";

const urls = { pop, bell, chime, fall, knock, ripple };
export const taskSoundPlayer = new TaskSoundPlayer({
  read: readSoundLibrary,
  enabled: isTaskNotificationSoundEnabled,
  builtin: (id) => urls[id],
  create: (src) => new Audio(src),
});

export function playTaskNotificationSound(
  status?: TaskNotificationPayload["status"],
): Promise<void> {
  return taskSoundPlayer.notify(status);
}
