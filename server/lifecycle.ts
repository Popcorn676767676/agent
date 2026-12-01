import type { Agent, AgentState } from "../shared/config";
export function transition(agent: Agent, action: string): AgentState {
  switch (action) {
    case "pause":
      if (agent.status === "archived")
        throw new Error("Archived agents cannot be paused");
      return "paused";
    case "archive":
      if (agent.status === "active")
        throw new Error("Pause the agent before archiving");
      return "archived";
    case "authorize":
      if (agent.status === "active" || agent.status === "archived")
        throw new Error("Pause before authorization");
      return "awaiting authorization";
    case "activate":
      if (
        !["paused", "unfunded", "awaiting authorization", "error"].includes(
          agent.status,
        )
      )
        throw new Error("Review and authorize the wallet first");
      return "active";
    default:
      throw new Error("Unknown lifecycle action");
  }
}
