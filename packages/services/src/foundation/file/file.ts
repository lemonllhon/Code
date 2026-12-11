import type { Event } from "@lcode/rpc";
import type {
  RuleBatch,
  RuleBatchScope,
  RuleBatchChange,
  RuleSuggestionScope,
  RuleSuggestionAction,
  RuleSuggestionView,
  FileBinaryPreview,
  FileEntry,
  FileMediaPreview,
  FileStat,
  WorkspaceFileEntry,
  FileTextSlice,
  InstructionFile,
  InstructionFileSave,
  InstructionUndo,
  InstructionFileScope,
  PromptLibrary,
  PromptLibraryChange,
} from "@lcode/shared";
import { ServiceChannels } from "@lcode/shared";
import { createServiceDescriptor } from "#src/di/descriptors.js";

export interface WorkspaceFileSearchParams {
  rootPath: string;
  workspaceIdentity?: string;
  query: string;
  limit?: number;
  /** 无命中补扫：绕过尚未过期的文件索引。 */
  refresh?: boolean;
}

export interface IFileService {
  readRuleBatch?(scope: RuleBatchScope): Promise<RuleBatch | null>;
  changeRuleBatch?(scope: RuleBatchScope, action: RuleBatchChange): Promise<RuleBatch | null>;
  readRuleSuggestions?(scope: RuleSuggestionScope): Promise<RuleSuggestionView>;
  changeRuleSuggestions?(
    scope: RuleSuggestionScope,
    action: RuleSuggestionAction,
  ): Promise<RuleSuggestionView>;
  readInstructionFile(scope: InstructionFileScope): Promise<InstructionFile>;
  queryInstructionOperation?(
    input: InstructionUndo,
  ): Promise<"unsent" | "prepared" | "saved" | "undone">;
  undoInstructionFile?(input: InstructionUndo): Promise<InstructionFile>;
  saveInstructionFile(input: InstructionFileSave): Promise<InstructionFile>;
  readPromptLibrary(): Promise<PromptLibrary>;
  /** 目录已失效，订阅方通过 readPromptLibrary 读取最新快照。 */
  readonly onDidChangePromptLibrary?: Event<void>;
  changePromptLibrary(input: {
    expectedRevision: number;
    change: PromptLibraryChange;
  }): Promise<PromptLibrary>;
  /** Host 匹配并返回有界候选，避免 Renderer 下载完整文件索引。 */
  searchWorkspaceFiles(params: WorkspaceFileSearchParams): Promise<WorkspaceFileEntry[]>;
  readdir(params: { path: string; includeHidden?: boolean }): Promise<FileEntry[]>;
  /** 在指定已存在的绝对父目录中原子创建单层子目录；已存在时以 EEXIST 拒绝。 */
  createDirectory?(params: { parentPath: string; name: string }): Promise<{ path: string }>;
  stat(params: { path: string }): Promise<FileStat>;
  checkFilesExist(params: { paths: string[] }): Promise<Array<{ path: string; exists: boolean }>>;
  resolvePath(params: { path: string }): Promise<string>;
  ensureConversationWorkspace(): Promise<{
    path: string;
    created: boolean;
    workspacePurpose: "conversation";
  }>;
  createScratchWorkspace(params: { name: string }): Promise<{ path: string }>;
  readTextFile(params: { path: string; offset?: number; length?: number }): Promise<FileTextSlice>;
  readMediaPreview(params: { path: string; maxBytes?: number }): Promise<FileMediaPreview>;
  /** 工作区 Markdown 图片复用原媒体预览限制，顶层字节可直接走二进制 RPC。 */
  readImagePreviewBytes?(params: { path: string }): Promise<Uint8Array>;
  /**
   * 按偏移读取文件的一段原始字节，供大二进制文件（如 PDF）按需分段加载。
   * 返回值必须保持顶层 Uint8Array：RPC 序列化只对顶层二进制走原始字节通道，
   * 嵌套在对象字段里会退化成 JSON+base64。EOF 时返回短数组。
   */
  readFileRange(params: { path: string; offset: number; length: number }): Promise<Uint8Array>;
  readBinaryPreview(params: { path: string; maxBytes?: number }): Promise<FileBinaryPreview>;
  /**
   * workspace 文件索引的列式打包长度（字符数）。与 listWorkspaceFilesRange 配对，
   * 调用方按长度分块拉取（见 fetchWorkspaceFileEntriesPacked）。
   * 返回 number：RPC Int 快速路径。
   */
  listWorkspaceFilesLength(params: { rootPath: string }): Promise<number>;
  /**
   * 分块返回列式打包字符串（workspaceFileEntriesCodec 格式，[offset, offset+length)）。
   * 必须是裸 string 顶层返回：RPC String 快速路径（长度前缀+原始字节）；Object 会
   * JSON 转义大字符串（实测 6-9s 主线程长任务）。单块不超过 ~4MB：大消息在
   * renderer 接收端的分帧重组是秒级长任务（实测 4.6-6.3s），分块 + 块间让出后
   * 主线程每次只处理一小块（~50ms），输入永不冻结。
   * Host 侧有 60s TTL + .lcodeignore 指纹签名的整包缓存，分块只是切片。
   */
  listWorkspaceFilesRange(params: {
    rootPath: string;
    offset: number;
    length: number;
  }): Promise<string>;
  /**
   * workspace 搜索忽略规则（.lcodeignore）的读写，供设置页编辑使用。
   * source: "file" 已存在文件内容；"template" 尚未创建时的初始内容预览（保存时才落盘）。
   */
  readWorkspaceFileSearchIgnore(params: {
    rootPath: string;
  }): Promise<{ content: string; source: "file" | "template" }>;
  /**
   * 设置页分区操作（返回新内容填充编辑框，保存才落盘）：
   * "sync-gitignore" 只重写 gitignore 同步区（保留默认段与自定义区）；
   * "reset-defaults" 只重置默认排除段（保留 gitignore 区与自定义区）。
   */
  applyWorkspaceFileSearchIgnoreTransform(params: {
    rootPath: string;
    transform: "sync-gitignore" | "reset-defaults";
  }): Promise<{ content: string }>;
  writeWorkspaceFileSearchIgnore(params: { rootPath: string; content: string }): Promise<void>;
}

export const IFileService = createServiceDescriptor<IFileService>(ServiceChannels.File);
