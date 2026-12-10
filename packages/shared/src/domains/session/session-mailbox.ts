import type { z } from "zod";
import type {
  sessionMessageDeliveryResultSchema,
  sessionMessageRequestSchema,
} from "../../protocol/ipc/validation.js";

export type SessionMessageSendRequested = z.infer<typeof sessionMessageRequestSchema>;
export type SessionMessageDeliveryResult = z.infer<typeof sessionMessageDeliveryResultSchema>;
