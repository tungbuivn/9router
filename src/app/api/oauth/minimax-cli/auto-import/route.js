import { NextResponse } from "next/server";
import { createProviderConnection, getProviderConnections, updateProviderConnection } from "@/models";
import { readMmxCliCredentials } from "@/lib/oauth/utils/minimaxCliCredentials";
import { refreshMiniMaxCodeToken } from "open-sse/services/tokenRefresh/providers.js";

/**
 * GET /api/oauth/minimax-cli/auto-import
 * Report whether the MiniMax Code CLI (mmx) is signed in on this host.
 * Read-only: the token itself never leaves the server — the response only
 * reports which provider the session belongs to and when it expires.
 */
export async function GET() {
  try {
    const creds = await readMmxCliCredentials();
    if (!creds.found) {
      return NextResponse.json({
        found: false,
        error: creds.error || "MiniMax CLI credentials not found",
      });
    }
    return NextResponse.json({
      found: true,
      source: creds.source,
      provider: creds.provider,
      region: creds.region,
      expiresAt: creds.expiresAt,
      hasRefreshToken: !!creds.refreshToken,
    });
  } catch (error) {
    console.log("MiniMax CLI auto-import error:", error);
    return NextResponse.json(
      { found: false, error: error.message || "Failed to read MiniMax CLI credentials" },
      { status: 500 },
    );
  }
}

/**
 * POST /api/oauth/minimax-cli/auto-import
 * Import the MiniMax Code CLI's signed-in session as a provider connection.
 *
 * Body (optional): { provider?: "minimax-code" | "minimax-code-global" }
 * When omitted the CLI's own region decides which provider the session goes to.
 */
export async function POST(request) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch {
      // Body is optional
    }

    const creds = await readMmxCliCredentials();
    if (!creds.found) {
      return NextResponse.json(
        { error: creds.error || "MiniMax CLI credentials not found" },
        { status: 404 },
      );
    }

    const provider = body?.provider || creds.provider || "minimax-code-global";
    let accessToken = creds.accessToken;
    let refreshToken = creds.refreshToken;
    let expiresAt = creds.expiresAt;

    // Renew an expired/near-expiry access token before storing it. MiniMax
    // refresh tokens are single-use, so a failure here must not consume the
    // only copy we have — we keep the stored one and report it.
    const isExpired = expiresAt ? new Date(expiresAt).getTime() <= Date.now() + 60000 : false;
    if ((!accessToken || isExpired) && refreshToken) {
      try {
        const refreshed = await refreshMiniMaxCodeToken(provider, refreshToken, console);
        if (refreshed?.accessToken) {
          accessToken = refreshed.accessToken;
          if (refreshed.refreshToken) refreshToken = refreshed.refreshToken;
          if (refreshed.expiresAt) {
            expiresAt = refreshed.expiresAt;
          } else if (refreshed.expiresIn) {
            expiresAt = new Date(Date.now() + refreshed.expiresIn * 1000).toISOString();
          }
        }
      } catch (e) {
        console.warn("[minimax-cli-auto-import] Proactive token refresh failed:", e.message);
      }
    }

    if (!accessToken) {
      return NextResponse.json(
        { error: "No usable access token found in the MiniMax CLI session." },
        { status: 400 },
      );
    }

    const existingConnections = await getProviderConnections({ provider });
    const existing = existingConnections.find(
      (conn) => conn.providerSpecificData?.minimaxCliImport === true
    );

    const basePayload = {
      provider,
      authType: "oauth",
      accessToken,
      refreshToken: refreshToken || null,
      expiresAt: expiresAt || null,
      displayName: "MiniMax CLI",
      providerSpecificData: {
        authMethod: "device_code",
        minimaxCliImport: true,
        ...(creds.region ? { region: creds.region } : {}),
      },
      testStatus: "active",
    };

    if (existing) {
      const updated = await updateProviderConnection(existing.id, basePayload);
      return NextResponse.json({
        success: true,
        provider,
        reused: true,
        id: updated?.id || existing.id,
      });
    }

    const connection = await createProviderConnection(basePayload);
    return NextResponse.json({
      success: true,
      provider,
      reused: false,
      id: connection.id,
    });
  } catch (error) {
    console.log("MiniMax CLI import error:", error);
    return NextResponse.json({ error: error.message || "Import failed" }, { status: 500 });
  }
}
