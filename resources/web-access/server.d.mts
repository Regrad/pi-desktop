import type { WebAccessSettings, WebAccessStatus } from "../../shared/web-access.js";
export interface WebBackend {
  call(method: string, args: unknown[]): Promise<unknown>;
  media(kind: string, filename: string, method: string, range?: string): Promise<Response>;
}
export interface WebAccessService {
  status(): WebAccessStatus;
  configure(input: WebAccessSettings): Promise<WebAccessStatus>;
  publish(channel: string, payload: unknown): void;
  close(): Promise<void>;
}
export function createWebAccess(options: {
  dataDir: string;
  rendererDir: string;
  bindAddress?: string;
  backend: WebBackend;
}): Promise<WebAccessService>;
