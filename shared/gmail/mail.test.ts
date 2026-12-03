import { expect, test } from "vitest";
import { arrivalTime, htmlToText, senderAddress, senderDomain } from "./mail";

test("an HTML mail becomes readable text with its amounts intact", () => {
  const html = `<html><head><style>.x{color:red}</style><title>Receipt</title></head><body>
    <!-- header -->
    <table><tr><td>Order Total:</td><td>&#8377;1,249.00</td></tr></table>
    <p>Paid with Visa &bull;&bull;&bull;&bull; 4521<br>Thanks &amp; see you soon</p>
    <script>track()</script>
    <div>Delivered to&nbsp;Home</div></body></html>`;
  const text = htmlToText(html);
  expect(text).not.toMatch(/<|color:red|track\(\)|Receipt/);
  expect(text).toContain("Order Total: ₹1,249.00");
  expect(text).toContain("Paid with Visa •••• 4521\nThanks & see you soon");
  expect(text).toContain("Delivered to Home");
});

test("unknown entities are left alone and blank lines are collapsed", () => {
  expect(htmlToText("a&zzz;b<p></p><p></p><p>c</p>")).toBe("a&zzz;b\n\nc");
});

test("the sender is the address in the brackets, never one written into the display name", () => {
  const spoof = '"alerts@hdfcbank.net" <mallory@evil.example>';
  expect(senderDomain(spoof)).toBe("evil.example");
  expect(senderAddress(spoof)).toBe("mallory@evil.example");
  expect(senderDomain("HDFC Bank <Alerts@HDFCBank.net>")).toBe("hdfcbank.net");
  expect(senderAddress("alerts@hdfcbank.net")).toBe("alerts@hdfcbank.net");
});

test("a payment takes the time its mail arrived, in Indian time, only when the mail arrived that day", () => {
  expect(arrivalTime("2026-10-18", Date.parse("2026-10-18T10:00:00Z"))).toBe("15:30");
  // past midnight in India: the next day there, though still the 18th in UTC
  expect(arrivalTime("2026-10-19", Date.parse("2026-10-18T18:35:00Z"))).toBe("00:05");
  expect(arrivalTime("2026-10-18", Date.parse("2026-10-18T18:35:00Z"))).toBeUndefined();
});
