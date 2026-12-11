import { readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";

// The MiniMax Code CLI ("mmx") keeps its OAuth session in a plain JSON file:
//   ~/.mmx/config.json
//
// Shape (verified against mmx 1.0.29):
// {
//   "region": "global",
//   "oauth": {
//     "access_token": "oat-...",
//     "refresh_token": "dfrt-...",
//     "expires_at": "2026-12-02T02:35:51.497Z",
//     "region": "global",
//     "resource_url": "https://api.minimax.io"
//   }
// }
//
// The China CLI writes the same shape with "region": "cn" and points
// resource_url at api.minimaxi.com; the region decides which provider the
// session belongs to.

/** Directory the mmx CLI stores its state in. */
export function getMmxHomePaths() {
  const home = homedir();
  const paths = [];
  if (process.env.MMX_HOME) paths.push(process.env.MMX_HOME);
  paths.push(join(home, ".mmx"));
  return paths;
}

/** Candidate config.json locations, in priority order. */
export function getMmxConfigPaths() {
  return getMmxHomePaths().map((dir) => join(dir, "config.json"));
}

const asToken = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
};

const asIsoDate = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

/**
 * Map the CLI's region hint onto one of our provider ids.
 *
 * "cn" / "china" → minimax-code (account.minimax.cn)
 * anything else   → minimax-code-global (account.minimax.io)
 */
export function regionToProvider(region, resourceUrl) {
  const haystack = `${region || ""} ${resourceUrl || ""}`.toLowerCase();
  if (haystack.includes("cn") || haystack.includes("minimaxi.com")) return "minimax-code";
  return "minimax-code-global";
}

/**
 * Parse the mmx CLI's config.json into a normalized credential shape.
 *
 * @returns {{ accessToken: string|null, refreshToken: string|null,
 *   expiresAt: string|null, region: string|null, provider: string,
 *   resourceUrl: string|null }|null}
 */
export function parseMmxConfig(raw) {
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const oauth = parsed.oauth && typeof parsed.oauth === "object" ? parsed.oauth : parsed;
  const accessToken = asToken(oauth.access_token ?? oauth.accessToken);
  const refreshToken = asToken(oauth.refresh_token ?? oauth.refreshToken);
  if (!accessToken && !refreshToken) return null;

  const region = typeof oauth.region === "string" ? oauth.region.trim() : null;
  const resourceUrl = typeof oauth.resource_url === "string" ? oauth.resource_url.trim() : null;

  return {
    accessToken,
    refreshToken,
    expiresAt: asIsoDate(oauth.expires_at ?? oauth.expiresAt),
    region: region || (typeof parsed.region === "string" ? parsed.region.trim() : null),
    provider: regionToProvider(region, resourceUrl),
    resourceUrl,
  };
}

/**
 * Read the MiniMax Code CLI's signed-in session from ~/.mmx/config.json.
 *
 * @returns {Promise<{ found: boolean, accessToken?: string|null,
 *   refreshToken?: string|null, expiresAt?: string|null, region?: string|null,
 *   provider?: string, source?: string, error?: string }>}
 */
export async function readMmxCliCredentials() {
  const paths = getMmxConfigPaths();
  let lastError = null;

  for (const configPath of paths) {
    let raw;
    try {
      raw = await readFile(configPath, "utf-8");
    } catch (err) {
      if (err?.code !== "ENOENT") lastError = err;
      continue;
    }

    const parsed = parseMmxConfig(raw);
    if (!parsed) {
      lastError = new Error(`${configPath} does not contain a usable MiniMax CLI session`);
      continue;
    }

    return {
      found: true,
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: parsed.expiresAt,
      region: parsed.region,
      provider: parsed.provider,
      source: configPath,
    };
  }

  return {
    found: false,
    error:
      lastError?.message ||
      "MiniMax CLI session not found. Sign in with `mmx login` first, then retry.",
  };
}
