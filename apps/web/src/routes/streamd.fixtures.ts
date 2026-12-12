/*
 * Responses captured from the stream D dev API (seeded demo data, 12 Dec 2026) and trimmed, so
 * the screen tests run against the exact shapes the server returns.
 */
import type { Notification } from './alerts/notifications';
import type { Analytics } from './analytics/types';
import type { BankAccount, BookLine, Brs, StatementLine } from './bank/types';
import type { DmsDoc, DmsTree } from './documents/types';
import type { GstHold, GstMonth, ReconItem, ReconSummary } from './gst/types';

export const NOTIFICATIONS = {
  "items": [
    {
      "id": "be4b21a0-5d9c-415d-bd1b-13fa3432707b",
      "kind": "document_expiry",
      "severity": "info",
      "title": "Workmen's compensation policy expires in 8 days",
      "body": "Expiry 2026-12-20. Upload the renewed document as a new version.",
      "link": "/documents?doc=ae0cd090-c080-43d7-8ab7-1993b2c2a40a",
      "entityType": "dms_document",
      "entityId": "ae0cd090-c080-43d7-8ab7-1993b2c2a40a",
      "readAt": null,
      "createdAt": "2026-12-12T02:29:55.146Z"
    },
    {
      "id": "8cde0371-edf3-4310-bca4-5020940a800d",
      "kind": "document_expiry",
      "severity": "critical",
      "title": "Labour licence, Ram Civil Works expired 10 days ago",
      "body": "Expiry 2026-12-02. Upload the renewed document as a new version.",
      "link": "/documents?doc=e3980257-32db-4c5e-9128-abb69d29b39c",
      "entityType": "dms_document",
      "entityId": "e3980257-32db-4c5e-9128-abb69d29b39c",
      "readAt": null,
      "createdAt": "2026-12-12T02:29:55.145Z"
    },
    {
      "id": "df742ef0-c468-4b90-a6c3-4362e006d76f",
      "kind": "document_expiry",
      "severity": "info",
      "title": "Contractor's all-risk policy 2026 expires in 20 days",
      "body": "Expiry 2027-01-01. Upload the renewed document as a new version.",
      "link": "/documents?doc=ff1c1d31-17b1-4840-a1e5-59870db51915",
      "entityType": "dms_document",
      "entityId": "ff1c1d31-17b1-4840-a1e5-59870db51915",
      "readAt": null,
      "createdAt": "2026-12-12T02:29:55.144Z"
    },
    {
      "id": "5eec4726-45e3-4725-913b-d12845abe62a",
      "kind": "escalation",
      "severity": "critical",
      "title": "Escalation level 3: HDFC Bank Current A/c: debit of ₹1,770 on 2026-09-30 (CHRG: ACCOUNT MAINTENANCE Q2 INCL GST)",
      "body": "Bank lines not reconciled · pending 73 days",
      "link": "/bank-reco?accountId=81c69a25-af80-4fde-ae32-83f986d89bd0",
      "entityType": "escalation_ticket",
      "entityId": "2a903482-b2e1-4917-a88c-f4b9e2b4d0b4",
      "readAt": null,
      "createdAt": "2026-12-12T02:29:55.139Z"
    }
  ],
  "hasMore": true,
  "unreadCount": 46
} as { items: Notification[]; hasMore: boolean; unreadCount: number };

export const GST_SUMMARY = {
  "period": "2026-11",
  "outputTaxPaise": 21600000,
  "inputTaxPaise": 11848000,
  "netPayablePaise": 9752000,
  "carryForwardPaise": 0,
  "books": {
    "output": {
      "totals": {
        "cgst": 10800000,
        "sgst": 10800000,
        "igst": 0
      }
    },
    "input": {
      "totals": {
        "cgst": 5924000,
        "sgst": 5924000,
        "igst": 0
      }
    },
    "utilisation": [
      {
        "from": "cgst",
        "to": "cgst",
        "paise": 5924000
      },
      {
        "from": "sgst",
        "to": "sgst",
        "paise": 5924000
      }
    ],
    "netPayable": {
      "cgst": 4876000,
      "sgst": 4876000,
      "igst": 0
    },
    "carryForward": {
      "cgst": 0,
      "sgst": 0,
      "igst": 0
    }
  },
  "advances": {
    "taxOnAdvancesPaise": 0,
    "setOffPaise": 0,
    "openBalancePaise": 0
  },
  "reconciliation": {
    "period": "2026-11",
    "import": {
      "id": "b1df603b-062b-4b8d-8be4-d7fc09892e98",
      "fileName": "112026_23AAKFA4321B1Z6_GSTR2B.json",
      "importedAt": "2026-12-12T02:29:54.980Z",
      "invoiceCount": 4,
      "skipped": [
        {
          "count": 1,
          "section": "cdnr"
        }
      ],
      "gstin": "23AAKFA4321B1Z6"
    },
    "counts": {
      "matched": 1,
      "amount_mismatch": 1,
      "date_mismatch": 1,
      "gstin_mismatch": 0,
      "missing_in_books": 1,
      "missing_in_2b": 1
    },
    "total": 5,
    "matchRateBps": 2500,
    "itcAtRiskPaise": 6048000,
    "unclaimedItcPaise": 333000,
    "openIssues": 4,
    "flagged": 0
  },
  "heldFromSuppliersPaise": 0,
  "holds": [
    {
      "partyId": "c90773dc-dbff-46d7-8282-da5e1df02add",
      "partyName": "Ram Civil Works",
      "flaggedPaise": 0,
      "openPaise": 5400000,
      "invoices": 1
    },
    {
      "partyId": "65603611-f69e-4633-bc93-8dd87d7f93d6",
      "partyName": "Bhopal Steel & Hardware",
      "flaggedPaise": 0,
      "openPaise": 648000,
      "invoices": 1
    }
  ]
} as GstMonth;

