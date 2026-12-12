"use client";

import { useEffect, useState } from "react";
import { cofferApi, type AgentWallet } from "@/lib/coffer-api";
import { formatAtomic } from "@/lib/atomic";

/** ADR-0031: the wallet that pays x402 sellers. Hidden while the mock vendor is in use. */
export function AgentWalletPanel({
  organizationId,
}: {
  organizationId: string;
}) {
  const [wallet, setWallet] = useState<AgentWallet | null>(null);

  useEffect(() => {
    let active = true;
    cofferApi
      .agentWallet(organizationId)
      .then((result) => active && setWallet(result))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [organizationId]);

  if (wallet?.vendor !== "x402") return null;
  return (
    <section className="panel" aria-label="Agent wallet">
      <div className="panel-heading">
        <span>Agent wallet · x402 on Celo Sepolia</span>
      </div>
      {wallet.address ? (
        <>
          <p data-testid="agent-wallet">
            <code>{wallet.address}</code> · float{" "}
            <strong>{formatAtomic(wallet.balanceAtomic ?? "0", 6)} USDC</strong>
          </p>
          <p className="api-empty">
            To top up, add this address as a vault payee and pay it a bill. The
            vault&apos;s per-bill and weekly caps apply. A purchase above the
            float is refused before anything is signed.
          </p>
        </>
      ) : (
        <p className="api-empty">
          No agent wallet yet. It is created with the business&apos;s vault
          agent.
        </p>
      )}
    </section>
  );
}
