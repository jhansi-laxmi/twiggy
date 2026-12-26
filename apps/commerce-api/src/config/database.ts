
import mongoose from "mongoose";
import dns from "node:dns";
import net from "node:net";

let listenersRegistered = false;
let customDnsApplied = false;
let connectInFlight: Promise<boolean> | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;

const READY_STATE_LABELS: Record<number, string> = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting"
};

function formatReadyState(state: number): string {
  return `${state} (${READY_STATE_LABELS[state] || "unknown"})`;
}

/**
 * Redacts any MongoDB connection URI or credential-like substrings before logging.
 */
export function sanitizeMongoErrorMessage(message: string): string {
  return String(message || "").replace(
    /mongodb(?:\+srv)?:\/\/[^\s'"]+/gi,
    "mongodb://[REDACTED]"
  );
}

/**
 * Parses opt-in CUSTOM_DNS_SERVERS (e.g. "8.8.8.8,1.1.1.1").
 * Returns null when unset/empty so platforms like Render use their native DNS resolver.
 */
export function resolveCustomDnsServers(
  rawEnv: string | undefined = process.env.CUSTOM_DNS_SERVERS
): string[] | null {
  if (!rawEnv || !rawEnv.trim()) return null;
  const parsed = rawEnv
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && net.isIP(entry) !== 0);
  return parsed.length > 0 ? parsed : null;
}

function applyOptInDnsServers(): "native" | "custom" {
  const servers = resolveCustomDnsServers();
  if (!servers) {
    return "native";
  }
  if (!customDnsApplied) {
    try {
      dns.setServers(servers);
      customDnsApplied = true;
      console.log(
        `[${new Date().toISOString()}] MongoDB DNS: using opt-in CUSTOM_DNS_SERVERS (${servers.join(", ")})`
      );
    } catch (error) {
      const err = error as { code?: string; message?: string };
      console.warn(
        `[${new Date().toISOString()}] Failed to apply CUSTOM_DNS_SERVERS; falling back to native DNS:`,
        {
          code: err?.code,
          message: sanitizeMongoErrorMessage(err?.message || String(error))
        }
      );
      return "native";
    }
  }
  return "custom";
}

function registerConnectionListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;
  mongoose.connection.on("disconnected", () => {
    console.warn(
      `[${new Date().toISOString()}] MongoDB disconnected. readyState=${formatReadyState(mongoose.connection.readyState)}`
    );
  });
  mongoose.connection.on("reconnected", () => {
    console.log(
      `[${new Date().toISOString()}] MongoDB reconnected. readyState=${formatReadyState(mongoose.connection.readyState)}`
    );
  });
  mongoose.connection.on("error", (error: unknown) => {
    const err = error as { name?: string; code?: string | number; message?: string };
    console.error(
      `[${new Date().toISOString()}] MongoDB connection error event:`,
      {
        name: err?.name || "Error",
        code: err?.code,
        readyState: formatReadyState(mongoose.connection.readyState),
        message: sanitizeMongoErrorMessage(err?.message || String(error))
      }
    );
  });
}

/**
 * Attempts to connect to MongoDB without crashing the HTTP process on transient
 * Atlas outages so routes can return clean HTTP 503 responses instead of causing
 * client "Failed to fetch" connection-refused errors.
 * Uses the platform's native DNS resolver by default (opt-in via CUSTOM_DNS_SERVERS).
 * Never logs MONGODB_URI or credentials.
 */
export async function connectDB(): Promise<boolean> {
  if (mongoose.connection.readyState === 1) return true;
  if (connectInFlight) return connectInFlight;

  connectInFlight = (async () => {
    const dnsMode = applyOptInDnsServers();
    try {
      const mongoURI = process.env.MONGODB_URI;
      if (!mongoURI) {
        console.error(
          `[${new Date().toISOString()}] MongoDB configuration error: MONGODB_URI is missing in environment.`
        );
        return false;
      }

      registerConnectionListeners();

      await mongoose.connect(mongoURI, {
        dbName: "twiggy",
        family: 4,
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
        socketTimeoutMS: 10000
      });

      console.log(
        `[${new Date().toISOString()}] MongoDB connected successfully! (db=twiggy, dns=${dnsMode}, readyState=${formatReadyState(mongoose.connection.readyState)})`
      );
      return true;
    } catch (error) {
      const err = error as {
        name?: string;
        code?: string | number;
        syscall?: string;
        hostname?: string;
        message?: string;
        cause?: { code?: string | number; syscall?: string; message?: string };
      };
      console.error(
        `[${new Date().toISOString()}] MongoDB connection failed (API will stay up and return 503 until connected):`,
        {
          name: err?.name || "Error",
          code: err?.code,
          syscall: err?.syscall,
          hostname: err?.hostname,
          dnsMode,
          readyState: formatReadyState(mongoose.connection.readyState),
          message: sanitizeMongoErrorMessage(err?.message || String(error)),
          ...(err?.cause
            ? {
                causeCode: err.cause.code,
                causeSyscall: err.cause.syscall,
                causeMessage: sanitizeMongoErrorMessage(err.cause.message || "")
              }
            : {})
        }
      );
      return false;
    } finally {
      connectInFlight = null;
    }
  })();

  return connectInFlight;
}

export function startDBReconnectLoop(intervalMs = 10_000): void {
  if (retryTimer) return;
  retryTimer = setInterval(() => {
    if (mongoose.connection.readyState === 0 && !connectInFlight) {
      void connectDB();
    }
  }, intervalMs);
  if (typeof retryTimer.unref === "function") {
    retryTimer.unref();
  }
}

export function stopDBReconnectLoop(): void {
  if (retryTimer) {
    clearInterval(retryTimer);
    retryTimer = null;
  }
}
