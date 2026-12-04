const http = require("node:http");
const { randomBytes } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const path = require("node:path");

const port = Number(process.env.PORT) || 3000;
const apiKey = process.env.GEMINI_API_KEY;
const allowedOrigin = process.env.CRAVE_ALLOWED_ORIGIN;
const maxBodyLength = 4096;
const staticFiles = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/flash": ["index.html", "text/html; charset=utf-8"],
  "/orders": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/assets/crave-logo.svg": [path.join("assets", "crave-logo.svg"), "image/svg+xml; charset=utf-8"],
};

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request, bodyLimit = maxBodyLength) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > bodyLimit) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

async function analyzeFood(request, response) {
  if (!request.headers["content-type"]?.includes("application/json")) {
    sendJson(response, 415, { error: "Send the food description as JSON." });
    return;
  }

  const body = await readJsonBody(request);
  const food = typeof body?.food === "string" ? body.food.trim() : "";
  if (food.length < 2 || food.length > 500) {
    sendJson(response, 400, { error: "Enter a food description between 2 and 500 characters." });
    return;
  }
  if (!apiKey) {
    sendJson(response, 503, { error: "Gemini is not configured. Set GEMINI_API_KEY on the server and restart the app." });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const geminiResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `Analyze this food item: "${food}". Briefly describe what it is, likely ingredients and flavor, and general nutrition considerations. Clearly label nutrition as an estimate, mention that ingredients and allergies can vary, and do not give medical advice.`,
            }],
          }],
          generationConfig: { maxOutputTokens: 512 },
        }),
        signal: controller.signal,
      },
    );
    const result = await geminiResponse.json();
    const analysis = result.candidates?.[0]?.content?.parts
      ?.map((part) => part.text)
      .filter(Boolean)
      .join("\n")
      .trim();

    if (!geminiResponse.ok || !analysis) {
      console.error("Gemini food analysis returned an error.", {
        status: geminiResponse.status,
        message: result.error?.message || "No analysis was returned.",
      });
      sendJson(response, 502, { error: "Gemini couldn't analyze that food item. Please try again." });
      return;
    }
    sendJson(response, 200, { analysis });
  } catch (error) {
    if (error.name === "AbortError") {
      sendJson(response, 504, { error: "Gemini took too long to respond. Please try again." });
      return;
    }
    console.error("Gemini food analysis request failed.", error);
    sendJson(response, 502, { error: "Couldn't reach Gemini. Check your connection and try again." });
  } finally {
    clearTimeout(timeout);
  }
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function agentCatalog(catalog) {
  if (!Array.isArray(catalog) || catalog.length === 0 || catalog.length > 3000) {
    throw httpError(400, "The product catalog is missing or too large.");
  }

  const products = new Map();
  for (const item of catalog) {
    const productId = typeof item?.productId === "string" ? item.productId.trim() : "";
    const type = item?.type === "food" || item?.type === "grocery" ? item.type : "";
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    const unitPrice = Number(item?.unitPrice);
    if (!productId || productId.length > 180 || !type || !name || name.length > 160
        || !Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 100000
        || products.has(productId)) {
      throw httpError(400, "The product catalog contains invalid entries.");
    }
    products.set(productId, {
      productId,
      type,
      name,
      unitPrice,
      unit: typeof item.unit === "string" ? item.unit.slice(0, 60) : "",
      restaurant: typeof item.restaurant === "string" ? item.restaurant.slice(0, 120) : "",
      category: typeof item.category === "string" ? item.category.slice(0, 80) : "",
      description: typeof item.description === "string" ? item.description.slice(0, 400) : "",
    });
  }
  return products;
}

const agentSystemInstruction = `You are Crave's shopping assistant. Understand English, Telugu, and Tenglish and use the user's language in reply. Follow the tool sequence exactly: analyzeAndFindProducts, autoFillCart, then createOrderAndRequestUpi. Do not ask for intermediate confirmation. Use only product IDs in the provided catalog; never invent products or prices. For recipe/ingredient requests, prefer groceries; for requests to order prepared food, prefer restaurant dishes. Use integer quantities in the catalog's selling units, keep quantities between 1 and 50, and report unavailable ingredients instead of substituting unrelated products. If the user only asks for nutrition or information and doesn't request shopping, return no matched products and no order IDs. Nutrition is an estimate, not medical advice.`;

