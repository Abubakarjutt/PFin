import { describe, it, expect } from "vitest";
import { Catalog, MessageProcessor } from "@a2ui/web_core";
import { z } from "zod";
import { A2UI_VERSION, CATALOG_ID, componentData, makeSurface, type ComponentName } from "@/lib/a2ui/catalog";

// A stand-in catalog with the same names: what matters here is that the official
// processor accepts the messages the app builds.
const catalog = new Catalog(
  CATALOG_ID,
  A2UI_VERSION,
  (Object.keys(componentData) as ComponentName[]).map((name) => ({ name, schema: z.object({ data: z.any() }) }))
);

describe("A2UI panels", () => {
  it("are messages the official processor accepts, with the data bound to the root component", () => {
    const record = makeSurface("Notice", { title: "No plan", body: "Make one first.", href: "/budgets" });
    const processor = new MessageProcessor([catalog], undefined, { version: A2UI_VERSION });
    processor.processMessages(record.messages as never);
    const surface = processor.model.getSurface(record.surfaceId)!;
    expect(surface.componentsModel.get("root")?.type).toBe("Notice");
    expect(surface.dataModel.get("/data")).toMatchObject({ title: "No plan" });
  });

  it("refuses data that doesn't fit the catalog, including links outside the app", () => {
    expect(() => makeSurface("Notice", { title: "x", body: "y", href: "https://example.com" })).toThrow();
    expect(() => makeSurface("Notice", { title: "x" } as never)).toThrow();
  });
});
