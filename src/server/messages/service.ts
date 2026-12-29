// #121, ADR 0021: what the Messages routes answer. The store is read again for each request; `null` means
// an unknown thread or message.
import fs from "node:fs";
import type { MessageTextAnswer, MessageThreadAnswer, MessageThreadsAnswer } from "../../shared/api.ts";
import { type ReadFile, readStore } from "./store-read.ts";
import { buildThreads, fullText, pageOfMessages, pageOfThreads, type ThreadCursor } from "./threads.ts";

export interface MessagesService {
  threads(before: ThreadCursor | null): Promise<MessageThreadsAnswer>;
  thread(id: string, before: string | null): Promise<MessageThreadAnswer | null>;
  text(id: string, message: string): Promise<MessageTextAnswer | null>;
}

const UNREADABLE = { ok: false, code: "unreadable" } as const;

export function createMessagesService(opts: {
  file: () => string;
  now: () => Date;
  readFile?: ReadFile;
}): MessagesService {
  const readFile = opts.readFile ?? ((file: string) => fs.promises.readFile(file));
  const read = () => readStore(opts.file(), readFile);
  return {
    async threads(before) {
      const store = await read();
      if (!store.ok) return UNREADABLE;
      const page = pageOfThreads(buildThreads(store.messages), before, opts.now().getTime());
      return { ok: true, ...page, someUnreadable: store.someUnreadable };
    },
    async thread(id, before) {
      const store = await read();
      if (!store.ok) return UNREADABLE;
      const thread = buildThreads(store.messages).find((t) => t.id === id);
      if (!thread) return null;
      const page = pageOfMessages(thread, before, opts.now().getTime());
      return { ok: true, ...page, someUnreadable: store.someUnreadable };
    },
    async text(id, message) {
      const store = await read();
      if (!store.ok) return UNREADABLE;
      const thread = buildThreads(store.messages).find((t) => t.id === id);
      const found = thread?.shown.find((m) => m.id === message);
      return found ? fullText(found) : null;
    },
  };
}
