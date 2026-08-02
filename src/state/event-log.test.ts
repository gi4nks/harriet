import { describe, it, expect } from "vitest";
import { EventLog } from "./event-log.js";

describe("EventLog", () => {
  it("appends events with monotonically increasing ids", () => {
    const log = new EventLog();
    const e1 = log.append("e1", "USER_MESSAGE", { text: "hi" });
    const e2 = log.append("e1", "TOOL_SUCCEEDED");
    expect(e2.id).toBe(e1.id + 1);
    expect(e1.type).toBe("USER_MESSAGE");
  });

  it("returns only events since a given id", () => {
    const log = new EventLog();
    log.append("e1", "USER_MESSAGE");
    const a = log.append("e1", "ACTION_VALIDATED");
    log.append("e1", "TOOL_SUCCEEDED");
    const after = log.since(a.id);
    expect(after.map((e) => e.type)).toEqual(["ACTION_VALIDATED", "TOOL_SUCCEEDED"]);
  });
});
