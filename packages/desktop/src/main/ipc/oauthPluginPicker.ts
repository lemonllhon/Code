import { join } from "node:path";
import { dialog, ipcMain } from "electron";
import { getAppConfigDir, stageOAuthPlugin } from "@lcode/services/desktop-main";
import { PlatformChannels, type Locale } from "@lcode/shared";

export function registerOAuthPluginPicker(locale: () => Locale) {
  ipcMain.handle(PlatformChannels.SelectOAuthPlugin, async () => {
    const zh = locale().startsWith("zh");
    const result = await dialog.showOpenDialog({
      title: zh
        ? "选择包含 lcode-oauth.json 的插件目录"
        : "Select a plugin folder containing lcode-oauth.json",
      properties: ["openDirectory"],
    });
    const path = result.filePaths[0];
    if (result.canceled || !path) return null;
    return stageOAuthPlugin(
      path,
      join(getAppConfigDir(), "oauth-plugins"),
      async ({ name, version, id }) => {
        const answer = await dialog.showMessageBox({
          type: "warning",
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          buttons: zh ? ["取消", "信任并导入"] : ["Cancel", "Trust and import"],
          message: zh
            ? `信任 OAuth 插件 ${name} ${version}？`
            : `Trust OAuth plugin ${name} ${version}?`,
          detail:
            `${id}\n${path}\n\n` +
            (zh
              ? "此插件可以使用你的本机权限运行代码，访问文件、网络和账号信息。请仅导入来源可信的插件。"
              : "This plugin runs code with your local permissions and can access files, the network and account data. Only import plugins from trusted sources."),
        });
        return answer.response === 1;
      },
    );
  });
}
