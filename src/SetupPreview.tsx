import { useState } from "react";
import { AgentSetup } from "./AgentSetup";
import { DEFAULT_CONFIG } from "../shared/config";
import type { SetupAction, SetupState } from "./setup-flow";

const config = { ...DEFAULT_CONFIG, plan: "Trend Rider" as const };
const initial: SetupState = {
  status: "unfunded",
  hasWallet: false,
  pending: false,
  wallet: { wallet: null },
  health: { status: "ready", walletSetupReady: true },
};
export default function SetupPreview() {
  const [state, setState] = useState(initial);
  const [review, setReview] = useState<SetupAction | null>(null);
  const next = (action: SetupAction) => {
    if (action === "check")
      setState({ ...state, pending: false, health: initial.health });
    else if (action === "activate") setState({ ...state, status: "active" });
    else setReview(action);
  };
  const confirm = () => {
    if (review === "create-wallet")
      setState({
        ...state,
        hasWallet: true,
        wallet: {
          wallet: "preview",
          walletVersion: 4,
          policyApproved: true,
          automatic: true,
          funded: false,
          paused: false,
          balance: "0",
          minimumBalance: "11100000000000000",
          fundingShortfall: "11100000000000000",
        },
      });
    if (review === "fund")
      setState({
        ...state,
        wallet: {
          ...state.wallet,
          funded: true,
          balance: state.wallet.minimumBalance,
          fundingShortfall: "0",
        },
      });
    setReview(null);
  };
  return (
    <main className="setup-preview">
      <a href="/">← Back to Runloom Studio</a>
      <div className="preview-notice">
        Local preview · All actions here are simulated. No funds are transferred
        and no wallet is connected.
      </div>
      <div className="panel preview-card">
        <div className="preview-heading">
          <img src="/assets/runloom/avatar-01.webp" alt="" />
          <div>
            <span className="section-label">Runloom / Shuttle</span>
            <h1>Agent setup</h1>
          </div>
        </div>
        {review ? (
          <section className="setup-next">
            <h2>Review before confirming</h2>
            <p>
              {review === "fund"
                ? "Fund the agent wallet. The live version shows the exact amount and recipient address here."
                : "Create a separate wallet and approve trading within your limits for 7 days."}
            </p>
            <p>
              This is a demonstration. In the live version, you sign each
              transaction yourself.
            </p>
            <div className="button-grid">
              <button onClick={() => setReview(null)}>Back</button>
              <button className="primary" onClick={confirm}>
                Simulate confirmation
              </button>
            </div>
          </section>
        ) : (
          <AgentSetup
            state={state}
            config={config}
            busy={false}
            onAction={next}
          />
        )}
      </div>
      <details className="preview-scenarios">
        <summary>Explore interface states</summary>
        <div className="button-grid">
          <button
            onClick={() => {
              setState(initial);
              setReview(null);
            }}
          >
            Start over
          </button>
          <button
            onClick={() =>
              setState({
                ...state,
                health: {
                  ...initial.health,
                  status: "blocked",
                  blockers: ["Indexer is not healthy"],
                },
              })
            }
          >
            Data unavailable
          </button>
          <button
            onClick={() =>
              setState({
                ...state,
                health: {
                  ...initial.health,
                  status: "blocked",
                  blockers: ["Self-funded transaction service is unavailable"],
                },
              })
            }
          >
            Transaction service unavailable
          </button>
          <button onClick={() => setState({ ...state, pending: true })}>
            Pending confirmation
          </button>
        </div>
      </details>
    </main>
  );
}
