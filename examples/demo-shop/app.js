// Teapot & Co. — a deliberately flawed demo shop for labrats.
// Every flaw is intentional; see README "Demo shop traps". Do not copy this code.
const products = [
  { id: "blue-teapot", name: "Blue Teapot", price: 24, color: "#3d6fb6", desc: "A 1.2 litre ceramic teapot with a steel infuser." },
  { id: "red-kettle", name: "Red Kettle", price: 39, color: "#c0392b", desc: "Stovetop kettle, whistles when ready." },
  { id: "green-mug", name: "Green Mug", price: 9, color: "#3c9d5d", desc: "Stoneware mug, 350 ml." },
  { id: "tea-sampler", name: "Tea Sampler", price: 15, color: "#b08d57", desc: "Twelve loose-leaf teas from four countries." },
];
const cart = JSON.parse(sessionStorage.getItem("cart") || "[]");
const $app = document.getElementById("app");

function save() {
  sessionStorage.setItem("cart", JSON.stringify(cart));
  document.getElementById("cart-count").textContent = String(cart.length);
}
function closePromo() {
  document.getElementById("promo").hidden = true;
  sessionStorage.setItem("promoSeen", "1");
}
window.closePromo = closePromo;

function addToCart(id) {
  cart.push(id);
  save();
  const note = document.getElementById("added");
  if (note) note.textContent = "Added!";
}
window.addToCart = addToCart;

function home() {
  $app.innerHTML = `
    <section class="hero"><h1>Steep something lovely</h1><p>Hand-picked teaware, shipped in 2 days.</p></section>
    <input class="search" id="q" placeholder="Search products">
    <div class="grid" id="grid"></div>`;
  const render = (q) => {
    // Trap: exact, case-sensitive substring search with no "did you mean".
    const list = q ? products.filter((p) => p.name.includes(q)) : products;
    document.getElementById("grid").innerHTML = list.length
      ? list.map((p) => `
        <div class="card">
          <div class="swatch" style="background:${p.color}"></div>
          <a href="#/product/${p.id}"><strong>${p.name}</strong></a>
          <div class="price">€${p.price}</div>
        </div>`).join("")
      : `<p>No results.</p>`;
  };
  render("");
  document.getElementById("q").addEventListener("input", (e) => render(e.target.value));
}

function product(id) {
  const p = products.find((x) => x.id === id);
  if (!p) return home();
  // Trap: "Add to cart" is a div with a click handler: not focusable, not a button.
  $app.innerHTML = `
    <a href="#/">← All products</a>
    <h1>${p.name}</h1>
    <div class="swatch" style="background:${p.color};height:220px"></div>
    <p>${p.desc}</p>
    <p class="price">€${p.price}</p>
    <div class="actions"><div class="btn" onclick="addToCart('${p.id}')">Add to cart</div><span id="added" class="ok"></span></div>`;
}

function cartPage() {
  const items = cart.map((id) => products.find((p) => p.id === id)).filter(Boolean);
  const total = items.reduce((s, p) => s + p.price, 0);
  // Trap: jargon on the primary action, near-invisible secondary action.
  $app.innerHTML = `
    <h1>Basket</h1>
    ${items.length ? items.map((p) => `<div class="row"><span>${p.name}</span><span>€${p.price}</span></div>`).join("") : "<p>Your basket is empty.</p>"}
    <div class="row"><strong>Subtotal</strong><strong>€${total}</strong></div>
    <div class="actions">
      <button class="primary" onclick="location.hash='#/checkout'" ${items.length ? "" : "disabled"}>Proceed to Legacy Checkout v2</button>
      <a class="muted" href="#/">continue</a>
    </div>`;
}

function checkout() {
  const items = cart.map((id) => products.find((p) => p.id === id)).filter(Boolean);
  const total = items.reduce((s, p) => s + p.price, 0);
  // Traps: placeholder-only labels, strict phone format, colour-only errors with a generic message,
  // a pre-ticked newsletter box, and shipping that only appears on the button.
  $app.innerHTML = `
    <h1>Checkout</h1>
    <form id="f" novalidate>
      <div id="err" class="error" hidden>Invalid input.</div>
      <input name="name" placeholder="Full name">
      <label><input name="email" placeholder="Email"></label>
      <label><input name="phone" placeholder="+90 555 123 4567"></label>
      <label><input name="card" placeholder="Card number" inputmode="numeric"></label>
      <p><input type="checkbox" checked style="width:auto"> Send me tea news every day</p>
      <button class="primary" type="submit">Pay €${(total + 7.99).toFixed(2)}</button>
    </form>`;
  document.getElementById("f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const checks = {
      name: (v) => v.trim().length > 1,
      email: (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v),
      phone: (v) => /^\+\d{2} \d{3} \d{3} \d{4}$/.test(v),
      card: (v) => /^\d{16}$/.test(v.replace(/\s/g, "")),
    };
    let ok = true;
    for (const [k, test] of Object.entries(checks)) {
      const input = f.elements[k];
      const good = test(input.value);
      input.classList.toggle("bad", !good);
      ok = ok && good;
    }
    document.getElementById("err").hidden = ok;
    if (!ok) return;
    await fetch("/api/order", { method: "POST", body: JSON.stringify({ items: cart }) });
    cart.length = 0;
    save();
    location.hash = "#/done";
  });
}

function done() {
  $app.innerHTML = `<h1>Thank you!</h1><p class="ok">Your order is confirmed. A receipt is on its way.</p><a href="#/">Back to the shop</a>`;
}

function route() {
  const h = location.hash || "#/";
  const m = h.match(/^#\/product\/(.+)$/);
  if (m) product(m[1]);
  else if (h === "#/cart") cartPage();
  else if (h === "#/checkout") checkout();
  else if (h === "#/done") done();
  else home();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);
save();
route();
if (!sessionStorage.getItem("promoSeen")) setTimeout(() => (document.getElementById("promo").hidden = false), 400);
