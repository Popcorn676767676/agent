import type { Plan } from "../shared/config";

export const PLAN_LABELS: Record<Plan, string> = {
  "Early Bird": "Open Scan",
  "Trend Rider": "Momentum",
  "Quick Flip": "Net Move",
  "Dip Hunter": "Drawdown",
  "Launch Rider": "Curve Progress",
};

export function brandDecision(reason: string) {
  return reason.replace(
    /\b(Early Bird|Trend Rider|Quick Flip|Dip Hunter|Launch Rider|PONS)\b/g,
    (name) => name === "PONS" ? "Montra" : PLAN_LABELS[name as Plan],
  );
}

export const AVATAR_ART = {
  lavender: { asset: "avatar-01.webp", label: "Lilac" },
  lime: { asset: "avatar-02.webp", label: "Sky" },
  peach: { asset: "avatar-03.webp", label: "Peach" },
  mint: { asset: "avatar-04.webp", label: "Leaf" },
};
