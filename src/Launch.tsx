import { ELYSIUM_CHAIN_ID, ELYSIUM_EXPLORER } from "../shared/network";
import { ensureElysiumNetwork } from "./wallet-network";
import { useEffect, useState } from "react";
import { formatEther } from "viem";
import { ELYSIUM_LAUNCH_OWNER } from "../shared/verification-policy";
import type verifiedDeployments from "../config/elysium-deployments.json";

import {
  inspectLaunch,
  prepareLaunchStep,
  requestLaunchSignature,
  validateBundle,
  verifyLaunchAccount,
  type LaunchBundle,
  type LaunchRecord,
} from "./launch-controller";
import "./launch.css";
import { PlatformSetup } from "./PlatformSetup";

const deploymentPackage = "/launch/elysium-owner-launch.json";
const contractLabels: Record<string, string> = {
  MontraExecution: "Montra executor and quoter",
  AgentWalletFactory: "Agent wallet factory",
};

export function Launch() {
  const [bundle, setBundle] = useState<LaunchBundle>();
  const [deployments, setDeployments] = useState<typeof verifiedDeployments | null>();
  const [states, setStates] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [preview, setPreview] = useState<{
    index: number;
    value: Awaited<ReturnType<typeof prepareLaunchStep>>;
  }>();
  const [records, setRecords] = useState<(LaunchRecord | null)[]>([]);
  const provider = () => {
    if (!window.ethereum)
      throw new Error(
        "Open this page in a browser with your wallet extension.",
      );
    return window.ethereum;
  };
  const key = (i: number) => `loopi-deploy:${bundle!.bundleId}:${i}`;
  const read = (i: number): LaunchRecord | null =>
    JSON.parse(localStorage.getItem(key(i)) || "null");
  const write = (i: number, value: LaunchRecord | null) => {
    if (value) localStorage.setItem(key(i), JSON.stringify(value));
    else localStorage.removeItem(key(i));
    setRecords(bundle!.requests.map((_, n) => read(n)));
  };
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e: any) {
      setError(
        e.shortMessage ||
          e.message ||
          "Wallet request failed. Inspect your wallet before retrying.",
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (deployments !== null) return;
    const abort = new AbortController();
    fetch(deploymentPackage, { cache: "no-store", signal: abort.signal })
      .then(async (r) => {
        if (!r.ok || !r.headers.get("content-type")?.includes("application/json"))
          throw new Error("The Elysium deployment package is pending verification.");
        const b = await r.json();
        if (b.chainId !== ELYSIUM_CHAIN_ID) throw new Error("The Elysium deployment package is pending verification.");
        validateBundle(b);
        setBundle(b);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [deployments]);
  useEffect(() => {
    const changed = () => {
      setPreview(undefined);
      setConnected(false);
      setStates([]);
    };
    window.ethereum?.on?.("accountsChanged", changed);
    window.ethereum?.on?.("chainChanged", changed);
    return () => {
      window.ethereum?.removeListener?.("accountsChanged", changed);
      window.ethereum?.removeListener?.("chainChanged", changed);
    };
  }, []);
  async function refresh() {
    setPreview(undefined);
    setStates(await inspectLaunch(provider(), bundle!));
    setRecords(bundle!.requests.map((_, i) => read(i)));
    setConnected(true);
  }
  return (
    <main className="launch-page">
      <header>
        <a href="/" className="launch-brand">
          <img className="runloom-mark" src="/assets/runloom/mark.svg" alt="" />runloom
        </a>
        <a href="/">Back to studio ↗</a>
      </header>
      <p className="launch-eyebrow">OWNER SETUP · ELYSIUM 99901</p>
      <PlatformSetup onDeployments={setDeployments} />
      {deployments && (
        <>
          <h1>Both contracts verified</h1>
          <p className="launch-intro">
            Elysium deployments were verified at block {deployments.blockNumber}.
            No additional deployment signatures are needed.
          </p>
          <div className="launch-steps">
            {deployments.contracts.map(({ name, address }) => (
              <section className="launch-step" key={name}>
                <h2>{contractLabels[name] || name}</h2>
                <a href={`${ELYSIUM_EXPLORER}/address/${address}`} target="_blank" rel="noreferrer">
                  <code>{address}</code>
                </a>
              </section>
            ))}
          </div>
        </>
      )}
      {deployments === null && <>
      <h1>
        Two contracts.
        <br />
        One step at a time.
      </h1>
      <p className="launch-intro">
        Prepare the infrastructure for your agents. Each deployment needs its
        own confirmation in your wallet. Trading stays off.
      </p>
      <section className="launch-notice">
        <strong>Mainnet deployment</strong>
        <p>
          Review the deployment package and its HYPE fee estimate in your wallet.
          Signing becomes available after contract verification.
        </p>
        <p>
          The two deployment requests create the Montra executor and agent wallet
          factory. The only cost at this step is the network fee.
        </p>
      </section>
      {error && (
        <div role="alert" className="launch-error">
          {error}
        </div>
      )}
      <section className="launch-owner">
        <span>Deployment owner</span>
        <code>{ELYSIUM_LAUNCH_OWNER}</code>
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              await provider().request({ method: "eth_requestAccounts" });
              await ensureElysiumNetwork(provider());
              if (bundle) await refresh();
              else {
                await verifyLaunchAccount(provider(), ELYSIUM_CHAIN_ID);
                setConnected(true);
              }
            })
          }
        >
          {connected ? "Refresh chain status" : "Connect deployment wallet"}
        </button>
        {connected && <small role="status">Owner wallet connected on Elysium.</small>}
      </section>
      {bundle && (
        <>
          <p className="launch-cost">
            Estimated maximum for both deployments:{" "}
            <strong>{formatEther(BigInt(bundle.maximumGasCostWei))} HYPE</strong>{" "}
            in fees. Each step gets a fresh estimate before signing. Use HYPE on
            Elysium.
          </p>
          <label className="launch-accept">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
            />
            I understand this is mainnet, fees are real, and deployment does not
            mean trading is ready.
          </label>
          <div className="launch-steps">
            {bundle.requests.map((step, i) => (
              <section className="launch-step" key={step.name}>
                <div className="launch-step-heading">
                  <span>0{i + 1}</span>
                  <h2>
                    {
                      [
                        "Montra executor and quoter",
                        "Agent wallet factory",
                      ][i]
                    }
                  </h2>
                  <b>{states[i] || "Not checked"}</b>
                </div>
                <p>
                  {
                    [
                      "Quotes and executes permitted swaps through the verified Montra contracts.",
                      "Creates owner-controlled wallets with spending limits and pause controls.",
                    ][i]
                  }
                </p>
                <small>Expected contract address</small>
                <code>{step.predictedAddress}</code>
                {records[i] && states[i] !== "verified" && (
                  <p className="launch-pending">
                    {records[i]?.hash ? (
                      <>
                        Submitted:{" "}
                        <a
                          target="_blank"
                          rel="noreferrer"
                          href={`${ELYSIUM_EXPLORER}/tx/${records[i]!.hash}`}
                        >
                          {records[i]!.hash}
                        </a>
                        . Wait for 12 confirmations, then refresh.
                      </>
                    ) : (
                      "A wallet request was opened. Complete or inspect it in your wallet. Repeated submission is blocked; refresh after confirmation."
                    )}
                  </p>
                )}
                {states[i] === "confirming" && (
                  <p>Contract code matches. Waiting for 12 confirmations.</p>
                )}
                <button
                  disabled={
                    busy ||
                    !connected ||
                    !accepted ||
                    states[i] !== "missing" ||
                    !!records[i] ||
                    states.slice(0, i).some((s) => s !== "verified")
                  }
                  onClick={() =>
                    run(async () => {
                      setPreview(undefined);
                      const value = await prepareLaunchStep(
                        provider(),
                        bundle,
                        i,
                      );
                      setPreview({ index: i, value });
                    })
                  }
                >
                  Check deployment {i + 1}
                </button>
                {preview?.index === i && (
                  <div className="launch-preview">
                    <p>
                      Maximum estimated fee:{" "}
                      <strong>
                        {formatEther(BigInt(preview.value.maximumGasCostWei))}{" "}
                        HYPE
                      </strong>
                      <br />
                      Value: 0 HYPE · Contract creation · Nonce:{" "}
                      {Number(step.transaction.nonce)}
                    </p>
                    <button
                      disabled={busy || !accepted}
                      onClick={() =>
                        run(async () => {
                          if (!navigator.locks)
                            throw new Error(
                              "This browser cannot safely coordinate signing tabs. Use a current desktop browser.",
                            );
                          await navigator.locks.request(
                            `runloom-launch:${ELYSIUM_LAUNCH_OWNER}`,
                            async () => {
                              await requestLaunchSignature(
                                provider(),
                                bundle,
                                i,
                                preview.value,
                                () => read(i),
                                (r) => write(i, r),
                              );
                            },
                          );
                          setPreview(undefined);
                          await refresh();
                        })
                      }
                    >
                      Review & sign deployment {i + 1} in wallet →
                    </button>
                  </div>
                )}
              </section>
            ))}
          </div>
          {states.length === bundle.requests.length && states.every((s) => s === "verified") && (
            <section className="launch-notice">
              <strong>Both deployments verified.</strong>
              <p>
                The execution service still needs to be connected. Agent wallet
                permissions, funding and activation are separate steps.
              </p>
            </section>
          )}
          <footer>
            Package <code>{bundle.bundleId}</code>
            <a href={deploymentPackage} download>
              Download unsigned package
            </a>
            <p>
              Valid until {new Date(bundle.expiresAt).toLocaleString()}. If you
              send another transaction from this owner before finishing, request
              a new package.
            </p>
          </footer>
        </>
      )}
      </>}
    </main>
  );
}
