// z is the trade price. A missing trade cannot be replaced by the previous
// close, an indicative auction price (pz), or either side of the order book.
export function misTradePrice(item) {
  const price = Number(item?.z);
  const low = Number(item?.l);
  const high = Number(item?.h);
  if (!Number.isFinite(price) || price <= 0 || (low > 0 && price < low) || (high > 0 && price > high)) return null;
  return price;
}
