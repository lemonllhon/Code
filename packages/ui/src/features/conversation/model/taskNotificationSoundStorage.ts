import {
  applySoundChange,
  normalizeSoundLibrary,
  type SoundChange,
  type SoundLibrary,
} from "./taskNotificationSoundLibrary.js";

const DATABASE = "lcode-task-notification-sounds";
const STORE = "sounds";

async function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
}

// 库与选择共用一笔事务。按写入时的最新值应用一项修改，避免多窗口整份覆盖。
async function transact(change?: SoundChange): Promise<SoundLibrary> {
  const db = await openLibrary();
  try {
    return await new Promise<SoundLibrary>((resolve, reject) => {
      const transaction = db.transaction(STORE, change ? "readwrite" : "readonly");
      const store = transaction.objectStore(STORE);
      const read = store.get("library");
      let result: SoundLibrary;
      transaction.onabort = () => reject(transaction.error ?? new Error("Sound storage aborted"));
      transaction.oncomplete = () => resolve(result);
      read.onsuccess = () => {
        try {
          const current = normalizeSoundLibrary(read.result);
          result = change ? applySoundChange(current, change) : current;
          if (result !== current) store.put(result, "library");
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
    });
  } finally {
    db.close();
  }
}

export function readSoundLibrary() {
  return transact();
}

export async function changeSoundLibrary(change: SoundChange) {
  const result = await transact(change);
  // 广播只传失效通知，不传文件、文件名或完整偏好。接收方只重读，不反向广播。
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(DATABASE);
    channel.postMessage("changed");
    channel.close();
  }
  return result;
}

export function subscribeSoundLibrary(refresh: () => void): () => void {
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(DATABASE) : null;
  if (channel) channel.onmessage = refresh;
  window.addEventListener("focus", refresh);
  return () => {
    channel?.close();
    window.removeEventListener("focus", refresh);
  };
}
