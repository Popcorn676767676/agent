const destination = "https://loopi.loopi-agent-studio.workers.dev";
function browserHandoff() {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  // All markup/scripts are constant; no request URL or stored draft is interpolated.
  // Browser-only drafts stay on the old origin and can be downloaded privately.
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LOOPI has moved</title>
    <style>body{background:#faf8f1;color:#51485f;font:18px system-ui;margin:0;padding:10vh 7vw}main{max-width:620px;margin:auto;background:#fffdf8;border:1px solid #d9cde8;border-radius:24px;padding:32px}h1{font-size:36px}a,button{display:inline-block;background:#e2efb0;color:#51485f;padding:14px 20px;border:1px solid #b7bf98;border-radius:12px;font:inherit;text-decoration:none;margin:8px 8px 0 0}p{line-height:1.6}[hidden]{display:none}</style>
    <main><strong>LOOPI</strong><h1>Your agents have moved.</h1><p>Your saved agents and settings history are available on the new site. Sign in with the same wallet.</p>
    <p id="draft-note" hidden>A browser draft is saved on this old address. Download a copy before continuing. Your draft will stay in this browser until you clear it.</p>
    <button id="download" hidden>Download browser draft</button><a href="${destination}">Open LOOPI →</a><noscript><p>Use the link above to continue.</p></noscript></main>
    <script nonce="${nonce}">let draft=null;try{draft=localStorage.getItem('loopi-draft')}catch{}if(draft){document.getElementById('draft-note').hidden=false;const button=document.getElementById('download');button.hidden=false;button.onclick=()=>{const link=document.createElement('a');const url=URL.createObjectURL(new Blob([draft],{type:'application/json'}));link.href=url;link.download='loopi-browser-draft.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}}else{location.replace('${destination}')}</script></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  );
}
export function studioCutover(
  request: Request,
  mode: string | undefined,
): Response | null {
  if (!mode || mode === "off") return null;
  if (mode !== "freeze" && mode !== "redirect")
    return Response.json(
      { error: "Studio maintenance configuration is invalid" },
      { status: 503 },
    );
  const url = new URL(request.url);
  const api = url.pathname === "/api" || url.pathname.startsWith("/api/");
  const headers = { "Cache-Control": "no-store", "Retry-After": "30" };
  if (mode === "freeze") {
    if (api && !["GET", "HEAD", "OPTIONS"].includes(request.method))
      return Response.json(
        {
          error:
            "LOOPI is moving saved settings. Please retry shortly; your existing agents are preserved.",
          code: "STUDIO_MAINTENANCE",
        },
        { status: 503, headers },
      );
    return null;
  }
  if (api || !["GET", "HEAD"].includes(request.method))
    return Response.json(
      {
        error:
          "LOOPI has moved. Open the new site and sign in again to access your saved agents.",
        code: "STUDIO_MOVED",
        destination,
      },
      { status: 409, headers },
    );
  // Never forward sessions or query secrets. The handoff preserves local drafts.
  return browserHandoff();
}
