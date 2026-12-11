"use client";

import { useEffect, useState } from "react";
import { StateToast } from "@/components/ui/state-toast";
import {
  ApiError,
  cofferApi,
  type TreasuryBuckets as Buckets,
} from "@/lib/coffer-api";
import { formatAtomic, parseAtomic } from "@/lib/atomic";

const DECIMALS = 6;
const amount = (value: string) =>
  value.startsWith("-")
    ? `−${formatAtomic(value.slice(1), DECIMALS)}`
    : formatAtomic(value, DECIMALS);

/** ADR-0030: money set aside on a cash account. Operating is what the CFO can plan with. */
export function TreasuryBuckets({
  organizationId,
  accounts,
  canManage,
}: {
  organizationId: string;
  accounts: { id: string; name: string; code: string }[];
  canManage: boolean;
}) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [summary, setSummary] = useState<Buckets | null>(null);
  const [code, setCode] = useState("RESERVE");
  const [name, setName] = useState("Reserve");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!accountId) return;
    let active = true;
    cofferApi
      .treasuryBuckets(organizationId, accountId)
      .then((result) => active && setSummary(result))
      .catch(
        (cause) =>
          active &&
          setError(cause instanceof ApiError ? cause.message : String(cause)),
      );
    return () => {
      active = false;
    };
  }, [organizationId, accountId]);

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const amountAtomic =
        value.trim() === "0" ? "0" : parseAtomic(value, DECIMALS);
      setSummary(
        await cofferApi.setTreasuryBucket(organizationId, code.trim(), {
          accountId,
          name,
          amountAtomic,
        }),
      );
      setValue("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  if (!accounts.length) return null;
  return (
    <section className="panel" aria-label="Treasury buckets">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">SET ASIDE</span>
          <h2>Buckets</h2>
        </div>
        <select
          aria-label="Cash account"
          value={accountId}
          onChange={(event) => setAccountId(event.target.value)}
        >
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} ({account.code})
            </option>
          ))}
        </select>
      </div>
      <StateToast id="treasury-buckets-error" message={error} />
      {summary && (
        <>
          <p data-testid="operating-balance">
            Operating: <strong>{amount(summary.operatingAtomic)}</strong> ·
            Reserve floor: {amount(summary.reserveFloorAtomic)} · Set aside in
            all buckets: {amount(summary.bucketedAtomic)}
          </p>
          {summary.buckets.length > 0 && (
            <ul>
              {summary.buckets.map((bucket) => (
                <li key={bucket.code}>
                  {bucket.name} ({bucket.code}): {amount(bucket.amountAtomic)}
                </li>
              ))}
            </ul>
          )}
          <p className="api-empty">
            The CFO plans only with operating money, and its approvals cannot
            touch a bucket. Bills and payroll still need their own approval and
            aren&apos;t blocked by buckets.
          </p>
        </>
      )}
      {canManage && (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            Code
            <input
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              pattern="[A-Z0-9][A-Z0-9_\-]{1,31}"
              required
            />
          </label>
          <label>
            Name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              required
            />
          </label>
          <label>
            Amount (0 removes)
            <input
              value={value}
              onChange={(event) => setValue(event.target.value)}
              inputMode="decimal"
              required
            />
          </label>
          <button className="button" type="submit" disabled={busy}>
            Set bucket
          </button>
        </form>
      )}
    </section>
  );
}
