import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bankLogoUrl, bankSlug } from "./banks";

describe("bankSlug", () => {
  it.each([
    ["Axis Bank", "utib"], ["SBI Savings", "sbin"], ["State Bank of India", "sbin"], ["Bank of India", "bkid"],
    ["HDFC Millennia", "hdfc"], ["ICICI Amazon Pay", "icic"], ["HSBC Cashback", "hsbc"], ["Kotak 811", "kkbk"],
    ["South Indian Bank", "sibl"], ["Indian Bank", "idib"], ["Indian Overseas Bank", "ioba"], ["J&K Bank", "jaka"],
    ["Punjab & Sind Bank", "psib"], ["IDFC FIRST Wealth", "idfb"], ["Yes Bank", "yesb"], ["Central Bank of India", "cbin"],
    ["GPay", "gpay"], ["Google Pay UPI", "gpay"], ["G Pay", "gpay"], ["PhonePe", "phonepe"], ["Phone Pe UPI", "phonepe"], ["Paytm UPI", "pytm"],
    ["BHIM UPI", "bhim"], ["Amazon Pay UPI", "amazonpay"], ["CRED", "cred"], ["CRED UPI", "cred"], ["ICICI Amazon Pay", "icic"],
  ])("%s → %s", (name, slug) => expect(bankSlug(name)).toBe(slug));

  it("matches whole words only, and nothing for names that are not banks", () => {
    expect(bankSlug("Cash")).toBeUndefined();
    expect(bankSlug("Taxis")).toBeUndefined();
    expect(bankSlug("Yes")).toBeUndefined();
    expect(bankSlug("Credit card")).toBeUndefined();
    expect(bankSlug(undefined, "")).toBeUndefined();
  });

  it("takes the first name that matches: a card's bank before its own name", () => {
    expect(bankSlug("HDFC Bank", "Axis Neo")).toBe("hdfc");
    expect(bankSlug(undefined, "Axis Neo")).toBe("utib");
  });

  it("every slug it can return has a logo file", () => {
    const names = ["sbi", "south indian bank", "iob", "central bank", "union bank", "bank of america", "bank of maharashtra", "boi", "indian bank", "baroda", "pnb", "punjab and sind", "canara", "uco", "hdfc", "icici", "axis", "kotak", "yes bank", "indusind", "idfc", "idbi", "rbl", "federal", "bandhan", "cub", "csb", "dcb", "dhanlaxmi", "jk bank", "karnataka bank", "kvb", "tmb", "au bank", "equitas", "esaf", "ujjivan", "jana bank", "suryoday", "utkarsh", "slice", "capital bank", "unity bank", "shivalik", "airtel", "fino", "ippb", "jio", "paytm", "hsbc", "scb", "citi", "dbs", "deutsche", "barclays", "sbm", "gpay", "phonepe", "bhim", "amazon pay", "cred"];
    for (const n of names) {
      const slug = bankSlug(n);
      expect(slug, n).toBeDefined();
      expect(existsSync(`public${bankLogoUrl(slug!)}`), n).toBe(true);
    }
  });
});
