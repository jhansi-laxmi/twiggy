
import mongoose from "mongoose";
import dns from "node:dns";

let listenersRegistered = false;
let connectInFlight: Promise<boolean> | null = null;
let retryTimer: ReturnType<typeof setInterval> | null = null;

function registerConnectionListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;
  mongoose.connection.on("disconnected", () => {
    console.warn("MongoDB disconnected.");
  });
  mongoose.connection.on("reconnected", () => {
    console.log("MongoDB reconnected.");
  });
}

/**
 * Attempts to connect to MongoDB without crashing the HTTP process on transient
 * Atlas outages so routes can return clean HTTP 503 responses instead of causing
 * client "Failed to fetch" connection-refused errors.
 * Never logs MONGODB_URI or credentials.
 */
export async function connectDB(): Promise<boolean> {
  if (mongoose.connection.readyState === 1) return true;
  if (connectInFlight) return connectInFlight;

  connectInFlight = (async () => {
    try {
      dns.setServers(["8.8.8.8", "1.1.1.1"]);

      const mongoURI = process.env.MONGODB_URI;
      if (!mongoURI) {
        console.error("MongoDB configuration error: MONGODB_URI is missing in .env");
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

      console.log("MongoDB connected successfully!");
      return true;
    } catch (error) {
      const err = error as { name?: string; code?: string | number; message?: string };
      console.error("MongoDB connection failed (API will stay up and return 503 until connected):", {
        name: err?.name || "Error",
        code: err?.code,
        message: err?.message || String(error)
      });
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
