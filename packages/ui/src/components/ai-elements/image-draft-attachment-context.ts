import { createContext, type RefObject } from "react";

export type ImageDraftAttachmentTarget = RefObject<((file: File) => boolean) | null>;

export const ImageDraftAttachmentContext = createContext<ImageDraftAttachmentTarget | null>(null);
