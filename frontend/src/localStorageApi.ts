type Role = "admin" | "employee";
type Unit = "kg" | "piece";

interface LocalShop {
  id: number;
  name: string;
  phone: string;
  active: boolean;
}

interface LocalProduct {
  id: number;
  name: string;
  unit: Unit;
  active: boolean;
  price_per_unit_paisa: number;
}

interface LocalShipment {
  id: number;
  order_id: number;
  order_item_id: number;
  total_weight_milli: number;
  created_at: string;
  trays: Array<{ tray_number: number; weight_milli: number }>;
}

interface LocalOrder {
  id: number;
  order_number: string;
  shop_id: number;
  shop_name: string;
  status: "open" | "paid";
  total_paisa: number;
  paid_paisa: number;
  notes: string;
  created_at: string;
  items: Array<{
    id: number;
    product_id: number;
    product_name: string;
    unit: Unit;
    quantity_milli: number;
    unit_price_paisa: number;
    line_total_paisa: number;
  }>;
  shipments: LocalShipment[];
}

interface LocalState {
  version: 1;
  nextId: number;
  shops: LocalShop[];
  products: LocalProduct[];
  orders: LocalOrder[];
  payments: Array<{ order_id: number; amount_paisa: number; created_at: string }>;
  passwords: Record<Role, string>;
  activeRole: Role | null;
}

const STORAGE_KEY = "nexocour-local-erp-v1";

function createInitialState(): LocalState {
  return {
    version: 1,
    nextId: 12,
    shops: Array.from({ length: 11 }, (_, index) => ({
      id: index + 1,
      name: `Anbala ${index + 1}`,
      phone: "",
      active: true,
    })),
    products: [
      ["Gulab Jamun", "kg"],
      ["Barfi", "kg"],
      ["Ladoo", "kg"],
      ["Jalebi", "kg"],
      ["Rasgulla", "kg"],
      ["Samosa", "piece"],
    ].map(([name, unit], index) => ({
      id: index + 1,
      name,
      unit: unit as Unit,
      active: true,
      price_per_unit_paisa: 0,
    })),
    orders: [],
    payments: [],
    passwords: { admin: "admin111", employee: "employ111" },
    activeRole: null,
  };
}

function loadState(): LocalState {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return createInitialState();
  const state: unknown = JSON.parse(raw);
  if (
    typeof state !== "object" || state === null
    || !("version" in state) || state.version !== 1
    || !("shops" in state) || !Array.isArray(state.shops)
    || !("products" in state) || !Array.isArray(state.products)
    || !("orders" in state) || !Array.isArray(state.orders)
  ) {
    throw new Error("Saved browser data is invalid. Export or clear this browser's Nexocour storage before continuing.");
  }
  return state as LocalState;
}

function saveState(state: LocalState) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function response(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function queryDate(url: URL) {
  return url.searchParams.get("date") || today();
}

function amountToPaisa(value: unknown) {
  const match = String(value).trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) {
    throw new Error("Amount must be a valid non-negative number.");
  }
  const amount = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  if (!Number.isSafeInteger(amount)) throw new Error("Amount is too large.");
  return amount;
}

function publicProduct(product: LocalProduct) {
  return { id: product.id, name: product.name, unit: product.unit, active: product.active };
}

