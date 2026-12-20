import express from "express"
import cors from "cors"
import dotenv from "dotenv"; 
import { performance } from "node:perf_hooks";
import { recordApiRequest } from "./src/services/apiTelemetryService.js";
dotenv.config();
const app = express();
import router from "./src/routes/auth/authRoutes.js";
import routerAdmin from "./src/routes/admin/adminRoutes.js";
import orderRoutes from "./src/routes/order/orderRoutes.js";
import shipperRoutes from "./src/routes/shipper/shipperRoutes.js";
import customerRoutes from "./src/routes/customer/customerRoutes.js";
import userRoutes from "./src/routes/user/userRoutes.js";
import { isGeminiConfigured } from "./src/services/orderAssistantService.js";
import { installDnsFallback } from "./src/config/dnsFallback.js";
installDnsFallback();
// Middleware
app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use((req, res, next) => {
  const startedAt = performance.now();
  res.once("finish", () => {
    recordApiRequest({
      statusCode: res.statusCode,
      durationMs: performance.now() - startedAt
    });
  });
  next();
});

// Serve static files from the data/img directory
app.use('/data/img', express.static('src/data/img'));

// Test route
app.get("/", (req, res) => {
  res.json({ message: "Welcome to the server" });
});
app.use("/api", router );
app.use("/api/admin", routerAdmin);
app.use("/api/orders", orderRoutes);
app.use("/api/shipper", shipperRoutes);
app.use("/api/customer", customerRoutes);
app.use("/api/user", userRoutes);

// Set port and start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server is running on port ${PORT}`);
  console.log(`Gemini order assistant key: ${isGeminiConfigured() ? 'configured' : 'missing'}`);
});
