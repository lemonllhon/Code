import { z } from "zod";

/** 通知载荷和展示后的单向声音回执共用同一状态集合。 */
export const taskNotificationStatusSchema = z.enum([
  "completed",
  "failed",
  "interrupted",
  "permission_request",
  "elicitation_request",
  "plan_approval",
  "feedback_update",
]);
