# PDF 预览的浏览器兼容性

- 详情与工具、会话附件和工作流产物继续使用共享 PDF 预览器。用户打开 PDF 后才加载预览器。
- PDF.js 主线程和 worker 使用同一已锁定版本的兼容构建，由 UI 的 Vite 配置和共享预览器分别选择入口。预览器继续持有当前文档和分页状态，沿用现有文件读取及错误处理。
- 验收覆盖手机视口下缺少 `Promise.withResolvers` 的页面和 worker。打开 PDF 后应能看到已绘制的页面。桌面继续使用同一预览组件。

```mermaid
sequenceDiagram
    participant U as 用户
    participant V as PDF 预览器
    participant W as PDF.js worker
    U->>V: 打开 PDF
    V->>W: 加载文档并请求页面
    W-->>V: 返回页面绘制数据
    V-->>U: 显示页面
```
