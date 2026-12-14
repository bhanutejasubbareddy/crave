let storageErrorNotifier;

export function setStorageErrorHandler(notify) {
  storageErrorNotifier = notify;
}

export function saveStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.error(`Could not save ${key} data. Your changes will not persist after refresh.`, error);
    storageErrorNotifier?.("Your browser couldn't save this change.");
  }
}


export const keys = { cart: "crave-cart", flashCart: "crave-flash-cart", favorites: "crave-favorites", location: "crave-location", orders: "crave-orders", account: "crave-account", addresses: "crave-addresses", wishlist: "crave-wishlist" };

function readStorage(key, fallback) {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch (error) {
    console.warn(`Could not read saved ${key} data. Using defaults.`, error);
    return fallback;
  }
}

const savedCart = readStorage(keys.cart, {});
const foodCart = {};
const flashCart = readStorage(keys.flashCart, {});
Object.entries(savedCart).forEach(([key, quantity]) => {
  if (key.startsWith("cravy-flash:")) {
    flashCart[key] = Math.max(flashCart[key] || 0, quantity);
  } else {
    foodCart[key] = quantity;
  }
});

export const state = {
  cart: foodCart,
  flashCart,
  favorites: readStorage(keys.favorites, []),
  orders: readStorage(keys.orders, []),
  account: readStorage(keys.account, null),
  addresses: readStorage(keys.addresses, []),
  wishlist: readStorage(keys.wishlist, []),
  location: readStorage(keys.location, "Moinabad, Hyderabad"),
  category: "All",
  flashCategory: null,
  flashStoreCategory: "All items",
  flashShelfFilter: null,
  flashSort: "recommended",
  flashOffersOnly: false,
  foodQuery: "",
  flashQuery: "",
  vegOnly: false,
  topRated: false,
  fastDelivery: false,
  offersOnly: false,
  favoritesOnly: false,
  priceFilter: "all",
  restaurantsExpanded: false,
  sort: "recommended",
  activeRestaurant: null,
};


export function persistCartState() {
  saveStorage(keys.cart, state.cart);
  saveStorage(keys.flashCart, state.flashCart);
}
