// 画面（iframe）から呼ぶ認証付き API（/v1/plugins/memo/api/*）
import type { PluginAuthedRouter, PluginHelpers } from "@karakuri/plugin-sdk";
import type { MemoService } from "./service.js";

export function buildRoutes(app: PluginAuthedRouter, getService: () => MemoService | undefined, h: PluginHelpers): void {
  const svc = () => {
    const s = getService();
    if (!s) throw h.conflict("メモプラグインがまだ起動していません");
    return s;
  };
  const body = async (c: { req: { json(): Promise<unknown> } }): Promise<Record<string, unknown>> => {
    const v = await c.req.json().catch(() => undefined);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw h.invalid("本文は JSON のオブジェクトにしてください");
    return v as Record<string, unknown>;
  };

  app.get("/memos", (c) => {
    const s = svc();
    const { memos, total } = s.list({ query: c.req.query("q"), tag: c.req.query("tag") || undefined });
    return c.json({ memos, total, tags: s.tags() });
  });
  app.get("/memos/:id", (c) => c.json(svc().get(c.req.param("id"))));
  app.post("/memos", async (c) => c.json(svc().create(await body(c)), 201));
  app.put("/memos/:id", async (c) => c.json(svc().update(c.req.param("id"), await body(c))));
  app.delete("/memos/:id", (c) => {
    svc().delete(c.req.param("id"));
    return c.json({ deleted: true });
  });
}
