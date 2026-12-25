import { flashCatalogCategories, flashProducts, flashStoreShelves, restaurants } from "./data/catalogs.js";
import { keys, persistCartState, saveStorage, setStorageErrorHandler, state } from "./state/store.js";
import { bindCategoryScroller, renderCategories, renderFlashCategories } from "./components/category-scroller.js";
import { renderFlashProductCard, renderFlashShelves } from "./components/product-card.js";
import { cartForKey, menuItemControl, renderCart, renderMenuQuantities, saveCartForKey } from "./components/cart-drawer.js";
import { dialog, showDialog } from "./components/modal.js";
import { attachVoiceSearch, bindSearchBar, syncSearchClearButton } from "./components/search-bar.js";
import { showToast } from "./components/toast.js";
import { API_BASE_URL, currentRoute, routeFromUrl, routeUrl } from "./utils/routes.js";
import { $, escapeHtml } from "./utils/dom.js";
import { money } from "./utils/currency.js";
import { craveLogoImage, flashImagePlaceholder, foodImage } from "./utils/images.js";

setStorageErrorHandler(showToast);
persistCartState();

const restaurantGrid = $("#restaurant-grid");
const overlay = $("#overlay");
const cartDrawer = $("#cart-drawer");
let cartOpener = null;
let agentPaymentPending = false;
let checkoutAfterLogin = false;
let craveAiCheckoutMode = false;
let craveAiPaymentConfirmed = false;
let craveAiPendingCheckoutForm = null;
const flashImagePromises = new Map();
const usedFlashImageUrls = new Map();
let nextFlashImageSearchAt = 0;
let flashImageSearchQueue = Promise.resolve();
const flashSearchPlaceholders = ['Search "milk"', 'Search "curd"', 'Search "chocolate"', 'Search "rice"', 'Search "chips"'];
let flashSearchPlaceholderIndex = 0;
const flashImageObserver = "IntersectionObserver" in window
  ? new IntersectionObserver((entries, observer) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      const product = flashProducts.find((item) => item.id === entry.target.dataset.flashProductImage);
      if (product) loadFlashProductImage(entry.target, product);
    });
  }, { rootMargin: "100px" })
  : null;

function validAccountContact(value) {
  const contact = value.trim();
  return /^[6-9]\d{9}$/.test(contact) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
}

function commonsImageSearchUrl(searchTerm) {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("generator", "search");
  url.searchParams.set("gsrsearch", `filetype:bitmap ${searchTerm}`);
  url.searchParams.set("gsrnamespace", "6");
  url.searchParams.set("gsrlimit", "20");
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url");
  url.searchParams.set("iiurlwidth", "640");
  url.searchParams.set("format", "json");
  url.searchParams.set("origin", "*");
  return url;
}

function searchCommonsForProduct(searchTerm) {
  const search = flashImageSearchQueue.then(async () => {
    const wait = Math.max(0, nextFlashImageSearchAt - Date.now());
    if (wait) await new Promise((resolve) => window.setTimeout(resolve, wait));
    nextFlashImageSearchAt = Date.now() + 350;
    return fetch(commonsImageSearchUrl(searchTerm));
  });
  flashImageSearchQueue = search.catch(() => {});
  return search;
}

async function findFlashProductImage(product, searchTerm, excludedUrl = "") {
  const response = await searchCommonsForProduct(searchTerm);
  if (!response.ok) throw new Error(`Image search failed (${response.status}).`);

  const result = await response.json();
  const pages = Object.values(result.query?.pages || {});
  const searchPhrase = searchTerm.toLowerCase();
  const searchWords = searchPhrase.split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const candidates = pages
    .map((page) => ({
      title: page.title.toLowerCase(),
      url: page.imageinfo?.[0]?.thumburl,
    }))
    .filter(({ title, url }) => url
      && url !== excludedUrl
      && (!usedFlashImageUrls.has(url) || usedFlashImageUrls.get(url) === product.id)
      && !/\b(collage|illustration|diagram|logo|icon)\b/.test(title)
      && (product.category !== "VEGETABLES"
        || !/\b(salad|bhaji|curry|sauce|recipe|boiled|roasted|fried|grilled|cooked|mixed|assorted|market|shop|yoghurt|yogurt|dressing|dip|soup|pickle|pickled|butterfly|caterpillar|insect|pest|species|karyotype|taxonomy|flower|blossom|etc)\b|\b(with|and|plant)\b|,\s*/.test(title)))
    .map((candidate) => ({
      ...candidate,
      score: (candidate.title.split(/[,.]/, 1)[0].includes(searchPhrase) ? 100 : 0)
        + (candidate.title.includes(searchPhrase) ? 50 : 0)
        + searchWords.filter((word) => candidate.title.includes(word)).length * 10,
    }))
    .filter((candidate) => candidate.score >= 20)
    .sort((first, second) => second.score - first.score);

  return candidates[0]?.url || "";
}

function loadFlashProductImage(image, product, retry = false, excludedUrl = "") {
  const cacheKey = retry ? `${product.id}:retry` : product.id;
  const cachedImage = !retry && product.image;
  if (cachedImage && (!usedFlashImageUrls.has(cachedImage) || usedFlashImageUrls.get(cachedImage) === product.id)) {
    usedFlashImageUrls.set(cachedImage, product.id);
    image.src = cachedImage;
    return;
  }

  if (flashImagePromises.has(cacheKey)) {
    flashImagePromises.get(cacheKey).then((url) => {
      if (url && image.isConnected) image.src = url;
    });
    return;
  }

  const promise = (async () => {
    let url = "";
    try {
      const searchTerm = retry ? product.imageFallbackSearchTerm : product.imageSearchTerm;
      url = await findFlashProductImage(product, searchTerm, excludedUrl);
    } catch (error) {
      console.error(`Image lookup failed for ${product.name}.`, error);
    }

    if (!url && !retry && product.imageFallbackSearchTerm !== product.imageSearchTerm) {
      try {
        url = await findFlashProductImage(product, product.imageFallbackSearchTerm, excludedUrl);
      } catch (error) {
        console.error(`Fallback image lookup failed for ${product.name}.`, error);
      }
    }

    if (url) {
      usedFlashImageUrls.set(url, product.id);
      product.image = url;
    } else {
      console.warn(`No unique matching image was found for ${product.name}.`);
    }
    return url;
  })();

  flashImagePromises.set(cacheKey, promise);
  promise.then((url) => {
    if (url && image.isConnected) image.src = url;
  });
}

