import { marked } from "marked";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";

type Request = { format: "md" | "html"; text: string };
type Data = { text?: string; html?: string };
interface Clipboard {
  availableFormats(): string[];
  readText(): string;
  readHTML(): string;
  clear(): void;
  write(data: Data): void;
}

const allowed = new Set(
  "b strong i em u s del code pre p span div br ul ol li blockquote h1 h2 h3 h4 h5 h6 table tr td th thead tbody hr sub sup".split(
    " ",
  ),
);
const omit = new Set("style script svg math iframe object template noscript link meta".split(" "));
const block = new Set("p div br li tr h1 h2 h3 h4 h5 h6 pre blockquote hr".split(" "));

// 富文本来自模型。重建有限的排版标签，剥离全部属性，避免把脚本、远程地址或主动内容交给目标程序。
export function formatClipboard({ format, text }: Request) {
  if (Buffer.byteLength(text) > 256 * 1024)
    throw new Error("Rich text exceeds the clipboard budget");
  const html = format === "md" ? marked.parse(text, { async: false }) : text;
  const rich: string[] = [],
    plain: string[] = [];
  let nodes = 0;
  function visit(node: DefaultTreeAdapterMap["childNode"], depth: number) {
    if (++nodes > 20000 || depth > 64) throw new Error("Rich text is too complex");
    if ("value" in node) {
      plain.push(node.value);
      rich.push(
        node.value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
      );
      return;
    }
    if (!("tagName" in node) || omit.has(node.tagName)) return;
    const name = node.tagName;
    if (allowed.has(name)) rich.push("<" + name + ">");
    for (const child of node.childNodes) visit(child, depth + 1);
    if (allowed.has(name) && name !== "br" && name !== "hr") rich.push("</" + name + ">");
    if (block.has(name)) plain.push("\n");
  }
  for (const node of parseFragment(html).childNodes) visit(node, 0);
  const fallback = plain.join("").trimEnd();
  if (!fallback.trim()) throw new Error("Empty formatted clipboard");
  return { text: fallback, html: rich.join("") };
}

export function createClipboardLease(clipboard: Clipboard) {
  type Snapshot = { formats: string[]; data: Data };
  let active:
    | {
        owner: object;
        id: string;
        before: Snapshot;
        written: Snapshot;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  function snapshot(): Snapshot {
    const formats = [...clipboard.availableFormats()].sort();
    if (formats.some((f) => f !== "text/plain" && f !== "text/html"))
      throw new Error("Unsupported clipboard contents");
    const data: Data = {};
    if (formats.includes("text/plain")) data.text = clipboard.readText();
    if (formats.includes("text/html")) data.html = clipboard.readHTML();
    if ((data.text?.length ?? 0) + (data.html?.length ?? 0) > 2 * 1024 * 1024)
      throw new Error("Clipboard is too large");
    return { formats, data };
  }
  function verify(owner: object, id: string) {
    if (!active || active.owner !== owner || active.id !== id) return false;
    try {
      const now = snapshot();
      return (
        now.formats.join() === active.written.formats.join() &&
        now.data.text === active.written.data.text &&
        now.data.html === active.written.data.html
      );
    } catch {
      return false;
    }
  }
  function restore(before: Snapshot) {
    try {
      if (before.formats.length) clipboard.write(before.data);
      else clipboard.clear();
    } catch (_clipboardBusy) {
      // 系统剪贴板可能正在被占用。不能让定时清理导致主进程崩溃，也不能延迟重试覆盖新内容。
      void _clipboardBusy;
    }
  }
  function release(owner: object, id?: string) {
    if (!active || active.owner !== owner || (id !== undefined && active.id !== id)) return;
    const previous = active;
    const ours = verify(owner, previous.id);
    clearTimeout(previous.timer);
    active = undefined;
    // 用户后来复制的内容优先。混合剪贴板无法无损保存时在借用前即拒绝。
    if (ours) restore(previous.before);
  }
  function acquire(owner: object, id: string, request: Request) {
    if (active) return false;
    const formatted = formatClipboard(request);
    let before: Snapshot, written: Snapshot;
    try {
      before = snapshot();
      clipboard.write(formatted);
      written = snapshot();
    } catch {
      return false;
    }
    if (written.data.text?.replaceAll("\r\n", "\n") !== formatted.text.replaceAll("\r\n", "\n"))
      return false;
    if (!written.data.html) {
      // 某些系统仅接受纯文本部分；读回仍是本次内容时立即撤回，避免留下模型文本。
      restore(before);
      return false;
    }
    const timer = setTimeout(() => release(owner, id), 5000);
    timer.unref?.();
    active = { owner, id, before, written, timer };
    return true;
  }
  return { acquire, verify, release };
}
