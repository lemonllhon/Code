# LCode 自建听写

下载同目录的 [compose.yml](compose.yml) 到独立目录，或直接复制 LCode 设置中的 YAML。在能运行 Linux amd64 容器的 Docker 主机上进入目录。首次启动需联网拉取镜像与约 1.7 GiB 的模型，无需 GPU。准备容器逐个校验 20 个文件，保存在当前目录的 `models/`。识别容器只读加载，重建后可复用。已有服务请先备份原配置与模型，不要让两个服务同时占用同一端口。

默认仅限宿主机。若桌面 LCode 在另一台电脑，在同目录新建 `.env`，写入 `VOICE_BIND_IP=宿主机的局域网IPv4地址`，用实际地址替换中文。可另设 `VOICE_PORT=10096`。应用配置与端口映射要一致。

```sh
docker compose config
docker compose up -d
docker compose logs -f funasr
```

首次启动时等待准备容器正常退出。若下载失败，查看 `docker compose logs prepare` 并在网络恢复后重新执行 `docker compose up -d`。按 Ctrl+C 退出日志查看，用 `docker compose ps -a` 查看状态。容器健康检查验证 WebSocket 握手，实际可用性以 LCode 内置中文样音检测为准。

在配置 → 语音输入 → 自建 FunASR 填写 `ws://127.0.0.1:10096`，跨机器将 127.0.0.1 换成 Docker 主机内网地址。启用并检测通过后，回到聊天框点麦克风。桌面从本机 Host 连接，Web 从 Web 服务器连接。

原始端口无加密和鉴权，只对可信设备开放，勿映射公网。跨公网应在受控网络内使用加密隧道或受保护的 WSS 入口。使用 `docker compose down` 停止并保留模型。修改绑定地址后重新执行 `docker compose up -d`。

参见 [FunASR CPU 双遍部署](https://github.com/modelscope/FunASR/blob/main/runtime/docs/SDK_advanced_guide_online_zh.md) 与 [WebSocket 协议](https://github.com/modelscope/FunASR/blob/main/runtime/docs/websocket_protocol.md)。