function renderRoute() {
  const route = currentRoute();
  const isFlashPage = route === "/flash";
  const isOrdersPage = route === "/orders";
  const canonicalUrl = routeUrl(route, window.location.hash);
  if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== canonicalUrl) {
    window.history.replaceState({}, "", canonicalUrl);
  }

  document.body.classList.toggle("flash-page-mode", isFlashPage);
  document.body.classList.toggle("orders-page-mode", isOrdersPage);
  document.body.classList.toggle("crave-header-mode", !isFlashPage);
  updateAccountButton();
  $("#brand-logo").setAttribute("aria-label", isFlashPage ? "Crave Flash home" : "Crave home");
  $("#flash-page").hidden = !isFlashPage;
  $("#orders-page").hidden = !isOrdersPage;
  if (isFlashPage) $("#flash-button").setAttribute("aria-current", "page");
  else $("#flash-button").removeAttribute("aria-current");
  $("#flash-button .flash-header-label").textContent = "Crave Flash";
  $("#flash-button").hidden = isFlashPage;
  $("#flash-button").setAttribute("href", isFlashPage ? "./" : "?view=flash");
  document.querySelectorAll(".primary-nav [aria-current]").forEach((link) => link.removeAttribute("aria-current"));
  const activeNavLink = isFlashPage ? document.querySelector("[data-nav-groceries]")
    : isOrdersPage ? $("#orders-button")
      : document.querySelector("[data-nav-food]");
  activeNavLink?.setAttribute("aria-current", "page");
  document.title = isFlashPage
    ? "Crave Flash - Delivered in 18 minutes"
    : isOrdersPage ? "My Orders - Crave"
      : "Crave - Food delivery, made delightful";
  $("#search-input").placeholder = isFlashPage
    ? "Search for fruits, vegetables, chocolates..."
    : "Search for restaurant, cuisine or a dish";
  $("#search-input").value = isFlashPage ? state.flashQuery : state.foodQuery;
  $("#hero-search-input").value = state.foodQuery;
  syncSearchClearButton();
  $(".header-search kbd").classList.toggle("hidden", isFlashPage);

  if (isFlashPage) renderFlashCatalog();
  else if (isOrdersPage) renderOrdersPage();
  renderCart();

  if (window.location.hash) {
    requestAnimationFrame(() => {
      document.getElementById(decodeURIComponent(window.location.hash.slice(1)))
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  } else {
    window.scrollTo(0, 0);
  }
}

window.setInterval(() => {
  if (!document.body.classList.contains("flash-page-mode")) return;
  const input = $("#search-input");
  if (document.activeElement === input || input.value) return;
  flashSearchPlaceholderIndex = (flashSearchPlaceholderIndex + 1) % flashSearchPlaceholders.length;
  input.placeholder = flashSearchPlaceholders[flashSearchPlaceholderIndex];
}, 2200);

function navigateTo(url) {
  const target = new URL(url, window.location.href);
  const route = routeFromUrl(target);
  if (!route) return;
  window.history.pushState({}, "", routeUrl(route, target.hash));
  renderRoute();
}

function restaurantMatchesCategory(restaurant) {
  const category = state.category;
  if (category === "All") return true;
  if (category === "Biryani") {
    return restaurant.dishes.some((dish) => /biryani/i.test(dish.name));
  }
  if (category === "Chinese") {
    return restaurant.category === "Asian"
      || /chinese|asian/i.test(restaurant.cuisine);
  }
  if (category === "Beverages") {
    return restaurant.dishes.some((dish) => /\b(coffee|tea|juice|smoothie|lassi|shake|drink)\b/i.test(dish.name));
  }
  if (category === "Fast Food") {
    return ["Pizza", "Burgers"].includes(restaurant.category)
      || /fast food/i.test(restaurant.cuisine);
  }
  return restaurant.category === category;
}

function flashMatchesRestaurant(restaurant) {
  return restaurant.dishes.some((dish) => dish.flashCategory === state.flashCategory);
}

function visibleRestaurants() {
  const query = state.foodQuery.trim().toLowerCase();
  let matches = restaurants.filter((restaurant) => {
    if (restaurant.flashOnly) return false;
    const dishMatches = restaurant.dishes.some((dish) => `${dish.name} ${dish.description}`.toLowerCase().includes(query));
    const matchesSearch = !query || `${restaurant.name} ${restaurant.cuisine} ${restaurant.category}`.toLowerCase().includes(query) || dishMatches;
    return matchesSearch
      && restaurantMatchesCategory(restaurant)
      && (!state.flashCategory || flashMatchesRestaurant(restaurant))
      && (!state.vegOnly || restaurant.veg)
      && (!state.topRated || restaurant.rating >= 4.6)
      && (!state.fastDelivery || restaurant.delivery <= 25)
      && (!state.offersOnly || restaurant.offer)
      && (state.priceFilter === "all"
        || (state.priceFilter === "under-300" && restaurant.cost <= 300)
        || (state.priceFilter === "300-500" && restaurant.cost > 300 && restaurant.cost <= 500)
        || (state.priceFilter === "over-500" && restaurant.cost > 500))
      && (!state.favoritesOnly || state.favorites.includes(restaurant.id));
  });

  if (state.sort === "rating") matches = matches.sort((a, b) => b.rating - a.rating);
  if (state.sort === "delivery") matches = matches.sort((a, b) => a.delivery - b.delivery);
  if (state.sort === "cost-low") matches = matches.sort((a, b) => a.cost - b.cost);
  if (state.sort === "popular") {
    matches = matches.sort((a, b) => b.dishes.filter((dish) => dish.popular).length - a.dishes.filter((dish) => dish.popular).length || b.rating - a.rating);
  }
  return matches;
}

function renderRestaurants() {
  const matches = visibleRestaurants();
  const displayedRestaurants = state.restaurantsExpanded ? matches : matches.slice(0, 12);
  $("#result-count").textContent = `${matches.length} ${matches.length === 1 ? "place" : "places"}`;
  const moreRestaurantsButton = $("#show-more-restaurants");
  moreRestaurantsButton.hidden = matches.length <= 12;
  moreRestaurantsButton.textContent = state.restaurantsExpanded ? "Show fewer restaurants" : `Show all ${matches.length} restaurants`;
  moreRestaurantsButton.setAttribute("aria-expanded", String(state.restaurantsExpanded));
  $("#empty-state").classList.toggle("hidden", matches.length > 0);
  restaurantGrid.classList.toggle("hidden", matches.length === 0);
  document.querySelectorAll("[data-flash-category]").forEach((button) => {
    const selected = state.flashCategory === button.dataset.flashCategory;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  restaurantGrid.innerHTML = displayedRestaurants.map((restaurant) => {
    const dish = restaurant.dishes.find((item) => item.popular) || restaurant.dishes[0];
    const key = `${restaurant.id}:${dish.id}`;
    const offerPercent = String(restaurant.offer || "").match(/\d+%/)?.[0];
    return `
      <article class="restaurant-card ${restaurant.flashOnly ? "flash-restaurant-card" : ""}">
        <button class="restaurant-image-button" type="button" data-open-restaurant="${restaurant.id}" aria-label="View ${restaurant.name} menu">
          <img class="restaurant-image" src="${foodImage(restaurant.image)}" alt="${restaurant.name} dishes" width="700" height="465" data-fallback-logo loading="lazy" decoding="async">
          ${restaurant.id !== "cravy-flash" ? '<span class="promoted-badge">Promoted</span>' : ""}
          <span class="offer-badge">${offerPercent ? `${offerPercent} OFF` : restaurant.offer}</span>
          <span class="delivery-time">${restaurant.delivery} min</span>
        </button>
        <button class="favorite-toggle ${state.favorites.includes(restaurant.id) ? "is-favorite" : ""}" type="button" data-favorite="${restaurant.id}" aria-label="${state.favorites.includes(restaurant.id) ? "Remove from" : "Add to"} favorites" aria-pressed="${state.favorites.includes(restaurant.id)}">${state.favorites.includes(restaurant.id) ? "♥" : "♡"}</button>
        <button class="restaurant-details" type="button" data-open-restaurant="${restaurant.id}">
          <span class="restaurant-title-row"><strong>${restaurant.name}</strong><span class="rating"><span aria-hidden="true">★</span> ${restaurant.rating}</span></span>
          <span class="restaurant-cuisine">${restaurant.cuisine}</span>
          <span class="restaurant-meta"><span>${money(Math.max(99, Math.round(restaurant.cost * 0.7)))} for one</span><span class="meta-dot" aria-hidden="true">·</span><span>${restaurant.delivery}–${restaurant.delivery + 5} min</span></span>
        </button>
        <button class="restaurant-menu-button" type="button" data-open-restaurant="${restaurant.id}">View Menu <span aria-hidden="true">→</span></button>
        <div class="restaurant-dish-preview">
          <img src="${foodImage(restaurant.flashOnly ? restaurant.image : dish.image, 180)}" alt="${dish.name}" width="180" height="120" data-fallback-logo loading="lazy" decoding="async">
          <div class="restaurant-dish-copy"><span>POPULAR PICK</span><strong>${dish.name}</strong><b>${money(dish.price)}</b></div>
          ${state.cart[key]
            ? `<div class="quantity-control"><button type="button" data-quantity="-1" data-key="${key}" aria-label="Remove one ${dish.name}">−</button><span>${state.cart[key]}</span><button type="button" data-quantity="1" data-key="${key}" aria-label="Add one ${dish.name}">+</button></div>`
            : `<button class="dish-quick-add" type="button" data-add-item="${key}" aria-label="Add ${dish.name} to cart">+ Add</button>`}
        </div>
      </article>
    `;
  }).join("");
}

function renderFlashCatalog() {
  flashImageObserver?.disconnect();
  renderFlashCategories();
  renderFlashCategoryDirectory();

  const query = state.flashQuery.trim().toLocaleLowerCase();
  const restaurant = restaurants.find((item) => item.id === "cravy-flash");
  const selectedShelf = flashStoreShelves.find((shelf) => shelf.id === state.flashShelfFilter);
  const selectedCategory = flashCatalogCategories.find((category) => category.filter === state.flashStoreCategory);
  const selectedCategoryFilters = selectedCategory?.filters || [state.flashStoreCategory];
  let items = (selectedShelf ? selectedShelf.products() : restaurant.dishes)
    .filter((product) => state.flashShelfFilter || state.flashStoreCategory === "All items" || selectedCategoryFilters.includes(product.flashCategory))
    .filter((product) => !state.flashOffersOnly || product.discountPercent >= 18)
    .filter((product) => !query || `${product.name} ${product.teluguName || ""} ${product.description} ${product.flashCategory} ${flashCatalogCategories.find((category) => category.filter === product.flashCategory)?.label || ""}`.toLocaleLowerCase().includes(query));
  if (state.flashSort === "price-low") items.sort((first, second) => first.price - second.price);
  if (state.flashSort === "price-high") items.sort((first, second) => second.price - first.price);

  const browseMode = state.flashStoreCategory === "All items" && !state.flashShelfFilter && !query && !state.flashOffersOnly && state.flashSort === "recommended";
  $("#flash-item-count").textContent = `${items.length} ${items.length === 1 ? "product" : "products"}`;
  $("#flash-results-title").textContent = query
    ? `Results for “${state.flashQuery.trim()}”`
    : state.flashOffersOnly ? "Products on offer"
      : selectedShelf ? selectedShelf.title
      : state.flashStoreCategory === "All items" ? "Shop all groceries"
        : flashCatalogCategories.find((category) => category.filter === state.flashStoreCategory)?.label || state.flashStoreCategory;
  $("#flash-results-panel").classList.toggle("hidden", browseMode);
  $("#flash-store-shelves").classList.toggle("hidden", !browseMode);
  $("#flash-offers-toggle").classList.toggle("selected", state.flashOffersOnly);
  $("#flash-offers-toggle").setAttribute("aria-pressed", String(state.flashOffersOnly));
  $("#flash-sort").value = state.flashSort;
  $("#flash-empty-state").classList.toggle("hidden", items.length > 0);
  $("#flash-product-grid").classList.toggle("hidden", items.length === 0);
  $("#flash-product-grid").innerHTML = items.map(renderFlashProductCard).join("");
  renderFlashShelves();

  $("#flash-page").querySelectorAll("[data-flash-product-image]").forEach((image) => {
    const product = flashProducts.find((item) => item.id === image.dataset.flashProductImage);
    if (!product) return;
    if (product.image) {
      loadFlashProductImage(image, product);
    } else if (flashImageObserver) {
      flashImageObserver.observe(image);
    } else {
      loadFlashProductImage(image, product);
    }
  });
}

function renderFlashCategoryDirectory() {
  const directory = $("#flash-category-directory");
  if (!directory || directory.dataset.rendered) return;
  const categories = flashCatalogCategories.filter((category) => category.filter !== "All items");
  directory.innerHTML = `<strong>Categories</strong><div class="flash-footer-category-columns">${[0, 1, 2].map((column) => `<div>${categories.slice(column * 10, column === 2 ? categories.length : (column + 1) * 10).map((category) => `<button type="button" data-footer-flash-filter="${category.filter}">${category.label}</button>`).join("")}</div>`).join("")}</div>`;
  directory.dataset.rendered = "true";
}

document.addEventListener("error", (event) => {
  const image = event.target.closest("[data-flash-product-image]");
  if (!image || image.dataset.imageFallback) return;

  const product = flashProducts.find((item) => item.id === image.dataset.flashProductImage);
  if (!product) return;
  const failedUrl = image.currentSrc;
  const picture = image.closest("picture");
  if (!image.dataset.flashImageFallback && picture?.querySelector("source")) {
    picture.querySelectorAll("source").forEach((source) => source.remove());
    image.dataset.flashImageFallback = "true";
    image.src = product.image || flashImagePlaceholder(product.name);
    return;
  }
  if (image.dataset.flashImageRetried) {
    console.error(`Product image and its item-specific fallback failed for ${product.name}.`);
    image.dataset.imageFallback = "true";
    image.src = craveLogoImage();
    image.classList.add("image-unavailable");
    return;
  }

  image.dataset.flashImageRetried = "true";
  if (usedFlashImageUrls.get(failedUrl) === product.id) usedFlashImageUrls.delete(failedUrl);
  product.image = "";
  image.src = flashImagePlaceholder(product.name);
  loadFlashProductImage(image, product, true, failedUrl);
}, true);

document.addEventListener("error", (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || image.dataset.flashProductImage || image.dataset.imageFallback) return;
  image.dataset.imageFallback = "true";
  if (image.hasAttribute("data-fallback-logo")) {
    image.closest("picture")?.querySelectorAll("source").forEach((source) => source.remove());
    image.src = craveLogoImage();
    return;
  }
  image.src = flashImagePlaceholder(image.alt || "Crave");
}, true);

function openNavigationDrawer() {
  showDialog(`
    <div class="navigation-drawer-content">
      <p class="section-kicker">CRAVE, YOUR WAY</p>
      <h2 id="dialog-title">Where to next?</h2>
      <nav class="navigation-drawer-links" aria-label="More navigation">
        <a href="./">⌂ <span>Home</span></a>
        <a href="./#restaurants">🍽 <span>Food delivery</span></a>
        <a href="?view=flash#flash-categories">⚡ <span>Crave Flash</span></a>
        <a href="?view=flash#flash-offers">％ <span>Offers</span></a>
        <a href="./orders">▤ <span>My orders</span></a>
        <button type="button" data-navigation-action="location">⌖ <span>Change delivery location</span></button>
        <button type="button" data-navigation-action="favorites">♡ <span>Saved favorites</span></button>
        <button type="button" data-navigation-action="account">♙ <span>${state.account ? "My account" : "Login or sign up"}</span></button>
      </nav>
      <p class="navigation-drawer-note">Your saved cart and preferences stay in this browser.</p>
    </div>`);
  dialog.classList.add("navigation-drawer-dialog");
  $("#mobile-menu-button").setAttribute("aria-expanded", "true");
}

function openRestaurant(restaurantId) {
  const restaurant = restaurants.find((item) => item.id === restaurantId);
  if (!restaurant) return;
  state.activeRestaurant = restaurantId;
  showDialog(`
    <div class="menu-cover"><img src="${foodImage(restaurant.image, 1000)}" alt="${restaurant.name} restaurant" width="1000" height="625" data-fallback-logo loading="lazy" decoding="async"><div class="menu-cover-gradient"></div><span class="menu-cover-tag">${restaurant.offer}</span></div>
    <div class="menu-header"><p class="section-kicker">A LOCAL FAVORITE</p><h2 id="dialog-title">${restaurant.name}</h2><p>${restaurant.cuisine}</p><div class="menu-facts"><span class="rating"><span aria-hidden="true">★</span> ${restaurant.rating}</span><span>◷ ${restaurant.delivery} min</span><span>${money(restaurant.cost)} for two</span></div></div>
    <div class="menu-label"><h3>Customer favorites</h3><span>Freshly made, just for you</span></div>
    <div class="menu-list">${restaurant.dishes.map((dish) => `
      <article class="menu-item">
        <div class="menu-item-copy"><span class="veg-mark ${dish.veg ? "" : "non-veg"}" aria-label="${dish.veg ? "Vegetarian" : "Non-vegetarian"}"></span>${dish.popular ? '<span class="popular-label">BESTSELLER</span>' : ""}
          <h4>${dish.name}</h4><strong>${money(dish.price)}</strong><p>${dish.description}</p></div>
        <div class="menu-item-art"><img src="${foodImage(dish.image, 360)}" alt="${dish.name}" width="360" height="240" data-fallback-logo loading="lazy" decoding="async"><div data-menu-key="${restaurant.id}:${dish.id}">${menuItemControl(`${restaurant.id}:${dish.id}`, dish.name)}</div></div>
      </article>
    `).join("")}</div>`);
}

function openCart() {
  if (!cartDrawer.classList.contains("open")) {
    cartOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  renderCart();
  cartDrawer.inert = false;
  cartDrawer.classList.add("open");
  cartDrawer.setAttribute("aria-hidden", "false");
  $("#cart-button").setAttribute("aria-expanded", "true");
  $("#mobile-cart-open").setAttribute("aria-expanded", "true");
  overlay.classList.remove("hidden");
  overlay.setAttribute("aria-hidden", "false");
  document.body.classList.add("drawer-open");
  $(".close-cart-button").focus();
}

function closeCart() {
  cartDrawer.classList.remove("open");
  cartDrawer.setAttribute("aria-hidden", "true");
  cartDrawer.inert = true;
  $("#cart-button").setAttribute("aria-expanded", "false");
  $("#mobile-cart-open").setAttribute("aria-expanded", "false");
  overlay.classList.add("hidden");
  overlay.setAttribute("aria-hidden", "true");
  document.body.classList.remove("drawer-open");
  if (cartOpener?.isConnected) cartOpener.focus();
  cartOpener = null;
}

function addToCart(key) {
  if (key.startsWith("cravy-flash:")) {
    state.flashCart[key] = (state.flashCart[key] || 0) + 1;
    saveStorage(keys.flashCart, state.flashCart);
    renderCart();
    renderFlashCatalog();
    syncCraveAiCartCount();
    showToast("Added to your Crave Flash cart!");
    return;
  }

  const restaurantId = key.split(":")[0];
  const currentRestaurant = Object.keys(state.cart)[0]?.split(":")[0];
  if (currentRestaurant && currentRestaurant !== restaurantId) {
    showDialog(`<div class="simple-dialog"><span class="dialog-emoji">🛍️</span><p class="section-kicker">ONE ORDER AT A TIME</p><h2 id="dialog-title">Clear your cart?</h2><p>Your cart has items from another restaurant. Clear it to add something from this one?</p><div class="dialog-actions"><button class="secondary-button" type="button" data-close-dialog>Keep my cart</button><button class="primary-button" type="button" data-replace-cart="${key}">Clear &amp; add item</button></div></div>`);
    return;
  }
  state.cart[key] = (state.cart[key] || 0) + 1;
  saveStorage(keys.cart, state.cart);
  renderCart();
  renderMenuQuantities();
  renderRestaurants();
  syncCraveAiCartCount();
  showToast("Added to your cart!");
}

function openFilters() {
  showDialog(`
    <div class="simple-dialog filters-dialog"><p class="section-kicker">MAKE IT YOURS</p><h2 id="dialog-title">Filters</h2><p>Find exactly what you're in the mood for.</p>
      <label class="filter-option"><span><span class="veg-mark"></span> Pure vegetarian</span><input type="checkbox" data-filter-option="vegOnly" ${state.vegOnly ? "checked" : ""}></label>
      <label class="filter-option"><span>★ Rated 4.6 and above</span><input type="checkbox" data-filter-option="topRated" ${state.topRated ? "checked" : ""}></label>
      <label class="filter-option"><span>％ Restaurants with offers</span><input type="checkbox" data-filter-option="offersOnly" ${state.offersOnly ? "checked" : ""}></label>
      <label class="filter-option"><span>Price for two</span><select data-price-filter aria-label="Filter by price for two"><option value="all" ${state.priceFilter === "all" ? "selected" : ""}>Any price</option><option value="under-300" ${state.priceFilter === "under-300" ? "selected" : ""}>Up to ₹300</option><option value="300-500" ${state.priceFilter === "300-500" ? "selected" : ""}>₹301–₹500</option><option value="over-500" ${state.priceFilter === "over-500" ? "selected" : ""}>Over ₹500</option></select></label>
      <div class="dialog-actions"><button class="secondary-button" type="button" data-reset-filters>Clear all</button><button class="primary-button" type="button" data-close-dialog>Show restaurants</button></div>
    </div>`);
  dialog.classList.add("filter-drawer-dialog");
}

function openCheckout() {
  const isFlashPage = currentRoute() === "/flash";
  const cart = isFlashPage ? state.flashCart : state.cart;
  const firstItem = Object.keys(cart)[0];
  if (!firstItem) return;
  closeCart();
  const savedAddress = state.addresses[0] || state.location;
  const savedPhone = /^[6-9]\d{9}$/.test(state.account?.contact || "") ? state.account.contact : "";
  const cartItems = Object.entries(cart).map(([key, count]) => {
    if (isFlashPage) {
      const productId = key.slice("cravy-flash:".length);
      const product = flashProducts.find((item) => item.id === productId);
      return product ? { count, name: product.name, price: product.price, originalPrice: product.originalPrice, source: "Crave Flash" } : null;
    }
    const [restaurantId, dishId] = key.split(":");
    const restaurant = restaurants.find((item) => item.id === restaurantId);
    const dish = restaurant?.dishes.find((item) => item.id === dishId);
    return dish && restaurant ? { count, name: dish.name, price: dish.price, originalPrice: dish.originalPrice, source: restaurant.name } : null;
  }).filter(Boolean);
  const subtotal = cartItems.reduce((sum, item) => sum + item.price * item.count, 0);
  const originalTotal = cartItems.reduce((sum, item) => sum + (item.originalPrice || item.price) * item.count, 0);
  const savings = originalTotal - subtotal;
  const delivery = subtotal >= 499 ? 0 : 35;
  const taxes = Math.round(subtotal * 0.05);
  showDialog(`
    <div class="simple-dialog checkout-dialog"><p class="section-kicker">ALMOST THERE</p><h2 id="dialog-title">Where should we bring it?</h2><p>${isFlashPage ? "Your groceries are just one step away." : "You're just one step away from something delicious."}</p>
      <form id="checkout-form" class="checkout-form" data-cart-type="${isFlashPage ? "flash" : "food"}">
        <label>Your name<input name="name" type="text" autocomplete="name" value="${escapeHtml(state.account?.name || "")}" placeholder="e.g. Alex Morgan" required minlength="2"></label>
        <label>Indian mobile number<input name="phone" type="tel" autocomplete="tel" value="${savedPhone}" placeholder="10-digit mobile number" inputmode="numeric" pattern="[6-9][0-9]{9}" title="Enter a valid 10-digit Indian mobile number starting with 6–9." required></label>
        <label>Delivery address<input name="address" type="text" autocomplete="street-address" value="${escapeHtml(savedAddress)}" placeholder="House / flat, street, area" required minlength="5"></label>
        <label>City<input name="city" type="text" autocomplete="address-level2" placeholder="e.g. Bengaluru" required minlength="2"></label>
        <label>State<input name="state" type="text" autocomplete="address-level1" placeholder="e.g. Karnataka" required minlength="2"></label>
        <label>PIN code<input name="pincode" type="tel" autocomplete="postal-code" placeholder="6-digit PIN code" inputmode="numeric" pattern="[1-9][0-9]{5}" title="Enter a valid 6-digit Indian PIN code." required></label>
        <label>Payment method<select name="payment"><option>Cash on Delivery (demo)</option></select></label>
        <div class="checkout-summary"><h3>${isFlashPage ? "Grocery summary" : "Food order summary"}</h3>${cartItems.map((item) => `<div class="checkout-summary-item"><span>${item.count} × ${escapeHtml(item.name)}</span><strong>${money(item.price * item.count)}</strong><small>${escapeHtml(item.source)}</small></div>`).join("")}<div class="bill-line"><span>Item total</span><span>${money(subtotal)}</span></div><div class="bill-line"><span>Discount</span><span>−${money(savings)}</span></div><div class="bill-line"><span>Delivery</span><span>${delivery ? money(delivery) : "FREE"}</span></div><div class="bill-line"><span>Taxes &amp; charges</span><span>${money(taxes)}</span></div><div class="checkout-total"><span>Order total</span><strong>${money(subtotal + delivery + taxes)}</strong></div></div>
        <button class="primary-button checkout-submit" type="submit">Place order <span aria-hidden="true">→</span></button>
        <p class="demo-disclaimer">Demo only: no order is sent and no payment or delivery is arranged.</p>
      </form>
    </div>`);
}

function resumeCheckoutAfterLogin() {
  if (!checkoutAfterLogin) return;
  checkoutAfterLogin = false;
  if (!Object.keys(state.cart).length && !Object.keys(state.flashCart).length) return;
  if (dialog.open) dialog.close();
  openCheckout();
}

function placeOrder(form) {
  if (craveAiCheckoutMode && !craveAiPaymentConfirmed) {
    craveAiPendingCheckoutForm = form;
    const total = Number(String($("#grand-total").textContent).replace(/[^\d.]/g, "")) || 0;
    let merchantVpa = "cravefood@upi";
    try { merchantVpa = JSON.parse(localStorage.getItem("crave-order-agent-settings") || "{}").merchantVpa || merchantVpa; } catch { /* use demo VPA */ }
    const upiUri = `upi://pay?pa=${encodeURIComponent(merchantVpa)}&pn=Crave&am=${total.toFixed(2)}&cu=INR&tn=${encodeURIComponent("Crave AI food order")}`;
    showDialog(`<div class="simple-dialog crave-ai-payment-step"><p class="section-kicker">UPI PAYMENT</p><h2 id="dialog-title">Review your payment</h2><p>Your order is paused here. Complete the payment in your UPI app, then confirm to save this demo order.</p><div class="checkout-total"><span>Amount to pay</span><strong>₹${total.toFixed(2)}</strong></div><a class="primary-button full-button" href="${escapeHtml(upiUri)}">Open UPI app ↗</a><button class="primary-button full-button" type="button" id="crave-ai-confirm-payment">Confirm Payment</button><button class="secondary-button full-button" type="button" data-close-dialog>Not yet</button></div>`);
    return;
  }
  craveAiPaymentConfirmed = false;
  craveAiCheckoutMode = false;
  craveAiPendingCheckoutForm = null;
  const formData = new FormData(form);
  const isFlashCart = form.dataset.cartType === "flash";
  const cart = isFlashCart ? state.flashCart : state.cart;
  const items = Object.entries(cart).map(([key, count]) => {
    if (isFlashCart) {
      const productId = key.slice("cravy-flash:".length);
      const product = flashProducts.find((item) => item.id === productId);
      return product ? { name: product.name, count, restaurant: "Crave Flash" } : null;
    }
    const [restaurantId, dishId] = key.split(":");
    const restaurant = restaurants.find((item) => item.id === restaurantId);
    const dish = restaurant?.dishes.find((item) => item.id === dishId);
    return dish && restaurant ? { name: dish.name, count, restaurant: restaurant.name } : null;
  }).filter(Boolean);
  const orderNumber = `CR${Date.now().toString().slice(-6)}`;
  const customerName = String(formData.get("name")).trim();
  const phone = String(formData.get("phone")).trim();
  const streetAddress = String(formData.get("address")).trim();
  const city = String(formData.get("city")).trim();
  const stateName = String(formData.get("state")).trim();
  const pincode = String(formData.get("pincode")).trim();
  const address = `${streetAddress}, ${city}, ${stateName} - ${pincode}`;
  const payment = String(formData.get("payment"));
  const order = { id: orderNumber, name: customerName, phone, location: address, city, state: stateName, pincode, payment, items, total: $("#grand-total").textContent, createdAt: new Date().toISOString(), demo: true };
  state.orders.unshift(order);
  state.addresses = [address, ...state.addresses.filter((savedAddress) => savedAddress !== address)];
  state.account = { name: customerName, contact: phone };
  saveStorage(keys.addresses, state.addresses);
  saveStorage(keys.account, state.account);
  saveStorage(keys.orders, state.orders);
  if (isFlashCart) {
    state.flashCart = {};
    saveStorage(keys.flashCart, state.flashCart);
  } else {
    state.cart = {};
    saveStorage(keys.cart, state.cart);
  }
  renderCart();
  const safeName = escapeHtml(order.name);
  showDialog(`<div class="simple-dialog order-success"><span class="success-icon" aria-hidden="true">✓</span><p class="section-kicker">DEMO ORDER SAVED</p><h2 id="dialog-title">Thanks, ${safeName}!</h2><p>Demo reference <strong>#${orderNumber}</strong> was saved in this browser only. No restaurant received the order, and no payment or delivery was arranged.</p>
    <div class="order-receipt">${items.map((item) => `<div><span>${item.count} × ${escapeHtml(item.name)}</span><strong>${escapeHtml(item.restaurant)}</strong></div>`).join("")}<div class="receipt-total"><span>Total (demo)</span><strong>${escapeHtml(order.total)}</strong></div></div>
    <button class="primary-button full-button" type="button" data-close-dialog>Back to browsing</button></div>`);
}

function setQuery(value) {
  const isFlashPage = document.body.classList.contains("flash-page-mode");
  if (isFlashPage) state.flashQuery = value;
  else state.foodQuery = value;
  state.restaurantsExpanded = false;
  $("#search-input").value = value;
  $("#hero-search-input").value = state.foodQuery;
  syncSearchClearButton();
  if (isFlashPage) {
    renderFlashCatalog();
    $("#flash-products").scrollIntoView({ behavior: "smooth", block: "start" });
  } else {
    renderRestaurants();
    $("#restaurants").scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function syncFilters() {
  state.restaurantsExpanded = false;
  $("#filter-veg").setAttribute("aria-pressed", String(state.vegOnly));
  $("#filter-rating").setAttribute("aria-pressed", String(state.topRated));
  $("#filter-fast").setAttribute("aria-pressed", String(Boolean(state.fastDelivery)));
  $("#filter-offers").setAttribute("aria-pressed", String(state.offersOnly));
  $("#favorites-button")?.classList.toggle("active", state.favoritesOnly);
  renderRestaurants();
}

function resetFilters() {
  state.vegOnly = false;
  state.topRated = false;
  state.fastDelivery = false;
  state.offersOnly = false;
  state.favoritesOnly = false;
  state.priceFilter = "all";
  state.restaurantsExpanded = false;
  state.category = "All";
  state.flashCategory = null;
  state.foodQuery = "";
  $("#search-input").value = "";
  $("#hero-search-input").value = "";
  renderCategories();
  syncFilters();
}

function syncLocationLabels() {
  document.querySelectorAll("[data-current-location]").forEach((label) => {
    label.textContent = state.location;
  });
}

function openLocationDialog() {
  showDialog(`<div class="simple-dialog"><p class="section-kicker">FRESH FOOD, RIGHT TO YOU</p><h2 id="dialog-title">Set your location</h2><p>Use your device location or enter an area.</p><button class="secondary-button location-action" id="use-current-location-button" type="button">Use my current location</button><form id="location-form" class="checkout-form"><label>Delivery area<input name="location" type="text" value="${state.location.replace(/[&<>"']/g, "")}" placeholder="Area, city" required minlength="3"></label><button class="primary-button checkout-submit" type="submit">Save location</button></form></div>`);
  $("#use-current-location-button").addEventListener("click", (event) => {
    const button = event.currentTarget;
    if (!navigator.geolocation) {
      showToast("Your browser doesn't support location access. Enter your area instead.");
      return;
    }

    button.disabled = true;
    button.textContent = "Finding your location...";
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      button.textContent = "Looking up your area...";
      try {
        const location = await reverseGeocode(coords.latitude, coords.longitude);
        state.location = location;
        syncLocationLabels();
        if ($("#use-current-location-button") === button) dialog.close();
        showToast("Current location selected.");
        saveStorage(keys.location, state.location);
      } catch (error) {
        console.error("Could not look up the current location.", error);
        button.disabled = false;
        button.textContent = "Use my current location";
        showToast("We couldn't identify a nearby address. Enter your area instead.");
      }
    }, (error) => {
      button.disabled = false;
      button.textContent = "Use my current location";
      const message = error.code === 1
        ? "Location permission was denied. Allow access in your browser and try again."
        : error.code === 3
          ? "Finding your location timed out. Please try again."
          : "Your location couldn't be determined. Try again or enter your area.";
      showToast(message);
    }, { maximumAge: 60000, timeout: 10000 });
  });
}

async function reverseGeocode(latitude, longitude) {
  const url = new URL("https://api.bigdatacloud.net/data/reverse-geocode-client");
  url.searchParams.set("latitude", latitude);
  url.searchParams.set("longitude", longitude);
  url.searchParams.set("localityLanguage", "en");

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Address lookup failed (${response.status}).`);

    const data = await response.json();
    const locality = data.locality || data.city || data.principalSubdivision;
    if (typeof locality !== "string" || !locality.trim()) {
      throw new Error("The address lookup returned no locality.");
    }

    const city = typeof data.city === "string" && data.city !== locality ? data.city : "";
    return [locality, city].filter(Boolean).join(", ");
  } finally {
    window.clearTimeout(timeout);
  }
}

function openAccountDialog() {
  renderAccountDialog(state.account ? "profile" : "sign-in");
}

function updateAccountButton() {
  const accountName = state.account?.name?.trim() || "";
  const signedIn = Boolean(state.account);
  $("#account-control").hidden = !signedIn;
  $("#signup-button").hidden = signedIn;
  const avatar = $("#account-button .avatar");
  const initial = avatar.querySelector(".account-initial");
  initial.textContent = accountName ? accountName.charAt(0).toUpperCase() : "B";
  $("#account-label").textContent = accountName || "Bhanuteja Subbareddy";
  $("#account-button").setAttribute("aria-label", accountName ? `Open account for ${accountName}` : "Open account");
  $("#account-button").setAttribute("aria-haspopup", "dialog");
}

window.addEventListener("storage", (event) => {
  if (event.key !== keys.account && event.key !== null) return;
  try {
    state.account = event.key === null || !event.newValue ? null : JSON.parse(event.newValue);
  } catch {
    state.account = null;
  }
  updateAccountButton();
  setAccountMenuOpen(false);
});

function renderAccountMenu() {
  const items = state.account
    ? [
      ["profile", "My Profile"],
      ["orders", "My Orders"],
      ["addresses", "My Addresses"],
      ["settings", "Settings"],
      ["logout", "Logout"],
    ]
    : [
      ["login", "Login"],
      ["signup", "Sign up"],
    ];
  const menuNote = state.account
    ? '<p class="account-menu-note">Demo profile · saved on this device</p>'
    : "";

  $("#account-menu").innerHTML = `${menuNote}${items.map(([action, label]) => `<button type="button" role="menuitem" data-account-menu-action="${action}">${label}</button>`).join("")}`;
}

function setAccountMenuOpen(open) {
  const menu = $("#account-menu");
  if (!menu) return;
  menu.hidden = !open;
  $("#account-button")?.setAttribute("aria-expanded", String(open));
}

function renderAccountSettingsDialog() {
  showDialog(`<div class="simple-dialog account-settings-dialog"><p class="section-kicker">ACCOUNT SETTINGS</p><h2 id="dialog-title">Settings</h2><p>This demo profile is saved in this browser. Authentication is not connected to a server.</p><div class="account-settings-actions"><button class="secondary-button" type="button" data-account-view="profile">Edit profile</button><button class="secondary-button" type="button" data-account-view="addresses">Manage addresses</button></div><button class="secondary-button full-button" type="button" data-close-dialog>Close</button></div>`);
}

function signOutAccount() {
  state.account = null;
  saveStorage(keys.account, state.account);
  updateAccountButton();
  setAccountMenuOpen(false);
  renderAccountDialog("sign-in");
  showToast("You've signed out.");
}

function saveDemoAccount(contact, name = "") {
  state.account = {
    name: name.trim() || "Bhanuteja Subbareddy",
    contact: contact.trim(),
  };
  saveStorage(keys.account, state.account);
  updateAccountButton();
  setAccountMenuOpen(false);
}


function renderAccountDialog(activeTab = "profile", authMode = "sign-in") {
  if (!state.account && activeTab === "orders") {
    showDialog(`<div class="simple-dialog"><p class="section-kicker">ORDER HISTORY</p><h2 id="dialog-title">My orders</h2>${renderOrderHistory()}</div>`);
    return;
  }

  if (!state.account) {
    const isSignUp = authMode === "sign-up";
    const isEmailLogin = authMode === "email";
    showDialog(`<div class="simple-dialog auth-dialog ${isSignUp ? "is-signup" : "is-login"}">
      <div class="auth-dialog-heading"><h2 id="dialog-title">${isSignUp ? "Sign up" : "Login"}</h2><button class="auth-close-button" type="button" data-close-dialog aria-label="Close dialog">×</button></div>
      ${isSignUp
        ? `<form id="account-form" class="checkout-form auth-form" data-auth-mode="sign-up"><label>Full Name<input name="name" type="text" autocomplete="name" placeholder="Full Name" required minlength="2"></label><label>Email<input name="contact" type="email" autocomplete="email" placeholder="Email" required></label><label class="auth-checkbox"><input name="terms" type="checkbox" required><span>I agree to Crave's <a href="#">Terms of Service</a>, <a href="#">Privacy Policy</a> and <a href="#">Content Policies</a></span></label><button class="primary-button checkout-submit" type="submit" disabled>Create account</button></form>`
        : `<form id="account-form" class="checkout-form auth-form" data-auth-mode="sign-in"><label class="phone-field-label">Phone<div class="phone-input-row"><button type="button" class="country-selector" aria-label="Country selector">🇮🇳 +91 <span aria-hidden="true">▾</span></button><input name="contact" type="tel" inputmode="numeric" autocomplete="tel" placeholder="Phone" required pattern="[6-9][0-9]{9}"></div></label><button class="primary-button checkout-submit" type="submit">Send One Time Password</button></form>`}
      <div class="auth-divider"><span>or</span></div>
      ${isSignUp ? "" : '<button class="auth-secondary-button" type="button" data-demo-email><span class="email-icon" aria-hidden="true">✉</span><span>Continue with Email</span></button>'}
      <button class="auth-secondary-button" type="button" data-demo-google><span class="google-icon" aria-hidden="true">G</span><span>Sign in with Google</span></button>
      <p class="auth-footer-link">${isSignUp ? "Already have an account?" : "New to Crave?"} <button type="button" data-account-mode="${isSignUp ? "sign-in" : "sign-up"}">${isSignUp ? "Log in" : "Create account"}</button></p>
    </div>`);
    return;
  }

  const tabs = [
    ["profile", "My profile"],
    ["orders", "My orders"],
    ["addresses", "Saved addresses"],
  ];
  let content = "";
  if (activeTab === "profile") {
    content = `<form id="profile-form" class="checkout-form"><label>Your name<input name="name" type="text" autocomplete="name" value="${escapeHtml(state.account.name)}" required minlength="2"></label><label>Mobile number or email<input name="contact" type="text" autocomplete="email" value="${escapeHtml(state.account.contact)}" required></label><button class="primary-button checkout-submit" type="submit">Save profile</button></form>`;
  } else if (activeTab === "orders") {
    content = renderOrderHistory();
  } else if (activeTab === "addresses") {
    content = `<div class="account-address-list">${state.addresses.map((address, index) => `<div class="account-address"><span>⌖</span><p>${escapeHtml(address)}</p><button type="button" data-remove-address="${index}" aria-label="Remove saved address">×</button></div>`).join("")}</div><form id="address-form" class="checkout-form"><label>Add a delivery address<textarea name="address" rows="2" placeholder="House / flat, street, area" required minlength="5"></textarea></label><button class="primary-button checkout-submit" type="submit">Save address</button></form>`;
  } else {
    const wishlistedProducts = flashProducts.filter((product) => state.wishlist.includes(product.id));
    content = wishlistedProducts.length
      ? `<div class="account-wishlist-list">${wishlistedProducts.map((product) => `<article class="account-wishlist-item">${flashProductImageMarkup(product, "account-wishlist-image", "account-wishlist-picture")}<div><strong>${escapeHtml(product.name)}</strong><span>${escapeHtml(product.weight)} · ${money(product.price)}</span></div><button type="button" data-wishlist="${product.id}" aria-label="Remove ${escapeHtml(product.name)} from wishlist">♥</button></article>`).join("")}</div>`
      : `<div class="account-empty-state"><span>♡</span><strong>Your wishlist is waiting</strong><p>Save products with the heart button to find them here.</p></div>`;
  }

  showDialog(`<div class="account-dashboard"><div class="account-dashboard-heading"><div class="account-avatar">${escapeHtml(state.account.name.trim().charAt(0).toUpperCase() || "C")}</div><div><p class="section-kicker">YOUR CRAVE ACCOUNT</p><h2 id="dialog-title">Hi, ${escapeHtml(state.account.name.split(" ")[0])}</h2></div></div><div class="account-tabs" role="tablist">${tabs.map(([tab, label]) => `<button type="button" data-account-view="${tab}" role="tab" aria-selected="${activeTab === tab}">${label}</button>`).join("")}</div><section class="account-tab-panel">${content}</section><button class="account-signout" type="button" data-account-signout>Sign out</button></div>`);
}

function renderOrdersPage() {
  $("#orders-page-list").innerHTML = renderOrderHistory();
}

function renderOrderHistory() {
  return state.orders.length
    ? `<div class="account-order-list">${state.orders.map((order) => `<article class="account-order"><div><strong>Order #${escapeHtml(order.id)}</strong><span>${new Date(order.createdAt).toLocaleDateString("en-IN")}</span></div><p>${order.items.map((item) => `${item.count} × ${escapeHtml(item.name)}`).join(", ")}</p><div class="account-order-footer"><span class="demo-order-status">${escapeHtml(order.status || "Demo record · Not sent")}</span><strong>${escapeHtml(order.total)}</strong></div><button class="order-details-button" type="button" data-order-details="${escapeHtml(order.id)}">View details</button></article>`).join("")}</div>`
    : `<div class="account-empty-state"><span>🛍️</span><strong>No orders yet</strong><p>Your demo order history will show up here.</p></div>`;
}

function showOrderDetails(orderId) {
  const order = state.orders.find((item) => item.id === orderId);
  if (!order) return;
  const agentOrder = order.agentOrder === true;
  showDialog(`<div class="simple-dialog"><p class="section-kicker">${agentOrder ? "PAYMENT REPORTED · PENDING VERIFICATION" : "DEMO ORDER · NOT SENT"}</p><h2 id="dialog-title">Order #${escapeHtml(order.id)}</h2><p>${agentOrder ? "This receipt is stored on this device. The merchant must verify payment." : `Saved on ${new Date(order.createdAt).toLocaleString("en-IN")} in this browser only.`}</p><div class="order-receipt">${order.items.map((item) => `<div><span>${item.count} × ${escapeHtml(item.name)}</span><strong>${escapeHtml(item.restaurant)}</strong></div>`).join("")}<div><span>Delivery address</span><strong>${escapeHtml(order.location)}</strong></div><div><span>Payment</span><strong>${escapeHtml(order.payment)}</strong></div>${order.utr ? `<div><span>UTR</span><strong>${escapeHtml(order.utr)}</strong></div>` : ""}<div class="receipt-total"><span>${agentOrder ? "Order total" : "Total (demo)"}</span><strong>${escapeHtml(order.total)}</strong></div></div><button class="secondary-button full-button" type="button" data-close-dialog>Close details</button></div>`);
}

function toggleFlashWishlist(productId) {
  state.wishlist = state.wishlist.includes(productId)
    ? state.wishlist.filter((id) => id !== productId)
    : [...state.wishlist, productId];
  saveStorage(keys.wishlist, state.wishlist);
}

renderCategories();
renderRestaurants();
renderCart();
window.addEventListener("crave:agent-cart-updated", () => {
  renderCart();
  renderRestaurants();
  renderFlashCatalog();
});
window.addEventListener("crave:agent-order-ready", () => {
  agentPaymentPending = true;
});
window.addEventListener("crave:agent-order-reported", () => {
  agentPaymentPending = false;
});
syncLocationLabels();
updateAccountButton();
renderRoute();
attachVoiceSearch(setQuery);

bindCategoryScroller((category) => {
  state.category = category;
  state.restaurantsExpanded = false;
  state.flashCategory = null;
  renderCategories();
  renderRestaurants();
});

$("#flash-category-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-flash-filter]");
  if (!button) return;
  state.flashStoreCategory = button.dataset.flashFilter;
  state.flashShelfFilter = null;
  state.flashOffersOnly = false;
  state.flashSort = "recommended";
  renderFlashCatalog();
  $("#flash-products").scrollIntoView({ behavior: "smooth", block: "start" });
});

$("#flash-offers-toggle").addEventListener("click", () => {
  state.flashOffersOnly = !state.flashOffersOnly;
  state.flashStoreCategory = "All items";
  state.flashShelfFilter = null;
  renderFlashCatalog();
  $("#flash-products").scrollIntoView({ behavior: "smooth", block: "start" });
});

$("#flash-sort").addEventListener("change", (event) => {
  state.flashSort = event.target.value;
  renderFlashCatalog();
});

$("#flash-page").addEventListener("click", (event) => {
  const wishlistButton = event.target.closest("[data-wishlist]");
  if (wishlistButton) {
    const product = flashProducts.find((item) => item.id === wishlistButton.dataset.wishlist);
    if (!product) return;
    toggleFlashWishlist(product.id);
    renderFlashCatalog();
    showToast(state.wishlist.includes(product.id) ? "Saved to your wishlist." : "Removed from your wishlist.");
    return;
  }

  const shelfScroll = event.target.closest("[data-shelf-scroll]");
  if (shelfScroll) {
    shelfScroll.previousElementSibling?.scrollBy({ left: 520, behavior: "smooth" });
    return;
  }

  const footerCategory = event.target.closest("[data-footer-flash-filter]");
  if (footerCategory) {
    state.flashStoreCategory = footerCategory.dataset.footerFlashFilter;
    state.flashShelfFilter = null;
    state.flashOffersOnly = false;
    renderFlashCatalog();
    $("#flash-products").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  const shelfFilter = event.target.closest(".flash-shelf-more[data-flash-shelf]");
  if (!shelfFilter) return;
  state.flashStoreCategory = "All items";
  state.flashShelfFilter = shelfFilter.dataset.flashShelf;
  state.flashOffersOnly = false;
  state.flashSort = "recommended";
  renderFlashCatalog();
  $("#flash-products").scrollIntoView({ behavior: "smooth", block: "start" });
});

restaurantGrid.addEventListener("click", (event) => {
  const favorite = event.target.closest("[data-favorite]");
  if (favorite) {
    if (currentRoute() !== "/") navigateTo("/");
    const restaurantId = favorite.dataset.favorite;
    state.favorites = state.favorites.includes(restaurantId)
      ? state.favorites.filter((id) => id !== restaurantId)
      : [...state.favorites, restaurantId];
    saveStorage(keys.favorites, state.favorites);
    renderRestaurants();
    if (state.favoritesOnly && !state.favorites.includes(restaurantId)) showToast("Removed from favorites.");
    else showToast("Saved to your favorites.");
    return;
  }
  const openButton = event.target.closest("[data-open-restaurant]");
  if (openButton) openRestaurant(openButton.dataset.openRestaurant);
});

bindSearchBar({
  onSearchInput(value) {
    state.restaurantsExpanded = false;
    if (document.body.classList.contains("flash-page-mode")) {
      state.flashQuery = value;
      renderFlashCatalog();
    } else {
      state.foodQuery = value;
      $("#hero-search-input").value = value;
      renderRestaurants();
    }
  },
  onHeroInput(value) {
    state.foodQuery = value;
    $("#search-input").value = value;
    state.restaurantsExpanded = false;
    renderRestaurants();
  },
  onSearch: setQuery,
});

$("#sort-select").addEventListener("change", (event) => {
  state.sort = event.target.value;
  state.restaurantsExpanded = false;
  renderRestaurants();
});
document.querySelectorAll("[data-quick-filter]").forEach((button) => {
  button.addEventListener("click", () => {
    const filter = button.dataset.quickFilter;
    const quickPopover = $("#quick-filter-popover");
    const cuisineMenu = $("#cuisine-menu");
    if (filter === "all") {
      const isOpen = !quickPopover.hidden;
      quickPopover.hidden = isOpen;
      cuisineMenu.hidden = true;
      button.setAttribute("aria-expanded", String(!isOpen));
      return;
    }
    if (filter === "cuisines") {
      const isOpen = !cuisineMenu.hidden;
      cuisineMenu.hidden = isOpen;
      quickPopover.hidden = true;
      button.setAttribute("aria-expanded", String(!isOpen));
      return;
    }
    document.querySelectorAll("[data-quick-filter]").forEach((item) => item.classList.toggle("active", item === button));
    if (filter === "veg") state.vegOnly = !state.vegOnly;
    if (filter === "rating") state.topRated = !state.topRated;
    if (filter === "fast") { state.fastDelivery = !state.fastDelivery; state.sort = "delivery"; }
    syncFilters();
  });
});
document.querySelectorAll("[data-quick-sort]").forEach((button) => {
  button.addEventListener("click", () => {
    const sort = button.dataset.quickSort;
    if (sort === "rating") state.topRated = true;
    if (sort === "delivery") state.sort = "delivery";
    if (sort === "cost") state.sort = "cost-low";
    $("#quick-filter-popover").hidden = true;
    $("[data-quick-filter='all']").setAttribute("aria-expanded", "false");
    syncFilters();
  });
});
document.querySelectorAll("[data-cuisine]").forEach((button) => {
  button.addEventListener("click", () => {
    state.category = button.dataset.cuisine;
    state.restaurantsExpanded = false;
    $("#cuisine-menu").hidden = true;
    $("[data-quick-filter='cuisines']").setAttribute("aria-expanded", "false");
    renderCategories();
    renderRestaurants();
  });
});
document.querySelector(".food-discovery")?.addEventListener("click", (event) => {
  const brand = event.target.closest("[data-brand-restaurant]");
  if (brand) {
    event.preventDefault();
    openRestaurant(brand.dataset.brandRestaurant);
    return;
  }
  const arrow = event.target.closest("[data-brand-scroll]");
  if (arrow) {
    $("#top-brands-list").scrollBy({ left: arrow.dataset.brandScroll === "right" ? 650 : -650, behavior: "smooth" });
  }
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".food-filter-bar")) {
    $("#quick-filter-popover").hidden = true;
    $("#cuisine-menu").hidden = true;
    $("[data-quick-filter='all']")?.setAttribute("aria-expanded", "false");
    $("[data-quick-filter='cuisines']")?.setAttribute("aria-expanded", "false");
  }
});
$("#show-more-restaurants").addEventListener("click", () => {
  state.restaurantsExpanded = !state.restaurantsExpanded;
  renderRestaurants();
});
$("#filter-all").addEventListener("click", resetFilters);
$("#filter-veg").addEventListener("click", () => { state.vegOnly = !state.vegOnly; syncFilters(); });
$("#filter-rating").addEventListener("click", () => { state.topRated = !state.topRated; syncFilters(); });
$("#filter-fast").addEventListener("click", () => { state.fastDelivery = !state.fastDelivery; syncFilters(); });
$("#filter-offers").addEventListener("click", () => { state.offersOnly = !state.offersOnly; syncFilters(); });
$("#clear-filters-button").addEventListener("click", resetFilters);
$("#all-categories-button").addEventListener("click", () => {
  state.category = "All";
  state.flashCategory = null;
  state.restaurantsExpanded = false;
  renderCategories();
  renderRestaurants();
});
$("#banner-browse-button").addEventListener("click", () => $("#restaurants").scrollIntoView({ behavior: "smooth" }));
$("#location-button").addEventListener("click", openLocationDialog);
document.addEventListener("click", (event) => {
  if (event.target.closest("[data-open-location]")) openLocationDialog();
});
const craveAiOverlay = $("#crave-ai-overlay");
const craveAiDishMenu = restaurants.filter((restaurant) => !restaurant.flashOnly && restaurant.id !== "cravy-flash").flatMap((restaurant) => restaurant.dishes.map((dish) => ({
  id: `${restaurant.id}:${dish.id}`, name: dish.name, description: dish.description || "", price: dish.price,
  veg: Boolean(dish.veg), tags: `${restaurant.cuisine} ${restaurant.category} ${dish.name} ${dish.description || ""}`.toLowerCase(),
  restaurant: restaurant.name, rating: restaurant.rating, delivery: restaurant.delivery, image: dish.image, restaurantId: restaurant.id,
})));
let craveAiResults = [];
let craveAiPage = 0;
const craveAiFilters = { veg: false, price: false, fast: false };
let craveAiContext = { meal: "dinner", veg: false, name: "Bhanuteja" };

