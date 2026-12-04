import { flashProducts, restaurants } from "../data/catalogs.js";
import { persistCartState, saveStorage, state, keys } from "../state/store.js";
import { renderCart } from "./cart-drawer.js";
import { dialog, showDialog } from "./modal.js";
import { showToast } from "./toast.js";
import { appAsset } from "../utils/routes.js";
import { $, escapeHtml } from "../utils/dom.js";
import { money } from "../utils/currency.js";

const settingsKey = "crave-order-agent-settings";
const defaultSettings = { apiBaseUrl: "/api/order-agent", merchantVpa: "merchant@upi" };
const placeholderVpas = new Set(["merchant@upi", "testmerchant@upi"]);
const settingsDialog = $("#agent-settings-dialog");
let currentPlan = null;
let currentAddress = "";

function readSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey) || "{}");
    return {
      apiBaseUrl: typeof saved.apiBaseUrl === "string" && saved.apiBaseUrl.trim()
        ? saved.apiBaseUrl.trim()
        : defaultSettings.apiBaseUrl,
      merchantVpa: typeof saved.merchantVpa === "string" && saved.merchantVpa.trim()
        ? saved.merchantVpa.trim()
        : defaultSettings.merchantVpa,
    };
  } catch (error) {
    console.warn("Could not read the order-agent settings.", error);
    return { ...defaultSettings };
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(settingsKey, JSON.stringify(settings));
  } catch (error) {
    console.error("Could not save the order-agent settings.", error);
    throw new Error("Your browser couldn't save these settings.");
  }
}

function apiEndpoint(value) {
  const configured = value.trim() || defaultSettings.apiBaseUrl;
  if (/^https?:\/\//i.test(configured)) {
    const url = new URL(configured);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new Error("Use HTTPS for a hosted order-agent API.");
    }
    let pathname = url.pathname.replace(/\/+$/, "");
    if (!pathname.endsWith("/api/order-agent")) {
      pathname = pathname.endsWith("/api") ? `${pathname}/order-agent` : `${pathname}/api/order-agent`;
    }
    url.pathname = pathname;
    url.search = "";
    url.hash = "";
    return url.href;
  }
  if (!configured.startsWith("/") || configured.startsWith("//")) {
    throw new Error("Enter a relative API path or an HTTPS API URL.");
  }
  let pathname = configured.replace(/\/+$/, "");
  if (!pathname.endsWith("/api/order-agent")) {
    pathname = pathname.endsWith("/api") ? `${pathname}/order-agent` : `${pathname}/api/order-agent`;
  }
  return new URL(appAsset(pathname), window.location.origin).href;
}

function isValidVpa(value) {
  return /^[A-Za-z0-9._-]{2,256}@[A-Za-z0-9.-]{2,64}$/.test(value);
}

function productCatalog() {
  const products = [];
  restaurants.forEach((restaurant) => {
    restaurant.dishes.forEach((dish) => {
      products.push({
        productId: `food:${restaurant.id}:${dish.id}`,
        cartKey: `${restaurant.id}:${dish.id}`,
        type: "food",
        id: dish.id,
        restaurant: restaurant.name,
        name: dish.name,
        category: restaurant.category,
        description: dish.description,
        unit: "serving",
        unitPrice: Number(dish.price),
      });
    });
  });
  flashProducts.forEach((product) => {
    products.push({
      productId: `grocery:${product.id}`,
      cartKey: `cravy-flash:${product.id}`,
      type: "grocery",
      id: product.id,
      restaurant: "Crave Flash",
      name: product.name,
      category: product.flashCategory || product.category,
      description: product.description || product.name,
      unit: product.weight || "1 unit",
      unitPrice: Number(product.price),
    });
  });
  return products;
}

function existingCartItems(products) {
  const byKey = new Map(products.map((product) => [product.cartKey, product]));
  return [
    ...Object.entries(state.cart),
    ...Object.entries(state.flashCart),
  ].filter(([, quantity]) => Number(quantity) > 0).map(([cartKey, quantity]) => {
    const product = byKey.get(cartKey);
    if (!product || !Number.isInteger(Number(quantity)) || Number(quantity) > 50) {
      throw new Error("A saved cart item is no longer available. Review your cart before using the agent.");
    }
    return { productId: product.productId, quantity: Number(quantity) };
  });
}

