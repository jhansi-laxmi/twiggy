import authRoutes from "./routes/authRoutes";
import cartRoutes from "./routes/cartRoutes";
import dishRoutes from "./routes/dishRoutes";
import evalRoutes from "./routes/evalRoutes";
import menuRoutes from "./routes/menuRoutes";
import restaurantRoutes from "./routes/restaurantRoutes";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import mongoose from "mongoose";
import {
  connectDB,
  startDBReconnectLoop,
  stopDBReconnectLoop
} from "./config/database";
import orderRoutes from "./routes/orderRoutes";
import {
  startOrderLifecycleSimulator,
  stopOrderLifecycleSimulator
} from "./utils/orderLifecycle";

dotenv.config();

const app = express();

// Use simple query parsing so operator injection keys like ?city[$ne]=... stay plain strings.
app.set("query parser", "simple");

// Reject operator-injection-like query keys across all API routes.
app.use((req, res, next) => {
  for (const key of Object.keys(req.query || {})) {
    if (key.startsWith("$") || key.includes("[") || key.includes("]")) {
      res.status(400).json({
        success: false,
        message: "Invalid query parameter syntax."
      });
      return;
    }
  }
  next();
});

const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:5000",
  "http://127.0.0.1:5000",
  "http://localhost:5001",
  "http://127.0.0.1:5001",
  "http://localhost:6274",
  "http://127.0.0.1:6274"
];

const envOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const ALLOWED_ORIGINS = new Set(
  envOrigins.length > 0 ? envOrigins : DEFAULT_ALLOWED_ORIGINS
);

// Reject untrusted browser origins explicitly before CORS headers are emitted.
// Requests without an Origin header (CLI, server-to-server, MCP server, tests) remain allowed.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    res.status(403).json({
      success: false,
      message: `Origin not allowed: ${origin}`
    });
    return;
  }
  next();
});

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || ALLOWED_ORIGINS.has(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    allowedHeaders: ["Content-Type", "Accept", "Authorization"],
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]
  })
);
app.use(express.json());
app.use("/api/auth", authRoutes);
app.use("/api/eval", evalRoutes);
app.use("/api/restaurants", restaurantRoutes);
app.use("/api/restaurants", menuRoutes);
app.use("/api/dishes", dishRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/orders", orderRoutes);
app.get("/", (req, res) => {
  res.json({
    message: "Welcome to Twiggy Commerce API!"
  });
});

app.get("/api/health", (req, res) => {
  const connected = mongoose.connection.readyState === 1;
  res.status(connected ? 200 : 503).json({
    status: connected ? "ok" : "degraded",
    database: connected ? "connected" : "disconnected"
  });
});

const PORT = process.env.PORT || 5000;

async function startServer() {
  const connected = await connectDB();
  if (!connected) {
    console.warn("Starting HTTP server in degraded mode (HTTP 503 on DB-backed routes) while retrying MongoDB...");
  }
  startDBReconnectLoop();
  startOrderLifecycleSimulator();

  const server = app.listen(PORT, () => {
    console.log(`Twiggy API running on port ${PORT}`);
  });

  const shutdown = () => {
    stopDBReconnectLoop();
    stopOrderLifecycleSimulator();
    server.close(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

startServer();