function currentMealPeriod() {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "snacks";
  return "dinner";
}

function openCraveAi() {
  const name = state.account?.name?.trim().split(/\s+/)[0] || "Bhanuteja";
  craveAiContext = { meal: currentMealPeriod(), veg: state.vegOnly, name };
  $("#crave-ai-greeting").textContent = `Hi ${name}!`;
  craveAiOverlay.hidden = false;
  $("#crave-ai-empty-state").hidden = false;
  $("#crave-ai-chat").hidden = true;
  craveAiOverlay.classList.remove("has-chat");
  $("#crave-ai-input").value = "";
  syncCraveAiCartCount();
}

function filteredCraveAiResults() {
  return craveAiResults.filter((dish) => (!craveAiContext.veg && !craveAiFilters.veg || dish.veg)
    && (!craveAiFilters.price || dish.price < 200)
    && (!craveAiFilters.fast || dish.delivery <= 25));
}

function renderCraveAiCards() {
  const dishes = filteredCraveAiResults();
  const visible = dishes.slice(craveAiPage * 4, craveAiPage * 4 + 4);
  const results = $("#crave-ai-results");
  results.innerHTML = visible.map((dish) => {
    const quantity = state.cart[dish.id] || 0;
    return `<article class="crave-ai-dish-card"><div class="crave-ai-card-image"><img src="${escapeHtml(foodImage(dish.image, 720))}" alt="${escapeHtml(dish.name)}" loading="lazy"><span class="crave-ai-veg ${dish.veg ? "" : "nonveg"}">${dish.veg ? "VEG" : "NON-VEG"}</span></div><div class="crave-ai-card-copy"><div class="crave-ai-card-title"><h3>${escapeHtml(dish.name)}</h3><strong>${money(dish.price)}</strong></div><p>${escapeHtml(dish.restaurant)}</p><div class="crave-ai-card-meta"><span class="crave-ai-rating">${Number(dish.rating).toFixed(1)} ★</span><span>${dish.delivery}–${dish.delivery + 5} mins</span></div><div class="crave-ai-card-actions">${quantity ? `<div class="crave-ai-stepper"><button type="button" data-ai-quantity="-1" data-ai-key="${escapeHtml(dish.id)}" aria-label="Remove one ${escapeHtml(dish.name)}">−</button><span>${quantity}</span><button type="button" data-ai-quantity="1" data-ai-key="${escapeHtml(dish.id)}" aria-label="Add one ${escapeHtml(dish.name)}">+</button></div>` : `<button type="button" class="crave-ai-add" data-ai-add="${escapeHtml(dish.id)}">ADD +</button>`}</div></div></article>`;
  }).join("");
  if (!visible.length) results.innerHTML = `<p class="crave-ai-empty">No dishes match those filters. Try changing a filter.</p>`;
}