export const GST_RECON = {
  "summary": {
    "period": "2026-11",
    "import": {
      "id": "b1df603b-062b-4b8d-8be4-d7fc09892e98",
      "fileName": "112026_23AAKFA4321B1Z6_GSTR2B.json",
      "importedAt": "2026-12-12T02:29:54.980Z",
      "invoiceCount": 4,
      "skipped": [
        {
          "count": 1,
          "section": "cdnr"
        }
      ],
      "gstin": "23AAKFA4321B1Z6"
    },
    "counts": {
      "matched": 1,
      "amount_mismatch": 1,
      "date_mismatch": 1,
      "gstin_mismatch": 0,
      "missing_in_books": 1,
      "missing_in_2b": 1
    },
    "total": 5,
    "matchRateBps": 2500,
    "itcAtRiskPaise": 6048000,
    "unclaimedItcPaise": 333000,
    "openIssues": 4,
    "flagged": 0
  },
  "items": [
    {
      "id": "3d0ce92e-913d-4196-90d2-4a54a876c70a",
      "status": "amount_mismatch",
      "recordId": "ae4e7d7f-21f6-4295-9cb1-ab52d1d74cc8",
      "billId": "14be4a7b-f1e9-4063-a0e8-1544b7e12b76",
      "partyId": "65603611-f69e-4633-bc93-8dd87d7f93d6",
      "partyName": "Bhopal Steel & Hardware",
      "supplierName": "BHOPAL STEEL AND HARDWARE",
      "ctin": "23AAACB1234C1Z1",
      "invoiceNo": "BSH/1108",
      "portalDate": "2026-11-08",
      "booksDate": "2026-11-08",
      "portalTaxablePaise": 20400000,
      "booksTaxablePaise": 24000000,
      "portalTaxPaise": 3672000,
      "booksTaxPaise": 4320000,
      "itcAtRiskPaise": 648000,
      "detail": "Values differ: taxable ₹2,40,000.00 in books, ₹2,04,000.00 in 2B; tax ₹43,200.00 in books, ₹36,720.00 in 2B",
      "resolution": "open",
      "note": null,
      "resolvedAt": null
    },
    {
      "id": "18f6c609-225a-4966-bb76-fa163799237b",
      "status": "date_mismatch",
      "recordId": "589f0418-e321-43a5-be23-dcc1ba3542b1",
      "billId": "6244a5bf-38aa-4bd0-ae53-99dff4896800",
      "partyId": "9065d943-691c-4ad3-aa17-718300268dab",
      "partyName": "Narmada Sand & Aggregates",
      "supplierName": "NARMADA SAND AND AGGREGATES",
      "ctin": "23AAKFN4321M1Z7",
      "invoiceNo": "NSA/1021",
      "portalDate": "2026-10-23",
      "booksDate": "2026-10-21",
      "portalTaxablePaise": 12000000,
      "booksTaxablePaise": 12000000,
      "portalTaxPaise": 600000,
      "booksTaxPaise": 600000,
      "itcAtRiskPaise": 0,
      "detail": "Bill date 2026-10-21 in books, 2026-10-23 in 2B",
      "resolution": "open",
      "note": null,
      "resolvedAt": null
    },
    {
      "id": "cfc24443-4cd7-4b65-9c14-ec9c93ecbabd",
      "status": "matched",
      "recordId": "aaa1e243-1bfd-4d70-9f53-6be622626ae1",
      "billId": "19c57e35-a2eb-4930-b702-a4d999c00961",
      "partyId": "980d2109-7e7d-4cfc-b9ec-018366f6de31",
      "partyName": "Shree Cement Traders",
      "supplierName": "SHREE CEMENT TRADERS",
      "ctin": "23ABCDE1234F1Z5",
      "invoiceNo": "SCT/2611/0458",
      "portalDate": "2026-11-28",
      "booksDate": "2026-11-28",
      "portalTaxablePaise": 7600000,
      "booksTaxablePaise": 7600000,
      "portalTaxPaise": 2128000,
      "booksTaxPaise": 2128000,
      "itcAtRiskPaise": 0,
      "detail": null,
      "resolution": "open",
      "note": null,
      "resolvedAt": null
    },
    {
      "id": "5ac70c43-cc43-4c5d-b394-eb308a93c123",
      "status": "missing_in_2b",
      "recordId": null,
      "billId": "c8010bfd-60dc-4cec-a866-a9367ff2402a",
      "partyId": "c90773dc-dbff-46d7-8282-da5e1df02add",
      "partyName": "Ram Civil Works",
      "supplierName": null,
      "ctin": "23ABCDE5678F1Z5",
      "invoiceNo": "RCW/38",
      "portalDate": null,
      "booksDate": "2026-11-18",
      "portalTaxablePaise": null,
      "booksTaxablePaise": 30000000,
      "portalTaxPaise": null,
      "booksTaxPaise": 5400000,
      "itcAtRiskPaise": 5400000,
      "detail": "The supplier has not reported this bill (not in GSTR-2B)",
      "resolution": "open",
      "note": null,
      "resolvedAt": null
    },
    {
      "id": "c1c07c6d-7351-48f4-a6fc-3b580ec7a90b",
      "status": "missing_in_books",
      "recordId": "b8200b9c-386e-4b9e-abd9-ea75876615a1",
      "billId": null,
      "partyId": "e1b4fe56-3466-47b4-b089-1cd5df22efdd",
      "partyName": "Rathi Hardware & Paints",
      "supplierName": "RATHI HARDWARE AND PAINTS",
      "ctin": "23AAGFR7788Q1Z4",
      "invoiceNo": "RHP/556",
      "portalDate": "2026-11-14",
      "booksDate": null,
      "portalTaxablePaise": 1850000,
      "booksTaxablePaise": null,
      "portalTaxPaise": 333000,
      "booksTaxPaise": null,
      "itcAtRiskPaise": 0,
      "detail": "₹3,330.00 of ITC available in 2B is not booked",
      "resolution": "open",
      "note": null,
      "resolvedAt": null
    }
  ]
} as { summary: ReconSummary; items: ReconItem[] };

