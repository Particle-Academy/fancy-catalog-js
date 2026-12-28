import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { stripeMetadata } from "../src/stripe-metadata.js";

/** The PHP and Python packages run this same file, so all three send the same text. */
const cases = JSON.parse(
  readFileSync(new URL("./fixtures/stripe-metadata-strings.json", import.meta.url), "utf8"),
) as { name: string; value: unknown; text: string }[];

it.each(cases)("writes $name as the shared text", ({ value, text }) => {
  expect(stripeMetadata({ key: value }, {})).toEqual({ key: text });
});
