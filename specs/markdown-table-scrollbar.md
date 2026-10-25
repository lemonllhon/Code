# 对话表格滚动条

- 对话回复、快捷对话和共享 MessageResponse 中的横向滚动条始终位于表格外侧下方，随表格正常文档流滚动；纵向浏览长表格时不得把横条平移进表体或覆盖单元格。
- 已确认原因是共享 MarkdownTable 的 sticky 模式按可见视口计算负向偏移；对话内容使用该组件已有的 `data-markdown-table-sticky-scrollbar="disabled"` 合同关闭吸附，保留真实横向滚动、复制、下载和预览。
- 所有者仍为原 MarkdownTable，MessageResponse 只指定呈现策略，不新建滚动状态或监听。其他显式使用 MarkdownTable 的场景不改变，禁止通过隐藏全部滚动条掩盖溢出。
- 原生回归在含长宽表格的流式回复中验证：非 sticky、垂直滚动前后横条均在表体下方，基础 stylesheet 保持连接，Composer 保持贴底。