export const GST_HOLDS = [
  {
    "partyId": "c90773dc-dbff-46d7-8282-da5e1df02add",
    "partyName": "Ram Civil Works",
    "flaggedPaise": 0,
    "openPaise": 5400000,
    "invoices": 1
  },
  {
    "partyId": "65603611-f69e-4633-bc93-8dd87d7f93d6",
    "partyName": "Bhopal Steel & Hardware",
    "flaggedPaise": 0,
    "openPaise": 648000,
    "invoices": 1
  }
] as GstHold[];

export const BANK_ACCOUNTS = [
  {
    "id": "81c69a25-af80-4fde-ae32-83f986d89bd0",
    "code": "1121",
    "name": "HDFC Bank Current A/c",
    "active": true,
    "bookBalancePaise": 258300000,
    "statementLines": 21,
    "unreconciledLines": 4,
    "lastStatementDate": "2026-12-09"
  }
] as BankAccount[];

export const BANK_LINES = [
  {
    "id": "5c324f9b-ef35-4989-b75e-334e7d58808d",
    "statementId": "0ab609f9-6f84-4da3-8ee1-30e237cc0dd5",
    "date": "2026-12-09",
    "description": "NEFT CR-RUCHIKA MALHOTRA-UTIBN62026120911",
    "ref": "UTIBN6202612",
    "amountPaise": 25000000,
    "balancePaise": 294051000,
    "status": "unmatched",
    "matchMethod": null,
    "matchedAt": null,
    "journalLineId": null,
    "entryNo": null,
    "entryDate": null,
    "entryNarration": null,
    "voucherId": null,
    "voucherStatus": null,
    "ignoreReason": null
  },
  {
    "id": "57c6b95d-3222-4ab5-8ddf-35100e3f9d47",
    "statementId": "0ab609f9-6f84-4da3-8ee1-30e237cc0dd5",
    "date": "2026-12-08",
    "description": "POS 4591XXXX1180 HP PETROL PUMP ARERA",
    "ref": "434512990012",
    "amountPaise": -320000,
    "balancePaise": 269051000,
    "status": "unmatched",
    "matchMethod": null,
    "matchedAt": null,
    "journalLineId": null,
    "entryNo": null,
    "entryDate": null,
    "entryNarration": null,
    "voucherId": null,
    "voucherStatus": null,
    "ignoreReason": null
  },
  {
    "id": "961d9ff7-a492-4754-84e3-40c69458c2fb",
    "statementId": "0ab609f9-6f84-4da3-8ee1-30e237cc0dd5",
    "date": "2026-12-06",
    "description": "CHQ PAID-JCB HIRE FOR EXCAVATION,",
    "ref": "00000400017",
    "amountPaise": -3200000,
    "balancePaise": 269371000,
    "status": "matched",
    "matchMethod": "auto",
    "matchedAt": "2026-12-12T02:29:55.034Z",
    "journalLineId": "61f90d82-d867-48f6-9bcf-ede337b1a2cd",
    "entryNo": "PV/26-27/00003",
    "entryDate": "2026-12-06",
    "entryNarration": "JCB hire for excavation, 8 hours",
    "voucherId": null,
    "voucherStatus": null,
    "ignoreReason": null
  }
] as StatementLine[];

export const BOOK_LINES = [
  {
    "journalLineId": "5fdd8773-2828-4b6c-8dce-6385ae5792ad",
    "entryId": "6e9d8d20-74bb-4bd9-84f2-5bb362e29cba",
    "entryNo": "PV/26-27/00012",
    "date": "2026-12-10",
    "narration": "Cheque 004512 to Ram Civil Works on account",
    "sourceType": "payment_voucher",
    "sourceId": "83011ecc-64d2-48bb-ab71-77776d0e9cdb",
    "amountPaise": -10000000,
    "counterparty": "Ram Civil Works",
    "statementLineId": null
  }
] as BookLine[];

