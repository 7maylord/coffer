-- ADR-0029: sentence-to-invoice drafts join the CFO log.
ALTER TYPE "CfoLogKind" ADD VALUE 'INVOICE_DRAFT';
