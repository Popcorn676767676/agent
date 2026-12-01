import { isRecovering } from "../shared/recovery-state";
import {
  CURRENT_WALLET_VERSION,
  walletExecutionProblem,
} from "../shared/wallet-version";
export type SetupAction =
  | "check"
  | "create-wallet"
  | "pause-wallet"
  | "policy"
  | "fund"
  | "resume-wallet"
  | "activate"
  | "legacy";
export interface SetupState {
  status: string;
  error?: string | null;
  hasWallet: boolean;
  wallet: any;
  walletError?: string;
  pending: boolean;
  health: any;
}
export function explainBlocker(reason = "") {
  if (/Montra execution on Elysium/.test(reason)) return reason;
  if (/rate-limit|rate limited|quota|monthly limit/i.test(reason))
    return "The blockchain service has reached its request limit. The service owner needs to restore RPC access. Changing your agent settings or adding funds will not fix this.";
  if (/incompatible transaction validation contract/i.test(reason))
    return walletExecutionProblem(3)!;
  if (/network-fee reserve|operator.*balance|operator.*reserve/i.test(reason))
    return "This service is still reporting shared-gas requirements. Do not fund the operator wallet. A self-funded wallet and the updated execution service are required.";
  if (/unresolved|reconciliation|Signer unavailable/i.test(reason))
    return "The service is checking the previous transaction. Do not send it again. Check readiness after reconciliation.";
  if (/indexer|market.*coverage|stale|synchron/i.test(reason))
    return "The service is catching up with the blockchain. Wait for fresh data; no changes to agent settings are needed.";
  if (/signer/i.test(reason))
    return "The signing service is temporarily unavailable. No new permissions or deposits are needed. Waiting for service recovery.";
  if (/daily.*limit|daily.*reached/i.test(reason))
    return "A daily limit has been reached. The agent will not exceed it. Check your limits and the next trading day.";
  if (
    /Temporary service outage|worker|Application service|offline/i.test(reason)
  )
    return "The service is temporarily paused. Readiness is checked automatically. If the outage continues, the service owner should check the incident log.";
  return "Service readiness has not been confirmed. Check again; if the blocker remains, share its details with the service owner.";
}
export function setupStep(s: SetupState): {
  step: number;
  title: string;
  text: string;
  label?: string;
  action?: SetupAction;
} {
  if (
    s.hasWallet &&
    !s.walletError &&
    s.wallet?.walletVersion === 3 &&
    s.status !== "archived"
  )
    return {
      step: 1,
      title: "Wallet replacement required",
      text: walletExecutionProblem(3)!,
      label: "Open wallet controls",
      action: "legacy",
    };
  if (isRecovering(s.status, s.error))
    return {
      step: 3,
      title: "Recovering",
      text: "Trading is temporarily paused. The service will verify data and pending transactions, then resume automatically. No restart or new permission is needed. Trades, including exits, may be delayed during the pause.",
      action: "check",
      label: "Refresh status",
    };
  if (s.status === "archived")
    return {
      step: 3,
      title: "Agent archived",
      text: "Archived agents cannot be started. Funds and wallet controls remain available below.",
    };
  if (s.pending)
    return {
      step: 1,
      title: "Waiting for confirmation",
      text: "Your transaction has been submitted. Wait for 12 confirmations. Do not send it again.",
      label: "Check confirmation",
      action: "check",
    };
  if (!s.health)
    return {
      step: 1,
      title: "Checking service",
      text: "Loading service readiness.",
      label: "Check again",
      action: "check",
    };
  if (!s.health.walletSetupReady)
    return {
      step: 1,
      title: "Service not ready",
      text: explainBlocker(
        s.health.walletBlockers?.[0] || s.health.blockers?.[0],
      ),
      label: "Check again",
      action: "check",
    };
  if (s.walletError || !s.wallet)
    return {
      step: 1,
      title: "Checking wallet",
      text: s.walletError
        ? "Wallet status could not be verified. No new transactions will be sent."
        : "Reading confirmed state from the blockchain.",
      label: "Refresh check",
      action: "check",
    };
  if (!s.hasWallet)
    return {
      step: 1,
      title: "Authorize your agent",
      text: "Create a separate agent wallet with permission to trade within your limits for 7 days. You will confirm the transaction in your wallet.",
      label: "Create agent wallet",
      action: "create-wallet",
    };
  if (s.wallet.walletVersion !== CURRENT_WALLET_VERSION)
    return {
      step: 1,
      title: "Legacy wallet detected",
      text: "This wallet uses shared network fees. Create a new self-funded agent after withdrawing your funds. Existing funds stay in this wallet; wallet controls remain available.",
      label: "Open wallet controls",
      action: "legacy",
    };
  if (!s.wallet.policyApproved)
    return s.wallet.paused
      ? {
          step: 1,
          title: "Approve your current limits",
          text: "Your settings changed or permission expired. Confirm the current limits for 7 days in your wallet.",
          label: "Approve limits",
          action: "policy",
        }
      : {
          step: 1,
          title: "Prepare permission update",
          text: "Pause the wallet before updating permissions. Then review and approve your current limits.",
          label: "Pause to update",
          action: "pause-wallet",
        };
  if (!s.wallet.funded)
    return {
      step: 2,
      title: "Fund your trading balance",
      text: s.status === "draft"
        ? "Fund your total budget. Existing agent funds count toward it; trading, the protected reserve and gas all use this deposit. Review the transfer, then confirm it in your wallet."
        : "Add the shortfall needed to resume trading. Your protected reserve and gas allowance are included. Review the transfer, then confirm it in your wallet.",
      label: "Review funding",
      action: "fund",
    };
  if (s.wallet.paused)
    return {
      step: 3,
      title: "Enable execution",
      text: "Your balance and limits are ready. Unpause the wallet, then select Start agent.",
      label: "Unpause wallet",
      action: "resume-wallet",
    };
  if (s.health.status !== "ready")
    return {
      step: 3,
      title: "Waiting for service readiness",
      text: explainBlocker(s.health.blockers?.[0]),
      label: "Check readiness",
      action: "check",
    };
  if (s.status === "active")
    return {
      step: 3,
      title: "Agent is running",
      text: "Your agent discovers tokens automatically and waits for your strategy rules to match. Starting does not mean an immediate purchase.",
    };
  return {
    step: 3,
    title: "Ready to start",
    text: "Permissions and balance are verified. The server will check readiness again before activation.",
    label: "Start agent",
    action: "activate",
  };
}