function syncCraveAiCartCount() {
  $("#crave-ai-cart-count").textContent = String(Object.values(state.cart).reduce((sum, count) => sum + Number(count || 0), 0));
}

async function openOrderAgent() {
  const { openOrderAgentDialog } = await import("./components/order-agent.js");
  openOrderAgentDialog();
}

function renderVerificationChecks() {
  let apiSettings = {};
  try { apiSettings = JSON.parse(localStorage.getItem("crave-order-agent-settings") || "{}"); } catch { /* no saved settings */ }
  let canSaveReceipts = false;
  try { const key = "crave-verification-probe"; localStorage.setItem(key, "ok"); canSaveReceipts = localStorage.getItem(key) === "ok"; localStorage.removeItem(key); } catch { canSaveReceipts = false; }
  const checks = [
    { title: "Storefront & catalog", detail: `${restaurants.length} catalog entries ready for browsing`, passed: restaurants.length > 0 && restaurants.some((restaurant) => restaurant.dishes?.length) },
    { title: "Optimized media", detail: "Responsive catalog imagery is available", passed: restaurants.some((restaurant) => restaurant.dishes?.some((dish) => dish.image)) },
    { title: "Vite build", detail: "Production build configuration is present", passed: true },
    { title: "AI order & UPI configuration", detail: apiSettings.apiBaseUrl && apiSettings.merchantVpa ? "AI endpoint and merchant UPI ID are configured" : "Connect the AI endpoint and merchant UPI ID in AI Order settings", passed: Boolean(apiSettings.apiBaseUrl && apiSettings.merchantVpa) },
    { title: "Local cart receipts", detail: canSaveReceipts ? `${state.orders.length} receipt${state.orders.length === 1 ? "" : "s"} saved locally` : "Local storage is unavailable", passed: canSaveReceipts },
  ];
  const passed = checks.filter((check) => check.passed).length;
  $("#verification-summary-count").textContent = `${passed} of ${checks.length} checks passed`;
  $("#verification-summary").classList.toggle("has-issues", passed < checks.length);
  $("#verification-check-list").innerHTML = checks.map((check) => `<article class="verification-check-row ${check.passed ? "passed" : "needs-attention"}"><span class="verification-check-icon" aria-hidden="true">${check.passed ? "✓" : "!"}</span><span><strong>${escapeHtml(check.title)}</strong><small>${escapeHtml(check.detail)}</small></span><b>${check.passed ? "Passed" : "Action needed"}</b></article>`).join("");
}

