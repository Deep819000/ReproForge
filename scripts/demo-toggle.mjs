#!/usr/bin/env node
/**
 * Demo helper script to cleanly toggle demo-target-app/src/checkoutService.js
 * between the buggy revision (REPRO_FAIL_RED) and fixed revision (FIX_PASS_GREEN)
 * for smooth Devpost demo video recording.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHECKOUT_PATH = path.resolve(__dirname, '..', 'demo-target-app', 'src', 'checkoutService.js');

const BUGGY_CODE = `/**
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
`;

const FIXED_CODE = `/**
 * Checkout pricing service (patched to safely ignore empty/whitespace coupons).
 */
export function applyCouponDiscount(subtotal, couponCode) {
  if (typeof couponCode !== 'string' || couponCode.trim() === '') {
    return Number(subtotal.toFixed(2));
  }
  const clean = couponCode.trim().toUpperCase();
  const discounts = { SAVE20: 0.2, WELCOME10: 0.1 };
  return Number((subtotal * (1 - (discounts[clean] ?? 0))).toFixed(2));
}
`;

const mode = (process.argv[2] || '').toLowerCase();
if (mode === 'buggy') {
  fs.writeFileSync(CHECKOUT_PATH, BUGGY_CODE, 'utf8');
  console.log('Set checkoutService.js -> BUGGY (reproduces NaN on whitespace coupon)');
} else if (mode === 'fixed') {
  fs.writeFileSync(CHECKOUT_PATH, FIXED_CODE, 'utf8');
  console.log('Set checkoutService.js -> FIXED (returns clean subtotal on whitespace coupon)');
} else {
  const current = fs.readFileSync(CHECKOUT_PATH, 'utf8');
  const isFixed = current.includes("couponCode.trim() === ''");
  console.log(`Current checkoutService.js state: ${isFixed ? 'FIXED' : 'BUGGY'}`);
  console.log('Usage: node scripts/demo-toggle.mjs [buggy|fixed]');
}
