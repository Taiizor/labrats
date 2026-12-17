// Teapot & Co., fixed: the same shop as ../demo-shop with every trap fixed.
// `labrats demo --fixed` serves it. Diff the two folders to see what each fix took.
const SHIPPING = 7.99;
const products = [
  { id: "blue-teapot", name: "Blue Teapot", price: 24, color: "#3d6fb6", desc: "A 1.2 litre ceramic teapot with a steel infuser." },
  { id: "red-kettle", name: "Red Kettle", price: 39, color: "#c0392b", desc: "Stovetop kettle, whistles when ready." },
  { id: "green-mug", name: "Green Mug", price: 9, color: "#3c9d5d", desc: "Stoneware mug, 350 ml." },
  { id: "tea-sampler", name: "Tea Sampler", price: 15, color: "#b08d57", desc: "Twelve loose-leaf teas from four countries." },
];
const cart = JSON.parse(sessionStorage.getItem("cart") || "[]");
const $app = document.getElementById("app");
const euro = (n) => `€${Number.isInteger(n) ? n : n.toFixed(2)}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function save() {
  sessionStorage.setItem("cart", JSON.stringify(cart));
  document.getElementById("cart-count").textContent = String(cart.length);
  // Fixed: the cart's accessible name says what it is and how many items it holds.
  document.getElementById("cart-btn").setAttribute("aria-label", `Basket, ${cart.length} ${cart.length === 1 ? "item" : "items"}`);
}

// Fixed: a native <dialog>: Escape closes it, focus stays inside, and the close button is a real button.
const promo = document.getElementById("promo");
function closePromo() {
  if (promo.open) promo.close();
  document.querySelector("#app h1")?.focus();
}
window.closePromo = closePromo;
promo.addEventListener("close", () => {
  sessionStorage.setItem("promoSeen", "1");
  // Fixed: focus lands on the page's heading instead of nowhere. After the browser has restored focus
  // (some versions do that after this event), so run it on the next task.
  setTimeout(() => {
    if (!document.activeElement || document.activeElement === document.body) document.querySelector("#app h1")?.focus();
  }, 0);
});

function addToCart(id) {
  cart.push(id);
  save();
  const p = products.find((x) => x.id === id);
  // Fixed: the confirmation is announced to screen readers and offers the next step.
  document.getElementById("added").textContent = `${p.name} is in your basket.`;
  document.getElementById("next").hidden = false;
}
window.addToCart = addToCart;

function home() {
  $app.innerHTML = `
    <section class="hero"><h1 tabindex="-1">Steep something lovely</h1><p>Hand-picked teaware, shipped in 2 days. Shipping is ${euro(SHIPPING)} on every order.</p></section>
    <label class="search-label" for="q">Search products</label>
    <input class="search" id="q" type="search">
    <p id="results" class="muted" role="status"></p>
    <div class="grid" id="grid"></div>`;
  const render = (raw) => {
    // Fixed: case-insensitive search over names and descriptions, with help when nothing matches.
    const q = raw.trim().toLowerCase();
    const list = q ? products.filter((p) => `${p.name} ${p.desc}`.toLowerCase().includes(q)) : products;
    document.getElementById("results").textContent = q
      ? list.length
        ? `${list.length} ${list.length === 1 ? "product" : "products"} found.`
        : `No products match “${raw.trim()}”. Try “teapot”, “mug” or “tea”.`
      : "";
    document.getElementById("grid").innerHTML = list
      .map((p) => `
        <div class="card">
          <div class="swatch" style="background:${p.color}"></div>
          <a href="#/product/${p.id}"><strong>${p.name}</strong></a>
          <div class="price">${euro(p.price)}</div>
        </div>`)
      .join("");
  };
  render("");
  document.getElementById("q").addEventListener("input", (e) => render(e.target.value));
}

function product(id) {
  const p = products.find((x) => x.id === id);
  if (!p) return home();
  // Fixed: "Add to basket" is a real button, and the price says what shipping costs.
  $app.innerHTML = `
    <a href="#/">← All products</a>
    <h1 tabindex="-1">${p.name}</h1>
    <div class="swatch" style="background:${p.color};height:220px"></div>
    <p>${p.desc}</p>
    <p><span class="price">${euro(p.price)}</span> <span class="muted">+ ${euro(SHIPPING)} shipping</span></p>
    <div class="actions">
      <button class="primary" type="button" onclick="addToCart('${p.id}')">Add to basket</button>
      <p id="added" class="ok" role="status"></p>
    </div>
    <p id="next" hidden><a class="link-btn" href="#/cart">Go to basket and check out</a></p>`;
}

function totals() {
  const items = cart.map((id) => products.find((p) => p.id === id)).filter(Boolean);
  const subtotal = items.reduce((s, p) => s + p.price, 0);
  return { items, subtotal, total: subtotal + SHIPPING };
}

function summaryRows({ subtotal, total }) {
  return `
    <div class="row"><span>Subtotal</span><span>${euro(subtotal)}</span></div>
    <div class="row"><span>Shipping</span><span>${euro(SHIPPING)}</span></div>
    <div class="row"><strong>Total</strong><strong>${euro(total)}</strong></div>`;
}

function cartPage() {
  const t = totals();
  // Fixed: plain wording on the main action, a readable secondary link, shipping shown up front.
  $app.innerHTML = `
    <h1 tabindex="-1">Basket</h1>
    ${t.items.length
      ? `${t.items.map((p) => `<div class="row"><span>${p.name}</span><span>${euro(p.price)}</span></div>`).join("")}
         <div class="summary">${summaryRows(t)}</div>
         <div class="actions">
           <button class="primary" type="button" onclick="location.hash='#/checkout'">Go to checkout</button>
           <a class="link-btn" href="#/">Continue shopping</a>
         </div>`
      : `<p>Your basket is empty.</p><p><a class="link-btn" href="#/">Browse products</a></p>`}`;
}

const FIELDS = {
  name: { test: (v) => v.trim().length > 1, message: "Enter your full name." },
  email: { test: (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim()), message: "Enter an email address like name@example.com." },
  // Fixed: any common phone format is accepted.
  phone: { test: (v) => /^\+?[\d\s().-]{7,}$/.test(v.trim()) && v.replace(/\D/g, "").length >= 7, message: "Enter a phone number, for example 0555 123 45 67." },
  card: { test: (v) => /^\d{16}$/.test(v.replace(/[\s-]/g, "")), message: "Enter the 16 digits on the front of your card. Spaces are fine." },
};

function checkout() {
  const t = totals();
  if (!t.items.length) return cartPage();
  // Fixed: visible labels, hints, autocomplete, no pre-ticked newsletter, total with shipping before paying.
  $app.innerHTML = `
    <h1 tabindex="-1">Checkout</h1>
    <form id="f" novalidate>
      <div id="err" class="error-summary" tabindex="-1" hidden></div>
      <label for="name">Full name</label>
      <input id="name" name="name" type="text" autocomplete="name">
      <label for="email">Email</label>
      <span class="hint" id="email-hint">We send your receipt here.</span>
      <input id="email" name="email" type="email" autocomplete="email" aria-describedby="email-hint">
      <label for="phone">Phone</label>
      <span class="hint" id="phone-hint">For the courier. Any format.</span>
      <input id="phone" name="phone" type="tel" autocomplete="tel" aria-describedby="phone-hint">
      <label for="card">Card number</label>
      <input id="card" name="card" type="text" inputmode="numeric" autocomplete="cc-number">
      <label class="check"><input type="checkbox" name="news"> Send me the monthly tea newsletter</label>
      <div class="summary">${summaryRows(t)}</div>
      <button class="primary" type="submit">Pay ${euro(t.total)}</button>
    </form>`;
  const f = document.getElementById("f");
  const err = document.getElementById("err");
  // Marks one field good or bad, with its error next to it, in words and not only in colour.
  const mark = (k) => {
    const input = f.elements[k];
    const good = FIELDS[k].test(input.value);
    input.setAttribute("aria-invalid", String(!good));
    document.getElementById(`${k}-error`)?.remove();
    if (!good) {
      // Built as nodes rather than HTML: `k` can come from the input event's target.
      const error = document.createElement("p");
      error.className = "field-error";
      error.id = `${k}-error`;
      error.textContent = FIELDS[k].message;
      input.after(error);
    }
    const hint = document.getElementById(`${k}-hint`) ? `${k}-hint` : "";
    const describedBy = [hint, good ? "" : `${k}-error`].filter(Boolean).join(" ");
    if (describedBy) input.setAttribute("aria-describedby", describedBy);
    else input.removeAttribute("aria-describedby");
    return good;
  };
  const summarize = (bad) => {
    err.hidden = bad.length === 0;
    err.innerHTML = bad.length
      ? `<h2>Please check ${bad.length === 1 ? "1 field" : `${bad.length} fields`}</h2><ul>${bad
          .map((k) => `<li><a href="#${k}" onclick="document.getElementById('${k}').focus();return false;">${esc(FIELDS[k].message)}</a></li>`)
          .join("")}</ul>`
      : "";
  };
  // Fixed (second round): a field that was flagged is checked again as you type, so the red error goes away
  // as soon as it is right and the Pay button moves back up, instead of waiting for the next press of Pay.
  f.addEventListener("input", (e) => {
    const k = e.target.name;
    if (!FIELDS[k] || e.target.getAttribute("aria-invalid") !== "true") return;
    if (mark(k)) summarize(Object.keys(FIELDS).filter((x) => f.elements[x].getAttribute("aria-invalid") === "true"));
  });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const bad = Object.keys(FIELDS).filter((k) => !mark(k));
    summarize(bad);
    if (bad.length) {
      err.focus();
      return;
    }
    await fetch("/api/order", { method: "POST", body: JSON.stringify({ items: cart }) });
    cart.length = 0;
    save();
    location.hash = "#/done";
  });
}

function done() {
  $app.innerHTML = `<h1 tabindex="-1">Thank you!</h1><p class="ok">Your order is confirmed. A receipt is on its way.</p><a href="#/">Back to the shop</a>`;
}

let first = true;
function route() {
  const h = location.hash || "#/";
  const m = h.match(/^#\/product\/(.+)$/);
  if (m) product(m[1]);
  else if (h === "#/cart") cartPage();
  else if (h === "#/checkout") checkout();
  else if (h === "#/done") done();
  else home();
  window.scrollTo(0, 0);
  // Fixed: after a page change, focus moves to the new heading so keyboard and screen-reader users start there.
  if (!first) document.querySelector("#app h1")?.focus();
  first = false;
}
window.addEventListener("hashchange", route);
save();
route();
if (!sessionStorage.getItem("promoSeen")) setTimeout(() => promo.showModal(), 400);