export const BRS = {
  "account": {
    "id": "81c69a25-af80-4fde-ae32-83f986d89bd0",
    "name": "HDFC Bank Current A/c"
  },
  "asOf": "2026-12-12",
  "bookBalancePaise": 258300000,
  "unpresentedPayments": {
    "totalPaise": 10000000,
    "items": [
      {
        "journalLineId": "5fdd8773-2828-4b6c-8dce-6385ae5792ad",
        "entryId": "6e9d8d20-74bb-4bd9-84f2-5bb362e29cba",
        "entryNo": "PV/26-27/00012",
        "date": "2026-12-10",
        "narration": "Cheque 004512 to Ram Civil Works on account",
        "sourceType": "payment_voucher",
        "sourceId": "83011ecc-64d2-48bb-ab71-77776d0e9cdb",
        "amountPaise": -10000000,
        "counterparty": "Ram Civil Works",
        "statementLineId": null
      }
    ]
  },
  "uncreditedReceipts": {
    "totalPaise": 0,
    "items": []
  },
  "bankDebitsNotInBooks": {
    "totalPaise": 497000,
    "items": [
      {
        "id": "57c6b95d-3222-4ab5-8ddf-35100e3f9d47",
        "statementId": "0ab609f9-6f84-4da3-8ee1-30e237cc0dd5",
        "date": "2026-12-08",
        "description": "POS 4591XXXX1180 HP PETROL PUMP ARERA",
        "ref": "434512990012",
        "amountPaise": -320000,
        "balancePaise": 269051000,
        "status": "unmatched",
        "matchMethod": null,
        "matchedAt": null,
        "journalLineId": null,
        "entryNo": null,
        "entryDate": null,
        "entryNarration": null,
        "voucherId": null,
        "voucherStatus": null,
        "ignoreReason": null
      },
      {
        "id": "5444ff3d-1083-4e4c-a6a2-b4c264971a5e",
        "statementId": "0ab609f9-6f84-4da3-8ee1-30e237cc0dd5",
        "date": "2026-09-30",
        "description": "CHRG: ACCOUNT MAINTENANCE Q2 INCL GST",
        "ref": "CHG0930",
        "amountPaise": -177000,
        "balancePaise": 33323000,
        "status": "unmatched",
        "matchMethod": null,
        "matchedAt": null,
        "journalLineId": null,
        "entryNo": null,
        "entryDate": null,
        "entryNarration": null,
        "voucherId": null,
        "voucherStatus": null,
        "ignoreReason": null
      }
    ]
  },
  "bankCreditsNotInBooks": {
    "totalPaise": 26248000,
    "items": [
      {
        "id": "5c324f9b-ef35-4989-b75e-334e7d58808d",
        "statementId": "0ab609f9-6f84-4da3-8ee1-30e237cc0dd5",
        "date": "2026-12-09",
        "description": "NEFT CR-RUCHIKA MALHOTRA-UTIBN62026120911",
        "ref": "UTIBN6202612",
        "amountPaise": 25000000,
        "balancePaise": 294051000,
        "status": "unmatched",
        "matchMethod": null,
        "matchedAt": null,
        "journalLineId": null,
        "entryNo": null,
        "entryDate": null,
        "entryNarration": null,
        "voucherId": null,
        "voucherStatus": null,
        "ignoreReason": null
      },
      {
        "id": "ad89ca48-6c4c-4c9a-be5d-65b1e3b13c5e",
        "statementId": "0ab609f9-6f84-4da3-8ee1-30e237cc0dd5",
        "date": "2026-09-30",
        "description": "INT.PD:SWEEP FD INTEREST",
        "ref": "INT0930",
        "amountPaise": 1248000,
        "balancePaise": 34571000,
        "status": "unmatched",
        "matchMethod": null,
        "matchedAt": null,
        "journalLineId": null,
        "entryNo": null,
        "entryDate": null,
        "entryNarration": null,
        "voucherId": null,
        "voucherStatus": null,
        "ignoreReason": null
      }
    ]
  },
  "computedBankBalancePaise": 294051000,
  "statementBalancePaise": 294051000,
  "statementBalanceDate": "2026-12-09",
  "differencePaise": 0,
  "ignoredCount": 0
} as Brs;

export const ESC_RULES = [
  {
    "id": "c878a9d9-7c6e-41d7-99d6-bbfd53b9b79a",
    "name": "Documents waiting for approval",
    "source": "approval_pending",
    "condition": null,
    "level1Hours": 24,
    "level2Hours": 48,
    "level3Hours": 72,
    "level1Role": "accountant",
    "level2Role": "manager",
    "level3Role": "owner",
    "active": true,
    "createdBy": null,
    "createdAt": "2026-12-12T02:29:49.395Z",
    "updatedAt": "2026-12-12T02:29:49.395Z",
    "openTickets": 0
  },
  {
    "id": "c9c87ae0-465b-4c94-acf1-ff821fc66666",
    "name": "Expired documents not renewed",
    "source": "document_expiry",
    "condition": null,
    "level1Hours": 0,
    "level2Hours": 72,
    "level3Hours": 168,
    "level1Role": "accountant",
    "level2Role": "manager",
    "level3Role": "owner",
    "active": true,
    "createdBy": null,
    "createdAt": "2026-12-12T02:29:49.395Z",
    "updatedAt": "2026-12-12T02:29:49.395Z",
    "openTickets": 1
  },
  {
    "id": "58180d57-233b-480b-8b82-f879b02c3e3b",
    "name": "GSTR-2B mismatches not resolved",
    "source": "gst_mismatch",
    "condition": null,
    "level1Hours": 72,
    "level2Hours": 168,
    "level3Hours": 336,
    "level1Role": "accountant",
    "level2Role": "manager",
    "level3Role": "owner",
    "active": true,
    "createdBy": null,
    "createdAt": "2026-12-12T02:29:49.395Z",
    "updatedAt": "2026-12-12T02:29:49.395Z",
    "openTickets": 0
  },
  {
    "id": "3b73467f-1567-4cfd-bd52-7bb65f28b62c",
    "name": "Bank lines not reconciled",
    "source": "bank_unreconciled",
    "condition": null,
    "level1Hours": 168,
    "level2Hours": 336,
    "level3Hours": 720,
    "level1Role": "accountant",
    "level2Role": "accountant",
    "level3Role": "owner",
    "active": true,
    "createdBy": null,
    "createdAt": "2026-12-12T02:29:49.395Z",
    "updatedAt": "2026-12-12T02:29:49.395Z",
    "openTickets": 2
  }
] as unknown[];

