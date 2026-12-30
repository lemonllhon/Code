import {
  CAPABILITY_TOOL_GROUPS,
  PRESELECT_QUERY_MAX_CHARACTERS,
} from "../../tool/capability-groups.js";

const ACTIONS = {
  investigate:
    /^(?:排查|调查|定位|查一下|检查一下|(?:investigate|diagnose|debug|troubleshoot)\b)/iu,
  fix: /^(?:修复|修好|修正|修一下|修下|解决|处理|(?:fix|resolve|repair|patch)\b)/iu,
  review: /^(?:审查|评审|审阅|(?:review|audit)\b)/iu,
  refactor: /^(?:重构|refactor\b)/iu,
  feature: /^(?:新增|添加|增加|实现|开发|(?:add|implement|build)\b)/iu,
  verify:
    /^(?:测试|验证|验收|补(?:充)?(?:回归)?测试|跑(?:一下)?(?:回归)?测试|(?:test|verify|validate|run (?:the )?tests?|add (?:regression )?tests?)\b)/iu,
  optimize: /^(?:优化|提速|(?:speed up|optimi[sz]e|improve performance)\b)/iu,
  browser: /^(?:打开|访问|浏览|查看|(?:open|visit|browse)\b)/iu,
};
type Action = keyof typeof ACTIONS;
export type TaskIntent = Action | "correct" | "clarify";
const OBJECT =
  /接口|代码|模块|函数|组件|测试|崩溃|闪退|报错|超时|卡顿|异常|故障|页面|界面|网页|网站|登录|按钮|客户端|数据库|功能|改动|回归|内存泄漏|验收|项目|性能|应用|窗口|列表|表单|菜单|控件|布局|样式|仓库|服务端|构建|编译|插件|浏览器|桌面软件|记事本|https?:\/\/|\b(?:api|app|modules?|code|functions?|tests?|crashes|crash|timeout|ui|frontend|websites?|webpage|web|pages?|login|buttons?|components?|database|features?|endpoints?|bugs?|diff|pr|regression|acceptance|latency|performance|browser|desktop)\b|\.(?:tsx?|jsx?|py|go|rs|java|vue|css)\b/iu;
const SPECIALTIES: [RegExp, string][] = [
  [
    /会话(?:投影|快照|恢复|时间线)|时间线投影|\bsession (?:projection|snapshot|recovery|timeline)\b/iu,
    "session-projection",
  ],
  [/导出引用|依赖引用|未使用的?导出|\b(?:export references?|unused exports?)\b/iu, "dep-refs"],
  [
    /工具(?:描述|定义|设计|参数|契约)|模型工具|\b(?:tool schemas?|tool definitions?|toolentry)\b/iu,
    "agent-experience",
  ],
  [/\b(?:react|next\.js)\b/iu, "vercel-react-best-practices"],
];
export function specialtyFor(query: string) {
  return SPECIALTIES.find(([pattern]) => pattern.test(query))?.[1];
}
const SYMPTOM =
  /没(?:有)?反应|不生效|打不开|点不动|加载不出来|一直(?:在)?(?:转圈|加载)|卡住|卡死|无法(?:打开|提交|登录|启动)|报错|崩溃|闪退|超时|白屏|失败|卡顿|\b(?:fails?|freezes?|crashes|broken|not responding|doesn.t work|stuck|times out)\b/iu;
const CORRECTION =
  /^(?:不对|错了|上次修错了|你(?:刚才)?(?:理解错了|搞错了|改错了)|(?:that.s wrong|you misunderstood)\b)|还是(?:没|会|报错|失败|卡|崩)|仍然(?:没|报错|失败|崩)|没(?:有)?修好|\bstill (?:broken|fails|crashes)\b/iu;
