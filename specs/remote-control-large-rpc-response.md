# 远控大 RPC 响应的有界传输

关联：[LemonCode issue #3](https://github.com/lemon-casino/LemonCode/issues/3)、[多设备远程控制](./remote-control-multi-device.md)。

## 问题与产品规则

供应商及模型列表等 Host RPC 响应可能超过 1 MiB。Desktop Main 不能将中转单条 BINARY 消息的上限当作逻辑 RPC 响应上限并静默丢弃，否则手机的 RPC Promise 无法完成，页面持续加载。

- Host→设备：每个 RPC payload 仍只编码为一个 SocketProtocol Regular 帧，保留一个 13 字节帧头和原始 payload 长度。按连续字节切片同步、有序地发送；每条中转 BINARY 的 payload 不超过 1 MiB，计入该段携带的 SocketProtocol 帧头字节。多设备的 LCRM 路由信封保持现有独立限额。
- 设备端继续通过现有 SocketProtocol/ChunkStream 跨 WebSocket message 重组。不能给每个切片添加 Regular 帧头，不能让后续 RPC 插入前一帧的字节中。
- 单个 Host→设备的逻辑 RPC payload 最大为 8 MiB（不含 13 字节帧头）。达到上限仍可发送，超过上限时在分配和发送 Regular 帧前立即停止该设备帧泵，以 1013 关闭桥，释放 attachment，进入既有 replayable 重连流程。
- 任意切片同步发送失败或底层传输不可用时立即执行同一关闭流程，不能继续发送该逻辑帧或后续 RPC，避免接收端把后续响应拼入残缺帧。隧道发送口必须报告不可用状态，不能把未发送当作成功。底层 WS 必须处于 OPEN；兼容模式若已在等待 Host 重连，关桥不能取消已有的重连计时器。
- 手机→Host 保持现有完整 Regular 帧、长度、类型和 1 MiB payload 校验，不增加跨 message 重组，不放宽鉴权及入站限制。
- 多设备模式只关闭出错设备的 transport，其他设备与房间继续运行。未协商多设备的兼容模式通过既有可恢复 Host 断线入口关闭连接，保留房间、凭据和重连意图。

## 所有者与接口

| 所有者              | 责任                                                                    |
| ------------------- | ----------------------------------------------------------------------- |
| Host / CLI runtime  | RPC 业务状态、会话、队列、快照、owner/lease 与 replay                   |
| 每设备 FramePump    | 一个逻辑帧的编码、连续切片顺序、8 MiB 出站上限与失败后停止              |
| Main controller     | 每设备桥与 attachment 生命周期；先停泵、再 detach；拒绝旧 port/房间回调 |
| Tunnel / Worker     | 既有 WS 传输、LCRM 设备路由、配对与连接恢复；不重组或保存业务响应       |
| 设备 SocketProtocol | 将连续字节恢复为原始 RPC 消息，只向 ChannelClient 提交完整帧            |

复用 `sendBridgeBinary` 和 `closeBridge(deviceId, 1013)`；不新增业务队列、快照或第二条发送路径。`maxFrameBytes` 的测试注入值必须为正整数，避免切片循环无法前进。

```mermaid
sequenceDiagram
  participant H as 同一 Host / CLI
  participant P as 该设备 FramePump
  participant M as Main controller / Tunnel
  participant W as Worker
  participant C as 设备 SocketProtocol
  H->>P: 一个 RPC payload（≤8 MiB）
  P->>P: 编码一个 Regular 帧
  loop 连续切片，逐条≤1 MiB
    P->>M: sendBridgeBinary(字节片段, deviceId)
    M->>W: 现有路由信封或 legacy 原始字节
    W->>C: 有序转发该设备的字节片段
  end
  C->>C: 收齐后只交付一个完整 RPC 响应
  opt 超过逻辑上限或发送失败
    P->>P: 停泵，拒绝后续输入
    P->>M: close(1013)
    M->>W: 关闭该设备 transport（legacy 关闭 Host 连接）
    M->>H: detach-service-port
    C->>M: 既有 web-remote-replayable 重连与恢复
  end
```

事件顺序由每设备同一帧泵同步发送循环保证；不增加定时器或重试缓存。停泵和 detach 幂等，旧 attachment 回调不得关闭替换后的桥。桌面 Renderer 继续使用 `desktop-continuous` 的 MessagePort，不经过此 WS 切片；远控设备保持 `web-remote-replayable`。workspaceIdentity、remoteSessionId 与 owner/lease 沿用现有边界。

## 验收与迁移边界

1. 1,250,000 字节响应及紧随其后的小响应，经真实 Tunnel 路由编码和设备 SocketProtocol 后完整、有序交付，覆盖 legacy 与多设备模式。
2. 小响应、空 payload、逻辑帧刚好等于和超过 1 MiB 的边界均正确；每个发出的中转 payload（含该段协议头）≤1 MiB。
3. 8 MiB payload 可完整交付；8 MiB + 1 字节在发送任何切片前关闭桥且停止后续发送。
4. 第二个切片发送异常后立即停泵、关闭一次，残缺响应及后续响应都不能交付；不可用 socket/路由不能静默成功。
5. Main 回收失败设备，先停泵再 detach；保留其他设备、房间及凭据。该设备重新 bridge.open 时获得可用的新 attachment，旧 port 回调不影响新桥；legacy 使用可恢复关闭而非终止监听意图。
6. 原有入站恶意帧、反压、手机恢复、桌面本地 attachment 和两种 delivery 的回归继续通过。

只修改 Desktop Main 的桥接实现与相应测试，不需要升级 Worker、移动端 RPC 协议或供应商业务接口。不以修改 UI loading 超时替代数据传输修复。自动化传输回归与 macOS/Android 真机、默认托管服务验证分别报告。