export const ESC_SOURCES = [
  {
    "id": "approval_pending",
    "label": "Document awaiting approval"
  },
  {
    "id": "gst_mismatch",
    "label": "GSTR-2B mismatch not resolved"
  },
  {
    "id": "bank_unreconciled",
    "label": "Bank statement line not reconciled"
  },
  {
    "id": "document_expiry",
    "label": "Document expiring or expired"
  }
] as Array<{ id: string; label: string }>;

export const ESC_TICKETS = [
  {
    "id": "2a903482-b2e1-4917-a88c-f4b9e2b4d0b4",
    "ruleId": "3b73467f-1567-4cfd-bd52-7bb65f28b62c",
    "ruleName": "Bank lines not reconciled",
    "source": "bank_unreconciled",
    "entityType": "bank_statement_line",
    "entityId": "5444ff3d-1083-4e4c-a6a2-b4c264971a5e",
    "title": "HDFC Bank Current A/c: debit of ₹1,770 on 2026-09-30 (CHRG: ACCOUNT MAINTENANCE Q2 INCL GST)",
    "link": "/bank-reco?accountId=81c69a25-af80-4fde-ae32-83f986d89bd0",
    "projectId": null,
    "since": "2026-09-29T18:30:00.000Z",
    "level": 3,
    "status": "open",
    "escalatedAt": "2026-12-12T02:29:55.122Z",
    "acknowledgedAt": null,
    "resolvedAt": null,
    "resolution": null
  },
  {
    "id": "cb799336-66aa-4d22-b904-3bd6dcefa641",
    "ruleId": "3b73467f-1567-4cfd-bd52-7bb65f28b62c",
    "ruleName": "Bank lines not reconciled",
    "source": "bank_unreconciled",
    "entityType": "bank_statement_line",
    "entityId": "ad89ca48-6c4c-4c9a-be5d-65b1e3b13c5e",
    "title": "HDFC Bank Current A/c: credit of ₹12,480 on 2026-09-30 (INT.PD:SWEEP FD INTEREST)",
    "link": "/bank-reco?accountId=81c69a25-af80-4fde-ae32-83f986d89bd0",
    "projectId": null,
    "since": "2026-09-29T18:30:00.000Z",
    "level": 3,
    "status": "open",
    "escalatedAt": "2026-12-12T02:29:55.122Z",
    "acknowledgedAt": null,
    "resolvedAt": null,
    "resolution": null
  },
  {
    "id": "250b83ec-2efb-4e3c-ab3d-d5f92ac98fc8",
    "ruleId": "c9c87ae0-465b-4c94-acf1-ff821fc66666",
    "ruleName": "Expired documents not renewed",
    "source": "document_expiry",
    "entityType": "dms_document",
    "entityId": "e3980257-32db-4c5e-9128-abb69d29b39c",
    "title": "Labour licence, Ram Civil Works expired on 2026-12-02",
    "link": "/documents?doc=e3980257-32db-4c5e-9128-abb69d29b39c",
    "projectId": null,
    "since": "2026-12-01T18:30:00.000Z",
    "level": 3,
    "status": "open",
    "escalatedAt": "2026-12-12T02:29:55.122Z",
    "acknowledgedAt": null,
    "resolvedAt": null,
    "resolution": null
  }
] as unknown[];

export const DMS_TREE = {
  "total": 11,
  "expiringSoon": 2,
  "expired": 1,
  "categories": [
    {
      "category": "project",
      "label": "Projects",
      "count": 5,
      "entities": [
        {
          "id": "4ce62343-ec45-4c77-b907-d22516df1984",
          "name": "Aghora Heights",
          "code": "AH-02",
          "count": 1,
          "folders": [
            {
              "name": "Approvals & NOC",
              "count": 1
            }
          ]
        },
        {
          "id": "affdc3ad-b927-4e03-9cd0-b6802dc91463",
          "name": "Ruchika Villa, Bhopal",
          "code": "RV-01",
          "count": 4,
          "folders": [
            {
              "name": "Drawings",
              "count": 1
            },
            {
              "name": "Insurance",
              "count": 1
            },
            {
              "name": "Site photos",
              "count": 2
            }
          ]
        }
      ],
      "folders": []
    },
    {
      "category": "jv_land",
      "label": "JV land",
      "count": 0,
      "entities": [],
      "folders": []
    },
    {
      "category": "client",
      "label": "Clients",
      "count": 0,
      "entities": [],
      "folders": []
    },
    {
      "category": "vendor",
      "label": "Vendors",
      "count": 2,
      "entities": [
        {
          "id": "65603611-f69e-4633-bc93-8dd87d7f93d6",
          "name": "Bhopal Steel & Hardware",
          "code": null,
          "count": 1,
          "folders": [
            {
              "name": "Rate contracts",
              "count": 1
            }
          ]
        },
        {
          "id": "980d2109-7e7d-4cfc-b9ec-018366f6de31",
          "name": "Shree Cement Traders",
          "code": null,
          "count": 1,
          "folders": [
            {
              "name": "KYC & GST",
              "count": 1
            }
          ]
        }
      ],
      "folders": []
    },
    {
      "category": "contractor",
      "label": "Contractors",
      "count": 1,
      "entities": [
        {
          "id": "c90773dc-dbff-46d7-8282-da5e1df02add",
          "name": "Ram Civil Works",
          "code": null,
          "count": 1,
          "folders": [
            {
              "name": "Labour licence",
              "count": 1
            }
          ]
        }
      ],
      "folders": []
    },
    {
      "category": "statutory",
      "label": "Statutory & GST",
      "count": 1,
      "entities": [],
      "folders": [
        {
          "name": "GST registration",
          "count": 1
        }
      ]
    },
    {
      "category": "company",
      "label": "Company",
      "count": 2,
      "entities": [],
      "folders": [
        {
          "name": "Bank",
          "count": 1
        },
        {
          "name": "Insurance",
          "count": 1
        }
      ]
    }
  ],
  "tags": [
    "approval",
    "bank",
    "clra",
    "gst",
    "insurance",
    "kyc",
    "labour",
    "licence",
    "progress",
    "quality",
    "rates",
    "slab",
    "structure"
  ]
} as DmsTree;

