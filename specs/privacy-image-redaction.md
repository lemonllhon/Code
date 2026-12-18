# 本地 OCR 图片涂黑脱敏闭环（U01）

## 目标与范围

在 LCode 既有文本隐私脱敏（[privacy-enhancement-2026-11-16.md](privacy-enhancement-2026-11-16.md)）和会话图片标注（[conversation-image-markup.md](conversation-image-markup.md)）之上，补齐**纯本地、零外发原图**的图片敏感信息脱敏闭环：

1. 全局与按供应商覆盖的 `privacy.media` 新增 `"redact"` 模式（保留 `"allow"` 为向后兼容默认值）。
2. 发送图片前在本地执行 OCR + 复用 `findPrivacyMatches` 规则匹配 + 像素级纯黑框涂黑并在黑框内绘制 **18 字符 Crockford 视觉短令牌**（`{{L_<K>_<8chars>}}`）。
3. 视觉模型在正文、思考链或工具参数中复述短令牌（含 OCR/VLM 常见形似误读 `l↔1`、`o↔0`、`b↔6↔8`、`z↔2`、`s↔5`、`g↔9↔q`、`u↔v`）时，仅在**唯一候选无歧义**时自动还原为原值；冲突或未知短令牌绝不猜值。
4. 提供全局独享的本地 OCR 引擎管理（系统内置 OCR 零配置可用 + 可选 31.2 MB Apache-2.0 PP-OCRv6 固定 revision + SHA-256 校验下载，支持 Hugging Face ↔ `hf-mirror.com` 自动回落、自建镜像 URL 与离线目录导入），并在图片预览标注器内增加一键手绘**纯黑矩形涂黑框**工具。

## 架构边界与数据流

```text
全局/供应商策略 (@lcode/shared)            CLI 运行时脱敏闭环 (@lcode/adapters)              UI 呈现 (@lcode/ui)
──────────────────────────────             ────────────────────────────────────             ──────────────────────
provider-execution-policy.ts               withModelPrivacy()                               ProviderPolicyEditor
  privacy.media: allow|redact|block|guide    │                                                - 全局 & 供应商: 媒体策略
  privacy.redactUnreadAction                 ├─ projectPrivacyMediaAsync()                    - 仅全局(media=redact):
  privacy.ocrEngine / ocrMirrorUrl           │   ├─ privacy-image-guard.ts (魔数/64MP/多帧GIF)   ProviderOcrEngineCard
                                             │   ├─ privacy-ocr-os.ts (WinRT/Vision/Tesseract)
privacy-ocr-manifest.ts                      │   ├─ privacy-image-redactor.ts (asTyped+tight box)
  PP-OCRv6 3文件固定 revision + SHA-256      │   └─ privacy-image-font.ts (5x7 点阵短令牌绘制)
                                             ├─ PrivacyEngine.issueVisualToken() ──▶ 加密持久化
Host 模型下载管理 (@lcode/services)          └─ restorePrivacyTokens() + privacy-lookalike.ts ImageMarkup (画板预览)
──────────────────────────────────               (精确匹配 / 唯一形似还原 / 流式切片暂存)     - 红笔批注 / 涂黑打码框
privacyOcrModelManager.ts
  - HF ↔ hf-mirror 自动回落 / 自定义镜像 / 离线导入（严格 SHA-256 校验后原子落盘）
```

## 产品规则与安全红线

1. **原图不离本机与向后兼容**：
   - `DEFAULT_PROVIDER_EXECUTION_POLICY.privacy.media` 维持 `"allow"`，不改变既有用户作用域加密哈希（`ModelPrivacyOwner.scopeKey` 在未启用新字段时保持旧键集合）。
   - 开启 `privacy.media = "redact"` 时，仅在本地内存/临时文件内做 OCR 与像素遮盖；临时文件使用完立即清理，绝不把原图发给外部 OCR 或任何云模型。
2. **短令牌格式与视觉形似还原（解决 49 字符长占位符塞不进黑框的陷阱）**：
   - 文本脱敏维持原有 `{{LCODE_<KIND>_<32hex>}}`；图片涂黑签发 18 字符短令牌 `{{L_<K>_<8chars>}}`（`<K>` 为 3 字符大写分类码 `SEC`/`EML`/`PHN`/`WRD`/`RUL`/`WAL`/`KWN`，8 位编码取自去歧义 28 字符集 `234567abcdefghjkmnpqrstvwxyz`，永不生成 `0/1/8/9/i/l/o/u`）。
   - 短令牌由同一 `PrivacyEngine` 凭会话 HMAC `seed` 生成并写入同一加密 `values` 表，持久化先于模型发送，重启后仍可还原。
   - `lookalike` 还原等价类为 `{o,0}`、`{l,1,i}`、`{z,2}`、`{s,5}`、`{b,6,8}`、`{g,9,q}`、`{u,v}`（忽略大小写）：
     - 先尝试精确匹配；未命中时检索 `values` 中所有已签发 `{{L_<K>_<8>}}`，仅当**恰好唯一 1 个**在分类码与 8 位编码上同时形似匹配时还原。
     - 存在 2 个及以上形似碰撞时拒绝猜测（非严格正文保留原样；严格工具参数模式抛 `Unknown privacy placeholder`）。
