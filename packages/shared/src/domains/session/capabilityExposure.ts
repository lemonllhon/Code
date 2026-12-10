import { z } from "zod";

/** Shared wire contract; visibility never grants tool execution permission. */
export const capabilityExposureModeSchema = z.enum(["full", "shadow", "grouped"]);
export type CapabilityExposureMode = z.infer<typeof capabilityExposureModeSchema>;

/** New protocol sessions use grouped; standalone CLI/SDK keeps its own full default. */
export const DEFAULT_PROTOCOL_CAPABILITY_EXPOSURE_MODE: CapabilityExposureMode = "grouped";
