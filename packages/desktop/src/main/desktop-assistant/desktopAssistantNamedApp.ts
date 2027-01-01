const APP_NAME_RE =
  /^(?:计算器|记事本|文本编辑器?|系统设置|设置|资源管理器|文件管理器|访达|谷歌浏览器|火狐浏览器|浏览器|日历|微信|钉钉|飞书|qq|电报|telegram|wechat|calculator|notepad|textedit|gedit|settings|explorer|finder|(?:google )?chrome|(?:microsoft )?edge|firefox|safari|word|excel|(?:vs|visual studio) ?code)/iu;
const APP_NAME_BOUNDARY_RE =
  /^(?:$|[，。！!,\s]|然后|并|算|进行|给|发送|搜索|查找|输入|点击|点一下|滚动|里|中|内|的?(?:窗口|搜索框|查找框|地址栏|输入框|搜索栏|备注栏))/iu;
const OBSERVATION_BOUNDARY_RE =
  /^(?:[吧呢呀啊吗？?的上]|有(?:没有|谁|哪些|什么|几|无|多少|人|新|未读)|还有|未读|新?消息|通知|提醒|好吗|行吗|可以吗|好不好)/u;
const SPOKEN_FILLERS_RE = /^(?:(?:嗯|呃|额|那个|那|哎|好|好的)[，,、\s]+)*/u;
const LAUNCH_ONLY_RE =
  /^(?:youtube|油管|百度|b站|bilibili|(?:应用程序|应用|软件|app\s+|application\s+)\s*[\p{L}\d +-]+|[\p{L}\d +-]+(?:应用|软件|\sapp))(?=$|[，。！!,\s]|然后|并|算|进行|搜索)/iu;

export function appTargetPolicy(command: string): "foreground" | "launch" | "existing" {
  // 这些操作需要当前窗口或保留页作为锚点，不能按应用名跨窗。
  if (/当前|这个窗口|标签页?|选项卡|\b(?:current|tabs?)\b/iu.test(command)) return "foreground";
  const request = command
    .replace(SPOKEN_FILLERS_RE, "")
    .replace(/^(?:(?:请你|请|帮我|麻烦你|给我|please|help me)\s*)+/iu, "");
  const prefix =
    /^(打开|启动|open\s+|launch\s+|切换到|切到|在|使用|用|switch to\s+|in\s+|use\s+)\s*/iu.exec(
      request,
    );
  if (!prefix) return "foreground";
  const app = request.slice(prefix[0].length);
  const launch = /^(?:打开|启动|open|launch)/iu.test(prefix[1]!);
  if (launch && LAUNCH_ONLY_RE.test(app)) return "launch";
  if (!launch && /^「[^「」\n]{1,80}」(?:里|中|内|的)/u.test(app)) return "existing";
  if (!matchAppName(app)) return "foreground";
  return launch ? "launch" : "existing";
}

function matchAppName(input: string, observe = false) {
  const name = APP_NAME_RE.exec(input)?.[0];
  if (!name) return;
  const rest = input.slice(name.length);
  if (APP_NAME_BOUNDARY_RE.test(rest) || (observe && OBSERVATION_BOUNDARY_RE.test(rest)))
    return name;
}

// 只接受查看动词直接支配的应用名。命名应用不能从输入正文、标题或含糊的指代中猜测。
export function namedObservation(command: string) {
  const request = command.replace(SPOKEN_FILLERS_RE, "");
  const prefix =
    /^(?:(?:那你|你|请|麻烦|帮我|给我|去)[，,\s]*)*(?:看看|看一下|看下|帮我看|查一下|查看)\s*/u.exec(
      request,
    );
  if (!prefix) return;
  const input = request.slice(prefix[0].length);
  const quoted = /^「([^「」\n]{1,80})」/u.exec(input);
  const app = quoted?.[1]?.trim() ?? matchAppName(input, true);
  if (app) return { app, remainder: input.slice(quoted?.[0].length ?? app.length) };
}

// 系统可能返回本地化名称或可执行文件名，只接受完整名称及明确别名，不能按标题或子串匹配。
function appKey(name: string) {
  const key = name
    .trim()
    .toLowerCase()
    .replace(/\.(?:exe|app)$/u, "");
  if (/^(?:微信|wechat|weixin)$/u.test(key)) return "wechat";
  if (/^(?:谷歌浏览器|google chrome|chrome)$/u.test(key)) return "chrome";
  if (/^(?:火狐浏览器|mozilla firefox|firefox)$/u.test(key)) return "firefox";
  if (/^(?:microsoft edge|msedge|edge)$/u.test(key)) return "edge";
  return key;
}

export function uniqueNamedWindow<T extends { appDisplayName: string }>(windows: T[], app: string) {
  const expected = appKey(app);
  const matches = windows.filter((win) => appKey(win.appDisplayName) === expected);
  return matches.length === 1 ? matches[0] : undefined;
}
