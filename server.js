require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("node:path");
const { randomBytes } = require("node:crypto");

const app = express();
const port = Number(process.env.PORT) || 3000;
const apiKey = process.env.GEMINI_API_KEY;
const allowedOrigins = new Set([
  "https://bhanutejasubbareddy.github.io",
  "http://localhost",
  "http://127.0.0.1",
]);
const localOrigin = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;

app.use(cors((request, callback) => {
  const origin = request.header("Origin");
  if (!origin) return callback(null, { origin: true });
  let sameHost = false;
  try {
    const requestHost = (request.header("x-forwarded-host") || request.header("host") || "").split(",")[0].trim();
    sameHost = Boolean(requestHost) && new URL(origin).host === requestHost;
  } catch {
    sameHost = false;
  }
  if (sameHost || allowedOrigins.has(origin) || localOrigin.test(origin)) {
    return callback(null, {
      origin: true,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type"],
      maxAge: 600,
    });
  }
  return callback(new Error("This origin is not allowed to use the Crave API."));
}));
app.use(express.json({ limit: "1mb" }));

const MENU = [
  { id: "chicken-dum-biryani", name: "Chicken Dum Biryani", category: "Biryani", price: 249 },
  { id: "paneer-biryani", name: "Paneer Biryani", category: "Biryani", price: 219 },
  { id: "mutton-fry-piece-biryani", name: "Mutton Fry Piece Biryani", category: "Biryani", price: 329 },
  { id: "veg-biryani", name: "Vegetable Biryani", category: "Biryani", price: 189 },
  { id: "masala-dosa", name: "Masala Dosa", category: "South Indian", price: 119 },
  { id: "paneer-butter-masala", name: "Paneer Butter Masala", category: "Curry", price: 239 },
];
const orders = {};

function asyncRoute(handler) {
  return (request, response, next) => Promise.resolve(handler(request, response, next)).catch(next);
}

app.get("/api/order-agent", (_request, response) => {
  response.set("Cache-Control", "no-store").json({ status: "ok", geminiConfigured: Boolean(apiKey) });
});

