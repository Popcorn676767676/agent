import { useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Pause,
  ShieldCheck,
  Wallet,
  Search,
  ChevronRight,
} from "lucide-react";
import { PLAN_NAMES, type Plan } from "../shared/config";
import { AVATAR_ART, PLAN_LABELS } from "./brand";
import "./landing.css";

const approaches: Record<Plan, { title: string; text: string; focus: string }> =
  {
    "Early Bird": {
      title: "Meet the market early.",
      text: "Looks for verified launches with a fresh, executable quote and applies your wallet limits.",
      focus: "Launch age + liquidity",
    },
    "Trend Rider": {
      title: "Wait for momentum.",
      text: "Looks for price momentum backed by market activity, then manages the position using its exit rules.",
      focus: "Momentum + activity",
    },
    "Quick Flip": {
      title: "Keep costs in the picture.",
      text: "Looks for short trading opportunities while checking whether the expected move can cover estimated costs.",
      focus: "Price movement + costs",
    },
    "Dip Hunter": {
      title: "Look beyond the dip.",
      text: "Looks for pullbacks with enough market history and holder-retention data to evaluate the entry.",
      focus: "Pullback + holder retention",
    },
    "Launch Rider": {
      title: "Follow a market’s next stage.",
      text: "Tracks progress toward graduation from a bonding curve and applies the strategy’s entry and exit conditions.",
      focus: "Graduation progress",
    },
  };

