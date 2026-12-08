import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  decodeFunctionData,
  defineChain,
  parseAbi,
  type EIP1193Provider,
  type Hex,
  type Log,
} from "viem";

export type Address = `0x${string}`;

/** Owner-side calls on CofferPayVault (contracts/evm/src/CofferPayVault.sol). */
export const vaultAbi = parseAbi([
  "function allowed(address) view returns (bool)",
  "function agent() view returns (address)",
  "function perBillCap() view returns (uint96)",
  "function weekCap() view returns (uint96)",
  "function approve(bytes32 id)",
  "function setPayee(address payee, bool ok)",
  "function setLimits(uint96 perBillCap, uint96 weekCap)",
  "function setAgent(address agent)",
  "function withdraw(address to, uint256 amount)",
  "function invoices(bytes32) view returns (uint96 amount, bytes32 docHash, uint8 status)",
  "function payInvoice(bytes32 id)",
]);

export const factoryAbi = parseAbi([
  "function create(address token, bytes32 orgCommitment, address agent, uint96 perBillCap, uint96 weekCap, address[] payees) returns (address)",
  "event VaultCreated(bytes32 indexed orgCommitment, address indexed vault, address indexed owner, address token)",
]);

export const erc20Abi = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

export const ZERO_ADDRESS: Address =
  "0x0000000000000000000000000000000000000000";

/**
 * What the vault owner's wallet signs to bind the vault. Must equal the backend's `bindingMessage`
 * (backend/src/vault/vault.service.ts) byte for byte; tests/vault.test.ts pins both to one literal.
 */
export function bindingMessage(input: {
  organizationCommitment: Hex;
  vaultAddress: Address;
  chainId: number;
  factoryAddress: Address;
}): string {
  return [
    "Coffer vault binding",
    `organization: ${input.organizationCommitment.toLowerCase()}`,
    `vault: ${input.vaultAddress.toLowerCase()}`,
    `chain: ${input.chainId}`,
    `factory: ${input.factoryAddress.toLowerCase()}`,
  ].join("\n");
}

/** The vault the factory created for this organization, read from the creation receipt's own logs. */
export function createdVault(
  logs: readonly Pick<Log, "address" | "data" | "topics">[],
  factory: Address,
  organizationCommitment: Hex,
): Address | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== factory.toLowerCase()) continue;
    try {
      const event = decodeEventLog({
        abi: factoryAbi,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      if (
        event.eventName === "VaultCreated" &&
        event.args.orgCommitment.toLowerCase() ===
          organizationCommitment.toLowerCase()
      )
        return event.args.vault.toLowerCase() as Address;
    } catch {
      // Not a factory event we know.
    }
  }
  return null;
}

/** sha256 of a bill document, computed locally: the file itself never leaves the browser. */
/** Refuse to sign a payroll payout unless it is exactly the approved line paid in the batch token. */
export function assertPayrollTransfer(
  tx: { chainId: number; to: string; data: string },
  assetId: string,
  line: { payoutAccount: string; netAmountAtomic: string },
): void {
  const [, chainId, , token] = assetId.split(":");
  const call = decodeFunctionData({ abi: erc20Abi, data: tx.data as Hex });
  if (
    String(tx.chainId) !== chainId ||
    tx.to.toLowerCase() !== token?.toLowerCase() ||
    call.functionName !== "transfer" ||
    call.args[0].toLowerCase() !== line.payoutAccount.toLowerCase() ||
    call.args[1] !== BigInt(line.netAmountAtomic)
  ) {
    throw new Error(
      "The payout transaction does not match the approved payroll.",
    );
  }
}

export async function documentSha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function isAddress(value: string): value is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

/** Where a sanctions finding came from (ADR-0026). */
export function screeningSourceLabel(source: string): string {
  return (
    {
      SANCTIONS_ORACLE: "Chainalysis sanctions list",
      USDC_BLACKLIST: "Circle USDC blacklist",
      DENY_LIST: "Coffer deny list",
    }[source] ?? source
  );
}

/** Plain-language reasons the agent asked the owner instead of paying by itself. */
export function routeReasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    FIRST_PAYMENT_NEEDS_OWNER: "First payment to this supplier",
    PAYEE_NOT_ALLOWED_ONCHAIN: "Supplier not approved on the vault",
    OVER_PER_BILL_CAP: "Above the per-bill limit",
    OVER_WEEK_CAP: "Above this week's limit",
    AGENT_PAUSED: "Agent paused by owner",
    POLICY_RECIPIENT_NOT_ALLOWED: "Supplier not in Coffer policy",
    POLICY_ORGANIZATION_FROZEN: "Organization frozen",
    POLICY_POLICY_EXPIRED: "Policy expired",
    POLICY_POLICY_MISSING: "No active policy",
    SCREENING_SANCTIONED: "Supplier address is sanctioned",
    SCREENING_COUNTERPARTY: "Supplier dealt with a sanctioned address",
    SCREENING_UNAVAILABLE: "Sanctions check unavailable, retrying",
  };
  return labels[reason] ?? reason.replaceAll("_", " ").toLowerCase();
}

/**
 * A wallet on the vault's chain: the given provider (the signed-in user's Privy wallet),
 * else the injected browser wallet (MetaMask, MiniPay, …). Only ever called from a click.
 */
export async function connectWallet(
  chainId: number,
  given?: Parameters<typeof custom>[0],
) {
  const provider = given ?? (window as { ethereum?: EIP1193Provider }).ethereum;
  if (!provider)
    throw new Error(
      "No browser wallet found. Open Coffer in MiniPay or a wallet browser.",
    );
  const chain = defineChain({
    id: chainId,
    name: `eip155:${chainId}`,
    nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 },
    rpcUrls: { default: { http: [] } },
  });
  const probe = createWalletClient({ transport: custom(provider) });
  const [account] = await probe.requestAddresses();
  if (!account) throw new Error("The wallet did not share an account.");
  if ((await probe.getChainId()) !== chainId)
    await probe.switchChain({ id: chainId });
  return {
    account,
    wallet: createWalletClient({ account, chain, transport: custom(provider) }),
    client: createPublicClient({ chain, transport: custom(provider) }),
  };
}
