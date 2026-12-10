export type Protocol = "anthropic-messages" | "openai-chat-completions" | "openai-responses";
export function wireReply(protocol: Protocol, text: string, streaming: boolean) {
  let result: Record<string, unknown>, frames: unknown[];
  if (protocol === "openai-chat-completions") {
    result = {
      id: "fixture",
      object: "chat.completion",
      created: 1,
      model: "fixture",
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
    };
    frames = (text.match(/.{1,7}/gu) ?? []).map((content) => ({
      id: "fixture",
      choices: [{ index: 0, delta: { content }, finish_reason: null }],
    }));
    frames.push(
      { id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { id: "fixture", choices: [], usage: result.usage },
    );
  } else if (protocol === "openai-responses") {
    const item = {
      type: "message",
      id: "msg_fixture",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    result = {
      id: "resp_fixture",
      object: "response",
      created_at: 1,
      model: "fixture",
      status: "completed",
      output: [item],
      usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105 },
    };
    frames = [
      { type: "response.created", response: { ...result, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
      ...(text.match(/.{1,7}/gu) ?? []).map((delta) => ({
        type: "response.output_text.delta",
        item_id: "msg_fixture",
        output_index: 0,
        content_index: 0,
        delta,
      })),
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: result },
    ];
  } else {
    result = {
      id: "msg_fixture",
      type: "message",
      role: "assistant",
      model: "fixture",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 5 },
    };
    frames = [
      { type: "message_start", message: { ...result, content: [], stop_reason: null } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      ...(text.match(/.{1,7}/gu) ?? []).map((piece) => ({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: piece },
      })),
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 5 },
      },
      { type: "message_stop" },
    ];
  }
  return {
    type: streaming ? "text/event-stream" : "application/json",
    body: streaming
      ? frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")
      : JSON.stringify(result),
  };
}