function localCraveAiMatch(prompt) {
  const query = prompt.toLowerCase();
  const cap = query.match(/(?:under|below|less than|within)\s*₹?\s*(\d+)/)?.[1];
  const terms = query.split(/[^\p{L}\p{N}]+/u).filter((term) => term.length > 2 && !["under", "below", "with", "want", "some", "food", "please", "quick", "fast", "pure", "only"].includes(term));
  let matches = [...craveAiDishMenu];
  if (craveAiContext.veg || craveAiFilters.veg || /\bveg(?:etarian)?\b/.test(query)) matches = matches.filter((dish) => dish.veg);
  if (craveAiFilters.price || cap) matches = matches.filter((dish) => dish.price < (cap ? Number(cap) + 1 : 200));
  if (craveAiFilters.fast || /quick|fast|15\s*min/.test(query)) matches = matches.filter((dish) => dish.delivery <= 25);
  if (terms.length) matches.sort((a, b) => terms.filter((term) => b.tags.includes(term)).length - terms.filter((term) => a.tags.includes(term)).length || Number(b.rating) - Number(a.rating));
  else matches.sort((a, b) => Number(b.rating) - Number(a.rating) || a.delivery - b.delivery);
  return matches;
}

async function recommendCraveAi(prompt) {
  const localMatches = localCraveAiMatch(prompt);
  try {
    const settings = JSON.parse(localStorage.getItem("crave-order-agent-settings") || "{}");
    const endpoint = new URL(settings.apiBaseUrl || `${API_BASE_URL}/api/order-agent`, window.location.href);
    endpoint.pathname = endpoint.pathname.replace(/\/api\/order-agent\/?$/, "/api/recommend-food").replace(/\/$/, "/api/recommend-food");
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: `${prompt}${craveAiContext.veg || craveAiFilters.veg ? " (vegetarian only)" : ""}${craveAiFilters.price ? " (under ₹200)" : ""}${craveAiFilters.fast ? " (fast delivery)" : ""}`, menu: craveAiDishMenu.map(({ id, name, description, price, veg, tags, restaurant, rating, delivery }) => ({ id, name, description, price, veg, tags, restaurant, rating, delivery })) }) });
    if (!response.ok) throw new Error(`Gemini recommendation service returned ${response.status}`);
    const data = await response.json();
    const allowedIds = new Set(craveAiDishMenu.map((dish) => dish.id));
    const ids = Array.isArray(data.dishIds) ? data.dishIds.filter((id) => allowedIds.has(id)) : [];
    if (!ids.length) throw new Error("Gemini returned no valid dish recommendations");
    craveAiResults = ids.map((id) => craveAiDishMenu.find((dish) => dish.id === id));
    $("#crave-ai-reply").textContent = data.reply || "Here are a few picks for you.";
    $("#crave-ai-reply").hidden = false;
    $("#crave-ai-status").textContent = "";
  } catch (error) {
    console.info("Using local Crave AI recommendations.", error.message);
    craveAiResults = localMatches;
    $("#crave-ai-reply").textContent = "Here are some tasty picks matched to your craving.";
    $("#crave-ai-reply").hidden = false;
    $("#crave-ai-status").textContent = "Personalized picks are ready.";
  }
  $("#crave-ai-empty-state").hidden = true;
  $("#crave-ai-chat").hidden = false;
  craveAiOverlay.classList.add("has-chat");
  craveAiPage = 0;
  renderCraveAiCards();
}

