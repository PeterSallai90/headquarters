// #43 AC1: findOptions finds the options of a question. Run: npx vitest run tests/ui/decision-options.test.ts
import { describe, expect, it } from "vitest";
import { findOptions } from "../../src/ui/decision-options.ts";

describe("findOptions", () => {
  it("AC1 finds A. and - B. lines", () => {
    expect(findOptions("Which?\nA. keep\n- B. drop")).toEqual(["A", "B"]);
  });
  // #57 criterion 4 wins over #43: options need at least two consecutive letters starting at a.
  it("AC1 finds **A)** and Option B: forms, case-insensitive, upper-cased", () => {
    expect(findOptions("**A)** first\noption b: second")).toEqual(["A", "B"]);
    expect(findOptions("**C)** third\noption d: fourth")).toEqual([]);
  });
  it("AC1 finds Option X anywhere in a line, unique, sorted (a, b, ...)", () => {
    expect(findOptions("I prefer Option B over option a.\nOption B again")).toEqual(["A", "B"]);
  });
  it("AC1 returns none for text without options and for an empty text", () => {
    expect(findOptions("Just a question?")).toEqual([]);
    expect(findOptions("")).toEqual([]);
  });
  it("AC13 never acts on markup in the text", () => {
    expect(findOptions("<script>alert(1)</script>\n[x](javascript:alert(1))")).toEqual([]);
  });
});
