import { describe, expect, it } from "vitest";
import { BLOCK_TEMPLATE, compact, parseBlock } from "./metricove";

describe("bloc metricove", () => {
  it("reads the account, the number of posts and the measure", () => {
    expect(parseBlock("compte: @carnadzons\nposts: 12\nmesure: Portée")).toEqual({ account: "@carnadzons", posts: 12, measure: "portée" });
    expect(parseBlock("mesure: likes\nposts: 99")).toEqual({ account: "", posts: 20, measure: "likes" });
    expect(parseBlock("mesure: n'importe quoi\nposts: x\nautre: 1")).toEqual({ account: "", posts: 8, measure: "vues" });
    expect(parseBlock("measure: reach")).toMatchObject({ measure: "portée" });
  });

  it("puts the caret after « compte: » in the template", () => {
    expect(BLOCK_TEMPLATE.slice(0, 21).endsWith("compte: ")).toBe(true);
  });

  it("shortens big numbers", () => {
    expect(compact(undefined)).toBe("–");
    expect(compact(418)).toMatch(/^418$/);
    expect(compact(12_400)).toMatch(/^12,4\s?k$/);
    expect(compact(1_250_000)).toMatch(/^1,3\s?M$|^1,25\s?M$/);
  });
});