export const DMS_DOCS = [
  {
    "id": "1269048c-9241-41ea-a4af-51af413df486",
    "title": "Building permission, Indore Municipal Corporation",
    "category": "project",
    "projectId": "4ce62343-ec45-4c77-b907-d22516df1984",
    "projectCode": "AH-02",
    "projectName": "Aghora Heights",
    "partyId": null,
    "partyName": null,
    "folder": "Approvals & NOC",
    "description": null,
    "tags": [
      "approval"
    ],
    "expiryDate": "2027-02-25",
    "allowedRoles": [],
    "currentVersion": 1,
    "archivedAt": null,
    "createdBy": "ad14fe8e-b047-4ce1-a848-4e472e2772e3",
    "createdByName": "Owner",
    "createdAt": "2026-12-12T02:29:55.090Z",
    "updatedAt": "2026-12-12T02:29:55.090Z",
    "fileId": "a79d34fc-b53e-4b03-a0fb-8bb2cccfda9c",
    "mime": "application/pdf",
    "size": 854,
    "filename": "permission.pdf",
    "daysToExpiry": 75,
    "canEdit": true
  },
  {
    "id": "ff1c1d31-17b1-4840-a1e5-59870db51915",
    "title": "Contractor's all-risk policy 2026",
    "category": "company",
    "projectId": null,
    "projectCode": null,
    "projectName": null,
    "partyId": null,
    "partyName": null,
    "folder": "Insurance",
    "description": "Covers RV-01 and AH-02; renew before expiry.",
    "tags": [
      "insurance"
    ],
    "expiryDate": "2027-01-01",
    "allowedRoles": [],
    "currentVersion": 1,
    "archivedAt": null,
    "createdBy": "ad14fe8e-b047-4ce1-a848-4e472e2772e3",
    "createdByName": "Owner",
    "createdAt": "2026-12-12T02:29:55.049Z",
    "updatedAt": "2026-12-12T02:29:55.049Z",
    "fileId": "e05b35ba-45a1-4eee-a411-9768d7f527c6",
    "mime": "application/pdf",
    "size": 900,
    "filename": "car-policy.pdf",
    "daysToExpiry": 20,
    "canEdit": true
  },
  {
    "id": "cd869385-b660-4123-9f8e-8f25099f7c0d",
    "title": "GST registration certificate (REG-06)",
    "category": "statutory",
    "projectId": null,
    "projectCode": null,
    "projectName": null,
    "partyId": null,
    "partyName": null,
    "folder": "GST registration",
    "description": null,
    "tags": [
      "gst",
      "kyc"
    ],
    "expiryDate": null,
    "allowedRoles": [],
    "currentVersion": 1,
    "archivedAt": null,
    "createdBy": "ad14fe8e-b047-4ce1-a848-4e472e2772e3",
    "createdByName": "Owner",
    "createdAt": "2026-12-12T02:29:55.044Z",
    "updatedAt": "2026-12-12T02:29:55.044Z",
    "fileId": "254a4ebe-a1e6-4765-989d-afea3996d274",
    "mime": "application/pdf",
    "size": 932,
    "filename": "gst-reg.pdf",
    "daysToExpiry": null,
    "canEdit": true
  }
] as DmsDoc[];

