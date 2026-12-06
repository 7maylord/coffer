"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { useAuth } from "@/components/auth/auth-provider";
import { Icon, Mark } from "@/components/coffer/icon";
import {
  ApiError,
  cofferApi,
  type PayableInvoice,
  type PublicInvoice,
  type PublicPayment,
} from "@/lib/coffer-api";
import { assetLabel, formatAtomic } from "@/lib/atomic";
import { connectWallet, erc20Abi, vaultAbi } from "@/lib/vault";

const ON_CHAIN_OPEN = 1; // CofferPayVault.InvoiceStatus.Open

function walletError(cause: unknown): string {
  if (cause && typeof cause === "object" && "shortMessage" in cause)
    return String(cause.shortMessage);
  if (cause instanceof Error && cause.message) return cause.message;
  return "The payment could not be sent.";
}

/** Pays the invoice from the customer's own wallet straight into the business vault, exactly once. */
function VaultInvoicePay({
  payable,
  onPaid,
}: {
  payable: PayableInvoice;
  onPaid: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const amount = BigInt(payable.amountAtomic);

  const pay = async () => {
    setBusy(true);
    try {
      const { account, wallet, client } = await connectWallet(payable.chainId);
      setStep("Checking the invoice on chain…");
      const [onChainAmount, , status] = await client.readContract({
        address: payable.vaultAddress,
        abi: vaultAbi,
        functionName: "invoices",
        args: [payable.invoiceKey],
      });
      // The contract is the authority: never approve more, or for anything else, than it will take.
      if (status !== ON_CHAIN_OPEN || onChainAmount !== amount)
        throw new Error(
          "The on-chain invoice does not match this page. Nothing was sent.",
        );
      const balance = await client.readContract({
        address: payable.tokenAddress,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account],
      });
      if (balance < amount)
        throw new Error("This wallet does not hold enough USDC on Celo.");
      const allowance = await client.readContract({
        address: payable.tokenAddress,
        abi: erc20Abi,
        functionName: "allowance",
        args: [account, payable.vaultAddress],
      });
      if (allowance < amount) {
        setStep("Approve exactly this amount in your wallet…");
        const approval = await wallet.writeContract({
          address: payable.tokenAddress,
          abi: erc20Abi,
          functionName: "approve",
          args: [payable.vaultAddress, amount],
        });
        await client.waitForTransactionReceipt({ hash: approval });
      }
      setStep("Confirm the payment in your wallet…");
      const hash = await wallet.writeContract({
        address: payable.vaultAddress,
        abi: vaultAbi,
        functionName: "payInvoice",
        args: [payable.invoiceKey],
      });
      setStep("Waiting for the network…");
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success")
        throw new Error("The payment transaction failed. Nothing was taken.");
      setStep(
        "Paid on chain. The invoice is marked paid once the block is final.",
      );
      onPaid();
    } catch (cause) {
      setStep("");
      toast.error(walletError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="payer-form">
      <p>
        You pay from your own wallet straight into the business&apos;s vault on
        Celo. The vault accepts this invoice once, for exactly this amount.
      </p>
      <dl>
        <div>
          <dt>Pays into</dt>
          <dd>{payable.vaultAddress}</dd>
        </div>
        <div>
          <dt>Amount</dt>
          <dd>{formatAtomic(payable.amountAtomic, 6)} USDC</dd>
        </div>
        <div>
          <dt>Document hash</dt>
          <dd>{payable.docHash}</dd>
        </div>
      </dl>
      {payable.status === "OPEN" && (
        <button
          className="button dark large"
          disabled={busy}
          onClick={() => void pay()}
        >
          {busy ? "Paying…" : "Pay with wallet"}
          <Icon name="shield" size={17} />
        </button>
      )}
      {payable.status === "BOOKING" && (
        <p role="status">
          Registering this invoice on Celo. Check back in a minute.
        </p>
      )}
      {payable.status === "PAID" && (
        <p role="status">
          <strong>Paid.</strong> The payment is recorded on Celo.
        </p>
      )}
      {(payable.status === "CANCELLED" || payable.status === "UNKNOWN") && (
        <p role="status">This invoice can no longer be paid on chain.</p>
      )}
      {step && <p role="status">{step}</p>}
    </div>
  );
}

export function PublicInvoicePayment({ publicToken }: { publicToken: string }) {
  const { session, signInWithWallet, signInvoicePayment, status } = useAuth();
  const [invoice, setInvoice] = useState<PublicInvoice | null>(null);
  const [payment, setPayment] = useState<PublicPayment | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [vaultInvoice, setVaultInvoice] = useState<PayableInvoice | null>(null);

  useEffect(() => {
    let active = true;
    cofferApi
      .publicInvoice(publicToken)
      .then((value) => active && setInvoice(value))
      .catch((cause) => {
        if (!active) return;
        setLoadError(
          cause instanceof ApiError && cause.status === 404
            ? "This invoice link is invalid or no longer available."
            : "The invoice could not be loaded.",
        );
      })
      .finally(() => active && setLoading(false));
    // Not every invoice is payable on chain; a 404 here just means "use the other route".
    cofferApi
      .publicInvoiceVault(publicToken)
      .then((value) => active && setVaultInvoice(value))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [publicToken]);

  /** After a wallet payment, wait for Coffer to see it final on chain. */
  const watchPayment = async () => {
    for (let attempt = 0; attempt < 36; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      const next = await cofferApi
        .publicInvoiceVault(publicToken)
        .catch(() => null);
      if (next) setVaultInvoice(next);
      if (next?.status === "PAID") {
        setInvoice(await cofferApi.publicInvoice(publicToken));
        return;
      }
    }
  };

  const pay = async () => {
    if (!invoice) return;
    const signer = session?.wallets.find(
      ({ network }) => network === "testnet",
    )?.accountId;
    if (!signer) {
      toast.error("Connect and verify a NEAR wallet before paying.");
      return;
    }
    setBusy(true);
    try {
      const prepared = await cofferApi.preparePublicNearPayment(
        publicToken,
        signer,
        crypto.randomUUID(),
      );
      const transactionHash = await signInvoicePayment(invoice, prepared);
      const settled = await cofferApi.submitPublicNearPayment(
        publicToken,
        prepared.payment.id,
        transactionHash,
      );
      setPayment(settled);
      setInvoice(await cofferApi.publicInvoice(publicToken));
      toast.success("Payment verified on NEAR and applied to the invoice.");
    } catch (cause) {
      toast.error(
        cause instanceof ApiError && cause.code === "UNAVAILABLE"
          ? "Live testnet settlement is not enabled on the API."
          : "The payment was not credited. No unverified transfer was accepted.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (loading)
    return (
      <main className="payer-page">
        <p aria-busy="true">Opening the invoice…</p>
      </main>
    );
  if (!invoice)
    return (
      <main className="payer-page">
        <section className="payer-error">
          <Mark />
          <h1>Invoice unavailable.</h1>
          <p>{loadError}</p>
          <Link href="/">Return to Coffer</Link>
        </section>
      </main>
    );

  const decimals = invoice.currency === "near:testnet:native" ? 24 : 6;
  const payable =
    invoice.status === "ISSUED" &&
    invoice.outstandingAmountAtomic !== "0" &&
    invoice.currency.startsWith("near:testnet:");
  return (
    <main className="payer-page">
      <nav className="payer-nav">
        <Link className="brand" href="/">
          <Mark /> coffer.
        </Link>
        <span>
          <i /> VERIFIED PAYMENT
        </span>
      </nav>
      <section className="payer-shell">
        <article className="payer-invoice">
          <div className="payer-orbit" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <span className="eyebrow">INVOICE {invoice.invoiceNumber}</span>
          <h1>
            A clear request.
            <br />
            <em>A verifiable finish.</em>
          </h1>
          <div className="payer-total">
            <small>Amount due</small>
            <strong>
              {formatAtomic(invoice.outstandingAmountAtomic, decimals)}
            </strong>
            <span>{assetLabel(invoice.currency)}</span>
          </div>
          <div className="payer-lines">
            {invoice.lineItems.map((item) => (
              <div key={`${item.description}:${item.amountAtomic}`}>
                <span>{item.description}</span>
                <strong>{formatAtomic(item.amountAtomic, decimals)}</strong>
              </div>
            ))}
          </div>
          <dl className="payer-meta">
            <div>
              <dt>Recipient</dt>
              <dd>{vaultInvoice?.vaultAddress ?? invoice.payeeDestination}</dd>
            </div>
            <div>
              <dt>Due</dt>
              <dd>{new Date(invoice.dueDate).toLocaleString()}</dd>
            </div>
            <div>
              <dt>Invoice state</dt>
              <dd>{invoice.paymentState.replaceAll("_", " ")}</dd>
            </div>
          </dl>
          <p className="privacy-line">
            <Icon name="shield" size={16} />
            Customer identity and workspace metadata are excluded from this
            payment page.
          </p>
        </article>

        <aside className="payer-console">
          <div className="payer-step">
            <span>01</span>
            <div>
              <small>WALLET</small>
              <h2>Approve the exact invoice amount.</h2>
            </div>
          </div>
          {vaultInvoice ? (
            <VaultInvoicePay
              payable={vaultInvoice}
              onPaid={() => void watchPayment()}
            />
          ) : (
            <div className="payer-form">
              <p>
                Coffer credits this invoice only after the final NEAR
                transaction matches the signer, recipient, asset, and atomic
                amount below.
              </p>
              <dl>
                <div>
                  <dt>Signer</dt>
                  <dd>{session?.wallets[0]?.accountId ?? "Not connected"}</dd>
                </div>
                <div>
                  <dt>Recipient</dt>
                  <dd>{invoice.payeeDestination}</dd>
                </div>
                <div>
                  <dt>Amount</dt>
                  <dd>{invoice.outstandingAmountAtomic} atomic</dd>
                </div>
              </dl>
              {status !== "authenticated" ? (
                <button
                  className="button dark large"
                  disabled={status === "loading" || status === "authenticating"}
                  onClick={() => void signInWithWallet()}
                >
                  Connect NEAR wallet <Icon name="arrow" size={17} />
                </button>
              ) : (
                <button
                  className="button dark large"
                  disabled={!payable || busy}
                  onClick={() => void pay()}
                >
                  {busy ? "Verifying payment…" : "Pay with NEAR wallet"}
                  <Icon name="shield" size={17} />
                </button>
              )}
              {!payable && invoice.paymentState !== "PAID" && (
                <p>This invoice asset is not enabled for wallet settlement.</p>
              )}
              {payment?.status === "SETTLED" && (
                <p role="status">
                  <strong>Settlement verified.</strong> The immutable payment
                  record is now linked to this invoice.
                </p>
              )}
            </div>
          )}
        </aside>
      </section>
    </main>
  );
}
