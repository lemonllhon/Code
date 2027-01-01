import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type {
  FeedbackListQuery,
  FeedbackTicketSummary,
  FeedbackUnreadSummary,
} from "@lcode/shared";
import { getFeedbackRootDir } from "#src/foundation/paths.js";
import {
  buildFeedbackUnreadSummary,
  isObjectRecord,
  isStoredFeedbackTicket,
  mergeRemoteFeedbackTicket,
  migrateStoredFeedbackTicket,
  toPublicFeedbackTicketSummary,
  type StoredFeedbackTicket,
} from "./feedbackTicketState.js";

interface FeedbackTicketStoreFile {
  tickets: StoredFeedbackTicket[];
}

export class FeedbackLocalTicketStore {
  private readonly filePath: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(rootDir = getFeedbackRootDir()) {
    this.filePath = join(rootDir, "tickets.json");
  }

  async list(deviceMid: string, query: FeedbackListQuery = {}): Promise<FeedbackTicketSummary[]> {
    const tickets = (await this.read()).tickets
      .filter((ticket) => ticket.deviceMid === deviceMid)
      .filter((ticket) => {
        if (query.status && ticket.status !== query.status) return false;
        if (query.type && ticket.type !== query.type) return false;
        return true;
      })
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
    const offset = Math.max(0, query.offset ?? 0);
    const limit = query.limit !== undefined && query.limit >= 0 ? query.limit : tickets.length;
    return tickets.slice(offset, offset + limit).map(toPublicFeedbackTicketSummary);
  }

  async getUnreadSummary(deviceMid: string): Promise<FeedbackUnreadSummary> {
    const tickets = (await this.read()).tickets.filter((ticket) => ticket.deviceMid === deviceMid);
    return buildFeedbackUnreadSummary(tickets);
  }

  async upsert(deviceMid: string, ticket: FeedbackTicketSummary): Promise<void> {
    await this.enqueueWrite(async () => {
      const file = await this.read();
      const next: StoredFeedbackTicket = {
        ...ticket,
        ...(ticket.external_url ? { external_url: ticket.external_url } : {}),
        unread: false,
        unread_reason: null,
        seen_status: ticket.status,
        seen_updated_at: ticket.updated_at,
        seen_comment_count: ticket.comment_count ?? 0,
        seen_latest_reply_id: ticket.latest_reply?.message_id ?? null,
        deviceMid,
      };
      const rest = file.tickets.filter(
        (current) => current.deviceMid !== deviceMid || current.id !== ticket.id,
      );
      await this.write({ tickets: [next, ...rest].slice(0, 200) });
    });
  }

  async applyRemoteUpdates(
    deviceMid: string,
    remoteItems: readonly FeedbackTicketSummary[],
  ): Promise<{ changed: boolean; unreadSummary: FeedbackUnreadSummary }> {
    return this.enqueueWrite(async () => {
      const file = await this.read();
      const remoteById = new Map(remoteItems.map((item) => [item.id, item]));
      let changed = false;

      const nextTickets = file.tickets.map((current) => {
        if (current.deviceMid !== deviceMid) {
          return current;
        }
        const remote = remoteById.get(current.id);
        if (!remote) {
          return current;
        }
        const merged = mergeRemoteFeedbackTicket(current, remote);
        if (merged.changed) {
          changed = true;
          return merged.ticket;
        }
        return current;
      });

      if (changed) {
        await this.write({ tickets: nextTickets });
      }
      return {
        changed,
        unreadSummary: buildFeedbackUnreadSummary(
          nextTickets.filter((ticket) => ticket.deviceMid === deviceMid),
        ),
      };
    });
  }

  async markRead(
    deviceMid: string,
    ticketIds?: readonly string[],
  ): Promise<{ changed: boolean; unreadSummary: FeedbackUnreadSummary }> {
    return this.enqueueWrite(async () => {
      const file = await this.read();
      const targetIds =
        ticketIds && ticketIds.length > 0
          ? new Set(ticketIds.map((id) => id.trim()).filter(Boolean))
          : null;
      let changed = false;

      const nextTickets = file.tickets.map((current) => {
        if (current.deviceMid !== deviceMid) return current;
        if (targetIds && !targetIds.has(current.id)) return current;
        const nextSeenCommentCount = current.comment_count ?? current.seen_comment_count ?? 0;
        const nextSeenReplyId =
          current.latest_reply?.message_id ?? current.seen_latest_reply_id ?? null;
        const needsUpdate =
          Boolean(current.unread) ||
          current.unread_reason != null ||
          current.seen_status !== current.status ||
          current.seen_updated_at !== current.updated_at ||
          current.seen_comment_count !== nextSeenCommentCount ||
          (current.seen_latest_reply_id ?? null) !== nextSeenReplyId;
        if (!needsUpdate) return current;
        changed = true;
        return {
          ...current,
          unread: false,
          unread_reason: null,
          seen_status: current.status,
          seen_updated_at: current.updated_at,
          seen_comment_count: nextSeenCommentCount,
          seen_latest_reply_id: nextSeenReplyId,
        };
      });

      if (changed) {
        await this.write({ tickets: nextTickets });
      }
      return {
        changed,
        unreadSummary: buildFeedbackUnreadSummary(
          nextTickets.filter((ticket) => ticket.deviceMid === deviceMid),
        ),
      };
    });
  }

  async delete(deviceMid: string, ticketId: string): Promise<boolean> {
    return this.enqueueWrite(async () => {
      const normalizedId = ticketId.trim();
      if (!normalizedId) {
        return false;
      }
      const file = await this.read();
      const nextTickets = file.tickets.filter(
        (current) => !(current.deviceMid === deviceMid && current.id === normalizedId),
      );
      if (nextTickets.length === file.tickets.length) {
        return false;
      }
      await this.write({ tickets: nextTickets });
      return true;
    });
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task, task);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async read(): Promise<FeedbackTicketStoreFile> {
    try {
      const text = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(text) as unknown;
      if (!isObjectRecord(parsed) || !Array.isArray(parsed.tickets)) {
        return { tickets: [] };
      }
      return {
        tickets: parsed.tickets.filter(isStoredFeedbackTicket).map(migrateStoredFeedbackTicket),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { tickets: [] };
      }
      return { tickets: [] };
    }
  }

  private async write(file: FeedbackTicketStoreFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  }
}
