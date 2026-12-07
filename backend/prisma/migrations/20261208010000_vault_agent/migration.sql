CREATE TABLE "VaultAgent" (
    "organizationId" UUID NOT NULL,
    "address" TEXT NOT NULL,
    "sealedKey" BYTEA NOT NULL,
    "keyNonce" BYTEA NOT NULL,
    "keyVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VaultAgent_pkey" PRIMARY KEY ("organizationId"),
    CONSTRAINT "VaultAgent_address_check" CHECK ("address" ~ '^0x[0-9a-f]{40}$'),
    CONSTRAINT "VaultAgent_keyNonce_check" CHECK (octet_length("keyNonce") = 12)
);

CREATE UNIQUE INDEX "VaultAgent_address_key" ON "VaultAgent"("address");

ALTER TABLE "VaultAgent" ADD CONSTRAINT "VaultAgent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Sealed keys are never edited; a rotation will add a new row in a later slice.
CREATE FUNCTION "VaultAgent_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'VaultAgent rows are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "VaultAgent_no_update" BEFORE UPDATE ON "VaultAgent"
  FOR EACH ROW EXECUTE FUNCTION "VaultAgent_immutable"();
