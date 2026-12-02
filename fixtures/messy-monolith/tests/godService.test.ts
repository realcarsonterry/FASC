import test from "node:test";
import assert from "node:assert/strict";
import { calculateOrderTotal } from "../src/godService.ts";

test("calculateOrderTotal computes standard order pricing without bulk discount", () => {
  const result = calculateOrderTotal({
    subtotal: 200,
    quantity: 3,
    discountRate: 0.1,
    taxRate: 0.08,
  });

  assert.equal(result.bulkDiscountApplied, false);
  assert.equal(result.discountAmount, 20);
  assert.equal(result.taxAmount, 14.4);
  assert.equal(result.total, 194.4);
});

test("calculateOrderTotal applies bulk discount at boundary quantity of 10", () => {
  const result = calculateOrderTotal({
    subtotal: 100,
    quantity: 10,
    discountRate: 0.1,
    taxRate: 0.1,
  });

  assert.equal(result.bulkDiscountApplied, true);
  assert.equal(result.discountAmount, 15);
  assert.equal(result.taxAmount, 8.5);
  assert.equal(result.total, 93.5);
});

test("calculateOrderTotal handles boundary zero subtotal and 100% capped discount", () => {
  const zeroOrder = calculateOrderTotal({
    subtotal: 0,
    quantity: 0,
    discountRate: 0,
    taxRate: 0.2,
  });
  assert.equal(zeroOrder.total, 0);
  assert.equal(zeroOrder.taxAmount, 0);

  const cappedDiscount = calculateOrderTotal({
    subtotal: 50,
    quantity: 12,
    discountRate: 0.98,
    taxRate: 0.15,
  });
  assert.equal(cappedDiscount.bulkDiscountApplied, true);
  assert.equal(cappedDiscount.discountAmount, 50);
  assert.equal(cappedDiscount.taxAmount, 0);
  assert.equal(cappedDiscount.total, 0);
});

test("calculateOrderTotal rounds fractional currency cleanly", () => {
  const result = calculateOrderTotal({
    subtotal: 19.99,
    quantity: 1,
    discountRate: 0.15,
    taxRate: 0.0725,
  });

  assert.equal(result.discountAmount, 3);
  assert.equal(result.taxAmount, 1.23);
  assert.equal(result.total, 18.22);
});

test("calculateOrderTotal rejects invalid or out-of-range inputs", () => {
  assert.throws(
    () =>
      calculateOrderTotal({
        subtotal: -1,
        quantity: 1,
        discountRate: 0,
        taxRate: 0,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateOrderTotal({
        subtotal: 10,
        quantity: 1.5,
        discountRate: 0,
        taxRate: 0,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateOrderTotal({
        subtotal: 10,
        quantity: 1,
        discountRate: 1.1,
        taxRate: 0,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateOrderTotal({
        subtotal: Number.NaN,
        quantity: 1,
        discountRate: 0,
        taxRate: 0,
      }),
    RangeError,
  );
});
