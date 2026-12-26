import { describe, expect, it } from "vitest";
import { BANK_PRESETS, detectPreset, mapStatement, parseCsv, parseStatementAmount, parseStatementDate } from "./bankcsv";

const HDFC = `Statement of accounts
Account No :,50100012345678

Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
01/12/26,"NEFT CR-VERMA DEVELOPERS, BHOPAL",N123456789,01/12/26,,"5,00,000.00","7,50,000.00"
03/12/26,CHQ PAID-SHREE CEMENT,000041,03/12/26,"1,18,000.00",,"6,32,000.00"
05/12/26,SMS CHARGES,,05/12/26,17.70,,"6,31,982.30"
,,,,,,
Total,,,,"1,18,017.70","5,00,000.00",
`;

describe("bank statement CSV", () => {
  it("reads quoted cells, commas and doubled quotes", () => {
    expect(parseCsv('a,"b,c","d ""e"""\r\n\r\n1,2,3')).toEqual([
      ["a", "b,c", 'd "e"'],
      ["1", "2", "3"],
    ]);
  });

  it("parses amounts and dates in bank formats", () => {
    expect(parseStatementAmount("1,23,456.7")).toBe(12_345_670);
    expect(parseStatementAmount("(250.00)")).toBe(-25_000);
    expect(parseStatementAmount("1,000.00 Dr")).toBe(-100_000);
    expect(parseStatementAmount("₹ 500")).toBe(50_000);
    expect(parseStatementAmount("")).toBeNull();
    expect(parseStatementAmount("12.345")).toBeNaN();
    expect(parseStatementDate("01/12/26", "DD/MM/YY")).toBe("2026-12-01");
    expect(parseStatementDate("1 Dec 2026", "DD MMM YYYY")).toBe("2026-12-01");
    expect(parseStatementDate("01-Dec-26", "DD-MMM-YY")).toBe("2026-12-01");
    expect(parseStatementDate("31/02/2026", "DD/MM/YYYY")).toBeNull();
    expect(parseStatementDate("05/12/2026 10:31:00", "DD/MM/YYYY")).toBe("2026-12-05");
  });

  it("detects the HDFC layout past the preamble and maps the lines, skipping totals", () => {
    const rows = parseCsv(HDFC);
    expect(detectPreset(rows)).toBe("hdfc");
    const m = mapStatement(rows, BANK_PRESETS.hdfc.mapping);
    expect(m.errors).toEqual([]);
    expect(m.lines).toEqual([
      { rowNo: 4, date: "2026-12-01", description: "NEFT CR-VERMA DEVELOPERS, BHOPAL", ref: "N123456789", amountPaise: 50_000_000, balancePaise: 75_000_000 },
      { rowNo: 5, date: "2026-12-03", description: "CHQ PAID-SHREE CEMENT", ref: "000041", amountPaise: -11_800_000, balancePaise: 63_200_000 },
      { rowNo: 6, date: "2026-12-05", description: "SMS CHARGES", ref: null, amountPaise: -1_770, balancePaise: 63_198_230 },
    ]);
    expect(m.ignored).toBe(1);
  });

  it("maps a single signed amount column with a Dr/Cr column", () => {
    const rows = parseCsv("Txn date,Particulars,Amount,Type\n2026-12-01,Interest,120.50,CR\n2026-12-02,Charges,20,DR\n2026-12-03,Bad,xx,DR");
    const m = mapStatement(rows, { date: "Txn Date", description: "particulars", amount: "Amount", drCr: "Type", dateFormat: "YYYY-MM-DD" });
    expect(m.lines.map((l) => l.amountPaise)).toEqual([12_050, -2_000]);
    expect(m.errors).toEqual([{ rowNo: 4, message: "Amount is not a number" }]);
  });

  it("reports a missing header row", () => {
    expect(mapStatement(parseCsv("x,y\n1,2"), BANK_PRESETS.sbi.mapping).errors[0]!.message).toMatch(/No header row/);
  });
});
