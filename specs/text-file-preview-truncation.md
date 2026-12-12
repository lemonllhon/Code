# 大文本文件预览上限提升与截断降级 Spec

## 背景与目标

当前文本文件预览在 Service 层（`MAX_TEXT_READ_BYTES`）与 UI 层（`FILE_VIEWER_MAX_TEXT_BYTES`）均设定了 `256 KB` 硬上限，且 `PreviewPane` 遇到 `truncated === true` 时直接丢弃已读取内容，仅展示“文件超过 256 KB 预览上限”的空白提示。对于较长的 Markdown 规格文档、日志或代码文件，用户完全无法在内置预览面板中查看前段内容。

本变更的目标：

1. 将文本文件完整预览读取上限提升至 `2 MB`（`2 * 1024 * 1024` 字节），满足常见长文档与代码文件的完整预览需求。
2. 当文件超过服务端读取上限（含兼容旧版远程 Host 仍使用 `256 KB` 上限的场景）时，不再空白拒显，而是按 UTF-8 字符边界安全截断并降级为纯文本前段预览，同时展示清晰的截断提示栏与外部编辑器打开入口。

## 产品规则

1. **读取上限**
   - `IFileService.readTextFile()` 的单次读取硬上限提升至 `2 MB`（`2 * 1024 * 1024` 字节）；缺省 `length` 仍保持 `128 KB`（`DEFAULT_TEXT_READ_BYTES`），不改变未显式指定长度的调用方行为。
   - `PreviewPane` 文本预览请求长度（`FILE_VIEWER_MAX_TEXT_BYTES`）同步提升至 `2 MB`。
2. **UTF-8 安全截断**
   - `readTextFile()` 在发生截断（`offset + bytesRead < totalBytes`）且文件非二进制时，若读取窗口末尾落在多字节 UTF-8 字符中间，必须回退到该不完整字符之前再解码，避免末尾出现 `U+FFFD` 乱码。
   - 返回的 `bytesRead` 必须与实际解码字节数一致，`truncated` 保持为 `true`。
   - 未发生截断（已读至 EOF）时，保持原有全量解码行为不变。
3. **UI 预览与降级规则**
   - `filePreview`（`FileTextSlice | null`）作为文本预览状态的唯一所有者，不再维护重复的 `fileTooLarge` 布尔状态。
   - **未截断（`truncated === false`）**：
     - 保持现有 Markdown / SVG / Mermaid / 代码预览行为。
     - 当渲染到代码视图且 `bytesRead > 512 KB`（`FILE_VIEWER_SYNTAX_HIGHLIGHT_MAX_BYTES`）时，关闭语法高亮以纯文本模式渲染，避免大文件在 highlighter worker 中卡顿。
   - **已截断（`truncated === true`）**：
     - 保留已读取内容，展示顶部截断提示栏，标明当前预览字节数与文件总大小（如“文件较大（共 3.2 MB），当前以纯文本预览前 2 MB。”）。
     - 若当前环境支持外部编辑器打开（Desktop 本地或支持的远程目标），提示栏提供直接“在外部编辑器中打开”按钮；在无外部编辑器的环境（如手机 Web / 浏览器）自动隐藏该按钮，布局在桌面与移动端均自适应换行。
     - 强制以纯文本代码视图渲染（关闭 Markdown 富文本渲染、SVG 预览、Mermaid 渲染与 Shiki 语法高亮），避免不完整语法导致渲染异常或性能卡顿。
     - 顶部更多菜单隐藏 Markdown / SVG 视图切换项，保留自动换行开关与路径复制项。
   - **二进制文件与空文件**：
     - 二进制文件仍显示 `codeViewer.binary`，不进入截断文本预览。
     - 未截断的空文件仍显示 `codeViewer.empty`。

## 状态所有者与接口边界

```text
PreviewPane (fileSource)
  ──▶ IFileService.readTextFile({ path, offset: 0, length: 2MB })
        ──▶ fileService (Node fs): clamp(length, 1..2MB) → read → isProbablyBinary
            → if truncated && !isBinary: trimIncompleteTrailingUtf8(chunk)
            → return FileTextSlice { content, bytesRead, totalBytes, truncated, isBinary }
  ──▶ PreviewPane state owner: filePreview: FileTextSlice | null
        ├── isTruncatedTextPreview = Boolean(filePreview && !filePreview.isBinary && filePreview.truncated)
        ├── getPreviewPaneDisplayOptions(source, { ..., isTruncatedTextPreview })
        └── PreviewPaneContent (pure projection):
              ├── banner when isTruncatedTextPreview (+ optional onOpenInEditor)
              └── CodeContent (enableSyntaxHighlighting = false when truncated or > 512KB)
```

- **服务接口**：不修改 `IFileService.readTextFile` 签名与 `FileTextSlice` 协议结构，保持 Desktop、Web 与新旧远程 Host 向前/向后兼容。
- **平台边界**：外部编辑器打开继续复用 `PreviewPane` 已有的 `handleOpenInEditor`（经由 `IPlatformService.openInEditor`），不在子组件中直接调用平台 API。
- **视觉规范**：遵循 `DESIGN.md`，提示栏使用语义化颜色 token 与 `text-ui-*` 字号，兼容所有浅色与深色主题及移动端窄屏布局。

## 验收场景

1. **Service 单测（`fileService.readTextFile`）**：
   - 文件大小在 `256 KB ~ 2 MB` 之间时，请求 `length: 2 MB` 返回完整内容且 `truncated: false`。
   - 文件超过 `2 MB` 时，返回前段内容且 `truncated: true`、`bytesRead <= 2 MB`、`totalBytes === 实际文件大小`。
   - 截断点落在 2/3/4 字节 UTF-8 字符（如中文、Emoji）中间时，自动回退到完整字符边界，解码结果不含 `\uFFFD`，且 `bytesRead` 与实际字节长度一致。
   - 二进制文件超限时仍返回 `isBinary: true, content: ""`。
2. **UI 逻辑与渲染测试**：
   - `resolvePreviewPaneTextFileResult` 对 `truncated: true` 的非二进制结果保留 `filePreview`，不丢弃内容。
   - `shouldEnableCodeSyntaxHighlighting` 在截断或超过 `512 KB` 时返回 `false`，普通小文件返回 `true`。
   - `PreviewPane` / `PreviewPaneContent` 在截断场景下展示截断提示栏（含已预览大小与总大小）、纯文本正文以及可选的外部编辑器打开按钮，且兼容桌面与手机 Web 视口。
3. **静态与架构检查**：
   - `pnpm architecture:check --changed`（无新增违规）、`pnpm typecheck`、`pnpm lint` 全部通过。
