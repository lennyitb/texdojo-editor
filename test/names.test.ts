import { describe, expect, it } from "vitest";
import { pdfFileName, validSlug } from "../src/shared/names";

describe("pdfFileName", () => {
  it("names the PDF after the friendly name", () => {
    expect(pdfFileName("Lab 8: RC circuits", "lab08")).toBe("Lab 8 - RC circuits.pdf");
    expect(pdfFileName("a/b \\ c?", "x")).toBe("a-b - c.pdf");
    expect(pdfFileName("Résumé", "cv")).toBe("Résumé.pdf");
  });
  it("falls back to the slug", () => {
    expect(pdfFileName("  ...  ", "lab08")).toBe("lab08.pdf");
  });
});

describe("validSlug", () => {
  it("takes short spaceless names", () => {
    expect(validSlug("lab08")).toBe(true);
    expect(validSlug("circuits-hw3")).toBe(true);
    expect(validSlug("Lab 08")).toBe(false);
    expect(validSlug("-x")).toBe(false);
    expect(validSlug("x-")).toBe(false);
    expect(validSlug("")).toBe(false);
  });
});