export function Landing({ onCreate }: { onCreate: (plan?: Plan) => void }) {
  const [plan, setPlan] = useState<Plan>("Trend Rider");
  const [liquid, setLiquid] = useState(true);
  const [signal, setSignal] = useState(false);
  const [fresh, setFresh] = useState(true);
  const [step, setStep] = useState(0);
  const ready = liquid && signal && fresh;
  const steps = [
    {
      title: "Choose your approach",
      text: "Pick a mode, your total budget, purchase size, daily transaction limit and minimum market liquidity. Runloom shows any settings that need correcting before you save.",
      icon: Search,
    },
    {
      title: "Authorize & fund",
      text: "Connect your wallet and create a separate agent wallet. Review the limited trading permission, confirm it in your wallet, then add HYPE on Elysium.",
      icon: Wallet,
    },
    {
      title: "Start & stay in control",
      text: "Start the agent. Follow its decisions, open positions and confirmed transactions. Pause trading when needed, or use Manage wallet to withdraw HYPE to your owner wallet.",
      icon: ShieldCheck,
    },
  ];
  return (
    <div className="landing">
      <section className="landing-hero" aria-labelledby="runloom-title">
        <div className="landing-copy">
          <span className="landing-kicker">
            <img src="/assets/runloom/favicon.png" alt="" />
            Personal trading agents on Elysium
          </span>
          <h1 id="runloom-title">Set the rules.<br /><em>Let them run.</em></h1>
          <p>
            Build an agent for Elysium markets. Set entry and exit rules, give it a wallet
            with limits, and see why it acts.
          </p>
          <div className="landing-actions">
            <button className="primary" onClick={() => onCreate()}>
              Build an agent <ArrowUpRight size={17} />
            </button>
            <a href="#see-the-loop">See it in action</a>
          </div>
        </div>
      </section>
      <ul className="landing-strip" aria-label="How it works">
        <li>Define a strategy</li>
        <li>Set wallet limits</li>
        <li>Follow each decision</li>
      </ul>
      <section className="landing-section approaches">
        <div className="landing-section-head">
          <div>
            <h2>Pick a strategy.</h2>
          </div>
          <p>
            Compare the conditions that trigger an entry or exit.
          </p>
        </div>
        <div
          className="approach-tabs"
          role="tablist"
          aria-label="Explore trading modes"
        >
          {PLAN_NAMES.map((p, index) => (
            <button
              key={p}
              role="tab"
              aria-selected={p === plan}
              aria-controls="approach-panel"
              tabIndex={p === plan ? 0 : -1}
              id={"approach-" + p.replaceAll(" ", "-")}
              onKeyDown={(event) => {
                const next =
                  event.key === "ArrowRight"
                    ? (index + 1) % PLAN_NAMES.length
                    : event.key === "ArrowLeft"
                      ? (index + PLAN_NAMES.length - 1) % PLAN_NAMES.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? PLAN_NAMES.length - 1
                          : null;
                if (next === null) return;
                event.preventDefault();
                setPlan(PLAN_NAMES[next]);
                document
                  .getElementById(
                    "approach-" + PLAN_NAMES[next].replaceAll(" ", "-"),
                  )
                  ?.focus();
              }}
              onClick={() => setPlan(p)}
            >
              <img src={`/assets/runloom/${Object.values(AVATAR_ART)[index % 4].asset}`} alt="" />
              <strong>{PLAN_LABELS[p]}</strong>
            </button>
          ))}
        </div>
        <div
          className="approach-content"
          role="tabpanel"
          id="approach-panel"
          aria-labelledby={"approach-" + plan.replaceAll(" ", "-")}
        >
          <div>
            <span className="demo-label">{approaches[plan].focus}</span>
            <h3>{approaches[plan].title}</h3>
            <p>{approaches[plan].text}</p>
            <button className="text-button" onClick={() => onCreate(plan)}>
              Build with {PLAN_LABELS[plan]} <ArrowRight size={17} />
            </button>
          </div>
          <div className="approach-note">
            <ShieldCheck size={28} />
            <strong>Wallet limits still apply.</strong>
            <p>
              Liquidity, execution costs, permissions and protective limits
              still apply. A matching signal may never appear.
            </p>
          </div>
        </div>
      </section>
      <section className="landing-section" id="see-the-loop">
        <div className="landing-section-head">
          <div>
            <h2>See why it trades.</h2>
          </div>
          <p>
            An agent doesn’t buy just because it is running. Explore how a few
            checks can change a decision.
          </p>
        </div>
        <div className="decision-demo">
          <div className="demo-controls">
            <span className="demo-label">TRY A FICTIONAL MARKET</span>
            <h3>Change the conditions.</h3>
            <p>These switches only affect this illustration.</p>
            {[
              { label: "Enough liquidity", value: liquid, set: setLiquid },
              {
                label: "Strategy signal matches",
                value: signal,
                set: setSignal,
              },
              { label: "Market data is fresh", value: fresh, set: setFresh },
            ].map((x) => (
              <button
                key={x.label}
                className="demo-toggle"
                role="switch"
                aria-checked={x.value}
                onClick={() => x.set(!x.value)}
              >
                <span>{x.label}</span>
                <span className={`toggle-track ${x.value ? "on" : ""}`}>
                  <i />
                </span>
              </button>
            ))}
          </div>
          <div
            className={`demo-result ${ready ? "eligible" : "waiting"}`}
            aria-live="polite"
          >
            <span className="demo-label">
              ILLUSTRATIVE DECISION · NO LIVE TRADES
            </span>
            <div className="decision-symbol">
              {ready ? <Check size={34} /> : <Pause size={30} />}
            </div>
            <h3>
              {ready ? "Ready for the next checks" : "Skip this candidate"}
            </h3>
            <p>
              {!fresh
                ? "Wait for verified, fresh market data."
                : !liquid
                  ? "Available liquidity is below the selected threshold."
                  : !signal
                    ? "The market does not match the strategy’s entry signal."
                    : "These three checks pass. A real order still needs valid permission, available budget, fee checks and successful transaction simulation."}
            </p>
            <div className="demo-checks">
              {[liquid, signal, fresh].map((pass, i) => (
                <span key={i} className={pass ? "pass" : ""}>
                  {pass ? "✓" : "–"} {["Liquidity", "Signal", "Fresh data"][i]}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>
      <section className="landing-section getting-started">
        <div>
          <span className="landing-kicker">03 / FROM IDEA TO AGENT</span>
          <h2>
            A few choices.
            <br />
            Then your agent takes watch.
          </h2>
          <div className="start-steps">
            {steps.map((s, i) => (
              <button
                key={s.title}
                aria-pressed={step === i}
                onClick={() => setStep(i)}
              >
                {s.title}
                <ChevronRight size={18} />
              </button>
            ))}
          </div>
        </div>
        <div className="start-detail" aria-live="polite">
          {(() => {
            const Icon = steps[step].icon;
            return <Icon size={30} />;
          })()}
          <h3>{steps[step].title}</h3>
          <p>{steps[step].text}</p>
          <button
            className="text-button"
            onClick={() => setStep((step + 1) % steps.length)}
          >
            Next step <ArrowRight size={16} />
          </button>
        </div>
      </section>
      <section className="landing-faq">
        <h2>A little clarity before you start.</h2>
        {[
          [
            "Does Runloom need my browser to stay open?",
            "Live agents run on the service after activation. Closing your browser does not pause them. You can inspect their activity when you return.",
          ],
          [
            "Who controls my funds?",
            "Your wallet owns the separate agent wallet. You authorize a limited trading permission; withdrawals return to the owner. Connecting alone does not give Runloom permission to spend.",
          ],
          [
            "How do I stop or withdraw?",
            "Pause scheduling to stop new work. Manage wallet lets you pause the wallet, revoke trading permission and withdraw HYPE. Withdraw all HYPE does not sell token positions; each required transaction needs your wallet confirmation.",
          ],
          [
            "What happens when data or a service is unavailable?",
            "Trading may pause while the service verifies data and pending transactions. Position exits can also be delayed. Stop rules do not guarantee an execution price.",
          ],
        ].map(([q, a]) => (
          <details key={q}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </section>
      <section className="landing-end">
        <div>
          <span className="landing-kicker">MAKE IT YOURS</span>
          <h2>
            Your next agent starts
            <br />
            with your rules.
          </h2>
        </div>
        <button className="primary" onClick={() => onCreate()}>
          Open Agent studio <ArrowRight size={18} />
        </button>
      </section>
      <p className="landing-risk">
        Runloom uses programmed rules. Crypto trading can lose
        all deposited funds. Network and protocol fees apply.
      </p>
    </div>
  );
}
