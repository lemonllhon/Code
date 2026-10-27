import { createProviderNetworkTransport, createProviderNetworkObservation } from "./network.js";

/** 可选的数字里程碑观测；生命周期仍由调用者拥有，不导出请求内容。 */
export async function observeNetworkFixture<T>(
  requestId: string,
  run: () => Promise<T>,
  onMilestone: (name: string) => void,
) {
  // run 沿原请求发送同一个既有 x-request-id，观测自身不补写任何请求头。
  const observation = createProviderNetworkObservation(requestId, onMilestone);
  try {
    return await observation.run(run);
  } finally {
    observation.finish();
  }
}

/** 网络契约示例：owner 关闭前等待 body，退出始终释放所属池。 */
export async function readNetworkFixture(url: string): Promise<string> {
  const transport = createProviderNetworkTransport(async () => ({ forceDirect: true }));
  try {
    return await (await transport.fetch(url)).text();
  } finally {
    await transport.disposeAndWait();
  }
}
