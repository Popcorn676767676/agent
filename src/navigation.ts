export type SavedNavigation = {
  page: "home" | "studio" | "agents" | "detail";
  agentId?: string;
};
export function readNavigation(): SavedNavigation {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem("loopi-navigation") || "null",
    );
    if (!saved || !["home", "studio", "agents", "detail"].includes(saved.page))
      return { page: "home" };
    const agentId =
      typeof saved.agentId === "string" &&
      /^[a-zA-Z0-9-]{1,100}$/.test(saved.agentId)
        ? saved.agentId
        : undefined;
    return saved.page === "detail" && !agentId
      ? { page: "agents" }
      : { page: saved.page, agentId };
  } catch {
    return { page: "home" };
  }
}
export function saveNavigation(page: string, agentId?: string) {
  try {
    sessionStorage.setItem(
      "loopi-navigation",
      JSON.stringify({ page, agentId }),
    );
  } catch {
    // Storage restrictions must not prevent ordinary navigation.
  }
}
