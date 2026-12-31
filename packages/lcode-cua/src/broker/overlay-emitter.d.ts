export interface OverlayEmitter {
  readonly enabled: boolean;
  recordObservation(context: unknown, result: unknown): void;
  resolveScreenPoint(
    context: unknown,
    target: unknown,
    fallbackArgs?: unknown,
  ): [number, number] | null;
  prepareFeedback(
    toolName: string,
    rawArgs: unknown,
    context: unknown,
  ): { point: [number, number] | null; emit(): boolean };
  handleVisualOnlyTool(
    toolName: string,
    rawArgs: unknown,
    context: unknown,
    onVisualAction?: (event: unknown) => void,
  ): { content: Array<{ type: string; text: string }> } | { blockedRemote: true } | null;
  clearSession(context: unknown): void;
  dispose(): void;
}

export declare function createOverlayEmitter(options?: {
  socketPath?: string;
  token?: string;
}): OverlayEmitter;
