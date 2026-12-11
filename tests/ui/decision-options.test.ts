// #43 AC1: findOptions finds the options of a question. Run: npx vitest run tests/ui/decision-options.test.ts
import { describe, expect, it } from "vitest";
import { findOptions } from "../../src/ui/decision-options.ts";

describe("findOptions", () => {
  it("AC1 finds A. and - B. lines", () => {
    expect(findOptions("Which?\nA. keep\n- B. drop")).toEqual(["A", "B"]);
  });
  it("AC1 finds **C)** and Option D: forms, case-insensitive, upper-cased", () => {
    expect(findOptions("**C)** third\noption d: fourth")).toEqual(["C", "D"]);
  });
  it("AC1 finds Option X anywhere in a line, unique, in order of appearance", () => {
    expect(findOptions("I prefer Option B over option a.\nOption B again")).toEqual(["B", "A"]);
  });
  it("AC1 returns none for text without options and for an empty text", () => {
    expect(findOptions("Just a question?")).toEqual([]);
    expect(findOptions("")).toEqual([]);
  });
  it("AC13 never acts on markup in the text", () => {
    expect(findOptions("<script>alert(1)</script>\n[x](javascript:alert(1))")).toEqual([]);
  });
});
