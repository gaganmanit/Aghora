import { describe, expect, it } from "vitest";
import { importRequestSchema, readCsvList } from "./imports";
import { ERROR_MESSAGES } from "./messages";
import { CSV_FORMULA_RE } from "./schemas/procurement";

/** Pass 11, 1.6: one way to read a list. */
const HEADER = ["code", "name"] as const;

describe("readCsvList", () => {
  it("a formula cell is an error on its row", () => {
    const r = readCsvList("code,name\nA-1,Cement\nA-2,=HYPERLINK(\"x\")\nA-3,-12.5", HEADER, 10);
    expect(r.error).toBeUndefined();
    expect(r.rows.map((x) => [x.row, x.error ?? null])).toEqual([
      [1, null],
      [2, "A cell starts like a spreadsheet formula (=, +, - or @). Remove that character."],
      [3, null],
    ]);
    expect(CSV_FORMULA_RE.test("@SUM(A1)")).toBe(true);
  });

  it("extra columns after the header are ignored", () => {
    const r = readCsvList("Code,Name,Notes\nA-1,Cement,keep dry", HEADER, 10);
    expect(r.rows).toEqual([{ row: 1, cells: { code: "A-1", name: "Cement" } }]);
    expect(readCsvList("name,code\nCement,A-1", HEADER, 10).error).toBe("The first line must start with code,name");
  });

  it("rows are numbered from the first line after the header", () => {
    const r = readCsvList("code,name\r\n\r\nA-1,Cement\r\nA-2,Sand\r\n", HEADER, 10);
    expect(r.rows.map((x) => x.row)).toEqual([1, 2]);
    expect(readCsvList("code,name", HEADER, 10).error).toBe("The list has no rows under the first line");
    expect(readCsvList("code,name\na,b\nc,d", HEADER, 1).error).toBe("Up to 1 rows at a time. Split the list.");
  });

  it("a request carries a request id", () => {
    expect(importRequestSchema.safeParse({ csv: "code,name\na,b" }).success).toBe(false);
    expect(importRequestSchema.safeParse({ csv: "code,name\na,b", requestId: "00000000-0000-4000-8000-000000000001", createAnyway: [2] }).success).toBe(true);
  });
});

describe("review M-1: phone cells", () => {
  it("reads +91, spaces and the export's apostrophe as ten digits, and still refuses a formula", () => {
    const csv = ["name,phone", "A,+919826000111", "B,+91 98260 00112", "C,'+919826000113", "D,=1+1", "E,+44 20 7946 0000"].join("\n");
    const read = readCsvList(csv, ["name", "phone"] as const, 10);
    expect(read.rows.map((r) => [r.cells.phone, r.error ?? null])).toEqual([
      ["9826000111", null],
      ["9826000112", null],
      ["9826000113", null],
      ["=1+1", ERROR_MESSAGES.IMPORT_FORMULA],
      ["+442079460000", null],
    ]);
  });
});
