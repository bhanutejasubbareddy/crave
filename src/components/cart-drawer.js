import { flashProducts, restaurants } from "../data/catalogs.js";
import { keys, saveStorage, state } from "../state/store.js";
import { currentRoute } from "../utils/routes.js";
import { $, escapeHtml } from "../utils/dom.js";
import { money } from "../utils/currency.js";

export function cartForKey(key) {
  return key.startsWith("cravy-flash:") ? state.flashCart : state.cart;
}

export function saveCartForKey(key) {
  const isFlashCart = key.startsWith("cravy-flash:");
  saveStorage(isFlashCart ? keys.flashCart : keys.cart, isFlashCart ? state.flashCart : state.cart);
}

export function renderCart() {
  const isFlashPage = currentRoute() === "/flash";
  const cart = isFlashPage ? state.flashCart : state.cart;
  const entries = Object.entries(cart).filter(([, quantity]) => quantity > 0);
  const quantity = entries.reduce((sum, [, count]) => sum + count, 0);
  $("#cart-count").textContent = quantity;
  $("#cart-total").textContent = money(0);
  $("#mobile-cart-item-count").textContent = quantity;
  $("#mobile-cart-item-label").textContent = quantity === 1 ? " item in cart" : " items in cart";
  $("#mobile-cart-summary").hidden = quantity === 0;
  document.body.classList.toggle("mobile-cart-summary-open", quantity > 0);
  const secondaryCartCount = $("#secondary-cart-count");
  if (secondaryCartCount) secondaryCartCount.textContent = quantity;
  $("#cart-title-count").textContent = `(${quantity})`;
  $("#cart-footer").classList.toggle("hidden", quantity === 0);
  $(".drawer-header .section-kicker").textContent = isFlashPage ? "CRAVE FLASH ORDER" : "YOUR FOOD ORDER";
  $("#cart-title-label").textContent = isFlashPage ? "Grocery cart" : "Food cart";

  if (!entries.length) {
    $("#mobile-cart-subtotal").textContent = money(0);
    $("#cart-content").innerHTML = `<div class="cart-empty"><span aria-hidden="true">${isFlashPage ? "🥬" : "🍽️"}</span><h3>Your cart is waiting</h3><p>${isFlashPage ? "Add fresh groceries to get started." : "Add something delicious to get started."}</p><button class="primary-button" type="button" data-close-cart>${isFlashPage ? "Browse groceries" : "Browse restaurants"}</button></div>`;
    return;
  }

  const cartItems = entries.map(([key, count]) => {
    if (isFlashPage) {
      const productId = key.slice("cravy-flash:".length);
      const product = flashProducts.find((item) => item.id === productId);
      return product ? { key, count, product } : null;
    }
    const [restaurantId, dishId] = key.split(":");
    const restaurant = restaurants.find((item) => item.id === restaurantId);
    const dish = restaurant?.dishes.find((item) => item.id === dishId);
    return dish && restaurant ? { key, count, dish, restaurant } : null;
  }).filter(Boolean);

  if (!cartItems.length) {
    if (isFlashPage) state.flashCart = {};
    else state.cart = {};
    saveStorage(isFlashPage ? keys.flashCart : keys.cart, isFlashPage ? state.flashCart : state.cart);
    renderCart();
    return;
  }

  $("#cart-content").innerHTML = `<div class="cart-restaurant-name">${isFlashPage ? "From Crave Flash" : `From ${cartItems[0].restaurant.name}`}</div>
    ${cartItems.map(({ key, count, dish, product }) => {
      const item = product || dish;
      return `
      <div class="cart-item">
        ${isFlashPage ? "" : `<div class="veg-mark ${dish.veg ? "" : "non-veg"}" aria-label="${dish.veg ? "Vegetarian" : "Non-vegetarian"}"></div>`}
        <div class="cart-item-info"><strong>${item.name}</strong><span>${money(item.price)}</span></div>
        <div class="quantity-control"><button type="button" data-quantity="-1" data-key="${key}" aria-label="Remove one ${item.name}">−</button><span>${count}</span><button type="button" data-quantity="1" data-key="${key}" aria-label="Add one ${item.name}">+</button></div>
      </div>
    `;
    }).join("")}`;

  const subtotal = cartItems.reduce((sum, item) => {
    const product = item.product || item.dish;
    return sum + product.price * item.count;
  }, 0);
  $("#cart-total").textContent = money(subtotal);
  const originalTotal = cartItems.reduce((sum, item) => {
    const product = item.product || item.dish;
    return sum + (product.originalPrice || product.price) * item.count;
  }, 0);
  const savings = originalTotal - subtotal;
  const delivery = subtotal >= 499 ? 0 : 35;
  const taxes = Math.round(subtotal * 0.05);
  $("#mobile-cart-subtotal").textContent = money(subtotal);
  $("#item-total").textContent = money(subtotal);
  $("#discount-total").textContent = savings > 0 ? `−${money(savings)}` : money(0);
  $("#delivery-fee").textContent = delivery === 0 ? "FREE" : money(delivery);
  $("#tax-total").textContent = money(taxes);
  $("#grand-total").textContent = money(subtotal + delivery + taxes);
}

export function menuItemControl(key, dishName) {
  const quantity = state.cart[key] || 0;
  if (!quantity) {
    return `<button class="add-item-button" type="button" data-add-item="${key}">ADD <span aria-hidden="true">+</span></button>`;
  }
  return `<div class="quantity-control menu-quantity-control"><button type="button" data-quantity="-1" data-key="${key}" aria-label="Remove one ${dishName}">−</button><span aria-live="polite">${quantity}</span><button type="button" data-quantity="1" data-key="${key}" aria-label="Add one ${dishName}">+</button></div>`;
}

export function renderMenuQuantities() {
  $("#dialog-content").querySelectorAll("[data-menu-key]").forEach((control) => {
    const dishName = control.closest(".menu-item").querySelector("h4").textContent;
    control.innerHTML = menuItemControl(control.dataset.menuKey, dishName);
  });
}

