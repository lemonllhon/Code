import { Component } from "react";
import type { ChatSessionScrollMemoryState } from "@/features/conversation/model/chatSessionScrollMemory.js";
import type { PrependVirtualAnchor } from "./timelineScrollAnchor.js";

export interface ConversationScrollMemoryScopeSnapshot {
  key: string;
  state: ChatSessionScrollMemoryState;
}

interface ConversationScrollMemoryScopeCaptureProps {
  scopeKey: string | null;
  sessionKey: string;
  firstRowId: number | null;
  capture: (previousKey: string | null) => ConversationScrollMemoryScopeSnapshot | null;
  commit: (snapshot: ConversationScrollMemoryScopeSnapshot | null) => void;
  capturePrepend: () => PrependVirtualAnchor | null;
  commitPrepend: (anchor: PrependVirtualAnchor | null) => void;
}

type ScrollBeforeMutation =
  | { kind: "scope"; memory: ConversationScrollMemoryScopeSnapshot | null }
  | { kind: "prepend"; anchor: PrependVirtualAnchor | null };

/** React 的 before-mutation snapshot：scope cleanup 时普通 layout effect 已看到新 DOM。 */
export class ConversationScrollMemoryScopeCapture extends Component<
  ConversationScrollMemoryScopeCaptureProps,
  unknown,
  ScrollBeforeMutation | null
> {
  getSnapshotBeforeUpdate(
    previous: ConversationScrollMemoryScopeCaptureProps,
  ): ScrollBeforeMutation | null {
    if (previous.scopeKey !== this.props.scopeKey) {
      return { kind: "scope", memory: this.props.capture(previous.scopeKey) };
    }
    const nextFirstRowId = this.props.firstRowId;
    if (
      previous.sessionKey === this.props.sessionKey &&
      previous.firstRowId !== null &&
      nextFirstRowId !== null &&
      nextFirstRowId < previous.firstRowId
    ) {
      return { kind: "prepend", anchor: this.props.capturePrepend() };
    }
    return null;
  }

  componentDidUpdate(
    _previousProps: ConversationScrollMemoryScopeCaptureProps,
    _previousState: unknown,
    snapshot: ScrollBeforeMutation | null,
  ): void {
    if (snapshot?.kind === "scope") this.props.commit(snapshot.memory);
    if (snapshot?.kind === "prepend") this.props.commitPrepend(snapshot.anchor);
  }

  render(): null {
    return null;
  }
}