function normalizeItems(items, type, productsById) {
  if (!Array.isArray(items)) throw new Error("The agent returned an invalid item list.");
  const seen = new Set();
  return items.map((item) => {
    const product = productsById.get(item.productId);
    const quantity = Number(item.quantity);
    if (!product || product.type !== type || !Number.isInteger(quantity) || quantity < 1 || quantity > 50
        || seen.has(product.productId)) {
      throw new Error("The agent returned an item that doesn't match Crave's catalog.");
    }
    seen.add(product.productId);
    return { ...product, quantity };
  });
}

function charges(items) {
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  if (!subtotal) return { subtotal: 0, delivery: 0, taxes: 0, total: 0 };
  const delivery = subtotal >= 499 ? 0 : 35;
  const taxes = Math.round(subtotal * 0.05);
  return { subtotal, delivery, taxes, total: subtotal + delivery + taxes };
}

function currentDeliveryAddress() {
  return state.addresses[0] || state.location || "Indiranagar, Bengaluru";
}

function setBackendBanner(message, visible = true) {
  const banner = $("#agent-backend-banner");
  if (!banner) return;
  $("#agent-backend-message").textContent = message;
  banner.hidden = !visible;
}

function setStep(step, status) {
  const item = $(`[data-agent-step="${step}"]`);
  if (!item) return;
  item.dataset.status = status;
  item.setAttribute("aria-current", status === "active" ? "step" : "false");
}

function setProgress(activeStep, message) {
  $("#agent-steps").hidden = false;
  $("#agent-progress-message").textContent = message;
  ["analyze", "cart", "payment"].forEach((step, index) => {
    setStep(step, index + 1 < activeStep ? "done" : index + 1 === activeStep ? "active" : "waiting");
  });
}

function setAllStepsDone() {
  ["analyze", "cart", "payment"].forEach((step) => setStep(step, "done"));
}

async function checkBackend() {
  setBackendBanner("", false);
  let endpoint;
  try {
    endpoint = apiEndpoint(readSettings().apiBaseUrl);
    const response = await fetch(endpoint, { method: "GET", cache: "no-store" });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.status !== "ok") {
      setBackendBanner("Crave's order API isn't reachable here. Configure a hosted backend in Settings; GitHub Pages cannot run the Gemini server.");
    } else if (data.geminiConfigured === false) {
      setBackendBanner("The API is online, but Gemini isn't configured. Set GEMINI_API_KEY on the API server.");
    }
  } catch (error) {
    console.warn("Order-agent backend health check failed.", error);
    setBackendBanner("Crave's order API isn't reachable. Configure the backend URL in Settings or start the local Node server.");
  }
}

function openSettings() {
  const settings = readSettings();
  const form = $("#agent-settings-form");
  $("#agent-settings-status").textContent = "";
  form.elements.namedItem("apiBaseUrl").value = settings.apiBaseUrl;
  form.elements.namedItem("merchantVpa").value = settings.merchantVpa;
  if (!settingsDialog.open) settingsDialog.showModal();
  form.elements.namedItem("apiBaseUrl").focus();
}

function paymentUri(plan, merchantVpa) {
  const orderIds = [plan.foodOrderId, plan.groceryOrderId].filter(Boolean);
  const transactionNote = `Crave orders ${orderIds.join(" + ")}`;
  const parameters = new URLSearchParams({
    pa: merchantVpa,
    pn: "Crave",
    am: plan.combinedTotalAmount.toFixed(2),
    cu: "INR",
    tn: transactionNote,
    tr: orderIds[0],
  });
  return `upi://pay?${parameters.toString()}`;
}

function itemList(items) {
  if (!items.length) return `<p class="agent-no-items">No matching items.</p>`;
  return `<ul>${items.map((item) => `<li><span><strong>${item.quantity} × ${escapeHtml(item.name)}</strong><small>${escapeHtml(item.unit)}${item.restaurant && item.type === "food" ? ` · ${escapeHtml(item.restaurant)}` : ""}</small></span><b>${money(item.unitPrice * item.quantity)}</b></li>`).join("")}</ul>`;
}

