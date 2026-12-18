import type { Server } from "node:net";

export interface RetryBindOptions {
  attempts?: number;
  host?: string;
  taken?: (error: unknown) => boolean;
}

export interface RetryFixedPortOptions {
  attempts?: number;
  waitMs?: number;
  taken?: (error: unknown) => boolean;
}

export function freePort(host?: string): Promise<number>;
export function listenFree(server: Server, host?: string): Promise<number>;
export function startOnFreePort<T>(
  start: (port: number) => Promise<T> | T,
  options?: RetryBindOptions,
): Promise<{ port: number; value: T }>;
export function startOnPort<T>(
  port: number,
  start: (port: number) => Promise<T> | T,
  options?: RetryFixedPortOptions,
): Promise<{ port: number; value: T }>;
