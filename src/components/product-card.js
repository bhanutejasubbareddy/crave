import { flashStoreShelves } from "../data/catalogs.js";
import { state } from "../state/store.js";
import { $, escapeHtml } from "../utils/dom.js";
import { money } from "../utils/currency.js";
import { flashImagePlaceholder } from "../utils/images.js";

export function flashProductImageMarkup(product, imageClass, pictureClass = "") {
  const image = product.image || flashImagePlaceholder(product.name);
  const isLocalProductImage = image.includes("/assets/flash-vegetables/optimized/") && image.endsWith(".jpg");
  const pictureSources = isLocalProductImage
    ? `<source type="image/avif" srcset="${image.replace(/\.jpg$/, ".avif")}"><source type="image/webp" srcset="${image.replace(/\.jpg$/, ".webp")}">`
    : "";
  const pictureClassAttribute = pictureClass ? ` class="${pictureClass}"` : "";

  return `
    <picture${pictureClassAttribute}>
      ${pictureSources}
      <img class="${imageClass}" src="${image}" alt="${escapeHtml(product.name)}" width="600" height="400" data-flash-product-image="${escapeHtml(product.id)}" data-fallback-logo loading="lazy" decoding="async">
    </picture>
  `;
}

export function renderFlashProductCard(product) {
  const key = `cravy-flash:${product.id}`;
  const quantity = state.flashCart[key] || 0;
  const isWishlisted = state.wishlist.includes(product.id);
  return `
    <article class="flash-product-card">
      <div class="flash-product-art">
        ${flashProductImageMarkup(product, "flash-product-image", "flash-product-picture")}
        <span class="flash-discount-badge">${product.discount}</span>
        <button class="flash-wishlist-button ${isWishlisted ? "active" : ""}" type="button" data-wishlist="${product.id}" aria-label="${isWishlisted ? "Remove" : "Add"} ${product.name} ${isWishlisted ? "from" : "to"} wishlist" aria-pressed="${isWishlisted}"><span aria-hidden="true">${isWishlisted ? "♥" : "♡"}</span></button>
      </div>
      <div class="flash-product-info">
        <span class="flash-product-category">${product.flashCategory === "Fruits" ? "Fresh Fruits" : product.flashCategory === "Vegetables" ? "Fresh Vegetables" : product.flashCategory}</span>
        <h3>${product.name}</h3>
        <p class="flash-product-meta">${product.weight} <span aria-hidden="true">·</span> 10–15 mins</p>
        <div class="flash-product-bottom"><div><strong>${money(product.price)}</strong><del>${money(product.originalPrice)}</del></div>
          ${quantity
            ? `<div class="quantity-control"><button type="button" data-quantity="-1" data-key="${key}" aria-label="Remove one ${product.name}">−</button><span aria-live="polite">${quantity}</span><button type="button" data-quantity="1" data-key="${key}" aria-label="Add one ${product.name}">+</button></div>`
            : `<button class="add-item-button" type="button" data-add-item="${key}" aria-label="Add ${product.name} to cart"><span aria-hidden="true">+</span> Add</button>`}
        </div>
      </div>
    </article>
  `;
}

export function renderFlashShelves() {
  $("#flash-store-shelves").innerHTML = flashStoreShelves.map((shelf) => {
    const products = shelf.products().slice(0, 8);
    if (!products.length) return "";
    return `
      <section class="flash-shelf" id="${shelf.id}" aria-labelledby="${shelf.id}-title">
        <div class="flash-products-heading"><div><p class="section-kicker">${shelf.subtitle}</p><h2 id="${shelf.id}-title">${shelf.title}</h2></div>
          <button type="button" class="flash-shelf-more" data-flash-shelf="${shelf.id}">Shop more <span aria-hidden="true">→</span></button>
        </div>
        <div class="flash-product-grid">${products.map(renderFlashProductCard).join("")}</div>
      </section>
    `;
  }).join("");
}

