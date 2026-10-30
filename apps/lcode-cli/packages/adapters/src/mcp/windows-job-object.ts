// 原生 Job 归属与 Host 托管服务复用同一实现；CLI 不再保留独立的 Win32 适配器。
export {
  prepareWindowsJobObject,
  attachProcessToWindowsJobObject,
  type PreparedWindowsJobObject,
  type WindowsJobObjectController,
} from "@lcode/shared/node";