function chargesMarkup(label, values) {
  return `<div class="agent-charge-group"><strong>${label}</strong><div><span>Items</span><span>${money(values.subtotal)}</span></div><div><span>Delivery</span><span>${values.delivery ? money(values.delivery) : "FREE"}</span></div><div><span>Taxes &amp; charges</span><span>${money(values.taxes)}</span></div></div>`;
}

function renderPaymentCard(plan, foodItems, groceryItems, foodCharges, groceryCharges, qrDataUrl, settings) {
  const orderIds = [plan.foodOrderId, plan.groceryOrderId].filter(Boolean);
  const uri = paymentUri(plan, settings.merchantVpa);
  const isPlaceholderVpa = placeholderVpas.has(settings.merchantVpa.toLowerCase());
  currentAddress = currentDeliveryAddress();
  $("#agent-results").innerHTML = `
    <article class="agent-payment-card">
      <header class="agent-payment-heading"><div><p class="section-kicker">PAYMENT REQUEST READY</p><h3>Review and pay with UPI</h3></div><span class="agent-payment-status">Awaiting payment</span></header>
      <p class="agent-reply">${escapeHtml(plan.reply)}</p>
      ${foodItems.length ? `<section class="agent-order-group"><h4>Food <span>${escapeHtml(plan.foodOrderId)}</span></h4>${itemList(foodItems)}</section>` : ""}
      ${groceryItems.length ? `<section class="agent-order-group"><h4>Groceries <span>${escapeHtml(plan.groceryOrderId)}</span></h4>${itemList(groceryItems)}</section>` : ""}
      ${plan.unavailableItems.length ? `<section class="agent-unavailable"><strong>Not available in Crave's catalog</strong><ul>${plan.unavailableItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>` : ""}
      <section class="agent-nutrition"><span>Nutrition estimate</span><p>${escapeHtml(plan.nutritionSummary || "Nutrition is an estimate based on the requested items.")}</p></section>
      <section class="agent-delivery-address"><div><span>Delivery address</span><button type="button" class="agent-text-button" data-agent-edit-address>Edit</button></div><p id="agent-address-display">${escapeHtml(currentAddress)}</p>
        <form id="agent-address-form" class="agent-address-form" hidden><label for="agent-address-input">Update delivery address</label><textarea id="agent-address-input" name="address" rows="2" required minlength="5">${escapeHtml(currentAddress)}</textarea><button type="submit" class="secondary-button">Save address</button></form>
      </section>
      <section class="agent-charges">
        ${foodItems.length ? chargesMarkup("Food order", foodCharges) : ""}
        ${groceryItems.length ? chargesMarkup("Grocery order", groceryCharges) : ""}
      </section>
      <div class="agent-total"><span>Combined total payable</span><strong>${money(plan.combinedTotalAmount)}</strong></div>
      <div class="agent-upi-payment">
        <div class="agent-qr-wrap">${qrDataUrl ? `<img class="agent-upi-qr" src="${qrDataUrl}" alt="UPI payment QR for ${money(plan.combinedTotalAmount)}">` : `<p class="agent-qr-placeholder">${isPlaceholderVpa ? "Set a verified merchant VPA in Settings to generate a payment QR." : "QR not ready. Use the UPI app button or try Settings again."}</p>`}</div>
        <div class="agent-upi-actions">
          <strong>Pay ${money(plan.combinedTotalAmount)} to ${escapeHtml(settings.merchantVpa)}</strong>
          ${isPlaceholderVpa
    ? `<button type="button" class="primary-button agent-pay-link" data-agent-configure-payment>Configure UPI payment</button>`
    : `<a class="primary-button agent-pay-link" href="${escapeHtml(uri)}" aria-label="Pay via UPI app">Pay via UPI app <span aria-hidden="true">↗</span></a>`}
          <button type="button" class="secondary-button" data-agent-copy-vpa>Copy UPI ID</button>
        </div>
      </div>
      <form id="agent-payment-confirm-form" class="agent-confirm-payment">
        <label>UPI transaction ID / UTR <span>(optional, 12 digits)</span><input name="utr" type="text" inputmode="numeric" autocomplete="off" maxlength="12" pattern="[0-9]{12}" title="Enter exactly 12 digits, or leave this blank."></label>
        <button type="submit" class="primary-button" ${isPlaceholderVpa ? "disabled" : ""}>I Have Completed UPI Payment</button>
        <p>${isPlaceholderVpa ? "The default UPI ID is a placeholder. Set a verified merchant VPA before recording a payment." : "Crave records this as Pending Verification. A merchant must verify the transfer before it is treated as paid."}</p>
      </form>
    </article>`;
}

function renderConfirmation(plan, utr) {
  const ids = [plan.foodOrderId, plan.groceryOrderId].filter(Boolean);
  $("#agent-results").innerHTML = `<article class="agent-confirmation-card">
    <span class="agent-confirmation-icon" aria-hidden="true">✓</span>
    <p class="section-kicker">PAYMENT REPORTED</p>
    <h3>Order saved · Pending Verification</h3>
    <p>Your receipt is saved on this device. The merchant must verify the UPI transfer; Crave has not marked it as paid.</p>
    <div class="agent-confirmation-ids">${ids.map((id) => `<span>Order <strong>${escapeHtml(id)}</strong></span>`).join("")}<span>Combined total <strong>${money(plan.combinedTotalAmount)}</strong></span>${utr ? `<span>UTR <strong>${escapeHtml(utr)}</strong></span>` : ""}</div>
    <ol class="agent-status-tracker" aria-label="Order status">
      <li class="complete">Order receipt saved</li><li class="active">Payment pending verification</li><li>Merchant confirmation</li><li>Delivery update</li>
    </ol>
  </article>`;
  setAllStepsDone();
}

function savePendingOrders(plan, foodItems, groceryItems, foodCharges, groceryCharges, address, utr) {
  const createdAt = new Date().toISOString();
  const records = [];
  if (foodItems.length) {
    records.push({
      id: plan.foodOrderId,
      name: state.account?.name || "Crave customer",
      location: address,
      payment: "UPI · Pending Verification",
      status: "Pending Verification",
      paymentStatus: "Pending Verification",
      items: foodItems.map((item) => ({ name: item.name, count: item.quantity, restaurant: item.restaurant })),
      total: money(foodCharges.total),
      combinedTotal: money(plan.combinedTotalAmount),
      combinedOrderIds: [plan.foodOrderId, plan.groceryOrderId].filter(Boolean),
      utr,
      createdAt,
      agentOrder: true,
    });
  }
  if (groceryItems.length) {
    records.push({
      id: plan.groceryOrderId,
      name: state.account?.name || "Crave customer",
      location: address,
      payment: "UPI · Pending Verification",
      status: "Pending Verification",
      paymentStatus: "Pending Verification",
      items: groceryItems.map((item) => ({ name: item.name, count: item.quantity, restaurant: "Crave Flash" })),
      total: money(groceryCharges.total),
      combinedTotal: money(plan.combinedTotalAmount),
      combinedOrderIds: [plan.foodOrderId, plan.groceryOrderId].filter(Boolean),
      utr,
      createdAt,
      agentOrder: true,
    });
  }
  state.orders.unshift(...records);
  saveStorage(keys.orders, state.orders);
  state.addresses = [address, ...state.addresses.filter((savedAddress) => savedAddress !== address)];
  saveStorage(keys.addresses, state.addresses);
  state.cart = {};
  state.flashCart = {};
  persistCartState();
  renderCart();
  window.dispatchEvent(new CustomEvent("crave:agent-cart-updated"));
  refreshCartBadges();
}

async function encodeImage(file) {
  if (!file || !/^image\/(?:jpeg|png|webp)$/.test(file.type) || file.size > 4 * 1024 * 1024) {
    throw new Error("Choose a JPEG, PNG, or WebP image smaller than 4 MB.");
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const dataUrl = String(reader.result || "");
      const separator = dataUrl.indexOf(",");
      if (separator < 0) {
        reject(new Error("The selected image couldn't be read."));
        return;
      }
      resolve({ imageBase64: dataUrl.slice(separator + 1), mimeType: file.type });
    }, { once: true });
    reader.addEventListener("error", () => reject(new Error("The selected image couldn't be read.")), { once: true });
    reader.readAsDataURL(file);
  });
}

async function requestPlan(payload, settings) {
  const endpoint = apiEndpoint(settings.apiBaseUrl);
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 90000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error(`The order service returned an invalid response (${response.status}).`);
    }
    if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : `Order service failed (${response.status}).`);
    return data;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function refreshPaymentConfiguration(settings) {
  const plan = currentPlan;
  if (!plan?.foodItems || !$("#agent-results")) return;
  renderPaymentCard(plan, plan.foodItems, plan.groceryItems, plan.foodCharges, plan.groceryCharges, "", settings);
  try {
    let qrDataUrl = "";
    if (!placeholderVpas.has(settings.merchantVpa.toLowerCase())) {
      const { default: QRCode } = await import("qrcode");
      qrDataUrl = await QRCode.toDataURL(paymentUri(plan, settings.merchantVpa), {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 220,
      });
    }
    if (currentPlan !== plan || !$("#agent-results")) return;
    plan.qrDataUrl = qrDataUrl;
    renderPaymentCard(plan, plan.foodItems, plan.groceryItems, plan.foodCharges, plan.groceryCharges, qrDataUrl, settings);
  } catch (error) {
    console.error("Could not regenerate the UPI QR code.", error);
    const status = $("#agent-input-status");
    if (status) status.textContent = "Could not create the updated UPI QR code.";
  }
}

async function prepareOrder(form) {
  const submitButton = $("#agent-submit-button");
  const prompt = form.elements.namedItem("prompt").value.trim();
  const imageFile = form.elements.namedItem("image").files[0];
  const settings = readSettings();
  if (!prompt && !imageFile) {
    $("#agent-input-status").textContent = "Describe what you'd like, or attach a food image.";
    return;
  }
  if (!isValidVpa(settings.merchantVpa)) {
    setBackendBanner("Set a valid merchant UPI ID in Settings before creating a payment request.");
    openSettings();
    return;
  }

  submitButton.disabled = true;
  const formControls = [...form.querySelectorAll("textarea, input, select, button")];
  formControls.forEach((control) => { if (control !== submitButton) control.disabled = true; });
  $("#agent-input-status").textContent = "";
  $("#agent-results").innerHTML = "";
  setBackendBanner("", false);
  setProgress(1, "Understanding your request and matching Crave products…");
  try {
    const catalog = productCatalog();
    const productsById = new Map(catalog.map((product) => [product.productId, product]));
    const existingItems = existingCartItems(catalog);
    const image = imageFile ? await encodeImage(imageFile) : { imageBase64: "", mimeType: "" };
    const plan = await requestPlan({
      prompt,
      imageBase64: image.imageBase64,
      mimeType: image.mimeType,
      catalog: catalog.map(({ cartKey, ...product }) => product),
      existingItems,
      location: currentDeliveryAddress(),
    }, settings);
    if (!form.isConnected) return;

    const foodItems = normalizeItems(plan.matchedFoodItems, "food", productsById);
    const groceryItems = normalizeItems(plan.matchedGroceryItems, "grocery", productsById);
    if ((foodItems.length && !/^CRV-\d{4}-[A-F0-9]{8}$/.test(plan.foodOrderId || ""))
        || (groceryItems.length && !/^CRV-\d{4}-[A-F0-9]{8}$/.test(plan.groceryOrderId || ""))) {
      throw new Error("The order service returned an invalid order ID.");
    }
    const foodCharges = charges(foodItems);
    const groceryCharges = charges(groceryItems);
    const expectedTotal = foodCharges.total + groceryCharges.total;
    if (!Number.isInteger(plan.combinedTotalAmount) || plan.combinedTotalAmount !== expectedTotal) {
      throw new Error("The order total doesn't match Crave's current catalog prices. Please retry.");
    }
    if (!foodItems.length && !groceryItems.length) {
      $("#agent-results").innerHTML = `<article class="agent-no-match"><p>${escapeHtml(plan.reply || "I couldn't find matching products in Crave's catalog.")}</p>${plan.unavailableItems?.length ? `<strong>Unavailable items</strong><ul>${plan.unavailableItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}</article>`;
      $("#agent-steps").hidden = true;
      return;
    }

    const isPlaceholderVpa = placeholderVpas.has(settings.merchantVpa.toLowerCase());
    let qrDataUrl = "";
    if (!isPlaceholderVpa) {
      const { default: QRCode } = await import("qrcode");
      const uri = paymentUri(plan, settings.merchantVpa);
      qrDataUrl = await QRCode.toDataURL(uri, { errorCorrectionLevel: "M", margin: 1, width: 220 });
    }
    if (!form.isConnected) return;
    setProgress(2, "Adding matched items to your food and grocery carts…");
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    state.cart = {};
    state.flashCart = {};
    foodItems.forEach((item) => { state.cart[item.cartKey] = item.quantity; });
    groceryItems.forEach((item) => { state.flashCart[item.cartKey] = item.quantity; });
    persistCartState();
    renderCart();
    window.dispatchEvent(new CustomEvent("crave:agent-cart-updated"));
    refreshCartBadges();
    setProgress(3, "Preparing your combined UPI payment card…");
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    currentPlan = {
      ...plan,
      language: ["English", "Telugu", "Tenglish"].includes(plan.language) ? plan.language : "English",
      nutritionSummary: typeof plan.nutritionSummary === "string" ? plan.nutritionSummary : "",
      unavailableItems: Array.isArray(plan.unavailableItems) ? plan.unavailableItems.filter((item) => typeof item === "string") : [],
    };
    renderPaymentCard(currentPlan, foodItems, groceryItems, foodCharges, groceryCharges, qrDataUrl, settings);
    currentPlan.foodItems = foodItems;
    currentPlan.groceryItems = groceryItems;
    currentPlan.foodCharges = foodCharges;
    currentPlan.groceryCharges = groceryCharges;
    currentPlan.qrDataUrl = qrDataUrl;
    setAllStepsDone();
    $("#agent-progress-message").textContent = "Your items are ready. Payment stays in your control.";
    window.dispatchEvent(new CustomEvent("crave:agent-order-ready"));
  } catch (error) {
    console.error("Order-agent request failed.", error);
    if (!form.isConnected) return;
    const message = error.name === "AbortError"
      ? "The order service took too long to respond. Please try again."
      : error instanceof Error ? error.message : "The order request failed.";
    $("#agent-input-status").textContent = message;
    setBackendBanner(`${message} Check the backend URL and server settings.`, true);
    $("#agent-steps").hidden = true;
  } finally {
    submitButton.disabled = false;
    formControls.forEach((control) => { if (control !== submitButton) control.disabled = false; });
  }
}