async function callAgentTool(apiKey, contents, declaration) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: agentSystemInstruction }] },
          contents,
          tools: [{ functionDeclarations: [declaration] }],
          toolConfig: {
            functionCallingConfig: {
              mode: "ANY",
              allowedFunctionNames: [declaration.name],
            },
          },
          generationConfig: { temperature: 0.15, maxOutputTokens: 1200 },
        }),
        signal: controller.signal,
      },
    );
    let result;
    try {
      result = await response.json();
    } catch {
      throw httpError(502, "Gemini returned an invalid response.");
    }
    if (!response.ok) {
      console.error("Gemini order agent returned an error.", {
        status: response.status,
        message: result.error?.message || "No details returned.",
      });
      throw httpError(502, "Gemini couldn't complete the order request. Please try again.");
    }

    const modelContent = result.candidates?.[0]?.content;
    const functionCall = modelContent?.parts?.find(
      (part) => part.functionCall?.name === declaration.name,
    )?.functionCall;
    if (!functionCall || typeof functionCall.args !== "object" || functionCall.args === null) {
      throw httpError(502, "Gemini didn't complete the required order-agent step.");
    }
    contents.push(modelContent);
    return functionCall.args;
  } catch (error) {
    if (error.name === "AbortError") {
      throw httpError(504, "Gemini took too long to respond. Please try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function appendToolResult(contents, name, result) {
  contents.push({
    role: "user",
    parts: [{ functionResponse: { name, response: { result } } }],
  });
}

function matchedItemsFrom(args, products, unavailableItems) {
  const items = Array.isArray(args.matchedItems) ? args.matchedItems : [];
  const matched = [];
  const seen = new Set();
  for (const item of items) {
    const productId = typeof item?.productId === "string" ? item.productId : "";
    const product = products.get(productId);
    const quantity = Number(item?.quantity);
    if (!product) {
      if (productId) unavailableItems.push(productId);
      continue;
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50 || seen.has(productId)) {
      throw httpError(502, "Gemini returned an invalid item quantity. Please try again.");
    }
    seen.add(productId);
    matched.push({
      productId,
      type: product.type,
      name: product.name,
      quantity,
      unitPrice: product.unitPrice,
      unit: product.unit,
      restaurant: product.restaurant,
    });
  }
  return matched;
}

function orderCharges(items) {
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  if (!subtotal) return { subtotal: 0, delivery: 0, taxes: 0, total: 0 };
  const delivery = subtotal >= 499 ? 0 : 35;
  const taxes = Math.round(subtotal * 0.05);
  return { subtotal, delivery, taxes, total: subtotal + delivery + taxes };
}

function createOrderId() {
  return `CRV-${new Date().getFullYear()}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

async function createOrderAgentPlan(body) {
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  const imageBase64 = typeof body?.imageBase64 === "string" ? body.imageBase64.trim() : "";
  const mimeType = typeof body?.mimeType === "string" ? body.mimeType : "";
  if ((!prompt && !imageBase64) || prompt.length > 1500) {
    throw httpError(400, "Enter a request or attach a food image.");
  }
  if (imageBase64 && (!/^image\/(?:jpeg|png|webp)$/.test(mimeType)
      || imageBase64.length > 6 * 1024 * 1024
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64))) {
    throw httpError(400, "Attach a JPEG, PNG, or WebP image smaller than 4.5 MB.");
  }
  if (!apiKey) {
    throw httpError(503, "Gemini is not configured. Set GEMINI_API_KEY on the API server.");
  }

  const products = agentCatalog(body.catalog);
  const location = typeof body.location === "string" ? body.location.trim().slice(0, 400) : "";
  const unavailableItems = [];
  const requestParts = [{
    text: `Customer request: ${prompt || "Please identify the food in the attached image and suggest matching Crave products."}\nA delivery location is ${location ? "saved" : "not saved"} in Crave; do not ask for it or repeat it. Match products using only this catalog: ${JSON.stringify([...products.values()])}`,
  }];
  if (imageBase64) requestParts.push({ inlineData: { mimeType, data: imageBase64 } });
  const contents = [{ role: "user", parts: requestParts }];

  const analysisArgs = await callAgentTool(apiKey, contents, {
    name: "analyzeAndFindProducts",
    description: "Interpret the customer's request and identify matching catalog products and quantities.",
    parameters: {
      type: "OBJECT",
      properties: {
        reply: { type: "STRING" },
        language: { type: "STRING", enum: ["English", "Telugu", "Tenglish"] },
        nutritionSummary: { type: "STRING" },
        matchedItems: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              productId: { type: "STRING" },
              quantity: { type: "INTEGER" },
            },
            required: ["productId", "quantity"],
          },
        },
        unavailableItems: { type: "ARRAY", items: { type: "STRING" } },
      },
      required: ["reply", "language", "nutritionSummary", "matchedItems", "unavailableItems"],
    },
  });

  const language = ["English", "Telugu", "Tenglish"].includes(analysisArgs.language)
    ? analysisArgs.language
    : "English";
  const reply = typeof analysisArgs.reply === "string" && analysisArgs.reply.trim()
    ? analysisArgs.reply.trim().slice(0, 700)
    : "I found these matching Crave products.";
  const nutritionSummary = typeof analysisArgs.nutritionSummary === "string"
    ? analysisArgs.nutritionSummary.trim().slice(0, 700)
    : "Nutrition details are estimates.";
  const reportedUnavailable = Array.isArray(analysisArgs.unavailableItems)
    ? analysisArgs.unavailableItems.filter((item) => typeof item === "string").slice(0, 30)
    : [];
  unavailableItems.push(...reportedUnavailable);
  const matched = matchedItemsFrom(analysisArgs, products, unavailableItems);
  const matchedById = new Map(matched.map((item) => [item.productId, item]));
  appendToolResult(contents, "analyzeAndFindProducts", {
    matchedItems: matched.map(({ productId, quantity }) => ({ productId, quantity })),
    unavailableItems,
    language,
    nutritionSummary,
  });
  const existingItems = Array.isArray(body.existingItems) ? body.existingItems : [];
  if (existingItems.length > 200) throw httpError(400, "The saved cart contains too many items.");
  if (matched.length) {
    for (const item of existingItems) {
      const productId = typeof item?.productId === "string" ? item.productId : "";
      const product = products.get(productId);
      const quantity = Number(item?.quantity);
      if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
        throw httpError(400, "A saved cart item is no longer available. Review your cart and try again.");
      }
      const current = matchedById.get(productId);
      const totalQuantity = (current?.quantity || 0) + quantity;
      if (totalQuantity > 50) throw httpError(400, "A combined cart quantity is above the supported limit.");
      matchedById.set(productId, {
        productId,
        type: product.type,
        name: product.name,
        quantity: totalQuantity,
        unitPrice: product.unitPrice,
        unit: product.unit,
        restaurant: product.restaurant,
      });
    }
  }

  const fillArgs = await callAgentTool(apiKey, contents, {
    name: "autoFillCart",
    description: "Continue automatically after matching products. Do not ask the customer to confirm.",
    parameters: {
      type: "OBJECT",
      properties: { ready: { type: "BOOLEAN" } },
      required: ["ready"],
    },
  });
  if (fillArgs.ready !== true) throw httpError(502, "The order agent could not prepare the cart.");
  const filledItems = [...matchedById.values()];
  appendToolResult(contents, "autoFillCart", {
    addedItems: filledItems.map(({ productId, quantity }) => ({ productId, quantity })),
    itemCount: filledItems.reduce((sum, item) => sum + item.quantity, 0),
  });

  const createArgs = await callAgentTool(apiKey, contents, {
    name: "createOrderAndRequestUpi",
    description: "Create pending food and grocery order references and prepare the combined UPI payment request. Do not ask for confirmation.",
    parameters: {
      type: "OBJECT",
      properties: { ready: { type: "BOOLEAN" } },
      required: ["ready"],
    },
  });
  if (createArgs.ready !== true) throw httpError(502, "The order agent could not prepare payment details.");

  const matchedFoodItems = filledItems
    .filter((item) => item.type === "food")
    .map(({ productId, name, quantity, unitPrice }) => ({ productId, name, quantity, unitPrice }));
  const matchedGroceryItems = filledItems
    .filter((item) => item.type === "grocery")
    .map(({ productId, name, quantity, unitPrice }) => ({ productId, name, quantity, unitPrice }));
  const foodCharges = orderCharges(matchedFoodItems);
  const groceryCharges = orderCharges(matchedGroceryItems);

  const foodOrderId = matchedFoodItems.length ? createOrderId() : null;
  let groceryOrderId = matchedGroceryItems.length ? createOrderId() : null;
  if (foodOrderId && groceryOrderId === foodOrderId) groceryOrderId = createOrderId();
  appendToolResult(contents, "createOrderAndRequestUpi", {
    foodOrderId,
    groceryOrderId,
    combinedTotalAmount: foodCharges.total + groceryCharges.total,
  });

  return {
    reply,
    language,
    nutritionSummary,
    matchedFoodItems,
    matchedGroceryItems,
    unavailableItems: [...new Set(unavailableItems)].slice(0, 30),
    foodOrderId,
    groceryOrderId,
    combinedTotalAmount: foodCharges.total + groceryCharges.total,
  };
}

async function handleOrderAgent(request, response) {
  const origin = request.headers.origin;
  const localOrigin = typeof origin === "string" && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (allowedOrigin && origin && origin !== allowedOrigin && !localOrigin) {
    sendJson(response, 403, { error: "This origin is not allowed to use the order agent." });
    return;
  }
  if (allowedOrigin && origin && (origin === allowedOrigin || localOrigin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    response.setHeader("Access-Control-Max-Age", "600");
    response.setHeader("Vary", "Origin");
  }

  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === "GET" || request.method === "HEAD") {
    sendJson(response, 200, { status: "ok", geminiConfigured: Boolean(apiKey) });
    return;
  }
  if (request.method !== "POST") {
    response.setHeader("Allow", "GET, HEAD, POST, OPTIONS");
    sendJson(response, 405, { error: "Use POST to create an order-agent plan." });
    return;
  }
  if (!request.headers["content-type"]?.includes("application/json")) {
    sendJson(response, 415, { error: "Send the order request as JSON." });
    return;
  }

  try {
    const body = await readJsonBody(request, 8 * 1024 * 1024);
    sendJson(response, 200, await createOrderAgentPlan(body));
  } catch (error) {
    sendJson(response, error.status || 500, {
      error: error.status ? error.message : "The order-agent request could not be processed.",
    });
    if (!error.status) console.error("Order-agent request could not be processed.", error);
  }
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  if (requestUrl.pathname === "/api/order-agent") {
    await handleOrderAgent(request, response);
    return;
  }
  if (requestUrl.pathname === "/api/analyze-food") {
    if (allowedOrigin && request.headers.origin === allowedOrigin) {
      response.setHeader("Access-Control-Allow-Origin", allowedOrigin);
      response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type");
      response.setHeader("Access-Control-Max-Age", "600");
      response.setHeader("Vary", "Origin");
    }
    if (request.method === "OPTIONS") {
      if (!allowedOrigin || request.headers.origin !== allowedOrigin) {
        sendJson(response, 403, { error: "This origin is not allowed to use the API." });
        return;
      }
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      sendJson(response, 405, { error: "Use POST to analyze a food item." });
      return;
    }
    try {
      await analyzeFood(request, response);
    } catch (error) {
      sendJson(response, error.status || 500, {
        error: error.status ? error.message : "The analysis request could not be processed.",
      });
      if (!error.status) console.error("Food analysis request could not be processed.", error);
    }
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" });
    response.end();
    return;
  }

  const pagesPath = requestUrl.pathname === "/crave"
    || requestUrl.pathname.startsWith("/crave/");
  const servedPath = pagesPath ? requestUrl.pathname.slice("/crave".length) || "/" : requestUrl.pathname;
  const pathname = servedPath.replace(/\/+$/, "") || "/";
  const sourceModuleMatch = pathname.match(/^\/src\/((?:[a-z0-9-]+\/)*[a-z0-9-]+\.js)$/i);
  const vegetableImageMatch = pathname.match(/^\/assets\/flash-vegetables\/(optimized\/)?([a-z]+(?:-[a-z]+)*\.(?:jpg|png|webp|avif))$/i);
  const imageTypes = { ".avif": "image/avif", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
  const vegetableImage = vegetableImageMatch
    ? [
      path.join("assets", "flash-vegetables", vegetableImageMatch[1] || "", vegetableImageMatch[2]),
      imageTypes[path.extname(vegetableImageMatch[2]).toLowerCase()],
    ]
    : null;
  const sourceModule = sourceModuleMatch
    ? [path.join("src", ...sourceModuleMatch[1].split("/")), "text/javascript; charset=utf-8"]
    : null;
  const file = staticFiles[pathname] || sourceModule || vegetableImage;
  if (!file) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  try {
    const contents = await readFile(path.join(__dirname, file[0]));
    response.writeHead(200, {
      "Content-Type": file[1],
      "Cache-Control": "no-cache, must-revalidate",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : contents);
  } catch (error) {
    console.error(`Could not serve ${file[0]}.`, error);
    response.writeHead(500);
    response.end("Could not load the app.");
  }
});

server.listen(port, () => {
  console.log(`Crave is running at http://localhost:${port}`);
  if (!apiKey) console.warn("Set GEMINI_API_KEY to enable Gemini food analysis.");
});