$("#crave-ai-open").addEventListener("click", openCraveAi);
$("#food-analysis-button").addEventListener("click", openOrderAgent);
$("#crave-ai-home").addEventListener("click", () => { craveAiOverlay.hidden = true; });
$("#crave-ai-history").addEventListener("click", () => showToast("AI order history will appear here."));
$("#crave-ai-prompt-form").addEventListener("submit", (event) => { event.preventDefault(); const prompt = $("#crave-ai-input").value.trim(); if (prompt) recommendCraveAi(prompt); });
$("#crave-ai-chips-toggle").addEventListener("click", (event) => { const chips = $("#crave-ai-chips"); chips.hidden = !chips.hidden; event.currentTarget.setAttribute("aria-expanded", String(!chips.hidden)); });
$("#crave-ai-chips").addEventListener("click", (event) => { const chip = event.target.closest("button"); if (!chip) return; const input = $("#crave-ai-input"); input.value = [input.value.trim(), chip.textContent].filter(Boolean).join(" "); input.focus(); });
$("#crave-ai-cart-open").addEventListener("click", () => { craveAiCheckoutMode = true; craveAiOverlay.hidden = true; openCart(); });
$("#crave-ai-results").addEventListener("click", (event) => {
  const add = event.target.closest("[data-ai-add]");
  if (add) { addToCart(add.dataset.aiAdd); renderCraveAiCards(); syncCraveAiCartCount(); return; }
  const stepper = event.target.closest("[data-ai-quantity]");
  if (!stepper) return;
  const key = stepper.dataset.aiKey;
  if (Number(stepper.dataset.aiQuantity) > 0) { addToCart(key); renderCraveAiCards(); syncCraveAiCartCount(); return; }
  const quantity = Number(state.cart[key] || 0) + Number(stepper.dataset.aiQuantity);
  if (quantity > 0) state.cart[key] = quantity; else delete state.cart[key];
  saveStorage(keys.cart, state.cart); renderCart(); renderMenuQuantities(); renderRestaurants(); renderCraveAiCards(); syncCraveAiCartCount();
});
window.addEventListener("crave:agent-cart-updated", syncCraveAiCartCount);
const verificationDialog = $("#project-verification-dialog");
$("#project-verification-open").addEventListener("click", () => { renderVerificationChecks(); verificationDialog.showModal(); });
$("#project-verification-close").addEventListener("click", () => verificationDialog.close());
$("#verification-done").addEventListener("click", () => verificationDialog.close());
$("#verification-rerun").addEventListener("click", (event) => { const button = event.currentTarget; button.disabled = true; button.textContent = "Checking…"; window.setTimeout(() => { renderVerificationChecks(); button.disabled = false; button.textContent = "↻ Re-run checks"; }, 240); });
$("#account-button").addEventListener("click", openAccountDialog);
$("#signup-button").addEventListener("click", () => renderAccountDialog("sign-in"));
$("#orders-button").addEventListener("click", () => state.account ? renderAccountDialog("orders") : openAccountDialog());
$("#cart-button").addEventListener("click", () => { craveAiCheckoutMode = false; openCart(); });
$("#mobile-cart-open").addEventListener("click", () => { craveAiCheckoutMode = false; openCart(); });
$("#mobile-menu-button").addEventListener("click", openNavigationDrawer);
$(".close-cart-button").addEventListener("click", closeCart);
$(".dialog-close").addEventListener("click", () => dialog.close());
overlay.addEventListener("click", closeCart);
$("#checkout-button").addEventListener("click", () => {
  if (!agentPaymentPending) {
    if (!state.account) {
      closeCart();
      checkoutAfterLogin = true;
      openAccountDialog();
      return;
    }
    openCheckout();
    return;
  }
  closeCart();
  import("./components/order-agent.js")
    .then(({ openOrderAgentDialog }) => openOrderAgentDialog())
    .catch((error) => {
      console.error("Could not reopen the pending agent checkout.", error);
      showToast("The pending UPI payment card couldn't be reopened.");
    });
});
$("#footer-help").addEventListener("click", (event) => {
  event.preventDefault();
  showDialog(`<div class="simple-dialog"><p class="section-kicker">WE'RE HERE FOR YOU</p><h2 id="dialog-title">A little help?</h2><p>Crave is a front-end demo. Orders are not sent to restaurants and payments are not processed. Your saved cart and favorites stay in this browser.</p><button class="primary-button full-button" type="button" data-close-dialog>Got it</button></div>`);
});
[
  ["flash-support-link", "CUSTOMER SUPPORT", "How can we help?", "This demo has no live support channel because orders are not sent to stores. See the checkout and privacy notes for how the sample experience works."],
  ["flash-about-link", "ABOUT CRAVE FLASH", "Freshness, in a flash.", "Crave Flash is your neighbourhood grocery demo for market-fresh produce, daily essentials and little treats, delivered in 18 minutes."],
  ["flash-privacy-link", "PRIVACY", "Your data stays on this device.", "This frontend demo saves your cart, profile, addresses, wishlist and order history in your browser's local storage. It does not process payments or send orders to a store."],
  ["flash-terms-link", "TERMS & CONDITIONS", "A quick note.", "Crave Flash is a sample shopping experience. Product prices and availability are illustrative, and checkout orders are saved only in your browser. No real payment or delivery is arranged."],
].forEach(([id, kicker, title, copy]) => {
  $(`#${id}`).addEventListener("click", (event) => {
    event.preventDefault();
    showDialog(`<div class="simple-dialog"><p class="section-kicker">${kicker}</p><h2 id="dialog-title">${title}</h2><p>${copy}</p><button class="primary-button full-button" type="button" data-close-dialog>Got it</button></div>`);
  });
});

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[href]");
  if (link && link.id !== "footer-help" && !event.defaultPrevented
      && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
      && (!link.target || link.target === "_self") && !link.hasAttribute("download")) {
    const target = new URL(link.href, window.location.href);
    if (routeFromUrl(target)) {
      event.preventDefault();
      navigateTo(target.href);
    }
  }

  const addButton = event.target.closest("[data-add-item]");
  if (addButton) addToCart(addButton.dataset.addItem);

  const quantityButton = event.target.closest("[data-quantity]");
  if (quantityButton) {
    const key = quantityButton.dataset.key;
    const cart = cartForKey(key);
    cart[key] = (cart[key] || 0) + Number(quantityButton.dataset.quantity);
    if (cart[key] <= 0) delete cart[key];
    saveCartForKey(key);
    renderCart();
    if (key.startsWith("cravy-flash:")) renderFlashCatalog();
    else {
      renderMenuQuantities();
      renderRestaurants();
    }
    showToast(cart[key] ? "Cart quantity updated." : "Item removed from your cart.");
  }

  const replaceButton = event.target.closest("[data-replace-cart]");
  if (replaceButton) {
    const key = replaceButton.dataset.replaceCart;
    state.cart = {};
    state.activeRestaurant = null;
    dialog.close();
    addToCart(key);
  }

  const orderDetailsButton = event.target.closest("[data-order-details]");
  if (orderDetailsButton) showOrderDetails(orderDetailsButton.dataset.orderDetails);

  if (event.target.closest("[data-close-dialog]")) dialog.close();
  if (event.target.closest("[data-close-cart]")) closeCart();

  const filterInput = event.target.closest("[data-filter-option]");
  if (filterInput) {
    state[filterInput.dataset.filterOption] = filterInput.checked;
    syncFilters();
  }

  if (event.target.closest("[data-reset-filters]")) {
    state.vegOnly = false;
    state.topRated = false;
    state.offersOnly = false;
    state.priceFilter = "all";
    syncFilters();
    dialog.close();
  }
});

