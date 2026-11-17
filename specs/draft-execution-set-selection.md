# 新会话执行位置与工作集选择

## 产品规则与边界

- 新会话的执行方式提供源目录、独立工作树、工作集。选择工作集后，后一个控件列出当前项目、当前 Host 下已有的工作集，显示名称并说明共享实际文件。
- 从侧栏工作集“在此新建会话”进入只预选该工作集；首次发送前可以改选其他工作集或切回源目录、独立工作树。已有会话不改变执行位置。
- 工作集没有项目级默认值。切到工作集不写入项目设置；切回源目录或独立工作树继续沿原设置保存路径，并清除 executionSetId、已有单树绑定和旧基线/分支意图。工作集选择不创建工作树、不运行安装、不切换分支。
- 工作集列表复用 useSidebarExecutionSets 的能力协商、订阅和代际校验，通过当前 ServiceProvider 访问目标 Host。仅展示同 origin identity 和同项目 ID 的未归档快照；已归档工作集只在管理页展示。只有 ready 且无待处理项目更新的工作集可新选。没有可用工作集时禁用该选项并说明原因，查询错误提供原范围重试。
- 预选工作集不可用、归档或被移除时仍保留明确选择并提示，不静默回退或新建。首次发送继续由现有 CLI/Host 的 executionSetId 接纳核验决定结果，不添加协议或另一个执行事实源。
- 草稿 store 是未提交选择的唯一所有者；按 workspaceIdentity?.trim() || workspacePath 隔离。requestId/frozen 才锁定选择，executionSetId 本身不代表已发送。跨项目、身份或连接切换时旧列表响应不得覆盖新范围。
- 复用已有工作集仍隐藏创建设置，保留已有环境与共享文件语义。桌面和手机使用同一控件与 owner，分别保留 desktop-continuous 和 web-remote-replayable 语义。

## 同目录属于多个项目

- 目录可以同时属于组合项目与单独项目。已带 localProjectId 的引用只匹配该 ID 且需同环境，不再在 ID 不符时回退到任意成员目录匹配。
- 菜单勾选、项目名称、打开 tab 的投影使用同一选择关联。没有项目 ID 的历史引用继续允许目录匹配，不改变持久化格式。
- 例：respan-x 包含 respan-gateway 与 edgetunnel，另有 edgetunnel 独立项目。选后者时项目 chip 显示 edgetunnel，不显示 respan-x；切换组合项目可正常返回。

## 所有者与顺序

```mermaid
sequenceDiagram
  participant Menu as 新会话/侧栏入口
  participant Draft as draftExecutionStore
  participant Query as useSidebarExecutionSets
  participant Host as 目标 Host
  Menu->>Query: 查询当前项目 identity 的工作集
  Query->>Host: capabilities / list / onDidChange
  Host-->>Query: 工作集快照（只读投影）
  Query-->>Menu: 当前代际的可选项
  Menu->>Draft: 选择工作集或源目录/独立树
  Menu->>Host: 首次发送（原 createSession execution 意图）
  Menu->>Draft: begin，冻结已发送意图
  Host->>Host: 原 CommandInbox 接纳并验证/附加工作集
```

## 验收

1. 普通新会话选工作集，再选第二个工作集；草稿仅保留正确 executionSetId，无设置写入、创建或 Git 切换。已有树入口的预选可自由切换。
2. 从预选工作集切到源目录/独立树后清除旧 ID；首次发送冻结后所有入口禁用。现有 createSession 信封带正确 ID 或无旧 ID。
3. 列表按项目/身份隔离；同路径不同远端的迟到结果、其他项目和非 ready 工作集不能被选中。空列表、读取错误、归档事件明确呈现，无静默替换。
4. 1280px 深色中文、390px 浅色英文和键盘选择可操作，长名称截断但完整名称可访问，无横向溢出。
5. 重叠目录的独立项目选中后 chip/勾选/回调一致；项目关联单元测试覆盖显式 ID、无 ID 历史引用及远端隔离。

## 验证记录

- 重叠项目 ID 的单元断言在修复前复现 `true !== false`，修复后项目生命周期/菜单测试 12/12 通过。真实双仓库工作集准备、附加会话、恢复与分支意图回归合计运行 19/19 通过（包含这 12 个项目测试），没有改变 Host 或 CLI 协议。
- 新增浏览器场景 3/3 通过：1280px 中文深色和 390px 英文浅色选择/改选工作集，侧栏预选解锁，源目录/独立树切换清除旧 ID，发送冻结，键盘选项，零创建/切分支/设置写入，其他项目过滤，空列表、读取失败与重试、归档事件及跨 identity 迟到列表。已查看桌面和手机宽度截图，无横向溢出。
- 现有设置、协作基线、已有工作树复用和项目菜单共 17 个浏览器场景验证通过。合并执行共 20 个场景时有一次已有树用例初次页面加载未出现控件超时；该文件独立重跑 3/3 通过，未用产品延时或放宽断言规避。重叠目录菜单在两种宽度验证名称、勾选和切回一致；测试等待菜单关闭后再打开，避免把关闭动画误当下一次菜单。
- 根 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、任务文件格式及 `git diff --check` 通过；架构 violations / baseline / new 均为 0。实际 fetch 的基线检查通过，提交前 ahead 6 / behind 0。
- 功能图 YAML 可解析，127 个节点唯一，191 条关系端点与等级合法；本次三个关联节点的 54 个源码种子路径与符号均已核对。更新了工作集选择和显式项目 ID 规则，没有恢复缺失的历史文档。
- 本轮是草稿 UI 选择修改；首次发送沿原 SessionPane 的 executionSetId 信封、CommandInbox 和 Host 接纳路径。未运行打包后的桌面应用、真实手机远控或用户项目的实际 AI 会话，没有改动用户工作集数据。
