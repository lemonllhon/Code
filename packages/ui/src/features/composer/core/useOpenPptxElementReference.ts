import { useCallback } from "react";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { CodeViewerSource } from "@/features/preview/model/codeViewer.js";
import type { PptxElementReference } from "@/features/preview/model/pptxElementReference.js";
import { createPptxElementReferencePreviewSource } from "@/features/preview/model/pptxElementReferencePreview.js";

export function useOpenPptxElementReference(options: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
}) {
  const { workspacePath, workspaceIdentity, remoteSessionId, onOpenCodeViewer } = options;
  const { intl } = useLCodeIntl();

  return useCallback(
    (reference: PptxElementReference) => {
      if (!onOpenCodeViewer) {
        return;
      }
      const source = createPptxElementReferencePreviewSource(reference, {
        workspacePath,
        workspaceIdentity,
        remoteSessionId,
      });
      if (!source) {
        toast(
          intl.formatMessage({
            id: "chat.pptxElements.previewScopeUnavailable",
          }),
        );
        return;
      }
      onOpenCodeViewer(source);
    },
    [intl, onOpenCodeViewer, remoteSessionId, workspaceIdentity, workspacePath],
  );
}
