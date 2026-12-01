import { ArrowRight, Lock, Wallet } from "lucide-react";
import "./early-access.css";

export function OwnerAccess({ busy, checking, error, notice, connect }: {
  busy: boolean; checking: boolean; error: string; notice: string; connect: () => void;
}) {
  return <div className="app-shell early-access-shell" data-theme="light">
    <header><button className="brand" onClick={() => { window.location.href = "/"; }} aria-label="Runloom home"><img className="runloom-mark" src="/assets/runloom/mark.svg" alt="" /><span>runloom</span></button></header>
    <main><section className="ea-layout" aria-labelledby="owner-title">
      <div className="ea-intro">
        <span className="ea-badge"><span />OWNER ACCESS</span>
        <h1 id="owner-title">Your studio.<br />Ready when you are.</h1>
        <p>Sign in with the owner wallet to open Agent Studio and My Agents.</p>
        <div className="ea-character"><img src="/assets/runloom/avatar-01.webp" alt="Shuttle, the Runloom mascot" /></div>
      </div>
      <div className="ea-card">
        <span className="ea-icon"><Wallet size={26} /></span>
        <h2>Welcome back.</h2>
        <p>Connect your wallet and approve the sign-in message on Elysium.</p>
        {error && <p className="ea-error" role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <button className="ea-submit" disabled={busy || checking} onClick={connect}>{checking ? "Checking access…" : busy ? "Connecting…" : "Connect wallet"}<ArrowRight size={17} /></button>
        <div className="ea-footnote"><Lock size={13} /><span>Signing in does not authorize trades or spending. Public access remains closed.</span></div>
        <a href="/agentstudio">Request early access</a>
      </div>
    </section></main>
  </div>;
}