function refreshCartBadges() {
  const foodCount = Object.values(state.cart).reduce((sum, quantity) => sum + Number(quantity || 0), 0);
  const groceryCount = Object.values(state.flashCart).reduce((sum, quantity) => sum + Number(quantity || 0), 0);
  const count = foodCount + groceryCount;
  const allProducts = productCatalog();
  const priceByKey = new Map(allProducts.map((product) => [product.cartKey, product.unitPrice]));
  const subtotal = [
    ...Object.entries(state.cart),
    ...Object.entries(state.flashCart),
  ].reduce((sum, [key, quantity]) => sum + (priceByKey.get(key) || 0) * Number(quantity || 0), 0);
  $("#cart-count").textContent = count;
  $("#cart-title-count").textContent = `(${count})`;
  $("#secondary-cart-count").textContent = count;
  $("#mobile-cart-item-count").textContent = count;
  $("#mobile-cart-item-label").textContent = count === 1 ? " item in cart" : " items in cart";
  $("#mobile-cart-subtotal").textContent = money(subtotal);
  $("#mobile-cart-summary").hidden = count === 0;
  document.body.classList.toggle("mobile-cart-summary-open", count > 0);
}

function confirmPayment(form) {
  if (!currentPlan) return;
  if (!form.reportValidity()) return;
  const utr = String(new FormData(form).get("utr") || "").trim();
  const address = currentAddress || currentDeliveryAddress();
  savePendingOrders(
    currentPlan,
    currentPlan.foodItems,
    currentPlan.groceryItems,
    currentPlan.foodCharges,
    currentPlan.groceryCharges,
    address,
    utr,
  );
  renderConfirmation(currentPlan, utr);
  currentPlan = null;
  refreshCartBadges();
  window.dispatchEvent(new CustomEvent("crave:agent-order-reported"));
  showToast("Receipt saved · Pending Verification");
}