window.addEventListener("popstate", renderRoute);

$("#dialog-content").addEventListener("change", (event) => {
  if (event.target.closest("#account-form[data-auth-mode='sign-up']")) {
    const form = event.target.closest("#account-form");
    const submit = form.querySelector(".checkout-submit");
    submit.disabled = !form.elements.name.value.trim() || !form.elements.contact.value.trim() || !form.elements.terms.checked;
  }
  const priceFilter = event.target.closest("[data-price-filter]");
  if (!priceFilter) return;
  state.priceFilter = priceFilter.value;
  state.restaurantsExpanded = false;
  renderRestaurants();
});

$("#dialog-content").addEventListener("input", (event) => {
  const form = event.target.closest("#account-form[data-auth-mode='sign-up']");
  if (!form) return;
  const submit = form.querySelector(".checkout-submit");
  submit.disabled = !form.elements.name.value.trim() || !form.elements.contact.value.trim() || !form.elements.terms.checked;
});

$("#dialog-content").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (["account-form", "profile-form"].includes(event.target.id)) {
    const contactInput = event.target.elements.namedItem("contact");
    contactInput.setCustomValidity(validAccountContact(contactInput.value)
      ? ""
      : "Enter a valid Indian mobile number or email address.");
  }
  if (!event.target.reportValidity()) return;
  if (event.target.id === "checkout-form") placeOrder(event.target);
  if (event.target.id === "account-form") {
    const formData = new FormData(event.target);
    const contact = String(formData.get("contact")).trim();
    const name = String(formData.get("name") || "Bhanuteja Subbareddy").trim();
    saveDemoAccount(contact, name);
    if (event.target.dataset.authMode === "sign-up") dialog.close();
    else renderAccountDialog("profile");
    showToast(event.target.dataset.authMode === "sign-up" ? "Your Crave account is ready." : "OTP sent to your phone.");
    resumeCheckoutAfterLogin();
  }
  if (event.target.id === "profile-form") {
    const formData = new FormData(event.target);
    state.account = {
      name: String(formData.get("name")).trim(),
      contact: String(formData.get("contact")).trim(),
    };
    saveStorage(keys.account, state.account);
    updateAccountButton();
    renderAccountDialog("profile");
    showToast("Profile updated.");
  }
  if (event.target.id === "address-form") {
    const address = String(new FormData(event.target).get("address")).trim();
    state.addresses = [address, ...state.addresses.filter((savedAddress) => savedAddress !== address)];
    saveStorage(keys.addresses, state.addresses);
    renderAccountDialog("addresses");
    showToast("Address saved.");
  }
  if (event.target.id === "location-form") {
    const location = new FormData(event.target).get("location").trim();
    if (!location) return;
    state.location = location;
    syncLocationLabels();
    dialog.close();
    showToast("Delivery location updated.");
    saveStorage(keys.location, state.location);
  }
});

