import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContextStore {
  requestId: string;
}

export const requestContext = new AsyncLocalStorage<RequestContextStore>();

export function getCurrentRequestId(): string {
  return requestContext.getStore()?.requestId ?? "-";
}