function bindAgentEvents(form) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    prepareOrder(form);
  });
  $("#agent-settings-button").addEventListener("click", openSettings);
  $("#agent-backend-settings").addEventListener("click", openSettings);
  $("#agent-mic-button").addEventListener("click", startVoiceInput);
  $("#agent-image-input").addEventListener("change", (event) => {
    $("#agent-image-name").textContent = event.target.files[0]?.name || "";
  });
  $("#agent-results").addEventListener("click", async (event) => {
    if (event.target.closest("[data-agent-configure-payment]")) openSettings();
    if (event.target.closest("[data-agent-edit-address]")) {
      const addressForm = $("#agent-address-form");
      addressForm.hidden = false;
      $("#agent-address-input").focus();
    }
    if (event.target.closest("[data-agent-copy-vpa]")) {
      try {
        await navigator.clipboard.writeText(readSettings().merchantVpa);
        showToast("Merchant UPI ID copied.");
      } catch (error) {
        console.error("Could not copy the merchant UPI ID.", error);
        $("#agent-input-status").textContent = "Couldn't copy automatically. Select the UPI ID shown on the payment card.";
      }
    }
  });
  $("#agent-results").addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.target.id === "agent-address-form") {
      const address = String(new FormData(event.target).get("address") || "").trim();
      if (address.length < 5) return;
      currentAddress = address;
      state.addresses = [address, ...state.addresses.filter((savedAddress) => savedAddress !== address)];
      state.location = address;
      saveStorage(keys.addresses, state.addresses);
      saveStorage(keys.location, state.location);
      $("#agent-address-display").textContent = address;
      document.querySelectorAll("[data-current-location]").forEach((label) => { label.textContent = address; });
      $("#secondary-current-location").textContent = address;
      event.target.hidden = true;
      showToast("Delivery address updated.");
    } else if (event.target.id === "agent-payment-confirm-form") {
      confirmPayment(event.target);
    }
  });
}

