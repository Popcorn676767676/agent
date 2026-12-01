import { useEffect, useRef, useState } from "react";

import { ArrowLeft, Lock, RefreshCw } from "lucide-react";

import "./admin.css";

type Stats = { total: number; pending: number; latest: string | null };
async function request(path: string, body?: object, csrf?: string) {
  const response = await fetch(`/api${path}`, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...(csrf ? { "x-csrf-token": csrf } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || "Unable to load data. Please try again."), { status: response.status });
  return result;
}
export function Admin() {
  const [password, setPassword] = useState("");
  const [stats, setStats] = useState<Stats | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState<Date | null>(null);
  const generation = useRef(0);
  const csrf = useRef("");
  const pending = useRef(false);

  async function load(version: number) {
    const next = await request("/admin/early-access");
    if (generation.current !== version) return;
    setStats(next);
    setUpdated(new Date());
  }
  useEffect(() => {
    const version = ++generation.current;
    request("/admin/session").then(async (session) => {
      if (generation.current !== version) return;
      csrf.current = session.csrf;
      setAuthenticated(true);
      await load(version);
    }).catch((e) => {
      if (generation.current === version && e.status !== 401) setError(e.message);
    }).finally(() => {
      if (generation.current === version) setBusy(false);
    });
    return () => { generation.current++; };
  }, []);
  async function connect(event: React.FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    const version = ++generation.current;
    setBusy(true);
    setError("");
    try {
      const session = await request("/admin/login", { password });
      setPassword("");
      if (generation.current !== version) return;
      csrf.current = session.csrf;
      setAuthenticated(true);
      await load(version);
    } catch (e) {
      if (generation.current === version) setError(e instanceof Error ? e.message : "Unable to sign in. Please try again.");
    } finally {
      pending.current = false;
      if (generation.current === version) setBusy(false);
    }
  }
  async function refresh() {
    if (pending.current) return;
    pending.current = true;
    const version = generation.current;
    setBusy(true);
    setError("");
    try { await load(version); }
    catch (e) {
      if (generation.current === version) {
        setStats(null);
        if ([401, 403].includes((e as { status?: number }).status || 0)) setAuthenticated(false);
        setError(e instanceof Error ? e.message : "Unable to refresh data.");
      }
    } finally { pending.current = false; if (generation.current === version) setBusy(false); }
  }
  async function logout() {
    setBusy(true);
    setError("");
    try {
      await request("/admin/logout", {}, csrf.current);
      generation.current++;
      csrf.current = "";
      setAuthenticated(false);
      setStats(null);
      setUpdated(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to sign out. Please try again."); }
    finally { setBusy(false); }
  }
  return <div className="app-shell admin-shell" data-theme="light">
    <header>
      <a className="admin-home" href="/"><ArrowLeft size={16} />Runloom</a>
      <span className="admin-label"><Lock size={14} />ADMIN</span>
      {authenticated && <button onClick={logout} disabled={busy}>Sign out</button>}
    </header>
    <main className="admin-main">
      <div className="admin-heading"><div><span className="eyebrow">EARLY ACCESS</span><h1>Applications, at a glance.</h1><p>Unique wallets that have requested access to Runloom.</p></div>
        {authenticated && <button className="admin-refresh" disabled={busy} onClick={refresh}><RefreshCw size={16} />{busy ? "Refreshing…" : "Refresh"}</button>}
      </div>
      {error && <div className="alert error" role="alert">{error}</div>}
      {!authenticated ? <form className="admin-login" onSubmit={connect}>
        <Lock size={28} /><h2>Administrator sign-in</h2><p>Enter your password to view early access applications.</p>
        <label htmlFor="admin-password">Password</label>
        <input id="admin-password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required maxLength={1024} disabled={busy} />
        <button type="submit" disabled={busy}>{busy ? "Loading…" : "Sign in"}</button>
      </form> : <>
        <div className="admin-stats" aria-live="polite" aria-busy={busy}>
          <section className="admin-stat admin-total"><span>Total wallets</span><strong>{stats ? stats.total.toLocaleString("en-US") : "—"}</strong><small>One application per wallet. Duplicates excluded.</small></section>
          <section className="admin-stat"><span>Pending review</span><strong>{stats ? stats.pending.toLocaleString("en-US") : "—"}</strong><small>Applications awaiting a decision.</small></section>
        </div>
        <div className="admin-meta"><p>Latest application <b>{stats?.latest ? new Date(stats.latest).toLocaleString("en-US") : stats ? "No applications yet" : "Unavailable"}</b></p><p>{updated && stats ? `Last updated ${updated.toLocaleTimeString("en-US")}` : "Refresh to load the latest data."}</p></div>
        {stats?.total === 0 && <p className="admin-empty">No applications yet. New wallet requests will appear in these totals.</p>}
      </>}
    </main>
  </div>;
}

