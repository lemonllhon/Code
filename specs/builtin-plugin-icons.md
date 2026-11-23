# 内置插件图标

## 规则与边界

- 为目前缺少本地图标的五个可见内置插件补齐图标：Browser Use、Computer Use、Skill
  Creator、LCode Guide、Lemon Workflow；已有的文档、PDF、演示文档、电子表格、搜图和
  Plugin Creator 图标保持沿用。内部 node-repl-host 继续不展示为用户插件。
- 图标为随 UI 打包的透明背景 SVG。原有五项使用蓝色图形和清晰的功能符号：浏览器窗口与
  指针、桌面显示器、技能魔杖、打开的指南、工作流节点。资源不含脚本、字体、外链或旧品牌。
  保持既有头像尺寸、主题背景和装饰性图片语义，兼容桌面与手机、明暗及其他已支持主题。
- `packages/ui/src/lib/pluginIconSource.ts` 是本地图标映射的唯一所有者；依旧按完整
  plugin ID 经 shared canonicalizeLCodePluginId 解析。显式兼容的历史身份展示相同图标，
  第三方同名插件不能匹配。图标不决定插件来源、权限、版本或安装状态。
- 复用 PluginIcon / PluginStoreAvatar 及现有 Session 图标投影；当前内置身份优先使用
  本地资源，无网络依赖。第三方 HTTPS 图标和缺失/加载失败时的 Blocks 回退继续沿用。
  官方映射仅信任注册的打包资源。插件自带资源的宿主投影见[插件自带图标](plugin-package-icons.md)。
- 本次不修改插件 manifest、seed、配置或任何缓存，不新增异步流程和状态所有者。
- Lemon 视频工坊使用柠檬黄色的场记板与播放符号，沿用同一随包资源映射。商店和管理页在插件默认关闭时也显示专属图标。历史官方身份复用图标。

## 验收

- 浏览器回归在 390/1280 宽度、当前七种主题中验证 12 个可见内置插件在头像/详情/
  紧凑引用尺寸均加载成功，无外部图片请求。六个新增图标互不相同，均为本地 SVG。
- Session authority 图标投影复用相同映射；canonical/legacy 身份结果一致，第三方同名
  不误匹配，任意未注册本地资源或不安全 URL 不被放行。
- 执行相关图标与插件菜单回归，以及根 typecheck、lint、格式和架构检查，记录实际结果。

## 验证记录（2026-10-31）

- 新图标浏览器 E2E、创建器身份图标回归和两项插件菜单 E2E 均通过（共 4 项）。图标
  E2E 使用真实共享组件与主题 CSS，覆盖 390/1280 宽度、七种主题和 33 个图片实例，
  检查身份隔离、Session authority、本地资源信任与无外部图片请求；明暗主题截图已检查。
- 根 `pnpm typecheck`、`pnpm lint`、相关文件格式检查与 `git diff --check` 通过。
  架构 violations/baseline/new 均为 0；涉及 UI、Desktop 测试和根测试脚本，无新增
  状态所有者或事件顺序变更。
- UI 源码净增 19 行，五份 SVG 共 35 行；新增 E2E 166 行，原创建器测试仅补齐 SVG
  loader。规则文档另计，不包含前一轮菜单改动。
