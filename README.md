# Crave

Crave is a responsive Indian food-delivery and quick-grocery storefront built with vanilla HTML, CSS, JavaScript, and Vite. Restaurant and product data are sample data. The order agent holds pending orders in server memory and changes status only after explicit user confirmation; it does not independently verify transfers or notify merchants.

## Run locally

1. Install Node.js 20.9 or newer.
2. Install dependencies:

   ```powershell
   npm ci
   ```

3. Copy `.env.example` to `.env`, enter your Gemini API key and verified merchant UPI ID there, then start the API:

   ```powershell
   npm start
   ```

4. Start Vite in the first window and open the URL it prints (the configured base path is `/crave/`):

   ```powershell
   npm run dev
   ```

The Vite development server proxies `/api/order-agent` to the Node API on port 3000. `npm run build` creates the deployable static site in `dist/`, and `npm run preview` serves that build locally. Image variants are generated before dev/build/start; the original JPEGs are retained as sources and generated JPEG/WebP/AVIF files live under `assets/flash-vegetables/optimized/`.

The Gemini API key and merchant UPI ID are read only by the Node server from `.env`; never enter them in the browser or store them in `localStorage`. The frontend API base is `http://localhost:3000` in `src/utils/routes.js`; replace it with the hosted Render HTTPS origin for GitHub Pages.

Gemini nutrition is an estimate, not medical or allergy advice. The legacy `/api/analyze-food` endpoint remains available. GitHub Pages cannot host either Node endpoint.

## What works in the demo

- Search restaurants, dishes, and groceries; browse cuisine and grocery categories; sort restaurants by popularity, rating, delivery time, or price.
- Open restaurant menus, add menu items or groceries to the cart, and change quantities.
- Keep cart, favorites, wishlist, demo profile, addresses, and order history in this browser using `localStorage`.
- Chat with the menu assistant in English or Telugu; orders are priced against the server-owned menu.
- The cart's checkout action returns to the same pending combined UPI card while an agent order is awaiting payment, rather than starting a separate demo checkout.
- Receive a UPI payment card with an order ID, server-calculated amount, QR code, and explicit “I Have Paid” confirmation. QR rendering and opening a UPI app do not confirm payment; confirmation updates the in-memory order on the API server.
- Complete a checkout form with Indian mobile-number and PIN-code validation and a State field. Cash on Delivery is shown as a demo selection only.
- Open the My Orders page and inspect locally saved demo and pending-verification receipts. No merchant is notified, no fulfillment is arranged, and no payment status is verified.

Passwords are validated in the account form but are never stored or sent. Real authentication, cross-device cart/order persistence, trusted product pricing, payment verification, and fulfillment require a separately hosted backend and database/payment provider; none is configured in this repository. Do not use the submitted browser catalog or local order history as an authoritative payment/fulfillment record.

## GitHub Pages

The Vite build uses `/crave/` as its base path. Asset and internal navigation URLs use the correct project base path, and Crave Flash and My Orders use query routes so they can be refreshed on GitHub Pages.

To publish the frontend:

1. In GitHub, open **bhanutejasubbareddy/crave → Settings → Pages** and set the source to **GitHub Actions**.
2. Push a commit to `main`, or run **Deploy to GitHub Pages** from the Actions tab. The workflow builds `dist/` and deploys it.
3. Check <https://bhanutejasubbareddy.github.io/crave/>.

GitHub Pages hosts only static files. It cannot run `server.js`, access `GEMINI_API_KEY`, authenticate users, store real orders, or process payments. To use the order agent from the Pages site, deploy `server.js` separately behind HTTPS and set `GEMINI_API_KEY` and `MERCHANT_UPI_ID` in the host environment. The API allows the Pages origin and local development origins. Replace the API base constant in `src/utils/routes.js` with the Render HTTPS origin before publishing.

## Project files

- `index.html` contains the home page, navigation, restaurant/grocery sections, cart drawer, checkout dialog, and account dialogs; Vite processes it as the build entry point.
- `src/main.js` initializes routing, search, filters, cart interactions, checkout, demo accounts, and order history.
- `src/data/catalogs.js` contains the sample restaurant and grocery catalogs; `src/state/store.js` owns persisted browser state.
- `src/components/` contains product cards, cart drawer, search/category controls, dialogs, toast UI, and the lazy-loaded order agent.
- `src/utils/` contains shared DOM, formatting, image, and route helpers. The root `app.js` remains a small compatibility entry point.
- `style.css` contains the responsive Crave branding and layouts.
- `vite.config.js` configures the GitHub Pages base path and copies runtime-loaded assets into the build.
- `.github/workflows/deploy.yml` builds and deploys the site to GitHub Pages.
- `server.js` serves `/api/analyze-food` and the two-round Gemini `/api/order-agent` workflow; start it with `npm start`.
- `assets/flash-vegetables/` contains bundled vegetable images; `assets/flash-vegetables/ATTRIBUTION.txt` records their credits.
- `scripts/optimize-images.mjs` generates max-600px JPEG fallback, WebP, and AVIF versions of product photos with Sharp.

Use `npm run dev` rather than opening `index.html` directly so Vite serves the frontend correctly. Use `npm start` to run the optional local API.