export const ANALYTICS = {
  "from": "2026-04-01",
  "to": "2026-12-12",
  "projectId": null,
  "today": "2026-12-12",
  "cashflow": {
    "months": [
      {
        "month": "2026-04",
        "inflowPaise": 0,
        "outflowPaise": 0,
        "netPaise": 0
      },
      {
        "month": "2026-05",
        "inflowPaise": 0,
        "outflowPaise": 0,
        "netPaise": 0
      },
      {
        "month": "2026-06",
        "inflowPaise": 0,
        "outflowPaise": 0,
        "netPaise": 0
      },
      {
        "month": "2026-07",
        "inflowPaise": 150000000,
        "outflowPaise": 103000000,
        "netPaise": 47000000
      },
      {
        "month": "2026-08",
        "inflowPaise": 90000000,
        "outflowPaise": 118500000,
        "netPaise": -28500000
      },
      {
        "month": "2026-09",
        "inflowPaise": 120000000,
        "outflowPaise": 105000000,
        "netPaise": 15000000
      },
      {
        "month": "2026-10",
        "inflowPaise": 80000000,
        "outflowPaise": 117000000,
        "netPaise": -37000000
      },
      {
        "month": "2026-11",
        "inflowPaise": 290000000,
        "outflowPaise": 0,
        "netPaise": 290000000
      },
      {
        "month": "2026-12",
        "inflowPaise": 0,
        "outflowPaise": 18685000,
        "netPaise": -18685000
      }
    ],
    "inflowPaise": 730000000,
    "outflowPaise": 462185000
  },
  "forecast": {
    "openingPaise": 267815000,
    "weeks": [
      {
        "weekStart": "2026-12-12",
        "receiptsPaise": 51600000,
        "paymentsPaise": 72286000,
        "closingPaise": 247129000
      },
      {
        "weekStart": "2026-12-19",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 247129000
      },
      {
        "weekStart": "2026-12-26",
        "receiptsPaise": 0,
        "paymentsPaise": 19808400,
        "closingPaise": 227320600
      },
      {
        "weekStart": "2027-01-02",
        "receiptsPaise": 0,
        "paymentsPaise": 3811400,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-01-09",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-01-16",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-01-23",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-01-30",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-02-06",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-02-13",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-02-20",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      },
      {
        "weekStart": "2027-02-27",
        "receiptsPaise": 0,
        "paymentsPaise": 0,
        "closingPaise": 223509200
      }
    ],
    "later": {
      "receiptsPaise": 0,
      "paymentsPaise": 0
    },
    "overdueReceivablesPaise": 51600000,
    "overduePayablesPaise": 66320000,
    "lowestClosingPaise": 223509200,
    "upcoming": [
      {
        "kind": "payment",
        "source": "Purchase bill",
        "ref": "NSA/1021",
        "party": "Narmada Sand & Aggregates",
        "due": "2026-10-28",
        "paise": 12600000,
        "link": "/bills/6244a5bf-38aa-4bd0-ae53-99dff4896800"
      },
      {
        "kind": "receipt",
        "source": "Sales invoice",
        "ref": "SI/26-27/00001",
        "party": "Ruchika Malhotra",
        "due": "2026-11-15",
        "paise": 51600000,
        "link": "/invoices/0bb3a4ff-bb5b-4959-a01b-b28db5c46b7f"
      },
      {
        "kind": "payment",
        "source": "Purchase bill",
        "ref": "RCW/38",
        "party": "Ram Civil Works",
        "due": "2026-11-18",
        "paise": 25400000,
        "link": "/bills/c8010bfd-60dc-4cec-a866-a9367ff2402a"
      },
      {
        "kind": "payment",
        "source": "Purchase bill",
        "ref": "BSH/1108",
        "party": "Bhopal Steel & Hardware",
        "due": "2026-11-23",
        "paise": 28320000,
        "link": "/bills/14be4a7b-f1e9-4063-a0e8-1544b7e12b76"
      },
      {
        "kind": "payment",
        "source": "Wages payable",
        "ref": "2120",
        "party": "Labour",
        "due": "2026-12-12",
        "paise": 1640000,
        "link": "/labour/balances"
      },
      {
        "kind": "payment",
        "source": "Purchase order (to be delivered)",
        "ref": "PO/26-27/00012",
        "party": "Narmada Sand & Aggregates",
        "due": "2026-12-14",
        "paise": 4326000,
        "link": "/purchase-orders/5676f717-d3a7-4a2c-b33b-15c5ac4000c2"
      },
      {
        "kind": "payment",
        "source": "Purchase bill",
        "ref": "BSH/26-27/0912",
        "party": "Bhopal Steel & Hardware",
        "due": "2026-12-27",
        "paise": 15080400,
        "link": "/bills/ed4a14eb-8bc9-475e-861b-9c398dfa05d5"
      },
      {
        "kind": "payment",
        "source": "Purchase bill",
        "ref": "SCT/2611/0458",
        "party": "Shree Cement Traders",
        "due": "2026-12-28",
        "paise": 4728000,
        "link": "/bills/19c57e35-a2eb-4930-b702-a4d999c00961"
      },
      {
        "kind": "payment",
        "source": "Purchase order (to be delivered)",
        "ref": "PO/26-27/00001",
        "party": "Shree Cement Traders",
        "due": "2027-01-08",
        "paise": 3811400,
        "link": "/purchase-orders/46d82db8-a1f6-4e8f-acf1-407f20504256"
      }
    ]
  },
  "budgets": [
    {
      "projectId": "4ce62343-ec45-4c77-b907-d22516df1984",
      "projectCode": "AH-02",
      "projectName": "Aghora Heights",
      "status": "active",
      "heads": [
        {
          "head": "material",
          "budgetPaise": 2400000000,
          "actualPaise": 268000000
        },
        {
          "head": "labour",
          "budgetPaise": 900000000,
          "actualPaise": 0
        },
        {
          "head": "subcontract",
          "budgetPaise": 600000000,
          "actualPaise": 0
        },
        {
          "head": "assets",
          "budgetPaise": 120000000,
          "actualPaise": 3200000
        },
        {
          "head": "wastage",
          "budgetPaise": 40000000,
          "actualPaise": 0
        },
        {
          "head": "other",
          "budgetPaise": 150000000,
          "actualPaise": 0
        }
      ],
      "budgetPaise": 4210000000,
      "actualPaise": 271200000,
      "revenuePaise": 0,
      "hasBudget": true,
      "budgetUpdatedAt": "2026-12-12T02:29:54.976Z"
    },
    {
      "projectId": "affdc3ad-b927-4e03-9cd0-b6802dc91463",
      "projectCode": "RV-01",
      "projectName": "Ruchika Villa, Bhopal",
      "status": "active",
      "heads": [
        {
          "head": "material",
          "budgetPaise": 850000000,
          "actualPaise": 41734000
        },
        {
          "head": "labour",
          "budgetPaise": 320000000,
          "actualPaise": 189140000
        },
        {
          "head": "subcontract",
          "budgetPaise": 180000000,
          "actualPaise": 30000000
        },
        {
          "head": "assets",
          "budgetPaise": 40000000,
          "actualPaise": 0
        },
        {
          "head": "wastage",
          "budgetPaise": 15000000,
          "actualPaise": 0
        },
        {
          "head": "other",
          "budgetPaise": 60000000,
          "actualPaise": 485000
        }
      ],
      "budgetPaise": 1465000000,
      "actualPaise": 261359000,
      "revenuePaise": 120000000,
      "hasBudget": true,
      "budgetUpdatedAt": "2026-12-12T02:29:54.971Z"
    },
    {
      "projectId": "78279afb-1c3e-4bcf-943e-7bacd50bb1d3",
      "projectCode": "SN-03",
      "projectName": "Shivaji Nagar Bungalow",
      "status": "active",
      "heads": [
        {
          "head": "material",
          "budgetPaise": 0,
          "actualPaise": 0
        },
        {
          "head": "labour",
          "budgetPaise": 0,
          "actualPaise": 0
        },
        {
          "head": "subcontract",
          "budgetPaise": 0,
          "actualPaise": 0
        },
        {
          "head": "assets",
          "budgetPaise": 0,
          "actualPaise": 0
        },
        {
          "head": "wastage",
          "budgetPaise": 0,
          "actualPaise": 0
        },
        {
          "head": "other",
          "budgetPaise": 0,
          "actualPaise": 0
        }
      ],
      "budgetPaise": 0,
      "actualPaise": 0,
      "revenuePaise": 0,
      "hasBudget": false,
      "budgetUpdatedAt": null
    }
  ],
  "approvals": {
    "count": 12,
    "valuePaise": 158981450,
    "byType": [
      {
        "docType": "voucher",
        "label": "Voucher",
        "count": 2,
        "valuePaise": 3114000,
        "oldestDays": 4
      },
      {
        "docType": "purchase_bill",
        "label": "Purchase bill",
        "count": 3,
        "valuePaise": 36630200,
        "oldestDays": 5
      },
      {
        "docType": "sales_invoice",
        "label": "Sales invoice",
        "count": 1,
        "valuePaise": 100300000,
        "oldestDays": 2
      },
      {
        "docType": "wage_sheet",
        "label": "Wage sheet",
        "count": 1,
        "valuePaise": 661250,
        "oldestDays": 6
      },
      {
        "docType": "indent",
        "label": "Indent",
        "count": 2,
        "valuePaise": 0,
        "oldestDays": -4
      },
      {
        "docType": "purchase_order",
        "label": "Purchase order",
        "count": 3,
        "valuePaise": 18276000,
        "oldestDays": 1
      }
    ]
  },
  "governance": {
    "escalations": {
      "open": 3,
      "byLevel": [
        0,
        0,
        3
      ]
    },
    "documents": {
      "expiringSoon": 2,
      "expired": 1
    },
    "bank": {
      "unreconciledLines": 4,
      "unreconciledPaise": 26745000
    }
  },
  "gst": {
    "period": "2026-11",
    "outputTaxPaise": 21600000,
    "inputTaxPaise": 11848000,
    "netPayablePaise": 9752000,
    "carryForwardPaise": 0,
    "books": {
      "output": {
        "totals": {
          "cgst": 10800000,
          "sgst": 10800000,
          "igst": 0
        }
      },
      "input": {
        "totals": {
          "cgst": 5924000,
          "sgst": 5924000,
          "igst": 0
        }
      },
      "utilisation": [
        {
          "from": "cgst",
          "to": "cgst",
          "paise": 5924000
        },
        {
          "from": "sgst",
          "to": "sgst",
          "paise": 5924000
        }
      ],
      "netPayable": {
        "cgst": 4876000,
        "sgst": 4876000,
        "igst": 0
      },
      "carryForward": {
        "cgst": 0,
        "sgst": 0,
        "igst": 0
      }
    },
    "advances": {
      "taxOnAdvancesPaise": 0,
      "setOffPaise": 0,
      "openBalancePaise": 0
    },
    "reconciliation": {
      "period": "2026-11",
      "import": {
        "id": "b1df603b-062b-4b8d-8be4-d7fc09892e98",
        "fileName": "112026_23AAKFA4321B1Z6_GSTR2B.json",
        "importedAt": "2026-12-12T02:29:54.980Z",
        "invoiceCount": 4,
        "skipped": [
          {
            "count": 1,
            "section": "cdnr"
          }
        ],
        "gstin": "23AAKFA4321B1Z6"
      },
      "counts": {
        "matched": 1,
        "amount_mismatch": 1,
        "date_mismatch": 1,
        "gstin_mismatch": 0,
        "missing_in_books": 1,
        "missing_in_2b": 1
      },
      "total": 5,
      "matchRateBps": 2500,
      "itcAtRiskPaise": 6048000,
      "unclaimedItcPaise": 333000,
      "openIssues": 4,
      "flagged": 0
    },
    "heldFromSuppliersPaise": 0,
    "holds": [
      {
        "partyId": "c90773dc-dbff-46d7-8282-da5e1df02add",
        "partyName": "Ram Civil Works",
        "flaggedPaise": 0,
        "openPaise": 5400000,
        "invoices": 1
      },
      {
        "partyId": "65603611-f69e-4633-bc93-8dd87d7f93d6",
        "partyName": "Bhopal Steel & Hardware",
        "flaggedPaise": 0,
        "openPaise": 648000,
        "invoices": 1
      }
    ]
  }
} as Analytics;
