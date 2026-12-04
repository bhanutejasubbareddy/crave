import { appAsset } from "./routes.js";

export function craveLogoImage() {
  return appAsset("assets/crave-logo.svg");
}

export function foodImage(id, width = 700) {
  return `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${width}&q=80`;
}

export function flashImagePlaceholder(productName) {
  const safeName = productName.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character]);
  const name = productName.toLowerCase();
  const icon = /chicken|meat/.test(name) ? "🍗"
    : /fish|rohu|seafood/.test(name) ? "🐟"
      : /prawn|shrimp/.test(name) ? "🦐"
        : /vegetable|tomato|onion|potato|greens|spinach/.test(name) ? "🥬"
          : /fruit|apple|banana|mango|orange/.test(name) ? "🍎"
            : /milk|paneer|curd|butter|cheese/.test(name) ? "🧀"
              : /bread|bakery|cake/.test(name) ? "🥖"
                : /rice|dal|grain|atta|flour/.test(name) ? "🌾"
                  : /drink|juice|beverage/.test(name) ? "🧃"
                    : /snack|biscuit|cookie|chocolate|sweet/.test(name) ? "🍪"
                      : "🛍️";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="640" height="400" fill="#f5f3ed"/><circle cx="320" cy="170" r="112" fill="#fff" opacity=".8"/><text x="320" y="207" font-family="sans-serif" font-size="104" text-anchor="middle">${icon}</text><text x="320" y="333" fill="#52634e" font-family="sans-serif" font-size="23" text-anchor="middle">${safeName}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}


