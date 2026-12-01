import { useEffect, useState } from "react";
import type verifiedDeployments from "../config/elysium-deployments.json";
import { ELYSIUM_CHAIN_ID } from "../shared/network";

export function PlatformSetup({ onDeployments }: {
  onDeployments: (deployments: typeof verifiedDeployments | null) => void;
}) {
  const [message, setMessage] = useState("Checking service…");
  const [busy, setBusy] = useState(false);
  const previous = localStorage.getItem(
    "loopi-platform-gas:0xc4f60fce1a6dc693f7cf7fbb0193831b756303d1",
  );
  async function refresh() {
    setBusy(true);
    try {
      const response = await fetch("/api/platform", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Platform status unavailable");
      const deployments = result.verifiedDeployments;
      onDeployments(deployments?.chainId === ELYSIUM_CHAIN_ID ? deployments : null);
      setMessage(
        result.blocker || (result.gasPayment === "agent-deposit" &&
          result.sharedReserveRequired === false
          ? "Each agent pays network fees from its own deposit. The service owner's wallet does not fund trading."
          : "The service is still using the previous gas configuration. Do not top up a shared reserve; complete the self-funded service update first."),
      );
    } catch {
      onDeployments(null);
      setMessage(
        "Service status could not be verified. No wallet transaction was requested.",
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  return (
    <section className="launch-step">
      <div className="launch-step-heading">
        <span>SERVER</span>
        <h2>Agent-funded network fees</h2>
      </div>
      <p role="status">{message}</p>
      <p>
        New agents use their own HYPE for trades and gas within approved limits.
        There is no shared reserve to fund.
      </p>
      {previous && (
        <p>
          A previous shared-reserve funding request is saved in this browser.
          Check its outcome in your wallet activity; do not submit it again.
        </p>
      )}
      <button disabled={busy} onClick={() => void refresh()}>
        Refresh service status
      </button>
      <p>
        <a href="/">Go to agent studio →</a>
      </p>
    </section>
  );
}
