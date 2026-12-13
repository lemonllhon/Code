import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";
import {
  cleanAssistantFilePathCandidate,
  getAssistantPreviewFileTypeDefinition,
  resolveAssistantRawFilePath,
  type AssistantFilePathResolveOptions,
} from "./assistantFileReferences.js";
import type { AssistantPreviewCard } from "./assistantPreviewCards.js";
import { getPathLeaf, toFileUrl } from "@/shared/lib/path.js";

export interface PresentedDeliverableItem {
  description?: string;
  path: string;
  projectMemberId?: string;
  sizeBytes?: number;
  title?: string;
}

export function extractPresentedDeliverablesFromWorkRows(
  rows: readonly ConversationRow[] | undefined,
): PresentedDeliverableItem[] {
  if (!rows || rows.length === 0) return [];
  const items: PresentedDeliverableItem[] = [];
  for (const row of rows) {
    if (row.kind !== "toolCall" || row.status !== "success") continue;
    const display = row.output?.display ?? row.display;
    if (display?.kind !== "present_deliverables") continue;
    for (const file of display.files) {
      if (!file.path.trim()) continue;
      items.push({
        path: file.path,
        sizeBytes: file.sizeBytes,
        ...(file.title ? { title: file.title } : {}),
        ...(file.description ? { description: file.description } : {}),
        ...(file.projectMemberId ? { projectMemberId: file.projectMemberId } : {}),
      });
    }
  }
  return items;
}

function resolvePresentedFilePath(
  workspacePath: string,
  rawPath: string,
  options: AssistantFilePathResolveOptions,
): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  if (/^(?:[a-zA-Z]:[\\/]|\/|\\\\)/u.test(trimmed)) {
    return cleanAssistantFilePathCandidate(trimmed);
  }
  return resolveAssistantRawFilePath(workspacePath, trimmed, options);
}

export function buildPresentedDeliverablePositionedCards(params: {
  deliverables: readonly PresentedDeliverableItem[];
  hasLocalHttpPreview: boolean;
  homePath?: string;
  suppressWebRemoteCards?: boolean;
  workspacePath: string;
}): Array<{ card: AssistantPreviewCard; position: number }> {
  const { deliverables, hasLocalHttpPreview, homePath, suppressWebRemoteCards, workspacePath } =
    params;
  if (deliverables.length === 0) return [];

  const positioned: Array<{ card: AssistantPreviewCard; position: number }> = [];

  for (let index = 0; index < deliverables.length; index += 1) {
    const item = deliverables[index]!;
    const path = resolvePresentedFilePath(workspacePath, item.path, { homePath });
    if (!path) continue;

    const definition = getAssistantPreviewFileTypeDefinition(path);
    const title = item.title?.trim() || getPathLeaf(path);
    const description = item.description?.trim() || undefined;
    // assistantPreviewCards 按 position 降序排序（越晚出现优先级越高）；
    // 给 Present 交付物赋予最高正权重并按声明顺序递减，确保排在正文正则提取前且保序。
    const position = Number.MAX_SAFE_INTEGER - index;

    if (definition?.kind === "markdown") {
      positioned.push({
        position,
        card: {
          id: `markdown:${path}`,
          type: "markdown",
          kind: "markdown",
          title,
          subtitleId: "chat.previewCards.markdown",
          ...(description ? { description } : {}),
          path,
        },
      });
      continue;
    }

    if (definition?.kind === "html") {
      if (suppressWebRemoteCards || hasLocalHttpPreview) continue;
      positioned.push({
        position,
        card: {
          id: `website:${toFileUrl(path)}`,
          type: "website",
          title,
          subtitleId: "chat.previewCards.htmlWebsite",
          ...(description ? { description } : {}),
          url: toFileUrl(path),
          filePath: path,
        },
      });
      continue;
    }

    if (definition) {
      positioned.push({
        position,
        card: {
          id: `file:${definition.kind}:${path}`,
          type: "file",
          kind: definition.kind,
          title,
          subtitleId: definition.subtitleId as Extract<
            AssistantPreviewCard,
            { type: "file" }
          >["subtitleId"],
          ...(description ? { description } : {}),
          path,
        },
      });
      continue;
    }

    positioned.push({
      position,
      card: {
        id: `file:deliverable:${path}`,
        type: "file",
        kind: "deliverable",
        title,
        subtitleId: "chat.previewCards.deliverable",
        ...(description ? { description } : {}),
        path,
      },
    });
  }

  return positioned;
}
