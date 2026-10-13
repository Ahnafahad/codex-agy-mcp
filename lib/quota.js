import { execFile } from "node:child_process";
import { promisify } from "node:util";
import https from "node:https";

const execFileAsync = promisify(execFile);

/**
 * Finds 127.0.0.1 listening ports owned by any running `agy` process.
 * agy's CLI ships a local language-server companion (Connect RPC over HTTPS
 * on a self-signed cert) that exposes live plan/quota data via
 * GetUserStatus. This same technique is used by the community
 * antigravity-cli-check-usage-plugin (tanaikech/antigravity-cli-check-usage-plugin,
 * building on skainguyen1412/antigravity-usage's reverse-engineering).
 */
async function findAgyPorts() {
  if (process.platform === "win32") {
    return findAgyPortsWindows();
  }
  return findAgyPortsPosix();
}

async function findAgyPortsWindows() {
  const { stdout: tasklistOut } = await execFileAsync("tasklist", [
    "/FI",
    "IMAGENAME eq agy.exe",
    "/FO",
    "CSV",
    "/NH",
  ]).catch(() => ({ stdout: "" }));

  const pids = new Set();
  for (const line of tasklistOut.split("\n")) {
    const cols = line.split('","').map((c) => c.replace(/(^"|"$)/g, ""));
    if (cols[0] && cols[0].toLowerCase().includes("agy") && cols[1]) {
      pids.add(cols[1].trim());
    }
  }
  if (pids.size === 0) return [];

  const { stdout: netstatOut } = await execFileAsync("netstat", ["-ano", "-p", "tcp"]).catch(() => ({
    stdout: "",
  }));

  const ports = [];
  for (const line of netstatOut.split("\n")) {
    const m = line.match(/^\s*TCP\s+127\.0\.0\.1:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (m && pids.has(m[2])) {
      ports.push(Number(m[1]));
    }
  }
  return [...new Set(ports)];
}

async function findAgyPortsPosix() {
  let output = "";
  try {
    const { stdout } = await execFileAsync("ss", ["-tulpn"]);
    output = stdout;
  } catch {
    try {
      const { stdout } = await execFileAsync("netstat", ["-tulpn"]);
      output = stdout;
    } catch {
      return [];
    }
  }
  const ports = [];
  for (const line of output.split("\n")) {
    if (!line.includes("agy")) continue;
    const m = line.match(/127\.0\.0\.1:(\d+)/);
    if (m) ports.push(Number(m[1]));
  }
  return [...new Set(ports)];
}

function postGetUserStatus(port, timeoutMs = 2000) {
  const payload = JSON.stringify({
    metadata: { ideName: "antigravity", extensionName: "antigravity", locale: "en" },
  });
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/exa.language_server_pb.LanguageServerService/GetUserStatus",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "User-Agent": "antigravity",
          "Content-Length": Buffer.byteLength(payload),
        },
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            if (parsed && parsed.userStatus) resolve(parsed);
            else reject(new Error("no userStatus in response"));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function identifyFamily(nameOrId) {
  const s = (nameOrId || "").toLowerCase();
  if (s.includes("gemini")) return "GEMINI";
  if (s.includes("claude")) return "CLAUDE";
  if (s.includes("gpt")) return "GPT";
  return "OTHER";
}

/**
 * Returns live quota/plan data if any agy process is currently running with
 * its local RPC companion reachable, or { available: false, reason } if not.
 */
export async function checkLiveQuota() {
  const ports = await findAgyPorts();
  if (ports.length === 0) {
    return {
      available: false,
      reason:
        "No running agy process was found. Live quota is only queryable while at least one " +
        "agy process (interactive or headless) is active. Start an interactive `agy` session " +
        "in a terminal, or call agy_run once, then retry this tool.",
    };
  }

  let data = null;
  for (const port of ports) {
    try {
      data = await postGetUserStatus(port);
      if (data) break;
    } catch {
      // try next port
    }
  }

  if (!data) {
    return {
      available: false,
      reason: `Found agy process(es) on ports [${ports.join(", ")}] but none responded to the status RPC. It may still be starting up — retry shortly.`,
    };
  }

  const userStatus = data.userStatus || {};
  const plan = userStatus.planStatus?.planInfo || {};
  const configs = userStatus.cascadeModelConfigData?.clientModelConfigs || [];

  const models = configs
    .filter((m) => m.quotaInfo)
    .map((m) => ({
      label: m.label || m.modelOrAlias?.model || "Unknown",
      family: identifyFamily(`${m.label || ""} ${m.modelOrAlias?.model || ""}`),
      remainingPct: Math.round((m.quotaInfo.remainingFraction ?? 1) * 1000) / 10,
      resetTime: m.quotaInfo.resetTime || null,
    }));

  return {
    available: true,
    user: { name: userStatus.name, email: userStatus.email },
    plan: {
      name: plan.planName,
      tier: plan.teamsTier,
      availablePromptCredits: userStatus.planStatus?.availablePromptCredits,
      availableFlowCredits: userStatus.planStatus?.availableFlowCredits,
      monthlyPromptCredits: plan.monthlyPromptCredits,
      monthlyFlowCredits: plan.monthlyFlowCredits,
    },
    modelsByFamily: models,
  };
}
