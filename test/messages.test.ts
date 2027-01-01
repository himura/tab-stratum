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

/**
 * Compile-time checks, verified by `npm run typecheck`: each line marked
 * @ts-expect-error must be an error, or the type check fails.
 */
export function typeChecks(all: Handlers): void {
  // A handler that is missing.
  // @ts-expect-error
  const missing: Handlers = { ...all, restore: undefined };
  // A handler that answers with the wrong shape.
  // @ts-expect-error
  const wrongAnswer: Handlers = { ...all, getConfigText: async () => ({ txt: "" }) };
  // A handler that expects arguments the message does not carry.
  // @ts-expect-error
  const wrongArgs: Handlers = { ...all, setPaused: async (req: { on: boolean }) => void req };
  // A handler for a message that is not in the Api.
  // @ts-expect-error
  const unknownHandler: Handlers = { ...all, snapshot: async () => undefined };
  void [missing, wrongAnswer, wrongArgs, unknownHandler];

  // @ts-expect-error unknown message
  void send("snapshot");
  // @ts-expect-error missing argument
  void send("restore");
  // @ts-expect-error wrong argument
  void send("setPaused", { paused: "yes" });
  // @ts-expect-error no argument expected
  void send("status", {});
  void send("restore", { folderId: "f" }).then((r) => {
    const n: number = r.opened;
    // @ts-expect-error the answer of restore has no `text`
    void r.text;
    void n;
  });
}
