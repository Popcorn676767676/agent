import { ELYSIUM_CHAIN_ID, ELYSIUM_EXPLORER } from "../shared/network";
import {
  correctSetting,
  displaySetting,
  strategySettingEditable,
  type EditableStrategyField,
} from "../shared/editable-settings";
import { Landing } from "./Landing";
import { AVATAR_ART, brandDecision, PLAN_LABELS } from "./brand";
import { OwnerAccess } from "./OwnerAccess";
import { hasStudioAccess, STUDIO_ACCESS_ERROR } from "../shared/studio-access";
import { readNavigation, saveNavigation } from "./navigation";
import {
  CURRENT_WALLET_VERSION,
  walletExecutionProblem,
} from "../shared/wallet-version";
import { suggestSetupSettings } from "../shared/setup-settings";
import { isRecovering } from "../shared/recovery-state";
import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  ArrowUpRight,
  ArrowRight,
  Plus,
  Check,
  ChevronRight,
  ChevronDown,
  Wallet,
  ShieldCheck,
  SlidersHorizontal,
  Layers,
  Clock,
  Activity,
  ArrowDownToLine,
  Pause,
  Play,
  Lock,
  ExternalLink,
  X,
  TrendingUp,
  Zap,
  Leaf,
  Rocket,
  Bird,
  Info,
  RotateCcw,
  Copy,
  AlertCircle,
  Pencil,
  Menu,
} from "lucide-react";
import {
  formatEther,
  parseEther,
  parseUnits,
  toHex,
  isAddress,
  type Hex,
} from "viem";
import {
  DEFAULT_CONFIG,
  strategyExitLimits,
  PLAN_NAMES,
  agentInput,
  type StrategyConfig,
  type Profile,
  type Agent,
  type Plan,
} from "../shared/config";
import { AgentSetup } from "./AgentSetup";
import { explainBlocker, type SetupAction } from "./setup-flow";
import { ensureElysiumNetwork, type WalletProvider } from "./wallet-network";
import { waitForOwnerConfirmation } from "./owner-confirmation";
declare global {
  interface Window {
    ethereum?: WalletProvider;
  }
}
const icons: Record<Plan, typeof Bird> = {
  "Early Bird": Bird,
  "Trend Rider": TrendingUp,
  "Quick Flip": Zap,
  "Dip Hunter": Leaf,
  "Launch Rider": Rocket,
};
let csrf = "";
async function api(
  path: string,
  method = "GET",
  body?: unknown,
  requestKey?: string,
) {
  const r = await fetch(`/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(requestKey ? { "x-idempotency-key": requestKey } : {}),
      ...(csrf ? { "x-csrf-token": csrf } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) {
    if (r.status === 401 || data.code === "STUDIO_ACCESS_REQUIRED")
      window.dispatchEvent(new Event("loopi-access-lost"));
    throw new Error(data.error || "Request failed");
  }
  return data;
}
const money = (v: string | null | undefined) =>
  v === null || v === undefined ? "—" : `${formatEther(BigInt(v))} HYPE`;
const short = (s: string) => s.slice(0, 6) + "…" + s.slice(-4);
function Avatar({
  kind = "lavender",
  className = "",
}: {
  kind?: Profile["avatar"];
  className?: string;
}) {
  return (
    <img
      className={`avatar ${kind.startsWith("data:") ? "custom" : kind} ${className}`}
      src={
        kind.startsWith("data:")
          ? kind
          : `/assets/runloom/${AVATAR_ART[kind as keyof typeof AVATAR_ART].asset}`
      }
      alt={
        kind.startsWith("data:")
          ? "Custom agent avatar"
          : `${AVATAR_ART[kind as keyof typeof AVATAR_ART].label} Shuttle`
      }
    />
  );
}
function Badge({
  children,
  tone = "",
}: {
  children: ReactNode;
  tone?: string;
}) {
  return (
    <span className={`badge ${tone}`}>
      <i />
      {children}
    </span>
  );
}
function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = old;
    };
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-title">
        <h2>{title}</h2>
        <button
          className="icon-button"
          onClick={onClose}
          aria-label="Close dialog"
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
const fieldLabel = (k: string) =>
  (
    ({
      orderWei: "Amount per purchase (HYPE)",
      budgetWei: "Total budget (HYPE)",
      maxDailyTrades: "Transactions per day (buys + sells)",
      minLiquidityWei: "Minimum market liquidity (HYPE)",
      maxDailySpendWei: "Daily spending limit (HYPE)",
      maxDailyLossWei: "Daily loss limit (HYPE)",
    }) as Record<string, string>
  )[k] ||
  k
    .replace(/Wei$/, " (HYPE)")
    .replace(/Bps$/, " (basis points)")
    .replace(/Sec$/, " (seconds)")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
function ReviewSetting({
  field,
  config,
  onUpdate,
  onEdit,
}: {
  field: EditableStrategyField;
  config: StrategyConfig;
  onUpdate: (next: StrategyConfig) => void;
  onEdit: () => void;
}) {
  const [raw, setRaw] = useState(displaySetting(field, config[field]));
  const [message, setMessage] = useState("");
  useEffect(
    () => setRaw(displaySetting(field, config[field])),
    [config[field]],
  );
  const label =
    field === "cooldownSec"
      ? "Wait before next entry (minutes)"
      : fieldLabel(field).replace("(basis points)", "(%)");
  return (
    <label className="field">
      <span>{label}</span>
      <input
        aria-label={label}
        inputMode="decimal"
        value={raw}
        onChange={(event) => {
          setRaw(event.target.value);
          setMessage("");
          onEdit();
        }}
        onBlur={() => {
          const result = correctSetting(field, raw, config);
          setRaw(result.display);
          setMessage(
            result.corrected
              ? "Invalid value corrected to " + result.display + "."
              : "",
          );
          if (result.value !== config[field])
            onUpdate({ ...config, [field]: result.value });
        }}
      />
      {message && <small role="status">{message}</small>}
    </label>
  );
}
function ConfigField({
  field,
  config,
  setConfig,
}: {
  field: keyof StrategyConfig;
  config: StrategyConfig;
  setConfig: (c: StrategyConfig) => void;
}) {
  const isWei = field.endsWith("Wei");
  const [inputNote, setInputNote] = useState("");
  const [raw, setRaw] = useState(
    isWei ? formatEther(BigInt(config[field])) : String(config[field]),
  );
  useEffect(
    () =>
      setRaw(
        isWei ? formatEther(BigInt(config[field])) : String(config[field]),
      ),
    [config[field]],
  );
  return (
    <label className="field">
      <span>{fieldLabel(field)}</span>
      <input
        inputMode="decimal"
        type="text"
        value={raw}
        onChange={(e) => {
          setRaw(e.target.value);
          setInputNote("");
          try {
            if (!/^-?\d+(?:[.,]\d{0,18})?$/.test(e.target.value))
              throw new Error("number");
            const value = isWei
              ? parseEther(e.target.value.replace(",", ".")).toString()
              : Number(e.target.value.replace(",", "."));
            if (
              e.target.value !== "" &&
              (!isWei && !Number.isFinite(value as number) ? false : true)
            )
              setConfig({ ...config, [field]: value });
          } catch {
            setInputNote(
              "Enter a number. The last valid value will be restored when you leave this field.",
            );
          }
        }}
        onBlur={() =>
          setRaw(
            isWei ? formatEther(BigInt(config[field])) : String(config[field]),
          )
        }
      />
      {inputNote && <small role="status">{inputNote}</small>}
    </label>
  );
}
export function App({ ownerAccess = false }: { ownerAccess?: boolean } = {}) {
  const [checkingAccess, setCheckingAccess] = useState(ownerAccess);
  const [savedNavigation] = useState(readNavigation);
  const [page, setPage] = useState<string>(savedNavigation.page),
    [owner, setOwner] = useState<string | null>(null),
    [agents, setAgents] = useState<Agent[]>([]),
    [showDeleted, setShowDeleted] = useState(false),
    [health, setHealth] = useState<any>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [profile, setProfile] = useState<Profile>({
      name: "Shuttle",
      description:
        "Scans Elysium markets and follows my trading rules.",
      avatar: "lavender",
    }),
    [config, setConfig] = useState<StrategyConfig>({ ...DEFAULT_CONFIG }),
    [editing, setEditing] = useState<Agent | null>(null),
    [detail, setDetail] = useState<any>(null),
    [modal, setModal] = useState<string | null>(null),
    [approved, setApproved] = useState(false),
    [preview, setPreview] = useState<any>(null),
    [amount, setAmount] = useState("0.01"),
    [asset, setAsset] = useState(""),
    [txHash, setTxHash] = useState(""),
    [marketToken, setMarketToken] = useState(""),
    [checkedMarket, setCheckedMarket] = useState<any>(null),
    [minBuy, setMinBuy] = useState("1"),
    [minSell, setMinSell] = useState("1"),
    [maxTokens, setMaxTokens] = useState("1000000000000000000000");
  const suggested = suggestSetupSettings(config);
  const lock = useRef(false);
  const withdrawingAll = useRef(false);
  const [transactionReturn, setTransactionReturn] = useState("wallet");
  const [managementDone, setManagementDone] = useState(false);
  const [walletStatus, setWalletStatus] = useState<any>(null);
  const [walletStatusError, setWalletStatusError] = useState("");
  const walletExecutionNotice =
    !walletStatusError &&
    walletStatus?.wallet &&
    detail?.agent.wallet &&
    walletStatus.wallet.toLowerCase() === detail.agent.wallet.toLowerCase() &&
    detail.agent.status !== "archived"
      ? walletExecutionProblem(walletStatus.walletVersion)
      : null;
  const [pendingOwnerTx, setPendingOwnerTx] = useState<{
    action: string;
    hash: string;
  } | null>(null);
  const [setupMessage, setSetupMessage] = useState("");
  const restoredNavigation = useRef(false);
  useEffect(() => {
    if (page !== savedNavigation.page) restoredNavigation.current = true;
    saveNavigation(
      page,
      page === "detail"
        ? detail?.agent.id || savedNavigation.agentId
        : page === "studio"
          ? editing?.id ||
            (!restoredNavigation.current ? savedNavigation.agentId : undefined)
          : undefined,
    );
  }, [page, detail?.agent.id, editing?.id, savedNavigation]);
  useEffect(() => {
    if (
      !owner ||
      restoredNavigation.current ||
      !savedNavigation.agentId ||
      page !== savedNavigation.page
    )
      return;
    let cancelled = false;
    api(`/agents/${savedNavigation.agentId}`)
      .then((next) => {
        if (cancelled || restoredNavigation.current) return;
        restoredNavigation.current = true;
        if (page === "detail") setDetail(next);
        else if (page === "studio") {
          setEditing(next.agent);
          setProfile(next.agent.profile);
          setConfig(next.agent.config);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [owner, page, savedNavigation]);
  const statusGeneration = useRef(0);
  const statusRequest = useRef<{
    key: string;
    controller: AbortController;
    promise: Promise<void>;
  } | null>(null);
  async function refreshWalletStatus(
    agentId = detail?.agent.id,
    token = marketToken,
    force = false,
  ) {
    if (!agentId) return;
    const key = agentId + ":" + token;
    if (!force && statusRequest.current?.key === key)
      return statusRequest.current.promise;
    statusRequest.current?.controller.abort();
    const controller = new AbortController();
    const generation = ++statusGeneration.current;
    setWalletStatusError("");
    const promise = (async () => {
      const timeout = setTimeout(() => controller.abort(), 30000);
      try {
        const response = await fetch(
          "/api/agents/" +
            agentId +
            "/wallet-status" +
            (isAddress(token) ? "?token=" + token : ""),
          { signal: controller.signal },
        );
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || "Wallet status unavailable");
        if (generation === statusGeneration.current) setWalletStatus(result);
      } catch {
        if (generation === statusGeneration.current) {
          setWalletStatus(null);
          setWalletStatusError(
            "Wallet status could not be verified. Please refresh status; do not repeat a confirmed transaction.",
          );
        }
      } finally {
        clearTimeout(timeout);
        if (generation === statusGeneration.current)
          statusRequest.current = null;
      }
    })();
    statusRequest.current = { key, controller, promise };
    return promise;
  }
  useEffect(() => {
    statusGeneration.current++;
    statusRequest.current?.controller.abort();
    statusRequest.current = null;
    setWalletStatus(null);
    setSetupMessage("");
    withdrawingAll.current = false;
    setManagementDone(false);
    setPendingOwnerTx(null);
    if (!detail?.agent.id) return;
    try {
      const stored = JSON.parse(
        localStorage.getItem(`loopi-owner-tx:${detail.agent.id}`) || "null",
      );
      if (stored?.action && /^0x[0-9a-fA-F]{64}$/.test(stored.hash))
        setPendingOwnerTx(stored);
    } catch {
      /* Ignore invalid local data; on-chain status remains authoritative. */
    }
  }, [detail?.agent.id]);
  useEffect(() => {
    if (!["wallet", "manage-wallet"].includes(modal || "") || !detail?.agent.id)
      return;
    const timer = setTimeout(() => void refreshWalletStatus(), 250);
    return () => {
      clearTimeout(timer);
    };
  }, [modal, detail?.agent.id, marketToken]);
  useEffect(() => {
    if (page !== "detail" || !detail?.agent.id) return;
    let cancelled = false,
      inFlight = false;
    const id = detail.agent.id;
    const timer = setInterval(async () => {
      if (inFlight || lock.current) return;
      inFlight = true;
      try {
        const next = await api(`/agents/${id}`);
        if (!cancelled) setDetail(next);
      } catch {
        /* Health reports outages; never submit from polling. */
      } finally {
        inFlight = false;
      }
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [page, detail?.agent.id]);
  useEffect(() => {
    if (!["wallet", "manage-wallet"].includes(modal || "") || !detail?.agent.id)
      return;
    let inFlight = false;
    const timer = setInterval(async () => {
      if (lock.current || inFlight) return;
      inFlight = true;
      try {
        await refreshWalletStatus();
      } finally {
        inFlight = false;
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [modal, detail?.agent.id, marketToken]);
  const walletVersion = useRef(0);
  const walletLogout = useRef<Promise<unknown>>(Promise.resolve());
  const createKey = useRef(crypto.randomUUID());
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const refresh = async () => {
    if (owner) setAgents(await api("/agents"));
    setHealth(await api("/health"));
  };
  useEffect(() => {
    let cancelled = false;
    const version = walletVersion.current;
    api("/session")
      .then(async (s) => {
        if (ownerAccess && s.studioAccess === true && window.ethereum) {
          const accounts = await window.ethereum.request({ method: "eth_accounts" });
          const chain = await window.ethereum.request({ method: "eth_chainId" });
          if (accounts[0]?.toLowerCase() !== s.owner?.toLowerCase() || Number(chain) !== ELYSIUM_CHAIN_ID)
            s = { owner: null, csrf: "", studioAccess: false };
        }
        if (cancelled || walletVersion.current !== version) return;
        setOwner(!ownerAccess || s.studioAccess === true && hasStudioAccess(s.owner) ? s.owner : null);
        csrf = s.csrf || "";
      })
      .catch(() => {
        if (!cancelled) setError(
          "The application service is unavailable. Start the API to continue.",
        );
      }).finally(() => { if (!cancelled) setCheckingAccess(false); });
    api("/health")
      .then(setHealth)
      .catch(() => {});
    return () => { cancelled = true; };
  }, [ownerAccess]);
  useEffect(() => {
    if (!ownerAccess || !owner) return;
    let cancelled = false;
    let inFlight = false;
    const check = async () => {
      if (inFlight || lock.current) return;
      inFlight = true;
      const version = walletVersion.current;
      try {
        const session = await api("/session");
        if (!cancelled && version === walletVersion.current &&
          (session.studioAccess !== true || session.owner?.toLowerCase() !== owner.toLowerCase()))
          window.dispatchEvent(new Event("loopi-access-lost"));
      } catch {
        if (!cancelled && version === walletVersion.current)
          window.dispatchEvent(new Event("loopi-access-lost"));
      } finally { inFlight = false; }
    };
    const interval = setInterval(check, 15000);
    window.addEventListener("focus", check);
    return () => { cancelled = true; clearInterval(interval); window.removeEventListener("focus", check); };
  }, [ownerAccess, owner]);
  useEffect(() => {
    if (health?.deployment === "studio-only") return;
    const timer = setInterval(
      () =>
        api("/health")
          .then(setHealth)
          .catch(() =>
            setHealth({
              status: "offline",
              blockers: ["Application service is unavailable"],
            }),
          ),
      15000,
    );
    return () => clearInterval(timer);
  }, [health?.deployment]);
  useEffect(() => {
    if (owner)
      api("/agents")
        .then(setAgents)
        .catch((e) => setError(e.message));
    else setAgents([]);
  }, [owner]);
  useEffect(() => {
    const clearAccess = () => {
      walletVersion.current++;
      setOwner(null);
      csrf = "";
      setDetail(null);
      setModal(null);
      setAgents([]);
      setPage("studio");
    };
    const onChange = () => {
      walletLogout.current = api("/auth/logout", "POST").catch(() => {});
      clearAccess();
      setNotice(
        "Wallet changed or disconnected. Authenticate again to continue.",
      );
    };
    const onAccessLost = () => {
      if (!ownerAccess) return;
      clearAccess();
      setNotice("Your session ended. Connect your wallet to continue.");
    };
    window.addEventListener("loopi-access-lost", onAccessLost);
    window.ethereum?.on?.("accountsChanged", onChange);
    window.ethereum?.on?.("chainChanged", onChange);
    return () => {
      window.removeEventListener("loopi-access-lost", onAccessLost);
      window.ethereum?.removeListener?.("accountsChanged", onChange);
      window.ethereum?.removeListener?.("chainChanged", onChange);
    };
  }, [ownerAccess]);
  async function connect() {
    await run(async () => {
      const currentHealth = health || (await api("/health"));
      if (currentHealth.deployment === "studio-only")
        throw new Error(
          "Wallet sign-in is not available on this deployment. You can configure your agent and save a draft in this browser.",
        );
      const p = window.ethereum;
      if (!p)
        throw new Error(
          "No browser wallet found. Install or enable an Ethereum wallet, then reconnect. Your draft is still here.",
        );
      let accounts = await p.request({ method: "eth_requestAccounts" });
      if (!accounts[0]) throw new Error("Wallet connection was cancelled");
      if (ownerAccess && !hasStudioAccess(accounts[0])) throw new Error(STUDIO_ACCESS_ERROR);
      await ensureElysiumNetwork(p);
      // A chainChanged event invalidates the old session. Finish that logout
      // before issuing a new session, and use the wallet's current account.
      await walletLogout.current;
      accounts = await p.request({ method: "eth_accounts" });
      if (!accounts[0])
        throw new Error("Wallet disconnected. Connect again to continue.");
      if (ownerAccess && !hasStudioAccess(accounts[0])) throw new Error(STUDIO_ACCESS_ERROR);
      const version = walletVersion.current;
      const c = await api("/auth/challenge", "POST", {
        address: accounts[0],
        chainId: ELYSIUM_CHAIN_ID,
      });
      const signature = await p.request({
        method: "personal_sign",
        params: [toHex(c.message), accounts[0]],
      });
      const currentAccounts = await p.request({ method: "eth_accounts" });
      if (
        walletVersion.current !== version ||
        Number(await p.request({ method: "eth_chainId" })) !== ELYSIUM_CHAIN_ID ||
        currentAccounts[0]?.toLowerCase() !== accounts[0].toLowerCase()
      )
        throw new Error(
          "Wallet changed during sign-in. Connect again to continue.",
        );
      const s = await api("/auth/verify", "POST", {
        nonce: c.nonce,
        signature,
      });
      if (walletVersion.current !== version) {
        csrf = s.csrf;
        await api("/auth/logout", "POST");
        csrf = "";
        throw new Error(
          "Wallet changed during sign-in. Connect again to continue.",
        );
      }
      if (ownerAccess && (s.studioAccess !== true || !hasStudioAccess(s.owner)))
        throw new Error(STUDIO_ACCESS_ERROR);
      setOwner(s.owner);
      csrf = s.csrf;
      setNotice("Wallet authenticated. No trading permissions were granted.");
    });
  }
  async function openAgent(a: Agent) {
    await run(async () => {
      setDetail(await api(`/agents/${a.id}`));
      setPage("detail");
    });
  }
  async function save() {
    if (suggested.changes.length) return;
    if (!owner) {
      setModal(null);
      await connect();
      return;
    }
    await run(async () => {
      const a = await api(
        editing ? `/agents/${editing.id}` : "/agents",
        editing ? "PUT" : "POST",
        { profile, config, ...(editing ? { version: editing.version } : {}) },
        createKey.current,
      );
      setModal(null);
      setApproved(false);
      setEditing(null);
      setAgents(await api("/agents"));
      setDetail(await api(`/agents/${a.id}`));
      setPage("detail");
      setModal("wallet");
      setNotice("Settings saved. Continue with the setup steps.");
    });
  }
  async function action(action: string) {
    await run(async () => {
      const r = await api(`/agents/${detail.agent.id}/action`, "POST", {
        action,
      });
      setDetail(await api(`/agents/${detail.agent.id}`));
      if (r.note) setNotice(r.note);
      await refresh();
    });
  }
  async function deleteAgent() {
    await run(async () => {
      const id = detail.agent.id;
      const current = await api(`/agents/${id}`);
      if (current.agent.status === "active")
        await api(`/agents/${id}/action`, "POST", { action: "pause" });
      await api(`/agents/${id}/action`, "POST", { action: "archive" });
      setAgents(await api("/agents"));
      setModal(null);
      setShowDeleted(false);
      setDetail(null);
      nav("agents");
      setNotice(
        "Agent deleted. Its wallet and history remain accessible under Deleted agents.",
      );
    });
  }
  async function makePreview(action: string, fundingAmount?: string) {
    withdrawingAll.current = false;
    if (
      ["create-wallet", "policy"].includes(action) &&
      suggestSetupSettings(detail.agent.config).changes.length
    ) {
      setEditing(detail.agent);
      setProfile(detail.agent.profile);
      setConfig(detail.agent.config);
      setError("");
      setApproved(false);
      setModal("review");
      return;
    }
    await run(async () => {
      if (
        pendingOwnerTx ||
        localStorage.getItem(`loopi-owner-tx:${detail.agent.id}`)
      )
        throw new Error(
          "A transaction is awaiting confirmation. Use Check confirmation before sending another.",
        );
      if (action === "allow-market" && !isAddress(marketToken))
        throw new Error(
          "Enter the token contract address, then check the token before reviewing permission.",
        );
      if (
        action === "create-wallet" &&
        localStorage.getItem(`loopi-wallet-creation:${detail.agent.id}`)
      )
        throw new Error(
          "Wallet creation has already been submitted. Use Check confirmation instead of sending again.",
        );
      const p = await api(`/agents/${detail.agent.id}/preview`, "POST", {
        action,
        ...(["fund", "withdraw"].includes(action)
          ? {
              amount:
                asset && action === "withdraw"
                  ? amount
                  : parseEther(fundingAmount ?? amount).toString(),
              ...(asset && action === "withdraw" ? { asset } : {}),
            }
          : {}),
        ...(action === "policy"
          ? { expiry: Math.floor(Date.now() / 1000) + 7 * 86400 }
          : {}),
        ...(action === "allow-market"
          ? { token: marketToken, minBuy, minSell, maxTokens }
          : {}),
      });
      setTransactionReturn(
        modal === "manage-wallet" ? "manage-wallet" : "wallet",
      );
      setManagementDone(false);
      setPreview(p);
      setSetupMessage("");
      setModal("transaction");
    });
  }
  async function simpleSetupAction(next: SetupAction) {
    if (next === "legacy") {
      setModal("manage-wallet");
    } else if (next === "check") {
      await run(async () => {
        if (pendingOwnerTx) await confirmOwnerTx(pendingOwnerTx);
        await refreshWalletStatus();
        await refresh();
        setDetail(await api(`/agents/${detail.agent.id}`));
      });
    } else if (next === "activate") await action("activate");
    else if (next === "fund")
      await makePreview(
        "fund",
        formatEther(BigInt(walletStatus.fundingShortfall)),
      );
    else await makePreview(next);
  }
  async function createAutomaticVersion() {
    await run(async () => {
      const keyName = `loopi-auto-version:${detail.agent.id}:${detail.agent.version}`;
      const key = localStorage.getItem(keyName) || crypto.randomUUID();
      localStorage.setItem(keyName, key);
      const a = await api(
        `/agents/${detail.agent.id}/automatic-version`,
        "POST",
        {},
        key,
      );
      setDetail(await api(`/agents/${a.id}`));
      setAgents(await api("/agents"));
      setTxHash("");
      setMarketToken("");
      setCheckedMarket(null);
      setModal("wallet");
      setNotice(
        "New agent created with the same strategy. Withdraw funds from your previous wallet before funding this one. The previous agent remains available in My agents.",
      );
    });
  }
  async function prepareWithdrawAll() {
    if (localStorage.getItem("loopi-owner-tx:" + detail.agent.id))
      throw new Error("Check the pending transaction before withdrawing.");
    const latest = await api("/agents/" + detail.agent.id);
    if (latest.agent.status === "active")
      await api("/agents/" + detail.agent.id + "/action", "POST", {
        action: "pause",
      });
    setDetail(await api("/agents/" + detail.agent.id));
    const status = await api("/agents/" + detail.agent.id + "/wallet-status");
    if (!status.wallet) throw new Error("No agent wallet is available.");
    if (BigInt(status.withdrawableETH ?? status.balance) === 0n) {
      withdrawingAll.current = false;
      setManagementDone(true);
      setSetupMessage("No HYPE remains in this wallet.");
      return;
    }
    const p = await api(
      "/agents/" + detail.agent.id + "/preview",
      "POST",
      status.paused
        ? { action: "withdraw", withdrawAll: true }
        : { action: "pause-wallet" },
    );
    setTransactionReturn("manage-wallet");
    setManagementDone(false);
    setPreview(p);
    setModal("transaction");
  }
  async function withdrawAll() {
    await run(async () => {
      withdrawingAll.current = true;
      await prepareWithdrawAll();
    });
  }
  async function sendPreview() {
    await run(async () => {
      if (!window.ethereum) throw new Error("Reconnect your wallet");
      if (
        Number(await window.ethereum.request({ method: "eth_chainId" })) !==
        ELYSIUM_CHAIN_ID ||
        preview.chainId !== ELYSIUM_CHAIN_ID
      )
        throw new Error("Wrong network");
      const accounts = await window.ethereum.request({
        method: "eth_accounts",
      });
      if (accounts[0]?.toLowerCase() !== owner)
        throw new Error("Wallet account changed");
      if (!preview.fee || Date.now() >= preview.fee.expiresAt) {
        if (preview.request)
          setPreview(
            await api(
              `/agents/${detail.agent.id}/preview`,
              "POST",
              preview.request,
            ),
          );
        throw new Error(
          "Fee estimate expired. Review the refreshed estimate before continuing.",
        );
      }
      const hash = await window.ethereum.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: preview.from,
            ...(preview.to ? { to: preview.to } : {}),
            data: preview.data,
            value: preview.value,
            gas: preview.fee.gas,
            gasPrice: preview.fee.gasPrice,
          },
        ],
      });
      const pending = {
        action: preview.action as string,
        hash: hash as string,
      };
      localStorage.setItem(
        `loopi-owner-tx:${detail.agent.id}`,
        JSON.stringify(pending),
      );
      setPendingOwnerTx(pending);
      if (preview.action === "create-wallet") {
        setTxHash(hash);
        localStorage.setItem(`loopi-wallet-creation:${detail.agent.id}`, hash);
      }
      setNotice("");
      setModal(transactionReturn);
      setPreview(null);
      await confirmOwnerTx(pending);
    });
  }
  async function confirmOwnerTx(pending: { action: string; hash: string }) {
    if (!window.ethereum)
      throw new Error("Reconnect your wallet to check confirmation");
    setSetupMessage(
      "Transaction submitted. Waiting for 12 confirmations; do not send it again.",
    );
    try {
      await waitForOwnerConfirmation(window.ethereum, pending.hash);
    } catch (e) {
      if (e instanceof Error && e.message.includes("Transaction reverted")) {
        withdrawingAll.current = false;
        localStorage.removeItem(`loopi-owner-tx:${detail.agent.id}`);
        if (pending.action === "create-wallet")
          localStorage.removeItem(`loopi-wallet-creation:${detail.agent.id}`);
        setPendingOwnerTx(null);
        setSetupMessage("");
      } else
        setSetupMessage(
          "Confirmation is not yet verified. Check the saved transaction below; do not resend.",
        );
      throw e;
    }
    if (pending.action === "create-wallet")
      await attachCreatedWallet(pending.hash);
    localStorage.removeItem(`loopi-owner-tx:${detail.agent.id}`);
    setPendingOwnerTx(null);
    setNotice("Transaction confirmed.");
    setSetupMessage(
      `${({ policy: "Spending limits", "allow-market": "Token permission", fund: "Funding", "resume-wallet": "Wallet unpause", "pause-wallet": "Wallet pause", revoke: "Revocation", withdraw: "Withdrawal", "create-wallet": "Wallet creation" } as Record<string, string>)[pending.action] || "Transaction"} confirmed.`,
    );
    await refreshWalletStatus(detail.agent.id, marketToken, true);
    setDetail(await api("/agents/" + detail.agent.id));
    if (["pause-wallet", "withdraw", "revoke"].includes(pending.action)) {
      setModal("manage-wallet");
      setManagementDone(true);
    }
    if (pending.action === "withdraw") withdrawingAll.current = false;
    if (pending.action === "pause-wallet" && withdrawingAll.current)
      await prepareWithdrawAll();
  }
  async function attachCreatedWallet(hash: string) {
    await api(`/agents/${detail.agent.id}/attach-wallet`, "POST", { hash });
    localStorage.removeItem(`loopi-wallet-creation:${detail.agent.id}`);
    setDetail(await api(`/agents/${detail.agent.id}`));
    setNotice(
      "Agent wallet created and verified. Check its approved limits and funding below before activation.",
    );
  }
  function newAgent() {
    restoredNavigation.current = true;
    createKey.current = crypto.randomUUID();
    setEditing(null);
    setApproved(false);
    setError("");
    setNotice("");
    setModal(null);
    setProfile({
      name: "Shuttle",
      description:
        "Scans Elysium markets and follows my trading rules.",
      avatar: "lavender",
    });
    setConfig({ ...DEFAULT_CONFIG });
    setPage("studio");
  }
  const nav = (target: string) => {
    setPage(target);
    setError("");
  };
  const currentAgentCount = agents.filter(
    (a) => a.status !== "archived",
  ).length;
  if (ownerAccess && !owner)
    return <OwnerAccess busy={busy} checking={checkingAccess} error={error} notice={notice} connect={connect} />;
  return (
    <div
      data-theme="light"
      className={`app-shell ${page === "studio" ? "studio-screen" : ""}`}
    >
      {import.meta.env.DEV && (
        <div className="preview-notice">
          Local Runloom preview ·{" "}
          <a href="/setup-preview">
            Preview setup without connecting a wallet →
          </a>
        </div>
      )}
      <header>
        <div className="brand-lockup">
        <button
          className="brand"
          aria-label="Runloom home"
          onClick={() => nav("home")}
        >
          <img className="runloom-mark" src="/assets/runloom/mark.svg" alt="" />
          <span>runloom</span>
        </button>
        </div>
        <nav aria-label="Main navigation">
          <button
            className={page === "home" ? "current" : ""}
            onClick={() => nav("home")}
          >
            Home
          </button>
          <button
            className={page === "studio" ? "current" : ""}
            onClick={newAgent}
          >
            Agent studio
          </button>
          <button
            className={page === "agents" ? "current" : ""}
            onClick={() => nav("agents")}
          >
            My agents
            {currentAgentCount > 0 && <small>{currentAgentCount}</small>}
          </button>
        </nav>
        <div className="header-actions">
          <button
            className="wallet-button"
            disabled={busy}
            onClick={owner ? () => setModal("account") : connect}
          >
            <Wallet size={16} />
            {owner ? short(owner) : "Connect wallet"}
            <span className="connection-dot" />
          </button>
        </div>
      </header>
      <main>
        {health?.deployment === "cloud-studio" && (
          <div role="status" className="alert notice">
            <ShieldCheck size={18} />
            <span>
              <strong>Wallet sign-in and cloud saving are available.</strong>{" "}
              Creating a funded trading wallet and running live agents require
              the execution services shown under Live readiness.
            </span>
          </div>
        )}
        {health?.deployment === "studio-only" && (
          <div role="status" className="alert notice">
            <Info size={18} />
            <span>
              <strong>Studio preview.</strong> Configure your agent and save a
              draft in this browser. Wallet sign-in, cloud saving and trading
              are not connected.
            </span>
          </div>
        )}
        {error && (
          <div role="alert" className="alert error">
            <AlertCircle size={18} />
            <span>{error}</span>
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}
        {notice && (
          <div role="status" className="alert notice">
            <Info size={18} />
            <span>{notice}</span>
            <button
              aria-label="Dismiss notification"
              onClick={() => setNotice("")}
            >
              <X size={16} />
            </button>
          </div>
        )}
        {page === "home" && (
          <Landing
            onCreate={(plan) => {
              newAgent();
              if (plan) setConfig({ ...DEFAULT_CONFIG, plan });
              window.scrollTo({ top: 0, behavior: "instant" });
            }}
          />
        )}
        {page === "studio" && (
          <>
            <section className="studio">
              <div className="studio-top">
                <span className="eyebrow">
                  AGENT STUDIO{" "}
                  <span className="muted">
                    {editing ? "/ EDIT AGENT" : ""}
                  </span>
                </span>
                <div className="steps">
                  <span className="active">
                    <b>1</b> Create
                  </span>
                  <i />
                  <span>
                    <b>2</b> Review
                  </span>
                  <i />
                  <span>
                    <b>3</b> Authorize
                  </span>
                </div>
                <button
                  className="text-button"
                  onClick={() => {
                    localStorage.setItem(
                      "loopi-draft",
                      JSON.stringify({ profile, config }),
                    );
                    setNotice(
                      "Draft saved on this browser. It is not an authorized or running agent.",
                    );
                  }}
                >
                  Save draft <ArrowDownToLine size={13} />
                </button>
              </div>
              <div className="studio-grid">
                <section className="identity panel">
                  <div className="section-label">
                    PROFILE
                  </div>
                  <div className="portrait">
                    <Avatar kind={profile.avatar} />
                    <button
                      className="portrait-edit"
                      aria-label="Choose avatar"
                      onClick={() => setModal("avatars")}
                    >
                      <Pencil size={15} />
                    </button>
                  </div>
                  <label className="name-field">
                    <span className="sr-only">Agent name</span>
                    <input
                      aria-label="Agent name"
                      maxLength={40}
                      value={profile.name}
                      onChange={(e) =>
                        setProfile({ ...profile, name: e.target.value })
                      }
                    />
                    <Pencil size={14} />
                  </label>
                  <label className="field description">
                    <span>
                      Personality & description <Info size={12} />
                    </span>
                    <textarea
                      maxLength={500}
                      rows={3}
                      value={profile.description}
                      onChange={(e) =>
                        setProfile({ ...profile, description: e.target.value })
                      }
                    />
                  </label>
                </section>
                <section className="configuration panel">
                  <div className="section-label">
                    TRADING PLAN
                  </div>
                  <div
                    className="plan-grid"
                    role="radiogroup"
                    aria-label="Trading plan"
                  >
                    {PLAN_NAMES.map((plan, i) => {
                      const Icon = icons[plan];
                      const comingSoon =
                        plan !== "Early Bird" &&
                        plan !== "Trend Rider" &&
                        plan !== "Quick Flip";
                      return (
                        <button
                          key={plan}
                          className={`plan ${config.plan === plan ? "selected" : ""} ${i === 4 ? "wide" : ""}`}
                          role="radio"
                          disabled={comingSoon}
                          aria-disabled={comingSoon}
                          aria-checked={config.plan === plan}
                          onClick={() => setConfig({ ...config, plan })}
                        >
                          <div className="plan-icon">
                            <Icon size={20} />
                          </div>
                          <div>
                            <strong>{PLAN_LABELS[plan]}</strong>
                            <p>
                              {comingSoon ? "Coming soon" :
                                [
                                  "Fresh launches. Thoughtful entries.",
                                  "Momentum with a measured exit.",
                                  "Short trades. Every cost counted.",
                                ][i]
                              }
                            </p>
                          </div>
                          <span className="radio-mark" />
                        </button>
                      );
                    })}
                  </div>
                  <div className="config-divider" />
                  <div className="section-label">YOUR LIMITS </div>
                  <div className="primary-fields">
                    <ConfigField
                      field="orderWei"
                      config={config}
                      setConfig={setConfig}
                    />
                    <ConfigField
                      field="budgetWei"
                      config={config}
                      setConfig={setConfig}
                    />
                  </div>
                  <div className="primary-fields">
                    <ConfigField
                      field="maxDailyTrades"
                      config={config}
                      setConfig={setConfig}
                    />
                    {config.plan !== "Early Bird" && (
                      <ConfigField
                        field="minLiquidityWei"
                        config={config}
                        setConfig={setConfig}
                      />
                    )}
                  </div>
                </section>
                <aside className="review panel">
                  <div className="review-heading">
                    <span className="section-label">
                      PLAN SUMMARY
                    </span>
                    <ShieldCheck size={18} />
                  </div>
                  <h2>
                    Here’s what
                    <br />
                    you’re setting up.
                  </h2>
                  <p className="summary-intro">
                    Explicit settings. No guesswork.
                  </p>
                  <div className="summary-list">
                    <Summary
                      icon={(() => {
                        const Icon = icons[config.plan];
                        return <Icon />;
                      })()}
                      title={PLAN_LABELS[config.plan]}
                      description="Deterministic strategy"
                    />
                    <Summary
                      icon={<Wallet />}
                      title={money(config.orderWei)}
                      description="Maximum per entry"
                    />
                    <Summary
                      icon={<Layers />}
                      title={`${config.reserveBps / 100}% in reserve`}
                      description={`${config.maxPositions} open positions maximum`}
                    />
                    <Summary
                      icon={<ShieldCheck />}
                      title={`${config.maxSlippageBps / 100}% slippage limit`}
                      description={`${config.maxDailyTrades} transactions per day maximum`}
                    />
                  </div>
                  <div className="review-bottom">
                    <p>
                      <Info size={13} /> Presets are uncalibrated examples.
                      <br />
                      Choose your budget and review the permission before
                      signing.
                    </p>
                    <button
                      className="primary"
                      disabled={busy || !profile.name.trim()}
                      onClick={() => {
                        setApproved(false);
                        setModal("review");
                      }}
                    >
                      Review my agent <ArrowRight size={18} />
                    </button>
                    <span className="no-funds">
                      <Lock size={11} /> No funds move at this step
                    </span>
                  </div>
                </aside>
              </div>
              <div className="studio-mobile-action">
                <button
                  className="primary"
                  disabled={busy || !profile.name.trim()}
                  onClick={() => {
                    setApproved(false);
                    setModal("review");
                  }}
                >
                  Review my agent <ArrowRight size={18} />
                </button>
              </div>
            </section>
          </>
        )}
        {page === "agents" && (
          <section className="page-content agents-page">
            <PageHead
              eyebrow="YOUR PERSONAL TRADING DESK"
              title="Meet your agents."
              text="Every personality. Every rule. All in one place."
              action={
                <button className="primary" onClick={newAgent}>
                  <Plus size={17} /> Create agent
                </button>
              }
            />
            {owner && (
              <button
                className="text-button"
                onClick={() => setShowDeleted(!showDeleted)}
              >
                {showDeleted
                  ? "Back to my agents"
                  : `Deleted agents (${agents.filter((a) => a.status === "archived").length})`}
              </button>
            )}
            {!owner ? (
              <Empty
                title="Your agents belong to you."
                text="Connect and authenticate your wallet to see your saved agents."
                action={
                  <button className="primary" onClick={connect}>
                    Connect wallet <ArrowRight size={16} />
                  </button>
                }
              />
            ) : !agents.some(
                (a) => (a.status === "archived") === showDeleted,
              ) ? (
              <Empty
                title={
                  showDeleted
                    ? "No deleted agents."
                    : "A little personality starts here."
                }
                text={
                  showDeleted
                    ? "Deleted agents remain accessible here for wallet withdrawals and history."
                    : "Create your first agent, choose a strategy and make the rules yours."
                }
                action={
                  <button className="primary" onClick={newAgent}>
                    Create your first agent <Plus size={16} />
                  </button>
                }
              />
            ) : (
              <div className="agent-grid">
                {agents
                  .filter((a) => (a.status === "archived") === showDeleted)
                  .map((a) => (
                    <button
                      key={a.id}
                      className="agent-card panel"
                      onClick={() => openAgent(a)}
                    >
                      <div className="agent-card-top">
                        <Avatar kind={a.profile.avatar} />
                        <Badge>
                          {isRecovering(a.status, a.error)
                            ? "Recovering"
                            : a.status}
                        </Badge>
                      </div>
                      <h2>{a.profile.name}</h2>
                      <span className="muted">{PLAN_LABELS[a.config.plan]}</span>
                      <p>{a.profile.description}</p>
                      <div className="agent-card-bottom">
                        <span>Settings v{a.version}</span>
                        <ArrowUpRight size={19} />
                      </div>
                    </button>
                  ))}
              </div>
            )}
          </section>
        )}
        {page === "detail" && !detail && (
          <section className="card">
            <h1>Your agent</h1>
            <p>
              {owner
                ? "Loading agent details…"
                : "Connect your wallet to view this agent."}
            </p>
            {owner && error && savedNavigation.agentId && (
              <button
                onClick={() =>
                  openAgent({ id: savedNavigation.agentId } as Agent)
                }
              >
                Retry loading agent
              </button>
            )}
          </section>
        )}
        {page === "detail" && detail && (
          <section className="page-content">
            <button className="text-button back" onClick={() => nav("agents")}>
              ← My agents
            </button>
            <div className="detail-head">
              <Avatar kind={detail.agent.profile.avatar} />
              <div>
                <div className="eyebrow">
                  YOUR AGENT / SETTINGS V{detail.agent.version}
                </div>
                <h1>{detail.agent.profile.name}</h1>
                <p>
                  {PLAN_LABELS[detail.agent.config.plan as Plan]} ·{" "}
                  {detail.agent.profile.description}
                </p>
              </div>
              <Badge
                tone={
                  !walletExecutionNotice &&
                  detail.agent.status === "active" &&
                  health?.status === "ready"
                    ? "good"
                    : ""
                }
              >
                {walletExecutionNotice
                  ? "Wallet replacement required"
                  : isRecovering(detail.agent.status, detail.agent.error)
                    ? "Recovering"
                    : detail.agent.status === "active" &&
                        health?.status !== "ready"
                      ? "Waiting for service readiness"
                      : detail.agent.status}
              </Badge>
            </div>
            {(detail.agent.error || walletExecutionNotice) && (
              <div
                role="status"
                className={`alert ${!walletExecutionNotice && isRecovering(detail.agent.status, detail.agent.error) ? "notice" : "error"}`}
              >
                <AlertCircle size={18} />
                <div>
                  {walletExecutionNotice ||
                    (isRecovering(detail.agent.status, detail.agent.error)
                      ? "Recovering automatically. Trading is paused while data and transactions are verified; no restart is needed. Position exits may be delayed during the pause."
                      : explainBlocker(detail.agent.error))}
                  <details>
                    <summary>Technical details</summary>
                    {detail.agent.error}
                  </details>
                </div>
              </div>
            )}
            <div className="detail-actions">
              <button
                className="primary"
                disabled={
                  busy ||
                  isRecovering(detail.agent.status, detail.agent.error) ||
                  detail.agent.status === "archived" ||
                  detail.agent.status === "active"
                }
                onClick={() => setModal("wallet")}
              >
                <Play size={16} /> Start agent
              </button>
              <button disabled={busy} onClick={() => action("pause")}>
                <Pause size={16} /> Pause scheduling
              </button>
              <button
                onClick={() => {
                  setEditing(detail.agent);
                  setProfile(detail.agent.profile);
                  setConfig(detail.agent.config);
                  nav("studio");
                }}
                disabled={
                  detail.agent.status === "active" ||
                  detail.agent.status === "archived"
                }
              >
                <SlidersHorizontal size={16} /> Edit settings
              </button>
              <button onClick={() => setModal("manage-wallet")}>
                <Wallet size={16} /> Manage wallet
              </button>
              {detail.agent.status !== "archived" && (
                <button
                  disabled={busy}
                  onClick={() => setModal("delete-agent")}
                >
                  Delete agent
                </button>
              )}
            </div>
            <div className="stat-grid">
              {[
                ["Agent balance", money(detail.balance)],
                ["Realized PnL", money(detail.totals.realized)],
                ["Unrealized PnL", money(detail.unrealized?.value)],
                ["Recorded gas", money(detail.totals.gas)],
              ].map(([k, v]) => (
                <div className="panel stat" key={k}>
                  <span>{k}</span>
                  <strong>{v}</strong>
                  <small>
                    {k === "Unrealized PnL"
                      ? "Exit quote net of fees; future gas excluded"
                      : "Denominated in native HYPE"}
                  </small>
                </div>
              ))}
            </div>
            <div className="detail-grid">
              <section className="panel">
                <h2>Activity & decisions</h2>
                <p className="muted">What happened, and why.</p>
                {!detail.decisions.length ? (
                  <Empty
                    compact
                    title="Quiet, for a reason."
                    text="No execution decisions yet. Saved settings do not activate an agent."
                  />
                ) : (
                  <div
                    className="activity-list"
                    role="region"
                    aria-label="Activity history"
                    tabIndex={0}
                  >
                    {detail.decisions.map((d: any) => (
                      <div key={d.id}>
                        <span className="activity-icon">
                          <Activity size={17} />
                        </span>
                        <div>
                          <strong>
                            {isRecovering(d.action, d.reason)
                              ? "Recovery pause"
                              : d.action}
                          </strong>
                          <p>
                            {isRecovering(d.action, d.reason)
                              ? "Trading was temporarily paused for readiness checks. This is a historical event; the current status is shown above."
                              : brandDecision(d.reason)}
                          </p>
                          <small>
                            v{d.version} ·{" "}
                            {new Date(d.created_at).toLocaleString("en-GB")}
                          </small>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              <section className="panel">
                <h2>Agent status</h2>
                <dl className="status-list">
                  <dt>Wallet</dt>
                  <dd>
                    {detail.agent.wallet
                      ? short(detail.agent.wallet)
                      : "Not authorized"}
                  </dd>
                  <dt>Last successful update</dt>
                  <dd>
                    {detail.agent.last_data_at
                      ? new Date(detail.agent.last_data_at).toLocaleString(
                          "en-GB",
                        )
                      : "Not available"}
                  </dd>
                  <dt>Configuration</dt>
                  <dd>Version {detail.agent.version}</dd>
                  <dt>Fee accounting</dt>
                  <dd>{money(detail.totals.fees)} trading fees recorded</dd>
                  <dt>Execution readiness</dt>
                  <dd>
                    <button
                      className="text-button"
                      onClick={() => setModal("readiness")}
                    >
                      View blockers <ArrowUpRight size={13} />
                    </button>
                  </dd>
                </dl>
                <p className="note">
                  Pause stops new scheduling. It does not sell holdings, cancel
                  pending transactions or revoke the operator.
                </p>
                <button
                  className="secondary"
                  onClick={() => openAgent(detail.agent)}
                >
                  <RotateCcw size={14} /> Refresh actual state
                </button>
              </section>
            </div>
            <section className="panel table-panel">
              <h2>Open positions</h2>
              {!detail.positions.length ? (
                <p className="empty-line">No recorded positions.</p>
              ) : (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Token</th>
                        <th>Quantity (base units)</th>
                        <th>Cost basis</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.positions.map((p: any) => (
                        <tr key={p.token}>
                          <td>{p.token}</td>
                          <td>{p.quantity}</td>
                          <td>{money(p.cost_wei)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section className="panel table-panel">
              <h2>Transactions</h2>
              {!detail.transactions.length ? (
                <p className="empty-line">
                  No transactions have been submitted.
                </p>
              ) : (
                <div
                  className="transaction-list"
                  role="region"
                  aria-label="Transaction history"
                  tabIndex={0}
                >
                  {detail.transactions.map((t: any) => (
                    <div className="transaction-row" key={t.id}>
                      <span>
                        {t.side} · {t.status}
                      </span>
                      {t.hash ? (
                        <a
                          href={`${ELYSIUM_EXPLORER}/${t.hashType === "operation" ? "op" : "tx"}/${t.hash}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {short(t.hash)} <ExternalLink size={13} />
                        </a>
                      ) : (
                        <span>Awaiting signer reconciliation</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </section>
        )}
      </main>
      <footer className="app-footer">
        <span className="footer-logo"><img className="runloom-mark" src="/assets/runloom/mark.svg" alt="" />runloom</span>
        <span>Set the rules. Let them run.</span>
      </footer>
      {modal === "review" && (
        <Modal
          title="Your rules. Ready to review."
          onClose={() => setModal(null)}
        >
          {suggested.changes.length > 0 && (
            <div className="setup-status" role="alert">
              <strong>These settings need to match your budget</strong>
              <p>
                Allow these corrections? Nothing changes until you confirm. Your
                wallet will ask you to approve updated trading permissions
                separately.
              </p>
              <ul>
                {suggested.changes.map((change) => (
                  <li key={change.field}>
                    {fieldLabel(change.field)}:{" "}
                    {change.field.endsWith("Wei")
                      ? money(change.before)
                      : change.before}{" "}
                    →{" "}
                    {change.field.endsWith("Wei")
                      ? money(change.after)
                      : change.after}
                  </li>
                ))}
              </ul>
              <button
                className="primary"
                onClick={() => {
                  setConfig(suggested.config);
                  setApproved(false);
                }}
              >
                Apply suggested corrections
              </button>
            </div>
          )}
          <div className="review-profile">
            <Avatar kind={profile.avatar} />
            <div>
              <h3>{profile.name}</h3>
              <p>
                {PLAN_LABELS[config.plan]} · settings {editing ? editing.version + 1 : 1}
              </p>
            </div>
          </div>
          <p className="note">
            Review your budget and any suggested corrections. Saving creates an
            agent configuration, without wallet authorization or live trading.
          </p>
          <div className="launch-summary">
            <div>
              <span>Per purchase</span>
              <strong>{money(config.orderWei)}</strong>
            </div>
            <div>
              <span>Total budget</span>
              <strong>{money(config.budgetWei)}</strong>
            </div>
          </div>
          <p>
            Protection: reserve {config.reserveBps / 100}%, loss trigger{" "}
            {strategyExitLimits(config).stopLossBps / 100}%, take profit{" "}
            {strategyExitLimits(config).takeProfitBps / 100}%, up to{" "}
            {config.maxPositions} positions. Strategy: {PLAN_LABELS[config.plan]}.
          </p>
          <p className="note">
            Daily spending cap: {money(config.maxDailySpendWei)}. A larger total
            budget does not automatically increase this cap. Transactions per
            day: {config.maxDailyTrades}.
            {config.plan !== "Early Bird" && (
              <> Minimum market liquidity: {money(config.minLiquidityWei)}.</>
            )}
          </p>
          <div className="review-timing">
            <ReviewSetting
              field="cooldownSec"
              config={config}
              onEdit={() => setApproved(false)}
              onUpdate={(next) => {
                setConfig(next);
                setApproved(false);
              }}
            />
            <p className="note">
              Waiting period after the previous trade before a new entry. This
              does not delay position exits or guarantee a purchase after the
              timer ends.
            </p>
          </div>
          <details>
            <summary>Edit strategy and protection settings</summary>
            <p className="note">
              Defaults stay unchanged unless you edit them. Percentages use %.
              Invalid entries are corrected when you leave a field. Review
              budget corrections before saving.
            </p>
            <div className="review-settings">
              {(Object.keys(config) as (keyof StrategyConfig)[])
                .filter(
                  (key): key is EditableStrategyField =>
                    key !== "plan" &&
                    key !== "cooldownSec" &&
                    strategySettingEditable(config, key),
                )
                .map((key) => (
                  <ReviewSetting
                    key={key}
                    field={key}
                    config={config}
                    onEdit={() => setApproved(false)}
                    onUpdate={(next) => {
                      setConfig(next);
                      setApproved(false);
                    }}
                  />
                ))}
            </div>
          </details>
          <label className="check-row">
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => setApproved(e.target.checked)}
            />
            <span>
              I reviewed these uncalibrated settings. I understand they do not
              guarantee returns.
            </span>
          </label>
          <div className="modal-actions">
            <button onClick={() => setModal(null)}>Back to editing</button>
            <button
              className="primary"
              disabled={!approved || busy || suggested.changes.length > 0}
              onClick={save}
            >
              {busy
                ? "Saving…"
                : owner
                  ? "Save agent settings"
                  : "Connect to save"}
              <ArrowRight size={16} />
            </button>
          </div>
        </Modal>
      )}
      {modal === "delete-agent" && detail && (
        <Modal title="Delete agent?" onClose={() => !busy && setModal(null)}>
          <p>
            Delete {detail.agent.profile.name} from My agents? New trades will
            stop. Transactions already submitted may still complete.
          </p>
          <p>
            This does not withdraw funds or revoke on-chain permissions. Your
            wallet and history remain accessible under Deleted agents. Use
            Manage wallet there to pause the wallet and withdraw any remaining
            funds.
          </p>
          <div className="modal-actions">
            <button disabled={busy} onClick={() => setModal(null)}>
              Cancel
            </button>
            <button className="primary" disabled={busy} onClick={deleteAgent}>
              {busy ? "Deleting…" : "Confirm deletion"}
            </button>
          </div>
        </Modal>
      )}
      {modal === "avatars" && (
        <Modal title="A face for your agent." onClose={() => setModal(null)}>
          {error && (
            <p className="alert error" role="alert">
              {error}
            </p>
          )}
          <div className="avatar-options">
            {Object.entries(AVATAR_ART).map(([a, art]) => (
              <button
                key={a}
                aria-label={`Select ${art.label.toLowerCase()} avatar`}
                className={profile.avatar === a ? "selected" : ""}
                onClick={() => {
                  setProfile({ ...profile, avatar: a as Profile["avatar"] });
                  setModal(null);
                }}
              >
                <Avatar kind={a as Profile["avatar"]} />
                <span>{art.label}</span>
              </button>
            ))}
          </div>
          <label className="avatar-upload">
            Upload your photo
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                event.target.value = "";
                try {
                  if (
                    !["image/png", "image/jpeg", "image/webp"].includes(
                      file.type,
                    ) ||
                    file.size > 5 * 1024 * 1024
                  )
                    throw new Error(
                      "Choose a PNG, JPEG or WebP image under 5 MB.",
                    );
                  const bitmap = await createImageBitmap(file);
                  const canvas = document.createElement("canvas");
                  canvas.width = canvas.height = 256;
                  const ctx = canvas.getContext("2d");
                  if (!ctx) {
                    bitmap.close();
                    throw new Error("Image processing is unavailable.");
                  }
                  const side = Math.min(bitmap.width, bitmap.height);
                  ctx.drawImage(
                    bitmap,
                    (bitmap.width - side) / 2,
                    (bitmap.height - side) / 2,
                    side,
                    side,
                    0,
                    0,
                    256,
                    256,
                  );
                  bitmap.close();
                  const avatar = canvas.toDataURL("image/webp", 0.85);
                  if (
                    avatar.length > 180000 ||
                    !avatar.startsWith("data:image/webp;base64,")
                  )
                    throw new Error(
                      "This image could not be resized. Please choose another photo.",
                    );
                  setProfile((current) => ({ ...current, avatar }));
                  setModal(null);
                  setError("");
                } catch (e) {
                  setError(
                    e instanceof Error
                      ? e.message
                      : "Unable to read this image.",
                  );
                }
              }}
            />
          </label>
          <p className="note">
            Choose a character or upload your own photo (PNG, JPEG or WebP, up
            to 5 MB). Photos are cropped to a square and resized automatically.
          </p>
        </Modal>
      )}
      {modal === "readiness" && (
        <Modal
          title={
            health?.status === "ready"
              ? "Ready for owner activation."
              : "Live activation is locked."
          }
          onClose={() => setModal(null)}
        >
          <Badge>
            {health?.status === "ready"
              ? "Services verified"
              : "Verification required"}
          </Badge>
          <p>
            Saved settings do not grant trading permission. Your wallet must
            authorize the budget and limits before activation.
          </p>
          <ul className="blockers">
            {(health?.blockers || ["Application service is unavailable"]).map(
              (b: string) => (
                <li key={b}>
                  <Lock size={15} />
                  {b}
                </li>
              ),
            )}
          </ul>
          <p className="note">
            {health?.protocolRisk ||
              "Live trading requires a verified market connection."}
          </p>
          <button className="secondary" onClick={() => run(refresh)}>
            <RotateCcw size={14} /> Recheck readiness
          </button>
        </Modal>
      )}
      {modal === "account" && (
        <Modal title="Your connected wallet." onClose={() => setModal(null)}>
          <code>{owner}</code>
          <p>
            Authenticated on Elysium. Authentication grants no trading
            or withdrawal permission.
          </p>
          <button
            className="secondary"
            onClick={() =>
              run(async () => {
                await api("/auth/logout", "POST");
                setOwner(null);
                csrf = "";
                setModal(null);
                setPage("studio");
              })
            }
          >
            Sign out
          </button>
        </Modal>
      )}
      {modal === "wallet" && detail && (
        <Modal title="Agent setup" onClose={() => setModal(null)}>
          <div className="setup-feedback">
            {error && (
              <div role="alert" className="alert error">
                {error}
              </div>
            )}
            {setupMessage && (
              <div role="status" className="alert notice">
                {setupMessage}
              </div>
            )}
            {busy && !setupMessage && (
              <p role="status">Checking your request…</p>
            )}
          </div>
          {suggestSetupSettings(detail.agent.config).changes.length > 0 && (
            <div className="setup-status" role="alert">
              <strong>Your saved settings need a budget check</strong>
              <p>
                Review the suggested corrections before creating or authorizing
                your agent wallet.
              </p>
              <button
                className="primary"
                disabled={
                  busy || !!pendingOwnerTx || detail.agent.status === "active"
                }
                onClick={() => {
                  setEditing(detail.agent);
                  setProfile(detail.agent.profile);
                  setConfig(detail.agent.config);
                  setError("");
                  setApproved(false);
                  setModal("review");
                }}
              >
                Review suggested corrections
              </button>
            </div>
          )}
          <AgentSetup
            state={{
              status: detail.agent.status,
              error: detail.agent.error,
              hasWallet: !!detail.agent.wallet,
              wallet: walletStatus,
              walletError: walletStatusError,
              pending: !!pendingOwnerTx,
              health,
            }}
            config={detail.agent.config}
            busy={
              busy ||
              suggestSetupSettings(detail.agent.config).changes.length > 0
            }
            onAction={simpleSetupAction}
            onGoToAgent={() => {
              setModal(null);
              setPage("detail");
            }}
          />
        </Modal>
      )}
      {modal === "manage-wallet" && detail && (
        <Modal title="Manage wallet" onClose={() => setModal(null)}>
          {error && (
            <div role="alert" className="alert error">
              {error}
            </div>
          )}
          {setupMessage && (
            <div role="status" className="alert notice">
              {setupMessage}
            </div>
          )}
          {!managementDone && (
            <button onClick={() => setModal("wallet")}>
              Back to agent setup
            </button>
          )}
          <div className="wallet-tools">
            {pendingOwnerTx && (
              <div className="setup-status">
                <p>
                  A transaction is awaiting confirmation. Do not send it again.
                </p>
                <button
                  disabled={busy}
                  onClick={() => run(() => confirmOwnerTx(pendingOwnerTx))}
                >
                  Check confirmation
                </button>
              </div>
            )}
            {!walletStatus || walletStatusError ? (
              <div className="setup-status" role="status">
                <p>{walletStatusError || "Checking wallet status…"}</p>
                <button
                  disabled={busy}
                  onClick={() => run(() => refreshWalletStatus())}
                >
                  Refresh status
                </button>
              </div>
            ) : !detail.agent.wallet ? (
              <p>Create your agent wallet in setup first.</p>
            ) : (
              <>
                <div className="setup-status">
                  <strong>Balance: {money(walletStatus.balance)}</strong>
                  {walletStatus.selfFunded && (
                    <span>
                      Unused gas deposit:{" "}
                      {money(walletStatus.gasDeposit || "0")}
                    </span>
                  )}
                  <span>
                    {walletStatus.paused
                      ? "Wallet is paused"
                      : "Wallet is ready · already unpaused"}
                  </span>
                  <button
                    disabled={busy}
                    onClick={() => run(() => refreshWalletStatus())}
                  >
                    Refresh status
                  </button>
                </div>
                {walletStatus.executionProblem && (
                  <p className="warning">{walletStatus.executionProblem}</p>
                )}
                {walletStatus.walletVersion < CURRENT_WALLET_VERSION && (
                  <button
                    disabled={
                      busy ||
                      !!pendingOwnerTx ||
                      detail.agent.status === "active"
                    }
                    onClick={createAutomaticVersion}
                  >
                    Create corrected agent
                  </button>
                )}
                {!managementDone && (
                  <div className="button-grid">
                    <button
                      disabled={busy || !!pendingOwnerTx}
                      onClick={() => setModal("wallet")}
                    >
                      Add funds / continue setup
                    </button>
                    {walletStatus.paused ? (
                      <button
                        disabled={
                          busy ||
                          !!pendingOwnerTx ||
                          !walletStatus.policyApproved ||
                          !health?.walletSetupReady
                        }
                        onClick={() => makePreview("resume-wallet")}
                      >
                        Unpause wallet
                      </button>
                    ) : (
                      <button
                        disabled={busy || !!pendingOwnerTx}
                        onClick={() => makePreview("pause-wallet")}
                      >
                        Pause wallet
                      </button>
                    )}
                  </div>
                )}
                {!managementDone &&
                  walletStatus.paused &&
                  !walletStatus.policyApproved && (
                    <p>
                      Renew your permission in agent setup before unpausing.
                    </p>
                  )}
                <h3>Withdraw funds</h3>
                <button
                  className="primary"
                  disabled={
                    busy ||
                    !!pendingOwnerTx ||
                    BigInt(
                      walletStatus.withdrawableETH ??
                        walletStatus.balance ??
                        "0",
                    ) === 0n
                  }
                  onClick={withdrawAll}
                >
                  Withdraw all HYPE
                </button>
                <p>
                  Returns the full HYPE balance, including any unused agent gas
                  deposit, to your owner wallet. If needed, we pause the agent
                  first. Your wallet confirms each required transaction. Tokens
                  are not sold.
                </p>
                {managementDone && (
                  <button onClick={() => setModal(null)}>Done</button>
                )}
                <details>
                  <summary>Withdraw a specific amount or token</summary>
                  <p>
                    Funds return only to your connected owner wallet. Pause
                    scheduling and pause the wallet before withdrawing.
                  </p>
                  <label className="field">
                    <span>Amount (HYPE; tokens use base units)</span>
                    <input
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                  </label>
                  <details>
                    <summary>Withdraw a token instead of HYPE</summary>
                    <label className="field">
                      <span>Token contract address</span>
                      <input
                        value={asset}
                        onChange={(e) => setAsset(e.target.value)}
                        placeholder="Leave empty for HYPE"
                      />
                    </label>
                  </details>
                  {asset && (
                    <p>
                      Selected asset: {asset}.{" "}
                      <button onClick={() => setAsset("")}>Use HYPE</button>
                    </p>
                  )}
                  <button
                    disabled={
                      busy ||
                      !!pendingOwnerTx ||
                      !walletStatus.paused ||
                      detail.agent.status === "active"
                    }
                    onClick={() => makePreview("withdraw")}
                  >
                    Withdraw to owner
                  </button>
                </details>
                <details>
                  <summary>Remove trading permission</summary>
                  <p>
                    Revoke the operator's permission to trade. This does not
                    sell your tokens.
                  </p>
                  <button
                    disabled={busy || !!pendingOwnerTx}
                    onClick={() => makePreview("revoke")}
                  >
                    Revoke operator
                  </button>
                </details>
              </>
            )}
          </div>
        </Modal>
      )}
      {modal === "transaction" && preview && (
        <Modal
          title="Review the transaction."
          onClose={() => {
            withdrawingAll.current = false;
            setModal(transactionReturn);
            setPreview(null);
          }}
        >
          <div className="setup-feedback">
            {error && (
              <div role="alert" className="alert error">
                {error}
              </div>
            )}
            {busy && <p role="status">Waiting for your wallet…</p>}
          </div>
          <dl className="status-list">
            <dt>Action</dt>
            <dd>{preview.action}</dd>
            <dt>Network</dt>
            <dd>Elysium · 99901</dd>
            <dt>To</dt>
            <dd>
              <code>
                {preview.to || "New automatic agent wallet (contract creation)"}
              </code>
            </dd>
            <dt>Value</dt>
            <dd>{money(BigInt(preview.value).toString())}</dd>
            {preview.withdrawalAmount && (
              <>
                <dt>Amount returned</dt>
                <dd>{money(preview.withdrawalAmount)}</dd>
              </>
            )}
            <dt>Recipient</dt>
            <dd>
              <code>{preview.recipient || owner}</code>
            </dd>
          </dl>
          <details>
            <summary>Exact calldata</summary>
            <code className="calldata">{preview.data}</code>
          </details>
          {preview.automatic && (
            <div className="setup-status">
              <strong>Automatic trading permission · 7 days</strong>
              <span>
                Scope: verified HYPE markets selected by your{" "}
                {PLAN_LABELS[preview.config.plan as Plan]} strategy.
              </span>
              <span>
                Order: {money(preview.config.orderWei)} · Daily:{" "}
                {money(preview.config.maxDailySpendWei)} · Total:{" "}
                {money(preview.config.budgetWei)}
              </span>
              <span>
                Reserve: {preview.config.reserveBps / 100}% · Positions:{" "}
                {preview.config.maxPositions} · Slippage:{" "}
                {preview.config.maxSlippageBps / 100}%
              </span>
              <p>
                The operator can trade within these limits. Only your wallet can
                withdraw. This confirmation creates an empty wallet and approves
                discovery; funding and activation are separate.
              </p>
            </div>
          )}
          {preview.fee && (
            <div className="setup-status">
              <strong>
                Estimated network fee:{" "}
                {formatEther(BigInt(preview.fee.estimatedCostWei))} HYPE
              </strong>
              <span>
                Maximum with buffer:{" "}
                {formatEther(BigInt(preview.fee.maximumCostWei))} HYPE
              </span>
              <span>
                Your connected wallet pays this setup transaction. Automatic
                trades use the agent's deposit.
              </span>
            </div>
          )}
          <p>{preview.notice}</p>
          <div className="modal-actions">
            <button
              disabled={busy}
              onClick={() => {
                withdrawingAll.current = false;
                setModal(transactionReturn);
              }}
            >
              Back
            </button>
            <button className="primary" disabled={busy} onClick={sendPreview}>
              Continue in wallet <Wallet size={16} />
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
function Summary({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="summary-item">
      <span>{icon}</span>
      <div>
        <strong>{title}</strong>
        <small>{description}</small>
      </div>
    </div>
  );
}
function PageHead({
  eyebrow,
  title,
  text,
  action,
}: {
  eyebrow: string;
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
      {action}
    </div>
  );
}
function Empty({
  title,
  text,
  action,
  compact = false,
}: {
  title: string;
  text: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`empty ${compact ? "compact" : ""}`}>
      <span className="empty-symbol">
        <Layers size={26} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  );
}
