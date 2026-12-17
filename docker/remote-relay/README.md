# LCode 自建远程控制网关 (Docker / Node 24)

纯净远控桥接服务端（Relay-Only）：仅承载房间配对、WebSocket 双工帧透传与同版本移动端 Web 工作区界面，不含官网营销页，不存储任何会话历史或代码快照。

## 特性

1. **自建域名 + `REMOTE_ACCESS_KEY` 强制鉴权**：未配置或低于 32 位密钥时 Fail-Closed 拒绝启动；桌面注册、健康检查与管理更新均执行双 HMAC 常量时间校验。
2. **免 GitHub / 免 GHCR 自动热更新**：容器默认从 `https://code.lemon.vin`（Cloudflare 边缘零拷贝流式代理）拉取并校验 `SHA-256` 更新包，无需直连 `github.com` 或频繁重新 `docker pull`；纯内网无外网环境亦支持由 LCode 桌面端「设置 → 远程控制 → 服务配置」一键直推更新包。
3. **正在使用零打断**：
   - 仅移动端 Web 前端更新时，内存原子切换静态目录并保留上一版 `/assets/*` 哈希分块，活跃连接 **0 断连**；
   - 网关后端代码也有更新时，若存在在线手机连接则自动进入 `pending_idle` 等待空闲排空后再毫秒级热重启；
   - `/data/relay.sqlite` 持久化稳定房间身份与已授权设备凭据哈希，重启或热切换后桌面与手机在数秒内免重新扫码自动恢复。

## 一键部署（免访问 GitHub）

```sh
curl -fsSL https://code.lemon.vin/api/v1/releases/remote-relay/install.sh | sh
```

部署完成后将 `127.0.0.1:8787` 通过 Caddy / Nginx 配置 HTTPS 域名（需透传 WebSocket `Upgrade` 与 `Connection` 头），并在 LCode 桌面端「设置 → 远程控制 → 服务配置」填入 `https://你的域名` 与脚本生成的 `REMOTE_ACCESS_KEY`。
