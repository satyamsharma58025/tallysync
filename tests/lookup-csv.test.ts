import { describe, expect, it } from "vitest";
import { LookupCsvError, parseLookupCsv } from "../src/connectors/lookup-csv";

describe("lookup CSV import", () => {
  it("parses quoted values, escaped quotes, CRLF and embedded newlines", () => {
    expect(parseLookupCsv(
      'key,value\r\nalpha,one\r\n"north,west","She said ""yes"""\r\nmulti,"line one\nline two"\r\n',
    )).toEqual([
      { key: "alpha", value: "one" },
      { key: "north,west", value: 'She said "yes"' },
      { key: "multi", value: "line one\nline two" },
    ]);
  });

  it("accepts a UTF-8 BOM, normalized headers and blank rows", () => {
    expect(parseLookupCsv("\uFEFF Key , Value \r\n\r\nvendor-1,office\n\n"))
      .toEqual([{ key: "vendor-1", value: "office" }]);
  });

  it("rejects malformed, duplicate, empty and oversized entries", () => {
    expect(() => parseLookupCsv("key,value\n")).toThrow(LookupCsvError);
    expect(() => parseLookupCsv("key,value\none,1\none,2")).toThrow("duplicate key");
    expect(() => parseLookupCsv("key,value\none,1,extra")).toThrow("exactly two columns");
    expect(() => parseLookupCsv('key,value\none,"unterminated')).toThrow("unterminated");
    expect(() => parseLookupCsv("key,value\n,missing-key")).toThrow("empty or oversized key");
    expect(() => parseLookupCsv('key,value\none,un"escaped')).toThrow("quotes must surround");
    expect(() => parseLookupCsv("key,value\none,bad\u0000value")).toThrow("null character");
    expect(() => parseLookupCsv(`key,value\none,${"x".repeat(10_001)}`)).toThrow("oversized value");
  });
});
