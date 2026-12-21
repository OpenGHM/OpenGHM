import { describe, expect, it } from "vitest";
import { canonicalId, decodeSegment } from "@/lib/workspace/route-param";

describe("decodeSegment", () => {
  it("decodes what Next leaves percent-encoded", () => {
    expect(decodeSegment("%20")).toBe(" ");
    expect(decodeSegment("26.10.0-r1")).toBe("26.10.0-r1");
    expect(decodeSegment("a%2Fb")).toBe("a/b");
  });
  it("answers null for invalid encoding", () => {
    expect(decodeSegment("%E0%A4%A")).toBeNull();
    expect(decodeSegment("%")).toBeNull();
  });
});

describe("canonicalId", () => {
  it("lower-cases a UUID and a SHA-256 digest", () => {
    expect(canonicalId("3D8B6756-7E81-4A17-A161-C80FBF2DEFFC")).toBe("3d8b6756-7e81-4a17-a161-c80fbf2deffc");
    expect(canonicalId("79C8E00BA8BCEF36DC0DD39E7209B92975E0E95893CA8D9D6D55343FCF1E389C")).toBe(
      "79c8e00ba8bcef36dc0dd39e7209b92975e0e95893ca8d9d6d55343fcf1e389c"
    );
  });
  it("leaves any other id as it is", () => {
    expect(canonicalId("Not-A-UUID")).toBe("Not-A-UUID");
    expect(canonicalId("26.10.0-R1")).toBe("26.10.0-R1");
  });
});
