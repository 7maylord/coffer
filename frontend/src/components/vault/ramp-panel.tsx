"use client";

import { useCallback, useEffect, useState } from "react";
import { formatAtomic, parseAtomic } from "@/lib/atomic";
import { cofferApi, type RampOrder, type RampOrders } from "@/lib/coffer-api";

const STATUS: Record<RampOrder["status"], string> = {
  QUOTED: "Quoted",
  AWAITING_FIAT: "Waiting for your naira transfer",
  PROCESSING: "Naira received, USDC on its way",
  DELIVERED: "Delivered to the vault",
  FAILED: "Failed",
  EXPIRED: "Expired",
  MISMATCH: "Needs review: the transfer did not match",
};

/** ADR-0032: buy USDC with naira into the bound vault, within today's cap. Hidden while the ramp is off. */
export function RampPanel({
  organizationId,
  canManage,
}: {
  organizationId: string;
  canManage: boolean;
}) {
  const [state, setState] = useState<RampOrders | null>(null);
  const [naira, setNaira] = useState("");
  const [quote, setQuote] = useState<RampOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      cofferApi
        .rampOrders(organizationId)
        .then(setState)
        .catch(() => undefined),
    [organizationId],
  );
  useEffect(() => {
    void load();
  }, [load]);

  if (!state || state.provider === "off") return null;
  const mock = state.provider === "mock";

  const act = async (step: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel" aria-label="Add funds in naira">
      <div className="panel-heading">
        <span>Add funds in naira{mock ? " · mock: no money moves" : ""}</span>
      </div>
      <p data-testid="ramp-remaining">
        Left today:{" "}
        <strong>{formatAtomic(state.remainingTodayAtomic, 6)} USDC</strong> of{" "}
        {formatAtomic(state.dailyCapAtomic, 6)} USDC
      </p>
      {canManage && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              setQuote(
                await cofferApi.rampQuote(
                  organizationId,
                  parseAtomic(naira, 2),
                ),
              );
            });
          }}
        >
          <label>
            Amount (NGN)
            <input
              inputMode="decimal"
              value={naira}
              onChange={(event) => setNaira(event.target.value)}
              placeholder="100000"
            />
          </label>
          <button type="submit" disabled={busy || !naira}>
            Get quote
          </button>
        </form>
      )}
      {quote && (
        <p data-testid="ramp-quote">
          ₦{formatAtomic(quote.fiatAmountMinor, 2)} buys{" "}
          <strong>{formatAtomic(quote.usdcAtomic, 6)} USDC</strong> into vault{" "}
          <code>{quote.destination}</code>, valid until{" "}
          {new Date(quote.quoteExpiresAt).toLocaleTimeString()}.{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await cofferApi.rampOrder(organizationId, quote.id);
                setQuote(null);
                setNaira("");
                await load();
              })
            }
          >
            Confirm order
          </button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {state.orders.length > 0 && (
        <ul>
          {state.orders.map((order) => (
            <li key={order.id} data-testid="ramp-order">
              ₦{formatAtomic(order.fiatAmountMinor, 2)} →{" "}
              {formatAtomic(order.usdcAtomic, 6)} USDC · {STATUS[order.status]}
              {order.status === "AWAITING_FIAT" && order.instructions && (
                <>
                  {" "}
                  · pay {order.instructions.bank}, account{" "}
                  {order.instructions.accountNumber}, reference{" "}
                  <code>{order.instructions.reference}</code>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
