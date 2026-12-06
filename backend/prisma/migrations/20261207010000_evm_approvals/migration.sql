-- ADR-0022: approvals name the session EVM wallet. Old rows keep their NEAR account as history.
ALTER TABLE "ProposalApproval" RENAME COLUMN "approverNearAccountId" TO "approverWalletAddress";

-- ADR-0022: the NEAR policy contract binding is removed.
DROP TABLE "PolicyContractBinding";
