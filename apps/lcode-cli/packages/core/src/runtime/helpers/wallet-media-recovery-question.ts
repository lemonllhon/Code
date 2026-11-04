export function createWalletMediaRecoveryQuestion(language?: string) {
  const english = language?.startsWith("en") === true;
  const question = english
    ? "Request refused. Describe media to continue without it this turn, or choose Stop."
    : "请求被拒绝，原因未确认。若同意本轮省略媒体，请填写内容描述或选择仅用已有文字继续；否则选择停止。";
  const continueLabel = english ? "Continue with existing text" : "仅用已有文字继续";
  const stopLabel = english ? "Stop and check configuration" : "停止检查配置";
  return {
    english,
    question,
    continueLabel,
    stopLabel,
    requestInput: {
      questions: [
        {
          question,
          header: english ? "Media input" : "媒体输入",
          multiSelect: false,
          options: [
            {
              label: continueLabel,
              description: english
                ? "Omit media only for this turn; add a description in notes if needed."
                : "仅本轮不发送媒体，可在备注中补充描述。",
            },
            {
              label: stopLabel,
              description: english
                ? "Keep the error and inspect or switch the provider connection."
                : "保留错误，检查或切换供应商通道。",
            },
          ],
        },
      ],
      metadata: { source: "runtime-media-recovery" },
    },
  };
}
