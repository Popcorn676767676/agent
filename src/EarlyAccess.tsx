import { useState, useEffect, useRef, type FormEvent } from "react";
import { ArrowRight, Check, Lock, Wallet } from "lucide-react";
import { earlyAccessInput } from "../shared/early-access";
import { Landing } from "./Landing";
import "./early-access.css";

export function EarlyAccessApp() {
  const pageFromPath = () => {
    const path = window.location.pathname.replace(/\/$/, "");
    return path === "/agentstudio" || path === "/launch" ? "studio" : path === "/myagents" ? "agents" : "home";
  };
  const [page, setPage] = useState(pageFromPath);
  const [wallet, setWallet] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState("");
  useEffect(() => {
    const pop = () => setPage(pageFromPath());
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  function navigate(next: "home" | "studio" | "agents") {
    setPage(next);
    const path = next === "studio" ? "/agentstudio" : next === "agents" ? "/myagents" : "/";
    if (window.location.pathname !== path) window.history.pushState(null, "", path);
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    setError("");
    const parsed = earlyAccessInput.safeParse({ wallet });
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/early-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(response.status === 429
        ? "Too many requests. Please try again in a minute."
        : "We couldn't save your request. Please try again.");
      const result = await response.json();
      if (result.received !== true) throw new Error("We couldn't confirm your request. Please try again.");
      setSubmitted(parsed.data.wallet);
    } catch (e) {
      setError(e instanceof Error && e.name === "Error" ? e.message : "Connection interrupted. Please try again.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return <div data-theme="light" className="app-shell early-access-shell">
    <header>
      <button className="brand" aria-label="Runloom home" onClick={() => navigate("home")}>
        <img className="runloom-mark" src="/assets/runloom/mark.svg" alt="" /><span>runloom</span>
      </button>
      <nav aria-label="Main navigation">
        <button className={page === "home" ? "current" : ""} onClick={() => navigate("home")}>Home</button>
        <button className={page === "studio" ? "current" : ""} onClick={() => navigate("studio")}>Agent studio</button>
        <button className={page === "agents" ? "current" : ""} onClick={() => navigate("agents")}>My agents</button>
      </nav>
      <div className="header-actions"><button className="wallet-button" onClick={() => navigate("studio")}><Lock size={15} />Early access</button></div>
    </header>
    <main>
      {page === "home" ? <Landing onCreate={() => navigate("studio")} /> :
        <section className="ea-layout" aria-labelledby="ea-title">
          <div className="ea-intro">
            <span className="ea-badge"><span />EARLY ACCESS</span>
            <h1 id="ea-title">Good things<br />start small.</h1>
            <p>We're opening Runloom to a small group of early users. Apply for access to Agent Studio and My Agents with your wallet address.</p>
            <div className="ea-character"><img src="/assets/runloom/avatar-01.webp" alt="Shuttle, the Runloom mascot" /></div>
          </div>
          <div className="ea-card">
            {submitted ? <div className="ea-success" role="status">
              <span className="ea-icon"><Check size={26} /></span>
              <span className="eyebrow">APPLICATION RECEIVED</span>
              <h2>You're on the list.</h2>
              <p>Your wallet has been saved for review. Access is by approval and isn't available yet.</p>
              <div className="ea-saved-wallet">{submitted}</div>
              <button className="ea-submit" onClick={() => { setSubmitted(""); setWallet(""); }}>Submit another wallet<ArrowRight size={17} /></button>
            </div> : <form onSubmit={submit} noValidate>
              <span className="ea-icon"><Wallet size={25} /></span>
              <h2>A little early.<br />Right where you belong.</h2>
              <p>Leave your wallet address to request early access.</p>
              <label htmlFor="ea-wallet">Wallet address</label>
              <input id="ea-wallet" value={wallet} onChange={(event) => { setWallet(event.target.value); setError(""); }} placeholder="0x…" autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} aria-invalid={!!error} aria-describedby={error ? "ea-error ea-help" : "ea-help"} />
              <small id="ea-help">Use your Ethereum-compatible wallet address.</small>
              {error && <p id="ea-error" className="ea-error" role="alert">{error}</p>}
              <button className="ea-submit" type="submit" disabled={busy}>{busy ? "Submitting…" : "Request early access"}<ArrowRight size={17} /></button>
              <div className="ea-footnote"><Lock size={13} /><span>No connection, signature or funds required. We store your address to review your application.</span></div>
            </form>}
          </div>
        </section>}
    </main>
  </div>;
}
