export interface TurnFileChangeSummary {
  additions: number;
  deletions: number;
  files: number;
  items: TurnFileChangeSummaryItem[];
  /** 是否存在可回退的工作区快照；纯 git_turn_diff 统计显式置为 false，旧事件缺省按可回退处理。 */
  rewindable?: boolean;
  /** 关联的用户消息 ID，供冷恢复与单轮变更查询精确归属。 */
  targetMessageId?: string;
}

export interface TurnFileChangeSummaryItem {
  additions: number;
  deletions: number;
  path: string;
  provenance?: "builtin_file_tool" | "git_turn_diff";
  toolNames?: string[];
  writeCount: number;
}
