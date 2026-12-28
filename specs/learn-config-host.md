# `/learn` 的 Host 配置接口

运行中的 chat CLI → `session/projectPromptConfig` → 按连接和 session 读取会话绑定 → 对应所有者 → 复读目标。

目录建议继续逐成员返回最多 20 条 `pendingSuggestions`。增加 `pendingSuggestionsStatus`（`available` 或 `unavailable`），读取成功时提供 `pendingSuggestionCount` 总数与 `hasMore` 标志，读取失败或缺能力时保留空列表并显式标注不可用。某一成员不可用不阻断其他成员。沿用开放的 snapshot 字段和原有只读接口，不新增写入通道。

通过 Host 新建提示词时，核对权限与当前版本后，同一可见作用域、同一分组路径、同标题、最新正文相同的未归档条目视为已覆盖，不再新建或递增版本。不同作用域、不同目录、旧版本或归档条目不能阻止新建。同名不同内容不得推测目标并覆盖。验收覆盖重放、真实差异与跨项目隔离。

执行环境的 FileService 管理提示词、绑定、项目策略和个人规则。项目定义中的协同规则由 SettingService 管理。桌面连接 SSH/WSL 时，远端继续操作执行环境文件，协同规则经当前连接交给桌面设置所有者。手机使用同一 Host，历史回放没有写入入口。远端连接验证来源设备，工作树和工作集沿现有绑定授权。请求中的会话 ID 来自 CLI，模型可选的字段限于目标与差异。

`inspect` 指定目标返回 `{revision,snapshot}`，省略目标返回五项各自的读取结果或错误。提示词目录仅展示共享及当前项目的分组、有效条目及其版本，绑定只展示当前项目。修改共享提示词会影响使用该正文的绑定，盘点标明共享作用域。目录规则由该轮冻结的成员文件工具维护。

`apply` 由 CLI 完成交互式写入确认，Host 要求目标、对应的 `expectedRevision` 及严格的 `changes`。每次只提交一个所有者操作。

| target          | changes                                                                                                                                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| prompt          | 新建 `{title,content,folders?,scope?}`；更新已有条目 `{id,content?,title?,folders?,scope?}`（保留未传字段与已有版本）；归档 `{id,archive:true}`；删版本 `{id,deleteVersion:number}`；分组操作 `{groupAction:"save",name,previousFolders?,scope?,defaultPromptId?}` 或 `{groupAction:"delete",folders,scope?}` |
| binding         | `{id,remove:true}` 或 `{id?,promptId,selection,version,title,makeDefault}`，其中 `version:null` 表示跟随最新版；`inspect` 同步返回当前会话模型与可用模型精简清单（如会话快照可用）                                                                                                                            |
| projectSettings | `{autoApply:boolean}` 或 `{fallback:{kind:'none'\|'prompt'\|'group',promptId?,folders?,scope?:'shared'\|'project'}}`，分组回退必须指定 scope                                                                                                                                                                  |
| combinationRule | `{content,memberIds}`；空正文和空成员列表表示清除；`inspect` 显式返回 `supported: boolean`（复用 `supportsProjectCombinationRule`）、`projectName`、各成员路径/主成员标识/环境及待审阅目录纠正建议摘要（可读时）                                                                                              |
| personalRule    | `{content}`，支持首次创建                                                                                                                                                                                                                                                                                     |

`inspect` 未指定 `target` 时除五项受控目标外，若会话冻结了成员上下文，额外附带只读 `directoryRules` 摘要（含已准入成员路径、主成员标记、环境与可读的待审阅纠正建议），仅作盘点定位，不替代 `Read`/`Edit`/`Write` 维护各目录 `AGENTS.md`。单目录项目调用 `apply(combinationRule)` 时直接返回清晰错误，不提交给 `SettingService`。

Host 在提交前核对目标身份、版本和差异。等价值保留原版本，实际修改使用所有者的原子版本检查，随后复读并核对结果。版本冲突、失去会话归属、目标离线或权限拒绝须向 CLI 报错。旧 Host 与缺失的外部设置连接报告不可用。连接恢复及消息回放不重新派发写入。

提示词 key 与设置页共用 `resolveProjectPromptKey`。普通项目和直接创建的多成员项目取来源目录 identity 或 path，派生组合取组合 ID，工作集取已授权 reference 的 origin。会话中重复出现的来源和组合字段须一致。绑定与 fallback 仅引用本项目可见且未归档的提示词，旧失效引用也不能通过同值检查被当成有效配置。

协同规则按当前输入冻结的项目和成员来源核对设置定义。项目被替换、成员改名换目录或参与范围扩大时，旧输入不能修改新范围。桌面 relay 接受远端请求前，由窗口核对在线 attachment、会话和组合归属，再从设置 owner 解析项目。远端提交的工作集标识不能将同设备其他目录变成授权来源。多个桌面连接无法确定 owner 时拒绝路由。

验收覆盖跨项目引用拒绝且文件版本不变、共享与项目条目的合法引用、普通与直接创建多成员的项目 key、工作集与会话元数据冲突、冻结成员变化、同设备跨目录和跨连接拒绝，以及协同规则的版本复读。