3. **像素安全守卫与未读图 fail-closed**：
   - 仅按真实字节魔数识别 `PNG / JPEG / GIF / WebP`，不轻信请求声明的 MIME。
   - 解码像素前先从文件头校验宽高乘积，超过 `64,000,000` 像素直接判为 `unread`（防解压炸弹）。
   - GIF 解码前先扫描图像描述符计数，多帧动画 GIF（帧数 `>= 2`）直接判为 `unread`（防漏扫后续帧）。
   - 图片 OCR 并发上限为 `2`，配 SHA-256 摘要 LRU 缓存（OCR 布局缓存 + 涂黑产物缓存）。
   - `unread` 图片严格按 `redactUnreadAction` 处置：默认 `"block"`（阻止请求，fail-closed）、`"guide"`（替换为固定文字提取提示）、`"allow"`（放行原图并在 `ExecutionPolicyObservation.unreadImages` 计数）。
   - 若图片 OCR 文本命中自定义 `block` 规则，一律中止发送（不受 `redactUnreadAction` 放宽）。
4. **紧致子词涂黑与 OCR 字符归一化**：
   - `asTyped()` 将全角 ASCII、破折号（`—`/`–`/`−`）及混杂在拉丁字母/数字词中的西里尔/希腊形似字母归一化为 ASCII，防止 `sk—proj—...` 或形似 `а` 绕过密钥规则。
   - 仅涂黑命中敏感值的精确字符区间（例如 `OPENAI_API_KEY=sk-...` 仅涂黑 `sk-...`，保留键名可读），向左右无相邻词的空白区适度扩宽以便完整绘入 18 字符短令牌。
5. **PP-OCRv6 官方 Apache-2.0 权重固定校验（总计 31,190,469 B）**：
   - `det.onnx` (`9,880,512` B): `PaddlePaddle/PP-OCRv6_small_det_onnx` @ `28fe5895c24fd108c19eb3e8479f4ab385fbfc62` (`inference.onnx`), SHA-256 `d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e`
   - `rec.onnx` (`21,159,378` B): `PaddlePaddle/PP-OCRv6_small_rec_onnx` @ `b8f84f0b80c529de40b4fbb3544b84fa7233a513` (`inference.onnx`), SHA-256 `5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634`
   - `rec.yml` (`150,579` B): `PaddlePaddle/PP-OCRv6_small_rec_onnx` @ `b8f84f0b80c529de40b4fbb3544b84fa7233a513` (`inference.yml`), SHA-256 `ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1`
   - 任何下载源（Hugging Face、`hf-mirror.com`、自定义镜像 URL、离线目录导入）均须字节数 + SHA-256 全匹配后才原子重命名入位；校验失败立即删除 `.tmp`。

## 验收场景

1. **短令牌与 `lookalike` 还原**：签发 18 字符 `{{L_SEC_...}}`，验证 VLM 将 `l→1` / `o→0` / `s→5` / `b→8` 误读时唯一还原；验证两个形似碰撞短令牌均不被误还原；验证跨所有任意流式切片位置无漏还；验证持久化重启后仍可还原。
2. **像素涂黑与安全守卫**：生成含密钥文本的 PNG 经模拟 OCR 坐标涂黑后，读取输出 PNG 像素验证命中框内为纯黑/白字、框外像素保持原色、框内相邻键名未被覆盖；验证 >64MP 文件头与 2 帧动画 GIF 在像素解码前即被拒绝并按 `redactUnreadAction`（`block`/`guide`/`allow`）处理。
3. **模型闭环与观察指标**：`withModelPrivacy` 在 `media: "redact"` 下自动涂黑请求中的图片并把 `redactedImages` 计入 `ExecutionPolicyObservation`，随后自动还原模型回复中误读的短令牌。
4. **PP-OCRv6 下载与离线校验**：本地环回 HTTP 桩验证主源失败自动切镜像、SHA-256 篡改被拒且不留残留 `.tmp`、离线目录导入通过校验。
5. **UI 与门禁**：全局与供应商策略支持 `"redact"` + `redactUnreadAction`、仅全局展示 OCR 引擎卡片、`ImageMarkup` 支持纯黑涂黑框拖拽与撤销；`typecheck`、`lint`、`architecture:check --changed` 全通过。