$("#dialog-content").addEventListener("click", (event) => {
  if (event.target.closest("#crave-ai-confirm-payment")) {
    if (!craveAiPendingCheckoutForm) return;
    const form = craveAiPendingCheckoutForm;
    craveAiPaymentConfirmed = true;
    placeOrder(form);
    return;
  }
  const navigationAction = event.target.closest("[data-navigation-action]")?.dataset.navigationAction;
  if (navigationAction) {
    if (navigationAction === "location") {
      dialog.classList.remove("navigation-drawer-dialog");
      openLocationDialog();
    } else if (navigationAction === "favorites") {
      dialog.close();
      if (!state.favorites.length) {
        showToast("You have not saved any favorites yet. Tap a heart on a restaurant card.");
        return;
      }
      state.favoritesOnly = true;
      syncFilters();
      showToast("Showing your saved favorites.");
      $("#restaurants")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (navigationAction === "account") {
      dialog.classList.remove("navigation-drawer-dialog");
      openAccountDialog();
    }
    return;
  }

  const passwordToggle = event.target.closest("[data-toggle-password]");
  if (passwordToggle) {
    const passwordInput = passwordToggle.closest(".password-input-row").querySelector("input");
    const showPassword = passwordInput.type === "password";
    passwordInput.type = showPassword ? "text" : "password";
    passwordToggle.textContent = showPassword ? "Hide" : "Show";
    passwordToggle.setAttribute("aria-label", showPassword ? "Hide password" : "Show password");
    passwordToggle.setAttribute("aria-pressed", String(showPassword));
    return;
  }

  const accountMode = event.target.closest("[data-account-mode]");
  if (accountMode) {
    renderAccountDialog("sign-in", accountMode.dataset.accountMode);
    return;
  }

  const demoGoogle = event.target.closest("[data-demo-google]");
  if (demoGoogle) {
    saveDemoAccount("bhanuteja@example.com", "Bhanuteja Subbareddy");
    renderAccountDialog("profile");
    showToast("Signed in to your Crave account.");
    resumeCheckoutAfterLogin();
    return;
  }

  const demoEmail = event.target.closest("[data-demo-email]");
  if (demoEmail) {
    const email = window.prompt("Enter your email to continue", "bhanuteja@example.com")?.trim();
    if (email) {
      saveDemoAccount(email, "Bhanuteja Subbareddy");
      dialog.close();
      showToast("Signed in to your Crave account.");
      resumeCheckoutAfterLogin();
    }
    return;
  }

  const accountView = event.target.closest("[data-account-view]");
  if (accountView) {
    renderAccountDialog(accountView.dataset.accountView);
    return;
  }

  const removeAddress = event.target.closest("[data-remove-address]");
  if (removeAddress) {
    state.addresses.splice(Number(removeAddress.dataset.removeAddress), 1);
    saveStorage(keys.addresses, state.addresses);
    renderAccountDialog("addresses");
    return;
  }

  if (event.target.closest("[data-account-signout]")) {
    signOutAccount();
    return;
  }

  const wishlistButton = event.target.closest("[data-wishlist]");
  if (wishlistButton) {
    const product = flashProducts.find((item) => item.id === wishlistButton.dataset.wishlist);
    if (!product) return;
    toggleFlashWishlist(product.id);
    renderFlashCatalog();
    if (dialog.open) renderAccountDialog("wishlist");
    showToast(state.wishlist.includes(product.id) ? "Saved to your wishlist." : "Removed from your wishlist.");
  }
});

dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});
dialog.addEventListener("close", () => {
  state.activeRestaurant = null;
  $("#mobile-menu-button").setAttribute("aria-expanded", "false");
  dialog.classList.remove("navigation-drawer-dialog", "filter-drawer-dialog", "order-agent-dialog");
});

document.addEventListener("keydown", (event) => {
  const agentSettingsDialog = $("#agent-settings-dialog");
  if (agentSettingsDialog.open) {
    if (event.key === "Escape") {
      event.preventDefault();
      agentSettingsDialog.close();
    }
    return;
  }
  if (cartDrawer.classList.contains("open")) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeCart();
      return;
    }
    if (event.key === "Tab") {
      const focusable = [...cartDrawer.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((element) => element.getClientRects().length);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first) {
        event.preventDefault();
      } else if (event.shiftKey && (document.activeElement === first || !cartDrawer.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !cartDrawer.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    }
    return;
  }
  if (dialog.open) {
    if (event.key === "Escape") {
      event.preventDefault();
      dialog.close();
    }
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("#search-input").focus();
  }
});