function startVoiceInput() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    $("#agent-input-status").textContent = "Voice input isn't supported in this browser. You can type or attach an image instead.";
    return;
  }
  const recognition = new Recognition();
  recognition.lang = $("#agent-voice-language").value;
  recognition.continuous = false;
  recognition.interimResults = false;
  const button = $("#agent-mic-button");
  button.disabled = true;
  $("#agent-input-status").textContent = "Listening…";
  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript?.trim();
    if (!transcript) return;
    $("#agent-prompt").value = transcript;
    $("#agent-input-status").textContent = "";
    $("#order-agent-form").requestSubmit();
  };
  recognition.onerror = (event) => {
    $("#agent-input-status").textContent = event.error === "not-allowed"
      ? "Microphone access was blocked. Allow microphone access or type your request."
      : "Voice input couldn't be captured. Please try again or type your request.";
  };
  recognition.onend = () => { button.disabled = false; };
  try {
    recognition.start();
  } catch (error) {
    console.error("Could not start order-agent voice input.", error);
    button.disabled = false;
    $("#agent-input-status").textContent = "Voice input couldn't start. Please try again.";
  }
}

export function openOrderAgentDialog() {
  showDialog(`
    <section class="order-agent-shell">
      <header class="order-agent-heading">
        <div><p class="section-kicker">CRAVE ORDER AGENT</p><h2 id="dialog-title">What would you like?</h2><p>Tell me once—in English, తెలుగు, or Tenglish. I’ll match the catalog and prepare payment.</p></div>
        <button type="button" class="secondary-button agent-settings-button" id="agent-settings-button" aria-label="Open order agent settings">Settings</button>
      </header>
      <div class="agent-backend-banner" id="agent-backend-banner" role="status" aria-live="polite" hidden><span id="agent-backend-message"></span><button type="button" class="agent-text-button" id="agent-backend-settings">Configure backend</button></div>
      <ol class="agent-steps" id="agent-steps" aria-label="Order progress" hidden>
        <li data-agent-step="analyze" data-status="waiting"><span>1</span>Understand request</li>
        <li data-agent-step="cart" data-status="waiting"><span>2</span>Fill carts</li>
        <li data-agent-step="payment" data-status="waiting"><span>3</span>Prepare payment</li>
      </ol>
      <p class="agent-progress-message" id="agent-progress-message" aria-live="polite"></p>
      <div class="agent-input-status" id="agent-input-status" role="status" aria-live="polite"></div>
      <div class="agent-results" id="agent-results" aria-live="polite"></div>
      <form id="order-agent-form" class="order-agent-form">
        <label class="agent-sr-only" for="agent-prompt">Describe the food or groceries you want</label>
        <textarea id="agent-prompt" name="prompt" rows="2" maxlength="1500" placeholder="e.g. Make tomato curry for 3 people / రేపటి సలాడ్ కోసం కూరగాయలు"></textarea>
        <div class="agent-input-actions">
          <label class="agent-attach-button" for="agent-image-input">Add food image</label>
          <input id="agent-image-input" name="image" type="file" accept="image/jpeg,image/png,image/webp" hidden>
          <span class="agent-image-name" id="agent-image-name"></span>
          <label class="agent-sr-only" for="agent-voice-language">Voice language</label>
          <select id="agent-voice-language" aria-label="Voice input language"><option value="en-IN">English / Tenglish</option><option value="te-IN">తెలుగు</option></select>
          <button type="button" class="secondary-button agent-mic-button" id="agent-mic-button" aria-label="Speak your order">🎙 Speak</button>
          <button type="submit" class="primary-button agent-submit-button" id="agent-submit-button">Create order <span aria-hidden="true">→</span></button>
        </div>
        <p class="agent-privacy-note">Gemini runs through your configured server. UPI payment is never triggered automatically.</p>
      </form>
    </section>`);
  dialog.classList.add("order-agent-dialog");
  const form = $("#order-agent-form");
  bindAgentEvents(form);
  refreshCartBadges();
  checkBackend();
  if (currentPlan?.foodItems) {
    const settings = readSettings();
    renderPaymentCard(
      currentPlan,
      currentPlan.foodItems,
      currentPlan.groceryItems,
      currentPlan.foodCharges,
      currentPlan.groceryCharges,
      currentPlan.qrDataUrl || "",
      settings,
    );
    setAllStepsDone();
    $("#agent-progress-message").textContent = "Your items are ready. Payment stays in your control.";
    refreshPaymentConfiguration(settings);
  }
  $("#agent-prompt").focus();
}

