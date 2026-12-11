// Verify the ProviderLimits console TypeError is gone: load /dashboard/quota,
// watch console errors + failed /api/providers/client requests for 75s
// (long enough to cover one 60s auto-refresh tick).
import WebSocket from "ws";

const PORT = 9333;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === "page");
if (!target) { console.error("no target"); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });

let id = 0;
const pending = new Map();
const consoleErrors = [];
const consoleWarns = [];
const failedRequests = [];
const clientCalls = [];

ws.on("message", (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    return;
  }
  if (msg.method === "Runtime.consoleAPICalled") {
    const text = msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
    if (msg.params.type === "error") consoleErrors.push(text.slice(0, 300));
    if (msg.params.type === "warning" && /ProviderLimits/.test(text)) consoleWarns.push(text.slice(0, 200));
  }
  if (msg.method === "Runtime.exceptionThrown") {
    consoleErrors.push("[exception] " + (msg.params.exceptionDetails?.exception?.description || "").slice(0, 300));
  }
  if (msg.method === "Network.requestWillBeSent" && msg.params.request.url.includes("/api/providers/client")) {
    clientCalls.push(msg.params.request.url);
  }
  if (msg.method === "Network.loadingFailed") {
    failedRequests.push({ id: msg.params.requestId, err: msg.params.errorText });
  }
});

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id;
  pending.set(i, { resolve, reject });
  ws.send(JSON.stringify({ id: i, method, params }));
  setTimeout(() => { if (pending.has(i)) { pending.delete(i); reject(new Error("timeout " + method)); } }, 30000);
});

await send("Page.enable");
await send("Network.enable");
await send("Runtime.enable");

console.log("loading /dashboard/quota ...");
await send("Page.navigate", { url: "http://127.0.0.1:20127/dashboard/quota" });
await wait(75000);

const state = await send("Runtime.evaluate", {
  expression: `(() => {
    const text = document.body.innerText;
    return {
      url: location.href,
      hasQuotaTable: /quota|connection/i.test(text),
      rows: document.querySelectorAll('table tbody tr').length,
      bodySnippet: text.slice(0, 220),
    };
  })()`,
  returnByValue: true,
});

console.log("\n=== RESULT ===");
console.log("page:", JSON.stringify(state.result.value, null, 2));
console.log(`providers/client calls: ${clientCalls.length}`);
console.log(`failed requests (all types): ${failedRequests.length}`);
console.log(`console errors: ${consoleErrors.length}`);
for (const e of consoleErrors.slice(0, 10)) console.log("  ERR " + e);
console.log(`ProviderLimits warnings: ${consoleWarns.length}`);
for (const w of consoleWarns.slice(0, 5)) console.log("  WARN " + w);

ws.close();
process.exit(0);

