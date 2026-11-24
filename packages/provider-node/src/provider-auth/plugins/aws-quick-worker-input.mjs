/** 仅为已固定的 Quick adapter 暴露原 Worker 操作端口，不创建网络或派发状态。 */
export function awsQuickWorkerInput(scopes, childCleanup, workerData, localFixture) {
  if (workerData.channel !== "aws-quick") return {};
  return {
    operationNetwork: () => scopes.getStore()?.network,
    claimModelAttempt: () =>
      scopes
        .getStore()
        ?.singleAttempt?.claim("POST", "/streaming/quickwork-chat-bidirectional-stream"),
    stopChild: childCleanup.stop,
    ...(workerData.fixtureOrigin
      ? {
          awsQuickFixtureOrigin: workerData.fixtureOrigin,
          awsQuickFixtureTiming: workerData.awsQuickFixtureTiming,
        }
      : {}),
    ...(localFixture ? { awsQuickDirectory: localFixture.home } : {}),
  };
}