$("#agent-settings-close").addEventListener("click", () => settingsDialog.close());
settingsDialog.addEventListener("click", (event) => {
  if (event.target === settingsDialog) settingsDialog.close();
});
$("#agent-settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const settings = {
    apiBaseUrl: String(new FormData(form).get("apiBaseUrl") || "").trim(),
    merchantVpa: String(new FormData(form).get("merchantVpa") || "").trim(),
  };
  if (!settings.apiBaseUrl) {
    form.elements.namedItem("apiBaseUrl").setCustomValidity("Enter the API path or hosted API URL.");
    form.reportValidity();
    return;
  }
  form.elements.namedItem("apiBaseUrl").setCustomValidity("");
  if (!isValidVpa(settings.merchantVpa)) {
    form.elements.namedItem("merchantVpa").setCustomValidity("Enter a valid merchant UPI ID.");
    form.reportValidity();
    return;
  }
  form.elements.namedItem("merchantVpa").setCustomValidity("");
  try {
    apiEndpoint(settings.apiBaseUrl);
    saveSettings(settings);
    settingsDialog.close();
    checkBackend();
    refreshPaymentConfiguration(settings);
    showToast("Order agent settings saved on this device.");
  } catch (error) {
    $("#agent-settings-status").textContent = error instanceof Error ? error.message : "Settings couldn't be saved.";
  }
});
