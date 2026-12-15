"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { Icon } from "@/components/coffer/icon";
import { StateToast } from "@/components/ui/state-toast";
import { RampPanel } from "@/components/vault/ramp-panel";
import { formatAtomic, parseAtomic } from "@/lib/atomic";
import {
  ApiError,
  cofferApi,
  type VaultOverview,
  type VaultPayee,
  type BillIntake,
  type VendorBill,
} from "@/lib/coffer-api";
import {
  bindingMessage,
  connectWallet,
  createdVault,
  documentSha256,
  erc20Abi,
  factoryAbi,
  isAddress,
  routeReasonLabel,
  screeningSourceLabel,
  vaultAbi,
  ZERO_ADDRESS,
  type Address,
} from "@/lib/vault";
import {
  canManageVault,
  canReconcileOperations,
  canWriteBills,
} from "@/lib/workspace-access";

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "CONFLICT")
      return "That changed in the meantime. Refresh and try again.";
    if (error.code === "FORBIDDEN")
      return "Your role, or the vault's owner signature, does not allow this.";
    if (error.code === "UNAVAILABLE")
      return "The vault could not be verified on-chain right now.";
    if (error.code === "INVALID_RESPONSE")
      return "Coffer rejected an unexpected response.";
  }
  if (error instanceof Error && error.message) return error.message;
  return "The request could not be completed.";
}

type Connected = Awaited<ReturnType<typeof connectWallet>>;

const statusLabel: Record<VendorBill["status"], string> = {
  HELD: "Held · address changed",
  QUEUED: "Queued",
  BOOKED: "Booked on vault",
  PROPOSED: "Needs your approval",
  PAID: "Paid",
  CANCELLED: "Cancelled",
  UNKNOWN: "Unknown · needs reconcile",
};

