"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/coffer/icon";
import { StateToast } from "@/components/ui/state-toast";
import {
  ApiError,
  cofferApi,
  type CashForecast,
  type CfoLog,
  type WeeklyReport,
} from "@/lib/coffer-api";
import { formatAtomic } from "@/lib/atomic";

// ponytail: every forecast asset is 6-decimal USDC today, like the rest of this page.
const DECIMALS = 6;

const amount = (value: string) =>
  value.startsWith("-")
    ? `−${formatAtomic(value.slice(1), DECIMALS)}`
    : formatAtomic(value, DECIMALS);

const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;

/** ADR-0027: 7-day cash forecast and the state of the signed CFO log. */
export function CfoForecast({
  organizationId,
  canForecast,
  canReadLog,
}: {
  organizationId: string;
  canForecast: boolean;
  canReadLog: boolean;
}) {
  const [forecast, setForecast] = useState<CashForecast | null>(null);
  const [log, setLog] = useState<CfoLog | null>(null);
  const [report, setReport] = useState<WeeklyReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    cofferApi
      .latestWeeklyReport(organizationId)
      .then((result) => active && setReport(result.report))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [organizationId]);

  useEffect(() => {
    if (!canReadLog) return;
    let active = true;
    cofferApi
      .cfoLog(organizationId)
      .then((result) => active && setLog(result))
      .catch(
        (cause) =>
          active &&
          setError(cause instanceof ApiError ? cause.message : String(cause)),
      );
    return () => {
      active = false;
    };
  }, [organizationId, canReadLog]);

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      setForecast(await cofferApi.createCashForecast(organizationId));
      if (canReadLog) setLog(await cofferApi.cfoLog(organizationId));
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const verdict = log?.verification;
  return (
    <section className="panel" aria-label="Cash forecast">
      <div className="panel-heading">
        <span>7-day cash forecast</span>
        {canForecast && (
          <button className="button" onClick={() => void run()} disabled={busy}>
            <Icon name="refresh" size={16} /> Run forecast
          </button>
        )}
      </div>
      <StateToast id="cfo-forecast-error" message={error} />
      {report && (
        <div aria-label="Monday CFO report" role="region">
          <strong>Monday report · week of {report.weekStart}</strong>
          <ul>
            {report.payload.forecast.assets.map((asset) => (
              <li key={asset.assetId}>
                {asset.assetId}: next 7 days net {amount(asset.netAtomic)}
                {asset.floorBreachDate &&
                  ` · cash falls into the buckets on ${asset.floorBreachDate}`}
              </li>
            ))}
            <li>
              Overdue invoices: {report.payload.overdueInvoices.count}
              {report.payload.overdueInvoices.byAsset.map(
                (row) => ` · ${amount(row.amountAtomic)} ${row.assetId}`,
              )}
            </li>
            <li>
              Bills waiting on the owner: {report.payload.billsWaitingOnOwner}
            </li>
            <li>
              Reminders recorded last week: {report.payload.remindersLastWeek}
            </li>
          </ul>
        </div>
      )}
      {log && verdict && (
        <p className="api-empty" data-testid="cfo-log-status">
          {!verdict.ok
            ? `CFO log fails verification at entry ${verdict.brokenAt} (${verdict.reason}).`
            : verdict.signer
              ? `CFO log verified: ${verdict.entries} entries, signed by ${short(verdict.signer)}.`
              : `CFO log chained but unsigned: ${verdict.entries} entries (no signing key configured).`}
        </p>
      )}
      {!forecast ? (
        <p className="api-empty">
          Issued invoices and unpaid bills by due date. Arithmetic only, no
          model.
        </p>
      ) : !forecast.assets.length ? (
        <p className="api-empty">Nothing is due in the next 7 days.</p>
      ) : (
        forecast.assets.map((asset) => (
          <table className="data-table" key={asset.assetId}>
            <caption>
              {asset.assetId}: net {amount(asset.netAtomic)}
              {asset.undatedOutflowAtomic !== "0" &&
                `, plus ${amount(asset.undatedOutflowAtomic)} in bills with no due date`}
              {asset.floorBreachDate && (
                <strong data-testid="floor-breach">
                  {" "}
                  · Cash falls below the {amount(asset.floorAtomic ?? "0")} set
                  aside in buckets on {asset.floorBreachDate}
                </strong>
              )}
            </caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">In</th>
                <th scope="col">Out</th>
                <th scope="col">Net</th>
                {asset.openingAtomic !== null && <th scope="col">Closing</th>}
              </tr>
            </thead>
            <tbody>
              {asset.days.map((day) => (
                <tr key={day.date}>
                  <td>{day.date}</td>
                  <td>{amount(day.inflowAtomic)}</td>
                  <td>{amount(day.outflowAtomic)}</td>
                  <td>{amount(day.netAtomic)}</td>
                  {day.closingAtomic !== null && (
                    <td>{amount(day.closingAtomic)}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ))
      )}
    </section>
  );
}