const PREFIX = /^(?:请(?:帮我)?|帮我|麻烦(?:帮我)?|please\b|can you\b|could you\b)\s*/iu;
// 保守地排除控制语句和引用。任何分句中的限制优先于工程动词，不能把“先解释”当成“先修复”。
const RESERVED =
  /[?？$@“”‘’"<>]|(?:^|[\s，,])\/\w|技能|提示词|翻译|译成|这句话|这段话|润色|改写|如何|怎么|什么|是否|为什么|能否|假如|如果|哪些|多久|吗|不(?:要|许|准|改|做|动|跑|测|执行|用|使用)|无需|禁止|别|仅|只|使用|跳过|勿|不得|禁用|严禁|暂缓|暂停|暂不|等我|等待|确认|审批|批准|授权|允许|许可|同意|先(?:解释|说明|说|问|讨论|告诉)|告诉我|我想知道|介绍一下|原因是什么|示例|部署|发布|删除|发送给|推送|转发|\b(?:skills?|prompt|translat(?:e[ds]?|ing|ion)|rephrase|rewrite|quoted?|example|plugin|using|use|without|avoid|only|never|no|not(?! responding)|skip|don['’]t|read[- ]only|what|why|how|if|suppose|approval|approved?|authori[sz]ation|permission|consent|await|wait|hold|pause|defer|confirm|ask|explain|deploy|publish|delete|push|instead|but|or)\b/iu;
const SPLIT =
  /(?:[,，；;、&+\n\r。!！]|\.\s|并(?!发)|然后|接着|之后|再|[和及且]|后(?=跑|补|验|测|修)|\b(?:and|then|afterwards)\b)+/iu;
const MAX_PARTS = 3;
const BROWSER = /浏览器|网页|网站|https?:\/\/|\b(?:browser|web|webpage|website)\b/iu;
const DESKTOP = /桌面(?:软件|应用|窗口)|原生应用|记事本|\bdesktop (?:app|application)\b/iu;

function actionOf(part: string): Action | undefined {
  if (ACTIONS.verify.test(part)) return "verify";
  if (/^(?:给|在).{1,48}(?:增加|添加|新增|实现)/u.test(part)) return "feature";
  for (const [action, pattern] of Object.entries(ACTIONS)) {
    if (!pattern.test(part)) continue;
    if (action === "browser" && !BROWSER.test(part) && !DESKTOP.test(part)) return;
    return action as Action;
  }
  // 仅有具体故障描述时做诊断，不能从症状推导写入授权。
  if (
    SYMPTOM.test(part) &&
    OBJECT.test(part) &&
    !/解释|讲讲|分析一下这段|评价|总结|翻译|举例|修复或|或审查/u.test(part)
  )
    return "investigate";
}

export function desktopRequest(query: string) {
  return DESKTOP.test(query) && !BROWSER.test(query);
}

export function taskIntent(query: string): TaskIntent | undefined {
  if (!query || query.length > PRESELECT_QUERY_MAX_CHARACTERS) return;
  const task = query.trim().replace(PREFIX, "");
  if (
    RESERVED.test(task) ||
    task.includes("`") ||
    /或|但|之前|顺便|同时|前等|等你|要不要|能不能|先.*再说/u.test(task) ||
    (["workflow", "automation", "collaboration", "planning"] as const).some((key) =>
      CAPABILITY_TOOL_GROUPS[key].terms.test(task),
    )
  )
    return;
  if (/^(?:看(?:一下|看)(?:这个|下这个)问题|look into this issue)[。.!！]?$/iu.test(task))
    return "clarify";
  if (!OBJECT.test(task.replace(/^(?:测试|验收|验证|test\b)/iu, "")) && !specialtyFor(task)) return;

  // 只合并有方向的相邻步骤，不将任意多条指令简化为第一条任务。
  const parts = task
    .split(SPLIT)
    .map((s) =>
      s
        .trim()
        .replace(PREFIX, "")
        .replace(/^先(?=修|排查|调查|定位|重构|实现|新增)/u, ""),
    )
    .filter(Boolean);
  if (!parts.length || parts.length > MAX_PARTS) return;
  let intent: Action | undefined;
  const correction = CORRECTION.test(task);
  for (const part of parts) {
    if (correction && /^(?:不对|错了|上次修错了|你(?:刚才)?理解错了)$/u.test(part)) continue;
    const current = actionOf(part);
    if (!current && correction && CORRECTION.test(part)) continue;
    if (!current) return;
    if (!intent || (intent === "investigate" && current === "fix")) {
      intent = current;
    } else if (current !== "verify" || !["fix", "feature", "optimize", "refactor"].includes(intent))
      return;
  }
  return correction ? "correct" : intent;
}