// Existing food-analysis contract and behavior: POST { food } -> { analysis }.
app.post("/api/analyze-food", asyncRoute(async (request, response) => {
  const food = typeof request.body?.food === "string" ? request.body.food.trim() : "";
  if (food.length < 2 || food.length > 500) {
    return response.status(400).json({ error: "Enter a food description between 2 and 500 characters." });
  }
  if (!apiKey) return response.status(503).json({ error: "Gemini is not configured. Set GEMINI_API_KEY on the server." });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const resultResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Analyze this food item: "${food}". Briefly describe what it is, likely ingredients and flavor, and general nutrition considerations. Clearly label nutrition as an estimate, mention ingredients and allergies can vary, and do not give medical advice.` }] }],
          generationConfig: { maxOutputTokens: 512 },
        }),
        signal: controller.signal,
      },
    );
    const result = await resultResponse.json();
    const analysis = result.candidates?.[0]?.content?.parts?.map((part) => part.text).filter(Boolean).join("\n").trim();
    if (!resultResponse.ok || !analysis) {
      console.error("Gemini food analysis returned an error.", result.error?.message || resultResponse.status);
      return response.status(502).json({ error: "Gemini couldn't analyze that food item. Please try again." });
    }
    return response.json({ analysis });
  } catch (error) {
    if (error.name === "AbortError") return response.status(504).json({ error: "Gemini took too long to respond. Please try again." });
    console.error("Gemini food analysis request failed.", error);
    return response.status(502).json({ error: "Couldn't reach Gemini. Check your connection and try again." });
  } finally {
    clearTimeout(timeout);
  }
}));

// Menu-aware recommendations power the Crave AI feed. Gemini sees only catalog data
// supplied by the client; returned IDs are validated against that same catalog.
app.post("/api/recommend-food", asyncRoute(async (request, response) => {
  const prompt = typeof request.body?.prompt === "string" ? request.body.prompt.trim() : "";
  const menu = Array.isArray(request.body?.menu) ? request.body.menu : [];
  if (!prompt || prompt.length > 1000) return response.status(400).json({ error: "Enter a craving between 1 and 1000 characters." });
  if (!menu.length || menu.length > 500) return response.status(400).json({ error: "A valid Crave menu is required." });
  const safeMenu = menu.filter((item) => item && typeof item.id === "string" && typeof item.name === "string" && Number.isFinite(Number(item.price)))
    .map((item) => ({ id: item.id.slice(0, 140), name: item.name.slice(0, 120), description: String(item.description || "").slice(0, 400), price: Number(item.price), veg: Boolean(item.veg), tags: String(item.tags || "").slice(0, 500), restaurant: String(item.restaurant || "").slice(0, 120), rating: Number(item.rating) || 0, delivery: Number(item.delivery) || 60 }));
  if (!safeMenu.length) return response.status(400).json({ error: "The Crave menu contains no usable dishes." });
  if (!apiKey) return response.status(503).json({ error: "Gemini is not configured. Use local recommendations." });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const geminiResponse = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: `You are Crave AI, a helpful food recommender. Recommend up to 8 suitable menu entries and use only exact IDs from the menu. Respect dietary and budget constraints. Return strict JSON only in this exact shape: {"reply":"one short friendly sentence","dishIds":["id1","id2"]}. Menu JSON: ${JSON.stringify(safeMenu)}` }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 400 },
      }), signal: controller.signal,
    });
    const result = await geminiResponse.json();
    if (!geminiResponse.ok) {
      console.error("Gemini food recommendation failed.", result.error?.message || geminiResponse.status);
      return response.status(502).json({ error: "Gemini recommendations are unavailable." });
    }
    const raw = result.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
    let recommendation;
    try { recommendation = JSON.parse(raw); } catch { return response.status(502).json({ error: "Gemini returned invalid recommendation data." }); }
    const allowedIds = new Set(safeMenu.map((item) => item.id));
    const dishIds = Array.isArray(recommendation.dishIds) ? [...new Set(recommendation.dishIds.filter((id) => typeof id === "string" && allowedIds.has(id)))].slice(0, 8) : [];
    if (!dishIds.length) return response.status(502).json({ error: "Gemini returned no valid menu matches." });
    return response.json({ reply: String(recommendation.reply || "Here are a few picks for you.").slice(0, 220), dishIds });
  } catch (error) {
    if (error.name === "AbortError") return response.status(504).json({ error: "Gemini recommendations timed out." });
    console.error("Gemini recommendation request failed.", error);
    return response.status(502).json({ error: "Couldn't reach Gemini recommendations." });
  } finally {
    clearTimeout(timeout);
  }
}));

app.post("/api/order-agent", asyncRoute(async (request, response) => {
  const { action } = request.body || {};
  if (action === "CONFIRM_PAYMENT") {
    const orderId = typeof request.body.orderId === "string" ? request.body.orderId : "";
    const order = orders[orderId];
    if (!order) return response.status(404).json({ error: "Order not found. Please start a new order." });
    if (order.status === "CONFIRMED") {
      return response.json({ status: order.status, orderId, item: order.item, amount: order.amount, reply: `పేమెంట్ అందింది! మీ ${order.item} (₹${order.amount}) ఆర్డర్ కన్ఫర్మ్ అయింది. Order ID: ${orderId}` });
    }
    order.status = "CONFIRMED";
    return response.json({ status: "CONFIRMED", orderId, item: order.item, amount: order.amount, reply: `పేమెంట్ అందింది! మీ ${order.item} (₹${order.amount}) ఆర్డర్ కన్ఫర్మ్ అయింది. Order ID: ${orderId}` });
  }
  if (action !== "CHAT") return response.status(400).json({ error: "Use action CHAT or CONFIRM_PAYMENT." });
  const message = typeof request.body.message === "string" ? request.body.message.trim() : "";
  if (!message || message.length > 1000) return response.status(400).json({ error: "Enter a message between 1 and 1000 characters." });
  if (!apiKey) return response.status(503).json({ error: "Gemini is not configured. Set GEMINI_API_KEY on the API server." });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const geminiResponse = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: `You are Crave's friendly food-order assistant. Understand Telugu and English (including "నాకు బిర్యానీ కావాలి" and "I want Biryani"). Match orders only to this menu and use exact item names/prices: ${JSON.stringify(MENU)}. If the user wants an item, return REQUEST_PAYMENT with exact menu name, exact numeric price, and a friendly Telugu/English summary asking them to complete UPI payment. If it is general chat/menu inquiry, return CHAT and helpful reply listing available items. Never invent items or prices. Return only the requested JSON object.` }] },
        contents: [{ role: "user", parts: [{ text: message }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 500 },
      }),
      signal: controller.signal,
    });
    const result = await geminiResponse.json();
    if (!geminiResponse.ok) {
      console.error("Gemini order request failed.", result.error?.message || geminiResponse.status);
      return response.status(502).json({ error: "Gemini couldn't process your request. Please try again." });
    }
    const raw = result.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
    let decision;
    try { decision = JSON.parse(raw); } catch { return response.status(502).json({ error: "The order assistant returned an invalid response. Please try again." }); }
    if (decision.action === "CHAT") return response.json({ status: "CHAT", reply: String(decision.reply || `Available: ${MENU.map((item) => item.name).join(", ")}.`).slice(0, 1000) });
    if (decision.action !== "REQUEST_PAYMENT") return response.status(502).json({ error: "The order assistant returned an unsupported action." });

    const menuItem = MENU.find((item) => item.name === decision.item);
    if (!menuItem || Number(decision.amount) !== menuItem.price) {
      return response.status(502).json({ error: "That item or price is not available in Crave's menu. Please try again." });
    }
    const orderId = `ORD_${Date.now()}_${randomBytes(3).toString("hex").toUpperCase()}`;
    const amount = menuItem.price;
    const upiUri = `upi://pay?pa=${encodeURIComponent(process.env.MERCHANT_UPI_ID || "cravefood@upi")}&pn=Crave&am=${amount}&cu=INR&tn=${encodeURIComponent(orderId)}`;
    orders[orderId] = { orderId, item: menuItem.name, amount, status: "AWAITING_PAYMENT", createdAt: new Date().toISOString() };
    return response.json({ status: "AWAITING_PAYMENT", orderId, item: menuItem.name, amount, upiUri, reply: String(decision.reply || `Please complete UPI payment for ${menuItem.name} (₹${amount}).`).slice(0, 1000) });
  } catch (error) {
    if (error.name === "AbortError") return response.status(504).json({ error: "Gemini took too long to respond. Please try again." });
    console.error("Order-agent request failed.", error);
    return response.status(502).json({ error: "Couldn't reach the order service. Please try again." });
  } finally {
    clearTimeout(timeout);
  }
}));

app.all("/api/{*splat}", (_request, response) => {
  return response.status(404).json({ error: "API route not found." });
});

async function startServer() {
  if (process.env.NODE_ENV === "production") {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("/{*splat}", (_request, response) => {
      return response.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  app.use((error, _request, response, _next) => {
    if (error instanceof SyntaxError && "body" in error) return response.status(400).json({ error: "Request body must be valid JSON." });
    if (error.message?.includes("origin")) return response.status(403).json({ error: "This origin is not allowed to use the Crave API." });
    console.error("Unhandled API error.", error);
    return response.status(500).json({ error: "Something went wrong. Please try again." });
  });

  app.listen(port, "0.0.0.0", () => {
    console.log(`Crave server listening on http://0.0.0.0:${port}`);
    if (!apiKey) console.warn("Set GEMINI_API_KEY in the backend environment to enable AI endpoints.");
  });
}

startServer().catch((error) => {
  console.error("Failed to start Crave server.", error);
  process.exit(1);
});
