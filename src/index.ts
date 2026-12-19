import type { KarakuriPlugin } from "@karakuri/plugin-sdk";
import { buildRoutes } from "./routes.js";
import { MemoService } from "./service.js";
import { Store } from "./store.js";
import { createToolDriver } from "./tools.js";

let service: MemoService | undefined;

const plugin: KarakuriPlugin = {
  setup(ctx) {
    const store = new Store(ctx.storage.resolvePath("memo.db"));
    service = new MemoService(store, ctx.helpers);
    ctx.registerToolDriver(createToolDriver(() => service, ctx.helpers));
    ctx.registerRoutes((app) => buildRoutes(app, () => service, ctx.helpers));
    ctx.logger.info("Memo plugin registered", { memos: store.count() });
  },

  stop() {
    const s = service;
    service = undefined;
    s?.store.close();
  },
};

export default plugin;
