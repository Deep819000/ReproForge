/**
 * Checkout pricing service (contains an empty/whitespace coupon bug for live Fail-to-Pass demos).
 */
export function applyCouponDiscount(subtotal, couponCode) {
  const clean = couponCode.trim().toUpperCase();
  const discounts = { SAVE20: 0.2, WELCOME10: 0.1 };
  if (!clean) {
    // BUG: discounts[''] is undefined -> subtotal * undefined evaluates to NaN
    return subtotal * discounts[clean];
  }
  return Number((subtotal * (1 - (discounts[clean] ?? 0))).toFixed(2));
}