function orderForApi(order: LocalOrder, includePrices: boolean) {
  const items = order.items.map((item) => {
    const shipments = order.shipments
      .filter((shipment) => shipment.order_item_id === item.id)
      .map((shipment) => ({
        id: shipment.id,
        order_item_id: shipment.order_item_id,
        product_name: item.product_name,
        total_weight_milli: shipment.total_weight_milli,
        created_at: shipment.created_at,
        trays: shipment.trays,
      }));
    const shipped = shipments.reduce((sum, shipment) => sum + shipment.total_weight_milli, 0);
    return {
      id: item.id,
      product_name: item.product_name,
      unit: item.unit,
      quantity_milli: item.quantity_milli,
      shipments,
      shipped_weight_milli: shipped,
      ...(includePrices ? {
        unit_price_paisa: item.unit_price_paisa,
        line_total_paisa: item.line_total_paisa,
      } : {}),
    };
  });
  const shipments = order.shipments.map((shipment) => ({
    ...shipment,
    product_name: items.find((item) => item.id === shipment.order_item_id)?.product_name || "",
  }));
  const output = {
    id: order.id,
    order_number: order.order_number,
    shop_id: order.shop_id,
    shop_name: order.shop_name,
    created_at: order.created_at,
    notes: order.notes,
    items,
    shipments,
    shipped_weight_milli: shipments.reduce((sum, shipment) => sum + shipment.total_weight_milli, 0),
  };
  if (!includePrices) return output;
  return {
    ...output,
    status: order.status,
    total_paisa: order.total_paisa,
    paid_paisa: order.paid_paisa,
    balance_paisa: order.total_paisa - order.paid_paisa,
  };
}

function listOrders(state: LocalState, date: string, shopId?: number, includePrices = false) {
  return state.orders
    .filter((order) => order.created_at.slice(0, 10) === date)
    .filter((order) => shopId === undefined || order.shop_id === shopId)
    .sort((left, right) => right.id - left.id)
    .map((order) => orderForApi(order, includePrices));
}

function dashboard(state: LocalState, date: string) {
  const todaysOrders = state.orders.filter((order) => order.created_at.slice(0, 10) === date);
  const shops = state.shops.filter((shop) => shop.active).map((shop) => {
    const shopOrders = todaysOrders.filter((order) => order.shop_id === shop.id);
    return {
      id: shop.id,
      name: shop.name,
      phone: shop.phone,
      sales_paisa: shopOrders.reduce((sum, order) => sum + order.total_paisa, 0),
      collected_paisa: state.payments
        .filter((payment) => payment.created_at.slice(0, 10) === date)
        .filter((payment) => state.orders.find((order) => order.id === payment.order_id)?.shop_id === shop.id)
        .reduce((sum, payment) => sum + payment.amount_paisa, 0),
      balance_paisa: state.orders
        .filter((order) => order.shop_id === shop.id)
        .reduce((sum, order) => sum + order.total_paisa - order.paid_paisa, 0),
    };
  });
  return {
    date,
    sales_paisa: todaysOrders.reduce((sum, order) => sum + order.total_paisa, 0),
    collected_paisa: state.payments
      .filter((payment) => payment.created_at.slice(0, 10) === date)
      .reduce((sum, payment) => sum + payment.amount_paisa, 0),
    outstanding_paisa: state.orders.reduce((sum, order) => sum + order.total_paisa - order.paid_paisa, 0),
    order_count: todaysOrders.length,
    shops,
  };
}

function history(state: LocalState) {
  const days = Array.from({ length: 14 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - 14 + index);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const orders = state.orders.filter((order) => order.created_at.slice(0, 10) === key);
    return {
      date: key,
      sales_paisa: orders.reduce((sum, order) => sum + order.total_paisa, 0),
      order_count: orders.length,
      collected_paisa: state.payments.filter((payment) => payment.created_at.slice(0, 10) === key)
        .reduce((sum, payment) => sum + payment.amount_paisa, 0),
      outstanding_paisa: orders.reduce((sum, order) => sum + order.total_paisa - order.paid_paisa, 0),
    };
  });
  return days;
}

