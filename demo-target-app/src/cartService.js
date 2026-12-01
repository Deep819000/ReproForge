/**
 * Shopping cart total aggregator (contains negative-quantity boundary bug for live Fail-to-Pass demos).
 */
export function calculateCartTotal(items) {
  // BUG: negative quantities silently reduce cart balance instead of throwing RangeError
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}
