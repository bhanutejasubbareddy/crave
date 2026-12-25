import { flashProducts, restaurants } from "../data/catalogs.js";
import { persistCartState, saveStorage, state, keys } from "../state/store.js";
import { renderCart } from "./cart-drawer.js";
import { dialog, showDialog } from "./modal.js";
import { showToast } from "./toast.js";
import { appAsset, API_BASE_URL } from "../utils/routes.js";
import { $, escapeHtml } from "../utils/dom.js";
import { money } from "../utils/currency.js";

const settingsKey = "crave-order-agent-settings";
const defaultSettings = { apiBaseUrl: `${API_BASE_URL}/api/order-agent`, merchantVpa: "" };
const placeholderVpas = new Set(["merchant@upi", "testmerchant@upi"]);
const settingsDialog = $("#agent-settings-dialog");
let currentPlan = null;
let activeRecognition = null;
let currentAddress = "";

function readSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey) || "{}");
    return {
      apiBaseUrl: typeof saved.apiBaseUrl === "string" && saved.apiBaseUrl.trim()
        ? saved.apiBaseUrl.trim()
        : defaultSettings.apiBaseUrl,
      merchantVpa: "",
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
  return state.addresses[0] || state.location || "Moinabad, Hyderabad";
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

function renderSimplePaymentCard(data) {
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(data.upiUri)}`;
  $("#agent-results").innerHTML = `<article class="agent-payment-card" data-order-id="${escapeHtml(data.orderId)}"><header class="agent-payment-heading"><div><p class="section-kicker">UPI PAYMENT</p><h3>Complete your payment</h3></div><span class="agent-payment-status">Awaiting payment</span></header><p><strong>Order ID:</strong> ${escapeHtml(data.orderId)}</p><p><strong>Item:</strong> ${escapeHtml(data.item)}</p><p class="agent-total"><span>Total amount</span><strong>₹${Number(data.amount).toFixed(2)}</strong></p><img class="agent-upi-qr" width="180" height="180" src="${escapeHtml(qrUrl)}" alt="UPI QR code for ${escapeHtml(data.item)}"><p><a class="primary-button agent-pay-link" href="${escapeHtml(data.upiUri)}">Open UPI App ↗</a></p><button type="button" class="primary-button" data-confirm-order="${escapeHtml(data.orderId)}">I Have Paid / పేమెంట్ పూర్తయింది</button><p class="agent-privacy-note">Order remains awaiting payment until you explicitly confirm below.</p></article>`;
}

async function prepareOrder(form) {
  const submitButton = $("#agent-submit-button");
  if (currentPlan?.status === "AWAITING_PAYMENT") {
    $("#agent-input-status").textContent = "Please confirm or complete the pending payment before starting another order.";
    return;
  }
  const prompt = form.elements.namedItem("prompt").value.trim();
  if (!prompt) {
    $("#agent-input-status").textContent = "Tell me what you'd like to order or ask about the menu.";
    return;
  }
  submitButton.disabled = true;
  const messageContainer = $("#agent-chat-messages");
  messageContainer.insertAdjacentHTML("beforeend", `<p class="agent-chat-message user-message">${escapeHtml(prompt)}</p>`);
  $("#agent-input-status").textContent = "";
  $("#agent-progress-message").textContent = "Thinking…";
  try {
    const response = await fetch(apiEndpoint(readSettings().apiBaseUrl), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "CHAT", message: prompt }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || `Order service failed (${response.status}).`);
    messageContainer.insertAdjacentHTML("beforeend", `<p class="agent-chat-message assistant-message">${escapeHtml(data.reply || "I couldn't process that request.")}</p>`);
    if (data.status === "AWAITING_PAYMENT") {
      currentPlan = data;
      form.elements.namedItem("prompt").disabled = true;
      submitButton.disabled = true;
      renderSimplePaymentCard(data);
      $("#agent-progress-message").textContent = "Payment is paused for your confirmation.";
    } else {
      $("#agent-progress-message").textContent = "";
    }
    messageContainer.scrollTop = messageContainer.scrollHeight;
    form.elements.namedItem("prompt").value = "";
  } catch (error) {
    console.error("Order-agent request failed.", error);
    const message = error.name === "AbortError"
      ? "The order service took too long to respond. Please try again."
      : error instanceof Error ? error.message : "The order request failed.";
    $("#agent-input-status").textContent = message;
  } finally {
    submitButton.disabled = currentPlan?.status === "AWAITING_PAYMENT";
  }
}

async function confirmOrder(orderId) {
  const button = $(`[data-confirm-order="${CSS.escape(orderId)}"]`);
  if (!button) return;
  button.disabled = true;
  try {
    const response = await fetch(apiEndpoint(readSettings().apiBaseUrl), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "CONFIRM_PAYMENT", orderId }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || `Confirmation failed (${response.status}).`);
    $("#agent-results").innerHTML = `<article class="agent-confirmation-card"><span class="agent-confirmation-icon" aria-hidden="true">✓</span><p class="section-kicker">ORDER CONFIRMED</p><h3>Order Confirmed</h3><p>${escapeHtml(data.reply)}</p><p><strong>Order ID:</strong> ${escapeHtml(data.orderId)}</p><p><strong>${escapeHtml(data.item)}</strong> · ₹${Number(data.amount).toFixed(2)}</p></article>`;
    $("#agent-chat-messages").insertAdjacentHTML("beforeend", `<p class="agent-chat-message assistant-message">${escapeHtml(data.reply)}</p>`);
    currentPlan = null;
    const promptInput = $("#order-agent-form textarea[name='prompt']");
    if (promptInput) promptInput.disabled = false;
    $("#agent-submit-button").disabled = false;
  } catch (error) {
    console.error("Payment confirmation request failed.", error);
    $("#agent-input-status").textContent = error instanceof Error ? error.message : "Could not confirm the order. Please retry.";
    button.disabled = false;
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
  $("#crave-mic-btn").addEventListener("click", toggleVoiceInput);
  $("#agent-image-input").addEventListener("change", (event) => {
    $("#agent-image-name").textContent = event.target.files[0]?.name || "";
  });
  $("#agent-results").addEventListener("click", async (event) => {
    const confirmButton = event.target.closest("[data-confirm-order]");
    if (confirmButton) {
      await confirmOrder(confirmButton.dataset.confirmOrder);
      return;
    }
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

function toggleVoiceInput() {
  if (activeRecognition) {
    activeRecognition.stop();
    return;
  }
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const button = $("#crave-mic-btn");
  const input = $("#crave-ai-input");
  const status = $("#agent-input-status");
  if (!SpeechRecognition) {
    status.textContent = "Voice input unavailable — please type your craving";
    return;
  }
  const recognition = new SpeechRecognition();
  activeRecognition = recognition;
  recognition.lang = "en-IN";
  recognition.continuous = false;
  recognition.interimResults = true;
  const previousPlaceholder = input.placeholder;
  let baseTranscript = input.value.trim();
  let finalTranscript = "";
  button.classList.add("listening");
  button.setAttribute("aria-pressed", "true");
  input.placeholder = "Listening... say something like 'spicy biryani under 250'";
  status.textContent = "Listening…";
  recognition.onresult = (event) => {
    let interimTranscript = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const transcript = event.results[index][0]?.transcript?.trim();
      if (!transcript) continue;
      if (event.results[index].isFinal) finalTranscript += `${finalTranscript ? " " : ""}${transcript}`;
      else interimTranscript += `${interimTranscript ? " " : ""}${transcript}`;
    }
    input.value = [baseTranscript, finalTranscript, interimTranscript].filter(Boolean).join(" ");
    if (finalTranscript) {
      recognition.__submitted = true;
      recognition.stop();
      status.textContent = "";
      $("#order-agent-form").requestSubmit();
    }
  };
  recognition.onerror = () => {
    status.textContent = "Voice input unavailable — please type your craving";
  };
  recognition.onend = () => {
    const shouldSubmit = Boolean(finalTranscript.trim()) && !recognition.__submitted;
    if (shouldSubmit) { recognition.__submitted = true; $("#order-agent-form").requestSubmit(); }
    if (activeRecognition === recognition) activeRecognition = null;
    button.classList.remove("listening");
    button.setAttribute("aria-pressed", "false");
    input.placeholder = previousPlaceholder;
    if (status.textContent === "Listening…") status.textContent = "";
  };
  try {
    recognition.start();
  } catch (error) {
    console.error("Could not start order-agent voice input.", error);
    activeRecognition = null;
    button.classList.remove("listening");
    button.setAttribute("aria-pressed", "false");
    input.placeholder = previousPlaceholder;
    status.textContent = "Voice input unavailable — please type your craving";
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
      <div class="agent-chat-messages" id="agent-chat-messages" role="log" aria-live="polite" aria-relevant="additions"><p class="agent-chat-message assistant-message">Hi! Ask about the menu or tell me what you’d like to order.</p></div>
      <div class="agent-input-status" id="agent-input-status" role="status" aria-live="polite"></div>
      <div class="agent-results" id="agent-results" aria-live="polite"></div>
      <form id="order-agent-form" class="order-agent-form">
        <label class="agent-sr-only" for="crave-ai-input">What do you feel like eating?</label>
        <textarea id="crave-ai-input" name="prompt" rows="2" maxlength="1000" placeholder="What do you feel like eating?"></textarea>
        <div class="agent-input-actions">
          <input id="agent-image-input" name="image" type="file" accept="image/jpeg,image/png,image/webp" hidden>
          <button type="button" class="agent-mic-button" id="crave-mic-btn" aria-label="Speak your order" aria-pressed="false" title="Speak your order">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="12" rx="3"></rect><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21m-4 0h8"></path></svg>
          </button>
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
  } else if (currentPlan?.status === "AWAITING_PAYMENT") {
    renderSimplePaymentCard(currentPlan);
    const promptInput = $("#order-agent-form textarea[name='prompt']");
    if (promptInput) promptInput.disabled = true;
    $("#agent-submit-button").disabled = true;
    $("#agent-progress-message").textContent = "Payment is paused for your confirmation.";
  }
  $("#order-agent-form textarea[name='prompt']")?.focus();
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
    merchantVpa: "",
  };
  if (!settings.apiBaseUrl) {
    form.elements.namedItem("apiBaseUrl").setCustomValidity("Enter the API path or hosted API URL.");
    form.reportValidity();
    return;
  }
  form.elements.namedItem("apiBaseUrl").setCustomValidity("");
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
