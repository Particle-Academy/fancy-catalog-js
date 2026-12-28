import { expect, it } from "vitest";
import { withoutTrailingZeros } from "../src/stripe-catalog-sync.js";

/** What it did before, and still has to do. */
const before = (value: string) =>
  value.includes(".") ? value.replace(/0+$/, "").replace(/[.]$/, "") : value;

it.each([
  ["1.500", "1.5"],
  ["2.000", "2"],
  ["100", "100"],
  ["100.0", "100"],
  ["0.0", "0"],
  ["0.05", "0.05"],
  ["10.010", "10.01"],
  ["-1.50", "-1.5"],
  ["5.", "5"],
  [".50", ".5"],
  [".0", ""],
  [".", ""],
  ["1..0", "1."],
  ["1.0\n", "1.0\n"],
  ["1.0e10", "1.0e1"],
  ["0", "0"],
  ["", ""],
  ["inf", "inf"],
])("trims %j to %j, as before", (value, trimmed) => {
  expect(withoutTrailingZeros(value)).toBe(trimmed);
  expect(before(value)).toBe(trimmed);
});

it("reads a long run of zeros once", { timeout: 120_000 }, () => {
  const zeros = "0".repeat(200_000);
  const start = performance.now();

  expect(withoutTrailingZeros(`0.${zeros}1`) === `0.${zeros}1`).toBe(true);
  expect(withoutTrailingZeros(`1.${zeros}`)).toBe("1");

  // A few milliseconds for one pass. The regular expression takes many seconds.
  expect(performance.now() - start).toBeLessThan(1_000);
});
