import {
  PRESENT_DISPLAY_MAX_DESCRIPTION_CHARS,
  PRESENT_DISPLAY_MAX_MEMBER_ID_CHARS,
  PRESENT_DISPLAY_MAX_PATH_CHARS,
  PRESENT_DISPLAY_MAX_TITLE_CHARS,
  PRESENT_TOOL_NAME,
  PresentOutputSchema,
  type ToolResultDisplayPayload,
} from "@lcode/contracts";

export function createPresentResultDisplay(
  toolName: string,
  output: unknown,
): ToolResultDisplayPayload | undefined {
  if (toolName !== PRESENT_TOOL_NAME) return undefined;
  const parsed = PresentOutputSchema.safeParse(output);
  if (!parsed.success || parsed.data.files.length === 0) return undefined;

  const files = parsed.data.files
    .filter(
      (file) =>
        file.file_path.length > 0 && file.file_path.length <= PRESENT_DISPLAY_MAX_PATH_CHARS,
    )
    .map((file) => {
      const title = file.title?.trim().slice(0, PRESENT_DISPLAY_MAX_TITLE_CHARS);
      const description = file.description?.trim().slice(0, PRESENT_DISPLAY_MAX_DESCRIPTION_CHARS);
      const projectMemberId = file.projectMemberId
        ?.trim()
        .slice(0, PRESENT_DISPLAY_MAX_MEMBER_ID_CHARS);
      return {
        path: file.file_path,
        sizeBytes: file.size_bytes,
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        ...(projectMemberId ? { projectMemberId } : {}),
      };
    });
  if (files.length === 0) return undefined;

  return {
    kind: "present_deliverables",
    files,
  };
}