function makeOrder(state: LocalState, data: Record<string, unknown>) {
  const shopId = Number(data.shop_id);
  const shop = state.shops.find((candidate) => candidate.id === shopId && candidate.active);
  if (!shop) throw new Error("This shop is no longer available.");
  if (!Array.isArray(data.items) || !data.items.length || data.items.length > 100) {
    throw new Error("Add at least one product to the order.");
  }
  const seen = new Set<number>();
  const items = data.items.map((rawItem, index) => {
    if (typeof rawItem !== "object" || rawItem === null) throw new Error("Invalid order item.");
    const item = rawItem as Record<string, unknown>;
    const productId = Number(item.product_id);
    const product = state.products.find((candidate) => candidate.id === productId && candidate.active);
    const quantity = Number(item.quantity);
    if (!product || !product.price_per_unit_paisa) throw new Error("Product not found or price not configured.");
    if (seen.has(productId)) throw new Error("Each product can only be listed once per order.");
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 999999 || Number(quantity.toFixed(3)) !== quantity) {
      throw new Error("Product weight or quantity must be greater than zero with at most three decimals.");
    }
    if (product.unit === "piece" && !Number.isInteger(quantity)) throw new Error("Piece quantities must be whole numbers.");
    seen.add(productId);
    const quantityMilli = Math.round(quantity * 1000);
    const lineTotalBig = (BigInt(product.price_per_unit_paisa) * BigInt(quantityMilli) + 500n) / 1000n;
    if (lineTotalBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Order total is too large.");
    const lineTotal = Number(lineTotalBig);
    return {
      id: index + 1,
      product_id: product.id,
      product_name: product.name,
      unit: product.unit,
      quantity_milli: quantityMilli,
      unit_price_paisa: product.price_per_unit_paisa,
      line_total_paisa: lineTotal,
    };
  });
  const createdAt = new Date().toISOString();
  const orderNumber = `AN-${today().slice(2).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const totalPaisa = items.reduce((sum, item) => sum + item.line_total_paisa, 0);
  if (!Number.isSafeInteger(totalPaisa)) throw new Error("Order total is too large.");
  const order: LocalOrder = {
    id: state.nextId++,
    order_number: orderNumber,
    shop_id: shop.id,
    shop_name: shop.name,
    status: "open",
    total_paisa: totalPaisa,
    paid_paisa: 0,
    notes: String(data.notes || "").trim().slice(0, 500),
    created_at: createdAt,
    items,
    shipments: [],
  };
  state.orders.push(order);
  return { id: order.id, order_number: order.order_number, item_count: order.items.length };
}

function parseBody(init?: RequestInit) {
  if (!init?.body) return {};
  const value: unknown = JSON.parse(String(init.body));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Request data must be an object.");
  }
  return value as Record<string, unknown>;
}

function requiredRole(state: LocalState, role: Role) {
  if (state.activeRole !== role) throw new Error(`Sign in as ${role} to continue.`);
}

function localEndpoint(path: string, state: LocalState, method: string, body: Record<string, unknown>, url: URL) {
  const publicShops = () => state.shops.filter((shop) => shop.active).map(({ id, name }) => ({ id, name }));
  const orderProducts = () => state.products.filter((product) => product.active && product.price_per_unit_paisa > 0);

  if (path === "/api/auth/session" && method === "GET") return { role: state.activeRole };
  if (path === "/api/auth/login" && method === "POST") {
    const role = body.role;
    if ((role !== "admin" && role !== "employee") || body.password !== state.passwords[role]) {
      throw new Error("The password is incorrect.");
    }
    state.activeRole = role;
    return { role, requires_biometric: false };
  }
  if (path === "/api/auth/logout" && method === "POST") {
    state.activeRole = null;
    return { ok: true };
  }
  if (path === "/api/auth/change-password" && method === "POST") {
    const actorRole = state.activeRole;
    const targetRole = body.target_role === "employee" ? "employee" : body.target_role === "admin" ? "admin" : actorRole;
    if (!actorRole || !targetRole || (targetRole !== actorRole && actorRole !== "admin")) {
      throw new Error("Sign in with permission to change this password.");
    }
    if (state.passwords[actorRole] !== body.current_password) throw new Error("The current password is incorrect.");
    if (typeof body.new_password !== "string" || body.new_password.length < 8 || body.new_password.length > 128) {
      throw new Error("Password must be between 8 and 128 characters.");
    }
    state.passwords[targetRole] = body.new_password;
    return { ok: true };
  }
  if (path === "/api/buyer/shops" && method === "GET") return publicShops();
  if (path === "/api/buyer/products" && method === "GET") return orderProducts().map(publicProduct);
  if (path === "/api/employee/shops" && method === "GET") return publicShops();
  if (path === "/api/employee/products" && method === "GET") return orderProducts().map(publicProduct);
  if (path === "/api/employee/orders" && method === "GET") {
    requiredRole(state, "employee");
    return listOrders(state, queryDate(url), Number(url.searchParams.get("shop_id")) || undefined);
  }
  if ((path === "/api/buyer/orders" || path === "/api/employee/orders") && method === "POST") {
    if (path.startsWith("/api/employee/")) requiredRole(state, "employee");
    const created = makeOrder(state, body);
    return path.startsWith("/api/employee/") ? created : { order_number: created.order_number };
  }
  if (path === "/api/admin/dashboard" && method === "GET") {
    requiredRole(state, "admin");
    return dashboard(state, queryDate(url));
  }
  if (path === "/api/admin/orders" && method === "GET") {
    requiredRole(state, "admin");
    return listOrders(state, queryDate(url), undefined, true);
  }
  if (path === "/api/admin/history" && method === "GET") {
    requiredRole(state, "admin");
    return history(state);
  }
  if (path === "/api/admin/shops" && method === "GET") {
    requiredRole(state, "admin");
    return state.shops;
  }
  if (path === "/api/admin/products" && method === "GET") {
    requiredRole(state, "admin");
    return state.products;
  }
  const paymentMatch = path.match(/^\/api\/admin\/orders\/(\d+)\/payments$/);
  if (paymentMatch && method === "POST") {
    requiredRole(state, "admin");
    const order = state.orders.find((item) => item.id === Number(paymentMatch[1]));
    if (!order) throw new Error("Order not found.");
    const amount = amountToPaisa(body.amount);
    if (!amount || amount > order.total_paisa - order.paid_paisa) throw new Error("Payment must be positive and cannot exceed the remaining balance.");
    order.paid_paisa += amount;
    order.status = order.paid_paisa === order.total_paisa ? "paid" : "open";
    state.payments.push({ order_id: order.id, amount_paisa: amount, created_at: new Date().toISOString() });
    return { paid_paisa: order.paid_paisa, balance_paisa: order.total_paisa - order.paid_paisa, status: order.status };
  }
  if (path === "/api/admin/shops" && method === "POST") {
    requiredRole(state, "admin");
    const name = String(body.name || "").trim();
    if (!name || name.length > 100) throw new Error("Shop name is required and must be at most 100 characters.");
    const existing = state.shops.find((shop) => shop.name.toLowerCase() === name.toLowerCase());
    if (existing) throw new Error("A shop with that name already exists.");
    const shop = { id: state.nextId++, name, phone: String(body.phone || "").trim(), active: true };
    state.shops.push(shop);
    return { id: shop.id };
  }
  const shopMatch = path.match(/^\/api\/admin\/shops\/(\d+)(\/delete)?$/);
  if (shopMatch && method === "POST") {
    requiredRole(state, "admin");
    const shop = state.shops.find((item) => item.id === Number(shopMatch[1]));
    if (!shop) throw new Error("Shop not found.");
    if (shopMatch[2]) shop.active = false;
    else {
      const name = String(body.name || "").trim();
      if (!name || name.length > 100) throw new Error("Shop name is required and must be at most 100 characters.");
      shop.name = name;
      shop.phone = String(body.phone || "").trim();
    }
    return { ok: true };
  }
  if (path === "/api/admin/products" && method === "POST") {
    requiredRole(state, "admin");
    const name = String(body.name || "").trim();
    const unit = body.unit;
    if (!name || name.length > 100) throw new Error("Product name is required and must be at most 100 characters.");
    if (unit !== "kg" && unit !== "piece") throw new Error("Product unit must be kg or piece.");
    if (state.products.some((product) => product.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("A product with that name already exists.");
    }
    const product: LocalProduct = {
      id: state.nextId++,
      name,
      unit: unit as Unit,
      active: true,
      price_per_unit_paisa: amountToPaisa(body.price),
    };
    state.products.push(product);
    return { id: product.id };
  }
  const productMatch = path.match(/^\/api\/admin\/products\/(\d+)(\/delete)?$/);
  if (productMatch && method === "POST") {
    requiredRole(state, "admin");
    const product = state.products.find((item) => item.id === Number(productMatch[1]));
    if (!product) throw new Error("Product not found.");
    if (productMatch[2]) product.active = false;
    else {
      const name = String(body.name || "").trim();
      const unit = body.unit;
      if (!name || name.length > 100) throw new Error("Product name is required and must be at most 100 characters.");
      if (unit !== "kg" && unit !== "piece") throw new Error("Product unit must be kg or piece.");
      product.name = name;
      product.unit = unit;
      product.price_per_unit_paisa = amountToPaisa(body.price);
    }
    return { ok: true };
  }
  const shipmentMatch = path.match(/^\/api\/employee\/orders\/(\d+)\/items\/(\d+)\/shipments$/);
  if (shipmentMatch && method === "POST") {
    requiredRole(state, "employee");
    const order = state.orders.find((item) => item.id === Number(shipmentMatch[1]));
    const item = order?.items.find((entry) => entry.id === Number(shipmentMatch[2]));
    if (!order || !item) throw new Error("Order product not found.");
    if (item.unit !== "kg" || !Array.isArray(body.weights) || !body.weights.length || body.weights.length > 100) {
      throw new Error("Enter the weight for between 1 and 100 trays of a kilogram-based product.");
    }
    const weights = body.weights.map(Number);
    if (weights.some((value) => !Number.isFinite(value) || value <= 0 || Number(value.toFixed(3)) !== value)) {
      throw new Error("Each tray weight must be greater than zero with at most three decimals.");
    }
    const trayWeights = weights.map((value) => Math.round(value * 1000));
    const shipment = {
      id: state.nextId++,
      order_id: order.id,
      order_item_id: item.id,
      total_weight_milli: trayWeights.reduce((sum, value) => sum + value, 0),
      created_at: new Date().toISOString(),
      trays: trayWeights.map((weight_milli, index) => ({ tray_number: index + 1, weight_milli })),
    };
    order.shipments.push(shipment);
    return {
      id: shipment.id,
      order_id: order.id,
      order_item_id: item.id,
      product_name: item.product_name,
      tray_count: shipment.trays.length,
      total_weight_milli: shipment.total_weight_milli,
    };
  }
  if (path === "/api/admin/biometric" && method === "GET") {
    requiredRole(state, "admin");
    return { available: false };
  }
  if (path === "/api/admin/biometric/remove" && method === "POST") {
    requiredRole(state, "admin");
    return { ok: true };
  }
  return {
    error: "This feature needs the Python backend. Browser-only mode supports branch shops, products, orders, payments, and shipments.",
    status: 501,
  };
}

export async function localStorageApi(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    let state: LocalState;
    try {
      state = loadState();
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error("Saved browser data could not be read. Clear this browser's Nexocour storage to start over.");
      }
      throw error;
    }
    const result = localEndpoint(url.pathname, state, method, parseBody(init), url);
    saveState(state);
    const status = (result as { status?: unknown }).status;
    return response(result, typeof status === "number" ? status : 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to access this browser's saved data.";
    const status = message.startsWith("Sign in") ? 401 : 400;
    return response({ error: message }, status);
  }
}
