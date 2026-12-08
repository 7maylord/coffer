import assert from "node:assert/strict";
import test from "node:test";
import {
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
} from "viem";
import {
  assertPayrollTransfer,
  bindingMessage,
  createdVault,
  erc20Abi,
  documentSha256,
  factoryAbi,
  type Address,
} from "../src/lib/vault.ts";

const ORG = `0x${"ab".repeat(32)}` as const;
const FACTORY = `0x${"f".repeat(40)}` as Address;
const VAULT = `0x${"d".repeat(40)}` as Address;
const OWNER = `0x${"b".repeat(40)}` as Address;
const TOKEN = `0x${"c".repeat(40)}` as Address;

test("binding message matches the backend's exact text, so the owner's signature verifies", () => {
  // Same literal as backend/src/vault/vault.service.ts bindingMessage for these inputs.
  const expected = [
    "Coffer vault binding",
    `organization: ${ORG}`,
    `vault: ${VAULT}`,
    "chain: 11142220",
    `factory: ${FACTORY}`,
  ].join("\n");
  assert.equal(
    bindingMessage({
      organizationCommitment: ORG,
      vaultAddress: VAULT.toUpperCase().replace("0X", "0x") as Address,
      chainId: 11142220,
      factoryAddress: FACTORY,
    }),
    expected,
  );
});

function vaultCreatedLog(address: Address, orgCommitment: `0x${string}`) {
  return {
    address,
    topics: encodeEventTopics({
      abi: factoryAbi,
      eventName: "VaultCreated",
      args: { orgCommitment, vault: VAULT, owner: OWNER },
    }) as [`0x${string}`, ...`0x${string}`[]],
    data: encodeAbiParameters([{ type: "address" }], [TOKEN]),
  };
}

test("reads the new vault only from our factory's event for this organization", () => {
  assert.equal(
    createdVault([vaultCreatedLog(FACTORY, ORG)], FACTORY, ORG),
    VAULT,
  );
});

test("ignores a lookalike event from another contract or for another organization", () => {
  const other = `0x${"9".repeat(40)}` as Address;
  assert.equal(createdVault([vaultCreatedLog(other, ORG)], FACTORY, ORG), null);
  assert.equal(
    createdVault(
      [vaultCreatedLog(FACTORY, `0x${"cd".repeat(32)}`)],
      FACTORY,
      ORG,
    ),
    null,
  );
});

test("hashes the bill document locally with sha256", async () => {
  assert.equal(
    await documentSha256(new Blob(["abc"])),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("signs a payroll payout only if it is the approved transfer", () => {
  const token = `0x${"7".repeat(40)}` as Address;
  const employee = `0x${"e".repeat(40)}` as Address;
  const assetId = `eip155:11142220:erc20:${token}`;
  const line = { payoutAccount: employee, netAmountAtomic: "1000000" };
  const transfer = (to: Address, amount: bigint) =>
    encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [to, amount],
    });
  const tx = {
    chainId: 11142220,
    to: token,
    data: transfer(employee, 1000000n),
  };
  assert.doesNotThrow(() => assertPayrollTransfer(tx, assetId, line));
  // A compromised API must not get the wallet to sign anything else.
  for (const bad of [
    { ...tx, chainId: 42220 },
    { ...tx, to: `0x${"8".repeat(40)}` },
    { ...tx, data: transfer(OWNER, 1000000n) },
    { ...tx, data: transfer(employee, 1000001n) },
    {
      ...tx,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [employee, 1000000n],
      }),
    },
  ]) {
    assert.throws(() => assertPayrollTransfer(bad, assetId, line));
  }
});
