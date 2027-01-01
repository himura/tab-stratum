import { describe, expect, it, vi } from "vitest";
import { send, serve, type Handlers } from "../src/shared/messages";

describe("messages", () => {
  it("routes a call to its handler and ignores messages it does not know", async () => {
    let listener: (msg: unknown) => unknown = () => undefined;
    (globalThis as any).browser = {
      runtime: {
        onMessage: { addListener: (l: typeof listener) => (listener = l) },
        sendMessage: async (msg: unknown) => listener(structuredClone(msg)),
      },
    };
    const restore = vi.fn(async () => ({ opened: 2, failed: 0, focused: false }));
    const setPaused = vi.fn(async () => undefined);
    serve({ restore, setPaused } as unknown as Handlers);

    expect(await send("restore", { folderId: "f", urls: ["https://a/"] })).toEqual({ opened: 2, failed: 0, focused: false });
    expect(restore).toHaveBeenCalledWith({ folderId: "f", urls: ["https://a/"] });
    expect(await send("setPaused", { paused: true })).toBeUndefined();

    expect(listener({ type: "toString", args: [] })).toBeUndefined();
    expect(listener({ type: "restore" })).toBeUndefined();
    expect(listener("restore")).toBeUndefined();
  });
});