export function AuthenticatedBills() {
  const { currentOrganization } = useAuth();
  const organizationId = currentOrganization?.id;
  const role = currentOrganization?.role;
  const [overview, setOverview] = useState<VaultOverview | null>(null);
  const [payees, setPayees] = useState<VaultPayee[]>([]);
  const [bills, setBills] = useState<VendorBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    try {
      const next = await cofferApi.vaultOverview(organizationId);
      setOverview(next);
      if (next.binding) {
        const [nextPayees, nextBills] = await Promise.all([
          cofferApi.vaultPayees(organizationId),
          cofferApi.vendorBills(organizationId),
        ]);
        setPayees(nextPayees);
        setBills(nextBills);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    // ponytail: poll while open; a push channel when bills are busy enough to need one.
    const poll = window.setInterval(() => void load(), 15_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(poll);
    };
  }, [load]);

  const run = async (work: () => Promise<string | void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const message = await work();
      if (message) setNotice(message);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  if (!organizationId || !role) return null;
  const decimals = overview?.asset?.decimals ?? 6;
  const symbol = overview?.asset?.symbol ?? "USDC";
  const configured =
    overview?.chainId && overview.factoryAddress && overview.tokenAddress;

  return (
    <>
      <header className="page-heading">
        <div>
          <span className="eyebrow">PAYABLES · CELO PAY VAULT</span>
          <h1>
            Pay suppliers, <em>inside your limits.</em>
          </h1>
          <p>
            Coffer&apos;s agent pays approved suppliers from your vault up to
            the caps you set on-chain. Anything else waits for your wallet.
          </p>
        </div>
        <div className="page-actions">
          <button
            className="button"
            onClick={() => void load()}
            disabled={loading}
          >
            <Icon name="refresh" size={16} /> Refresh
          </button>
        </div>
      </header>

      <StateToast id="vault-error" message={error} />
      {notice && (
        <p className="api-empty" role="status">
          {notice}
        </p>
      )}

      {loading && !overview ? (
        <p className="api-empty">Loading the vault…</p>
      ) : !overview || !configured ? (
        <section className="panel">
          <p className="api-empty">
            The Celo vault is not configured on this Coffer server yet.
          </p>
        </section>
      ) : !overview.binding ? (
        <VaultSetup
          overview={overview}
          organizationId={organizationId}
          canManage={canManageVault(role)}
          busy={busy}
          decimals={decimals}
          symbol={symbol}
          run={run}
        />
      ) : (
        <>
          <VaultPanel
            overview={overview}
            canManage={canManageVault(role)}
            busy={busy}
            decimals={decimals}
            symbol={symbol}
            run={run}
          />
          {organizationId && (
            <RampPanel
              organizationId={organizationId}
              canManage={canManageVault(role)}
            />
          )}
          {canWriteBills(role) && (
            <BillForm
              organizationId={organizationId}
              busy={busy}
              decimals={decimals}
              symbol={symbol}
              run={run}
            />
          )}
          <BillsTable
            overview={overview}
            organizationId={organizationId}
            bills={bills}
            payees={payees}
            canManage={canManageVault(role)}
            canWrite={canWriteBills(role)}
            canReconcile={canReconcileOperations(role)}
            busy={busy}
            decimals={decimals}
            symbol={symbol}
            run={run}
          />
          <PayeesTable
            overview={overview}
            organizationId={organizationId}
            payees={payees}
            canManage={canManageVault(role)}
            busy={busy}
            run={run}
          />
        </>
      )}
    </>
  );
}

type Run = (work: () => Promise<string | void>) => Promise<void>;

function VaultSetup({
  overview,
  organizationId,
  canManage,
  busy,
  decimals,
  symbol,
  run,
}: {
  overview: VaultOverview;
  organizationId: string;
  canManage: boolean;
  busy: boolean;
  decimals: number;
  symbol: string;
  run: Run;
}) {
  const { sessionWallet } = useAuth();
  const [perBill, setPerBill] = useState("100");
  const [perWeek, setPerWeek] = useState("500");
  const [existing, setExisting] = useState("");

  if (!canManage)
    return (
      <section className="panel">
        <p className="api-empty">
          An owner must create and bind the vault first.
        </p>
      </section>
    );

  const chainId = overview.chainId!;
  const factory = overview.factoryAddress!;

  const bind = async (vault: Address) => {
    const { wallet, account } = await connectWallet(
      chainId,
      await sessionWallet(),
    );
    const signature = await wallet.signMessage({
      account,
      message: bindingMessage({
        organizationCommitment: overview.organizationCommitment,
        vaultAddress: vault,
        chainId,
        factoryAddress: factory,
      }),
    });
    await cofferApi.bindVault(organizationId, {
      vaultAddress: vault,
      signature,
    });
    return "Vault bound. Fund it and approve your suppliers.";
  };

  const create = () =>
    run(async () => {
      const perBillCap = BigInt(parseAtomic(perBill, decimals));
      const weekCap = BigInt(parseAtomic(perWeek, decimals));
      if (perBillCap > weekCap)
        throw new Error("The per-bill limit can't exceed the weekly limit.");
      const { wallet, client } = await connectWallet(
        chainId,
        await sessionWallet(),
      );
      const hash = await wallet.writeContract({
        address: factory,
        abi: factoryAbi,
        functionName: "create",
        args: [
          overview.tokenAddress!,
          overview.organizationCommitment,
          overview.agentAddress ?? ZERO_ADDRESS,
          perBillCap,
          weekCap,
          [],
        ],
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      const vault = createdVault(
        receipt.logs,
        factory,
        overview.organizationCommitment,
      );
      if (!vault)
        throw new Error(
          "The factory did not report a vault for this organization.",
        );
      setExisting(vault);
      return bind(vault);
    });

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">ONE VAULT PER BUSINESS</span>
          <h2>Create your pay vault</h2>
        </div>
        <span className="api-mode">
          {overview.liveEnabled ? "LIVE" : "AGENT OFF"}
        </span>
      </div>
      <p>
        Your wallet becomes the vault&apos;s only owner. Coffer&apos;s agent can
        pay suppliers you approve, up to these limits, and nothing else.
      </p>
      <div className="form-grid">
        <label>
          Most per bill ({symbol})
          <input
            inputMode="decimal"
            value={perBill}
            onChange={(e) => setPerBill(e.target.value)}
          />
        </label>
        <label>
          Most per week ({symbol})
          <input
            inputMode="decimal"
            value={perWeek}
            onChange={(e) => setPerWeek(e.target.value)}
          />
        </label>
      </div>
      <div className="page-actions">
        <button
          className="button dark"
          disabled={busy}
          onClick={() => void create()}
        >
          Create vault from my wallet
        </button>
      </div>
      <details>
        <summary>Already created a vault?</summary>
        <div className="form-grid">
          <label>
            Vault address
            <input
              value={existing}
              onChange={(e) => setExisting(e.target.value.trim())}
            />
          </label>
        </div>
        <button
          className="button"
          disabled={busy || !isAddress(existing)}
          onClick={() =>
            void run(() => bind(existing.toLowerCase() as Address))
          }
        >
          Sign and bind
        </button>
      </details>
    </section>
  );
}

function VaultPanel({
  overview,
  canManage,
  busy,
  decimals,
  symbol,
  run,
}: {
  overview: VaultOverview;
  canManage: boolean;
  busy: boolean;
  decimals: number;
  symbol: string;
  run: Run;
}) {
  const { sessionWallet } = useAuth();
  const binding = overview.binding!;
  const [deposit, setDeposit] = useState("");
  const [perBill, setPerBill] = useState("");
  const [perWeek, setPerWeek] = useState("");
  const vault = binding.vaultAddress;

  const write = (
    call: (connected: Connected) => Promise<`0x${string}`>,
    done: string,
  ) =>
    run(async () => {
      const connected = await connectWallet(
        binding.chainId,
        await sessionWallet(),
      );
      if (connected.account.toLowerCase() !== binding.ownerAddress)
        throw new Error("Switch your wallet to the vault owner's account.");
      await connected.client.waitForTransactionReceipt({
        hash: await call(connected),
      });
      return done;
    });

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">VAULT · CHAIN {binding.chainId}</span>
          <h2>Pay vault</h2>
        </div>
        <span className="api-mode">
          {overview.liveEnabled ? "AGENT LIVE" : "AGENT OFF"}
        </span>
      </div>
      <p>
        Vault <code>{vault}</code> · owner <code>{binding.ownerAddress}</code>
      </p>
      {overview.agentAddress && (
        <p className="muted">
          Agent <code>{overview.agentAddress}</code>
          {overview.agentGas &&
            ` · Agent gas: ${formatAtomic(overview.agentGas.balanceAtomic, overview.agentGas.decimals)} ${overview.agentGas.symbol}`}
        </p>
      )}
      {canManage && (
        <div className="form-grid">
          <label>
            Deposit ({symbol})
            <input
              inputMode="decimal"
              value={deposit}
              onChange={(e) => setDeposit(e.target.value)}
            />
          </label>
          <button
            className="button dark"
            disabled={busy || !deposit}
            onClick={() =>
              void write(
                ({ wallet }) =>
                  wallet.writeContract({
                    address: overview.tokenAddress!,
                    abi: erc20Abi,
                    functionName: "transfer",
                    args: [vault, BigInt(parseAtomic(deposit, decimals))],
                  }),
                "Deposit sent to the vault.",
              )
            }
          >
            Deposit
          </button>
          <label>
            Most per bill ({symbol})
            <input
              inputMode="decimal"
              value={perBill}
              onChange={(e) => setPerBill(e.target.value)}
            />
          </label>
          <label>
            Most per week ({symbol})
            <input
              inputMode="decimal"
              value={perWeek}
              onChange={(e) => setPerWeek(e.target.value)}
            />
          </label>
          <button
            className="button"
            disabled={busy || !perBill || !perWeek}
            onClick={() =>
              void write(
                ({ wallet }) =>
                  wallet.writeContract({
                    address: vault,
                    abi: vaultAbi,
                    functionName: "setLimits",
                    args: [
                      BigInt(parseAtomic(perBill, decimals)),
                      BigInt(parseAtomic(perWeek, decimals)),
                    ],
                  }),
                "Limits updated on the vault.",
              )
            }
          >
            Update limits
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void write(
                ({ wallet }) =>
                  wallet.writeContract({
                    address: vault,
                    abi: vaultAbi,
                    functionName: "setAgent",
                    args: [ZERO_ADDRESS],
                  }),
                "Agent paused. It can no longer book, pay or propose.",
              )
            }
          >
            Pause agent
          </button>
          {overview.agentAddress && (
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                void write(
                  ({ wallet }) =>
                    wallet.writeContract({
                      address: vault,
                      abi: vaultAbi,
                      functionName: "setAgent",
                      args: [overview.agentAddress!],
                    }),
                  overview.agentRotationNeeded
                    ? "Vault switched to your business agent."
                    : "Agent resumed.",
                )
              }
            >
              {overview.agentRotationNeeded
                ? "Switch to your business agent"
                : "Resume agent"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function BillForm({
  organizationId,
  busy,
  decimals,
  symbol,
  run,
}: {
  organizationId: string;
  busy: boolean;
  decimals: number;
  symbol: string;
  run: Run;
}) {
  const [vendorRef, setVendorRef] = useState("");
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [flags, setFlags] = useState<BillIntake["flags"] | null>(null);
  // An address the AI filled in must be checked by a person before it can be sent.
  const [aiAddress, setAiAddress] = useState<string | null>(null);
  const [addressChecked, setAddressChecked] = useState(false);
  const needsAddressCheck = aiAddress !== null && address === aiAddress;
  // Same key for retries of one submission, so a lost response can't create the bill twice.
  const idempotencyKey = useRef(crypto.randomUUID());

  // ADR-0028: fills the form from a photo. The person still checks it and presses "Add bill".
  const readPhoto = () => {
    if (!file) return;
    void run(async () => {
      const reading = await cofferApi.readBillImage(organizationId, file);
      setVendorRef(reading.extracted.vendorRef);
      setAddress(reading.extracted.payeeAddress ?? "");
      setAiAddress(reading.extracted.payeeAddress);
      setAddressChecked(false);
      // No thousands separators: the amount field is parsed by parseAtomic.
      setAmount(
        formatAtomic(reading.extracted.amountAtomic, decimals).replaceAll(
          ",",
          "",
        ),
      );
      setDueAt(reading.extracted.dueAt?.slice(0, 10) ?? "");
      setFlags(reading.flags);
      return "Read by AI. Check every field against the bill before adding it.";
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (!isAddress(address))
        throw new Error("Enter the supplier's 0x payout address.");
      if (!file) throw new Error("Attach the supplier's invoice.");
      if (needsAddressCheck && !addressChecked)
        throw new Error(
          "Confirm you checked the AI-read payout address against the bill.",
        );
      const { bill } = await cofferApi.createVendorBill(
        organizationId,
        {
          vendorRef: vendorRef.trim(),
          address: address.toLowerCase(),
          amountAtomic: parseAtomic(amount, decimals),
          documentSha256: await documentSha256(file),
          ...(dueAt ? { dueAt: new Date(dueAt).toISOString() } : {}),
        },
        idempotencyKey.current,
      );
      idempotencyKey.current = crypto.randomUUID();
      setVendorRef("");
      setAddress("");
      setAmount("");
      setDueAt("");
      setFile(null);
      setFlags(null);
      setAiAddress(null);
      setAddressChecked(false);
      return bill.status === "HELD"
        ? "Held: this supplier's payout address changed. The owner must confirm it with the supplier."
        : "Bill added. The agent will book it on the vault.";
    });
  };

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">NEW SUPPLIER BILL</span>
          <h2>Add a bill</h2>
        </div>
      </div>
      <form className="form-stack" onSubmit={submit}>
        <div className="form-grid">
          <label>
            Supplier
            <input
              required
              maxLength={128}
              value={vendorRef}
              onChange={(e) => setVendorRef(e.target.value)}
            />
          </label>
          <label>
            Payout address
            <input
              required
              value={address}
              onChange={(e) => setAddress(e.target.value.trim())}
              placeholder="0x…"
            />
          </label>
          <label>
            Amount ({symbol})
            <input
              required
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            Due date
            <input
              type="date"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
            />
          </label>
          <label>
            Supplier invoice
            <input
              required
              type="file"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setFlags(null);
              }}
            />
            <small>
              Only its fingerprint (sha256) is stored. Reading it with AI sends
              the image to the bill reader; it is not kept.
            </small>
          </label>
        </div>
        {file?.type.startsWith("image/") && (
          <button
            className="button"
            type="button"
            onClick={readPhoto}
            disabled={busy}
          >
            Read the photo with AI
          </button>
        )}
        {flags && (
          <div role="status" aria-label="AI reading checks">
            <strong>AI suggestion, not verified.</strong>
            {flags.length ? (
              <ul>
                {flags.map((flag) => (
                  <li key={flag}>{intakeFlagLabel[flag]}</li>
                ))}
              </ul>
            ) : (
              <p>No duplicate, unusual amount or payee change found.</p>
            )}
          </div>
        )}
        {needsAddressCheck && (
          <label>
            <input
              type="checkbox"
              checked={addressChecked}
              onChange={(e) => setAddressChecked(e.target.checked)}
            />{" "}
            I checked every character of this payout address against the bill
          </label>
        )}
        <button className="button dark" type="submit" disabled={busy}>
          Add bill
        </button>
      </form>
    </section>
  );
}

const intakeFlagLabel: Record<BillIntake["flags"][number], string> = {
  DUPLICATE_DOCUMENT: "This exact file was already added as a bill.",
  POSSIBLE_DUPLICATE: "Same supplier and amount as a bill in the last 60 days.",
  UNUSUAL_AMOUNT: "More than 3 times this supplier's usual amount.",
  NEW_PAYEE: "New supplier: the first payment needs the owner.",
  PAYEE_ADDRESS_CHANGED:
    "Payout address differs from the one on file. Confirm it with the supplier by phone.",
  ADDRESS_MISSING: "No payout address found on the bill. Enter it yourself.",
};

function BillsTable({
  overview,
  organizationId,
  bills,
  payees,
  canManage,
  canWrite,
  canReconcile,
  busy,
  decimals,
  symbol,
  run,
}: {
  overview: VaultOverview;
  organizationId: string;
  bills: VendorBill[];
  payees: VaultPayee[];
  canManage: boolean;
  canWrite: boolean;
  canReconcile: boolean;
  busy: boolean;
  decimals: number;
  symbol: string;
  run: Run;
}) {
  const { sessionWallet } = useAuth();
  const binding = overview.binding!;
  const vendor = (bill: VendorBill) =>
    payees.find((payee) => payee.id === bill.payeeId)?.vendorRef ?? "Supplier";

  const approve = (bill: VendorBill) =>
    run(async () => {
      const { wallet, client, account } = await connectWallet(
        binding.chainId,
        await sessionWallet(),
      );
      if (account.toLowerCase() !== binding.ownerAddress)
        throw new Error("Switch your wallet to the vault owner's account.");
      const hash = await wallet.writeContract({
        address: binding.vaultAddress,
        abi: vaultAbi,
        functionName: "approve",
        args: [bill.billKey],
      });
      await client.waitForTransactionReceipt({ hash });
      await cofferApi.refreshVendorBill(organizationId, bill.id);
      return "Paid from your vault. Coffer records it once the block is final.";
    });

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">
            LEDGER POSTS ONLY FROM FINAL ON-CHAIN EVENTS
          </span>
          <h2>Bills</h2>
        </div>
      </div>
      {bills.length === 0 ? (
        <p className="api-empty">No bills yet.</p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Supplier</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Why</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {bills.map((bill) => (
                <tr key={bill.id}>
                  <td>
                    <strong>{vendor(bill)}</strong>
                    <br />
                    <small>{bill.payeeAddress}</small>
                  </td>
                  <td>
                    {formatAtomic(bill.amountAtomic, decimals)} {symbol}
                  </td>
                  <td>
                    <span
                      className={`api-status is-${bill.status.toLowerCase()}`}
                    >
                      {statusLabel[bill.status]}
                    </span>
                    {bill.paidBy && (
                      <small>
                        {" "}
                        · {bill.paidBy === "AUTOPAID" ? "by agent" : "by owner"}
                      </small>
                    )}
                  </td>
                  <td>{bill.routeReasons.map(routeReasonLabel).join(", ")}</td>
                  <td>
                    {bill.status === "PROPOSED" && canManage && (
                      <button
                        className="button dark"
                        disabled={busy}
                        onClick={() => void approve(bill)}
                      >
                        Approve and pay
                      </button>
                    )}
                    {bill.status === "UNKNOWN" && canReconcile && (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await cofferApi.reconcileVendorBill(
                              organizationId,
                              bill.id,
                            );
                            return "Handed back to the chain to decide. The vault never pays a bill twice.";
                          })
                        }
                      >
                        Reconcile
                      </button>
                    )}
                    {["QUEUED", "BOOKED", "PROPOSED"].includes(bill.status) &&
                      canWrite && (
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await cofferApi.refreshVendorBill(
                                organizationId,
                                bill.id,
                              );
                              return "Re-checking the vault.";
                            })
                          }
                        >
                          Re-check
                        </button>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PayeesTable({
  overview,
  organizationId,
  payees,
  canManage,
  busy,
  run,
}: {
  overview: VaultOverview;
  organizationId: string;
  payees: VaultPayee[];
  canManage: boolean;
  busy: boolean;
  run: Run;
}) {
  const { sessionWallet } = useAuth();
  const binding = overview.binding!;
  const [notes, setNotes] = useState<Record<string, string>>({});

  const allow = (payee: VaultPayee) =>
    run(async () => {
      const { wallet, client, account } = await connectWallet(
        binding.chainId,
        await sessionWallet(),
      );
      if (account.toLowerCase() !== binding.ownerAddress)
        throw new Error("Switch your wallet to the vault owner's account.");
      const hash = await wallet.writeContract({
        address: binding.vaultAddress,
        abi: vaultAbi,
        functionName: "setPayee",
        args: [payee.address, true],
      });
      await client.waitForTransactionReceipt({ hash });
      return `${payee.vendorRef} can now be paid automatically within your limits.`;
    });

  if (payees.length === 0) return null;
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">PINNED AFTER YOUR FIRST PAYMENT</span>
          <h2>Suppliers</h2>
        </div>
      </div>
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Supplier</th>
              <th>Payout address</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {payees.map((payee) => (
              <tr key={payee.id}>
                <td>
                  <strong>{payee.vendorRef}</strong>
                </td>
                <td>
                  <small>{payee.address}</small>
                  {payee.pendingAddress && (
                    <>
                      <br />
                      <small>
                        <strong>New address requested:</strong>{" "}
                        {payee.pendingAddress}
                      </small>
                    </>
                  )}
                  {payee.screening.map((finding) => (
                    <span
                      key={`${finding.level}:${finding.counterparty ?? ""}`}
                    >
                      <br />
                      <span className="badge danger">
                        {finding.level === "STOP"
                          ? `Sanctioned address · ${screeningSourceLabel(finding.source)}`
                          : `Dealt with sanctioned address ${finding.counterparty} · ${screeningSourceLabel(finding.source)}`}
                      </span>
                    </span>
                  ))}
                </td>
                <td>
                  {payee.status === "PINNED"
                    ? "Pinned"
                    : payee.status === "PENDING_FIRST_APPROVAL"
                      ? "First payment needs you"
                      : "Stopped · address changed"}
                </td>
                <td>
                  {canManage && payee.status === "ADDRESS_CHANGED_HOLD" && (
                    <div className="form-stack">
                      <label>
                        How you confirmed it with the supplier
                        <textarea
                          minLength={10}
                          maxLength={500}
                          placeholder="Called Ada on the number from our first invoice; she confirmed the new address."
                          value={notes[payee.id] ?? ""}
                          onChange={(e) =>
                            setNotes({ ...notes, [payee.id]: e.target.value })
                          }
                        />
                      </label>
                      <button
                        className="button dark"
                        disabled={
                          busy || (notes[payee.id] ?? "").trim().length < 10
                        }
                        onClick={() =>
                          void run(async () => {
                            await cofferApi.confirmPayeeAddress(
                              organizationId,
                              payee.id,
                              notes[payee.id]!.trim(),
                            );
                            return "Address confirmed. Its first payment still needs your approval.";
                          })
                        }
                      >
                        Confirm new address
                      </button>
                    </div>
                  )}
                  {canManage && payee.status !== "ADDRESS_CHANGED_HOLD" && (
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => void allow(payee)}
                    >
                      Allow autopay on vault
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
