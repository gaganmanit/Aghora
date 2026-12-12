import { describe, expect, it } from "vitest";
import { assetVerificationCreateSchema } from "./schemas/inventory";

const draft = { condition: "active", foundQty: 2 };
const project = "c6962733-5520-4f44-83c9-1a8ea26f418a";
const transfer = "4b470549-879e-46fc-b6da-5196455b9aed";

describe("asset check-in location", () => {
  it("keeps the site and transfer seen when opening the form", () => {
    const seen = { ...draft, expectedProjectId: project, expectedTransferId: transfer };
    expect(assetVerificationCreateSchema.parse(seen)).toEqual(seen);
  });
  it("still accepts an earlier form without location references", () => {
    expect(assetVerificationCreateSchema.parse(draft)).toEqual(draft);
  });
  it.each(["expectedProjectId", "expectedTransferId"])("rejects a malformed %s", field => {
    expect(assetVerificationCreateSchema.safeParse({ ...draft, [field]: "" }).success).toBe(false);
  });
  it("does not allow the phone to assign an asset to another project", () => {
    expect(assetVerificationCreateSchema.safeParse({ ...draft, projectId: project }).success).toBe(false);
  });
});
