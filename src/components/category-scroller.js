import { $ } from "../utils/dom.js";
import { categories as foodCategories, flashCatalogCategories, flashProducts } from "../data/catalogs.js";
import { state } from "../state/store.js";

export function renderCategories() {
  $("#category-list").innerHTML = foodCategories.map((category) => `
    <button class="category-button ${state.category === category.name ? "selected" : ""}" type="button" data-category="${category.name}" aria-pressed="${state.category === category.name}">
      <span class="category-icon" aria-hidden="true">${category.icon}</span><span>${category.label || category.name}</span>
    </button>
  `).join("");
}

export function renderFlashCategories() {
  const countForCategory = (category) => category === "All items"
    ? flashProducts.length
    : flashProducts.filter((product) => category.filters?.includes(product.flashCategory) || product.flashCategory === category.filter).length;
  $("#flash-category-list").innerHTML = flashCatalogCategories.map((category) => `
    <button class="flash-category-card ${state.flashStoreCategory === category.filter ? "selected" : ""}" type="button" data-flash-filter="${category.filter}" aria-pressed="${state.flashStoreCategory === category.filter}">
      <span aria-hidden="true">${category.icon}</span><strong>${category.label}</strong><small>${countForCategory(category.filter)} items</small>
    </button>
  `).join("");
}


export function bindCategoryScroller(onSelect) {
  const categoryList = $("#category-list");
  categoryList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (button) onSelect(button.dataset.category);
  });
  categoryList.addEventListener("keydown", (event) => {
    if (event.key === "Escape") $("#search-input").focus();
  });
}
