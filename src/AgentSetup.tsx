import { formatEther } from "viem";
import { strategyExitLimits, type StrategyConfig } from "../shared/config";
import { setupStep, type SetupState, type SetupAction } from "./setup-flow";
const eth = (v?: string) => (v == null ? "—" : `${formatEther(BigInt(v))} HYPE`);
export function AgentSetup({
  state,
  config,
  busy,
  onAction,
  onGoToAgent,
}: {
  state: SetupState;
  config: StrategyConfig;
  busy: boolean;
  onAction: (action: SetupAction) => void;
  onGoToAgent?: () => void;
}) {
  const current = setupStep(state);
  const exits = strategyExitLimits(config);
  return (
    <section className="simple-setup" aria-label="Simple agent setup">
      <p className="setup-intro">Three steps. Your agent finds the tokens.</p>
      <p className="muted">
        Trades and network fees are paid from this agent's deposit. Other
        wallets do not fund it. Keep enough HYPE for fees; trading pauses when
        its own funds or approved limits run out.
      </p>
      <ol className="setup-progress" aria-label="Setup steps">
        {["Permission", "Funding", "Start"].map((label, i) => (
          <li
            key={label}
            aria-current={current.step === i + 1 ? "step" : undefined}
            className={current.step > i + 1 ? "done" : ""}
          >
            <span>{current.step > i + 1 ? "✓" : i + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      <div className="launch-summary">
        <div>
          <span>Per purchase</span>
          <strong>{eth(config.orderWei)}</strong>
        </div>
        <div>
          <span>Total budget</span>
          <strong>{eth(config.budgetWei)}</strong>
        </div>
      </div>
      <div className="setup-next" role="status">
        <span className="section-label">NEXT STEP</span>
        <h3>{current.title}</h3>
        <p>{current.text}</p>
        {current.action === "fund" && (
          <div className="funding-total">
            <span>Amount to add</span>
            <strong>{eth(state.wallet.fundingShortfall)}</strong>
            <small>
              Agent balance: {eth(state.wallet.balance)} · Required balance:{" "}
              {eth(state.wallet.minimumBalance)}
            </small>
            <small>Network: Elysium · HYPE</small>
          </div>
        )}
        {current.action && (
          <button
            className="primary setup-continue"
            disabled={busy}
            onClick={() => onAction(current.action!)}
          >
            {busy ? "Checking…" : current.label}
          </button>
        )}
        {state.status === "active" && !current.action && onGoToAgent && (
          <button className="primary setup-continue" onClick={onGoToAgent}>
            Go to agent
          </button>
        )}
      </div>
      <details className="setup-protection">
        <summary>Your protective limits</summary>
        <p>
          Reserve {config.reserveBps / 100}%. Up to {config.maxPositions} open
          positions. Slippage limit {config.maxSlippageBps / 100}%. Loss trigger{" "}
          {exits.stopLossBps / 100}%, take profit {exits.takeProfitBps / 100}
          %. Fees affect returns.
        </p>
        <p>
          Daily spend: {eth(config.maxDailySpendWei)}. Transaction limit:{" "}
          {config.maxDailyTrades}. Exit rules are checked when fresh data is
          available; execution may be delayed during an outage.
        </p>
      </details>
    </section>
  );
}
