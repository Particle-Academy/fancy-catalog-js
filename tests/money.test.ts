import { readFileSync } from "node:fs";

import { formatSummary, runTable, suiteVersion, type ConformanceCase } from "@particle-academy/fancy-conformance";
import { expect, it } from "vitest";

import {
  MoneyPrecisionError,
  currencyExponent,
  formatMinorUnits,
  lineTotal,
  toMinorUnits,
  toMinorUnitsFor,
} from "../src/index";

/**
 * The shared money table, plus the refusals a table of return values cannot
 * express. The PHP and Python versions of this package run the same rows.
 */

/** Moved deliberately, with the range in package.json. A pin that follows disk asserts nothing. */
const PINNED_SUITE_VERSION = "0.74.0";

function run(c: ConformanceCase): unknown {
  const input = c.input as any; // rows are JSON
  switch (c.fn) {
    case "toMinorUnits":
      return toMinorUnits(input.amount, input.exponent);
    case "formatMinorUnits":
      return formatMinorUnits(input.minor, input.exponent);
    case "currencyExponent":
      return currencyExponent(input.currency);
    case "toMinorUnitsFor":
      return toMinorUnitsFor(input.amount, input.currency);
    case "lineTotal":
      return lineTotal(input.unitAmount, input.quantity);
  }
  throw new Error(`case ${c.id} calls unimplemented fn ${String(c.fn)}`);
}

it("runs the pinned suite version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(pkg.devDependencies["@particle-academy/fancy-conformance"]).toBe(`^${PINNED_SUITE_VERSION}`);
  expect(suiteVersion()).toBe(PINNED_SUITE_VERSION);
});

it("agrees with shared/money-minor-units", () => {
  const summary = runTable("shared/money-minor-units", run, { language: "node" });
  console.info(`\n${formatSummary(summary)}`); // pass or fail: silence reads as coverage
  expect(summary.ok, formatSummary(summary)).toBe(true);
  // Every row RAN: "ok" over zero rows would also be true.
  expect(summary.passed).toBe(34);
  expect(summary.skipped).toBe(0);
});

it.each([["0.005", 2], ["1.5", 0], ["1.0001", 3]])("refuses %s at exponent %i", (amount, exponent) => {
  expect(() => toMinorUnits(amount, exponent)).toThrow(MoneyPrecisionError);
});

it("does not count trailing zeros as precision", () => {
  expect(toMinorUnits("1.500", 2)).toBe(150);
  expect(toMinorUnits("7.00", 0)).toBe(7);
  expect(toMinorUnits(`1.${"0".repeat(200_000)}`, 2)).toBe(100);
});

it.each([[19.99], [20], [true], [null], [undefined], [[]]])("refuses %j, which is not a string", (amount) => {
  expect(() => toMinorUnits(amount as never)).toThrow(TypeError);
});

it.each(["", ".", "-", "1,000.00", "$5", "1e3", "NaN", "Infinity", "1.2.3", "--1", "0x10", "1\n2"])(
  "refuses %j, which is not a plain decimal",
  (amount) => {
    expect(() => toMinorUnits(amount)).toThrow(RangeError);
  },
);

it("refuses an exponent that is not a whole number of 0 or more", () => {
  for (const exponent of [-1, 1.5, NaN]) {
    expect(() => toMinorUnits("1", exponent)).toThrow(RangeError);
    expect(() => formatMinorUnits(1, exponent)).toThrow(RangeError);
  }
});

it("refuses past the last integer a number holds exactly, instead of answering a near miss", () => {
  expect(toMinorUnits("90071992547409.91")).toBe(Number.MAX_SAFE_INTEGER);
  expect(() => toMinorUnits("90071992547409.92")).toThrow(RangeError);
  expect(() => lineTotal(Number.MAX_SAFE_INTEGER, 2)).toThrow(RangeError);
  expect(() => formatMinorUnits(2 ** 53)).toThrow(TypeError);
  expect(() => lineTotal(19.99, 2)).toThrow(TypeError);
});

it("never answers negative zero", () => {
  expect(toMinorUnits("-0.00")).toBe(0);
  expect(lineTotal(-5, 0)).toBe(0);
});

it.each([
  ["usd", 2], [" JPY ", 0], ["kwd", 3], ["XOF", 0], ["EUR", 2],
  ["UGX", 2], ["isk", 2], ["HUF", 2], ["TWD", 2],
])("looks up the exponent of %s", (currency, exponent) => {
  expect(currencyExponent(currency)).toBe(exponent);
});

// The examples on https://docs.stripe.com/currencies#special-cases.
it.each([
  ["5", "UGX", 500], ["5.00", " ugx ", 500], ["5", "ISK", 500], ["-5", "UGX", -500],
  ["10.45", "HUF", 1045], ["800.45", "TWD", 80045],
  ["19.99", "USD", 1999], ["1000", "JPY", 1000], ["1.005", "KWD", 1005],
])("converts %s %s to %i", (amount, currency, minor) => {
  expect(toMinorUnitsFor(amount, currency)).toBe(minor);
});

it.each([["5.50", "UGX"], ["5.005", "ugx"], ["0.01", "ISK"], ["5.5", "JPY"]])(
  "refuses %s %s, a currency that cannot have a fraction",
  (amount, currency) => {
    expect(() => toMinorUnitsFor(amount, currency)).toThrow(MoneyPrecisionError);
    expect(() => toMinorUnitsFor(amount, currency)).toThrow(`${currency.toUpperCase()} cannot have a fraction`);
  },
);
