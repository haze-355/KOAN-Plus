import { describe, expect, it } from "vitest";
import { parsePokehanQr } from "./pokehan";

const secret = "JBSWY3DPEHPK3PXP";
const valid = "otpauth://totp/Osaka%20University:demo?secret=" + secret +
  "&issuer=Osaka%20University&algorithm=SHA1&digits=6&period=30";

describe("ぽけはんの登録用QR", () => {
  it("reads the supported transfer format", () => {
    expect(parsePokehanQr(valid)).toEqual({ account: "demo", secret });
  });
  it.each([valid.replace("SHA1","SHA256"), valid.replace("=6","=8"), valid.replace("30","60"),
    valid.replace("issuer=Osaka","issuer=Other"), valid.replace("demo","%FF"), valid.replace("totp","hotp"),
    valid.replace(secret,"AA"), valid + "&secret=" + secret, "123456", "https://example.invalid"])
  ("rejects unsupported or malformed inputs", value => expect(parsePokehanQr(value)).toBeNull());
});
