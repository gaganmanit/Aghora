import { describe, expect, it } from "vitest";
import { CONFLICT_MESSAGES, RECOVERY, RECOVERY_JARGON } from "./messages";

const all = [
  ...Object.entries(CONFLICT_MESSAGES),
  ...Object.entries(RECOVERY).map(([k, v]) => [k, typeof v === "string" ? v : v("record")] as const),
];

describe("recovery messages (code check 14 Dec, I-4)", () => {
  it.each(all)("%s uses plain words", (_key, message) => {
    for (const word of RECOVERY_JARGON) expect(message).not.toMatch(word);
  });
  it.each(all)("%s says what happened and what to do, in short sentences", (_key, message) => {
    expect(message).toMatch(/[.]$/);
    const sentences = message.split(/(?<=\.)\s+/);
    expect(sentences.length).toBeGreaterThanOrEqual(2);
    for (const s of sentences) expect(s.split(/\s+/).length).toBeLessThanOrEqual(30);
  });
  it("names the record in each conflict", () => {
    expect(CONFLICT_MESSAGES.DPR_CHANGED).toBe(
      "Someone else changed this daily report while you had it open. Your entries are still here. Look at the latest daily report, then save again.",
    );
  });
});
