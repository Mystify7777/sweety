import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  InvalidAccessTokenError,
  inspectAccessToken,
  signAccessToken,
  verifyAccessToken,
} from "../../src/lib/auth/token.js";
import { JWT_SECRET, signToken } from "../helpers/auth.js";

afterEach(() => {
  vi.useRealTimers();
});

const USER = "3f2b8c1e-9a4d-4e6b-8f0a-1c2d3e4f5a6b";
const decode = (token: string) => jwt.decode(token) as jwt.JwtPayload;

describe("tokens issued by signAccessToken", () => {
  it("carry a random jti, alongside exactly the claims they always had", () => {
    const claims = decode(signAccessToken(USER));

    expect(Object.keys(claims).sort()).toEqual(["exp", "iat", "jti", "sub"]);
    expect(claims.sub).toBe(USER);
    expect(claims.jti).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("are signed with HS256 and last 7 days, as before", () => {
    const token = signAccessToken(USER);
    const { header, payload } = jwt.decode(token, { complete: true }) as {
      header: jwt.JwtHeader;
      payload: jwt.JwtPayload;
    };

    expect(header.alg).toBe("HS256");
    expect((payload.exp as number) - (payload.iat as number)).toBe(7 * 24 * 60 * 60);
  });

  it("are different tokens every time, even for the same user in the same second", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));

    const tokens = Array.from({ length: 20 }, () => signAccessToken(USER));

    // Without a jti these would be byte-for-byte identical, and revoking one
    // would revoke every login made in that second.
    expect(new Set(tokens).size).toBe(20);
    expect(new Set(tokens.map((t) => decode(t).jti)).size).toBe(20);
    expect(new Set(tokens.map((t) => inspectAccessToken(t).tokenId)).size).toBe(20);
  });

  it("still refuse anything but a user UUID", () => {
    expect(() => signAccessToken("not-a-uuid")).toThrow(TypeError);
  });
});

describe("inspectAccessToken", () => {
  it("returns the user, a stable token identity, and the moment the token expires", () => {
    const token = signAccessToken(USER);
    const claims = decode(token);

    const details = inspectAccessToken(token);

    expect(details).toEqual({
      userId: USER,
      tokenId: `jti:${claims.jti}`,
      expiresAt: new Date((claims.exp as number) * 1000),
    });
    expect(inspectAccessToken(token)).toEqual(details); // deterministic
  });

  it("identifies a token by its jti, so the identity is the same however it is presented", () => {
    const jti = randomUUID();
    const token = signToken({ sub: USER }, { jwtid: jti });

    expect(inspectAccessToken(token).tokenId).toBe(`jti:${jti}`);
  });

  it("never puts the secret, the user or the token text into the identity", () => {
    const token = signAccessToken(USER);

    const { tokenId } = inspectAccessToken(token);

    expect(tokenId).not.toContain(JWT_SECRET);
    expect(tokenId).not.toContain(USER);
    expect(tokenId).not.toContain(token);
  });

  describe("tokens issued before jti existed", () => {
    it("are identified by a digest of their signature", () => {
      const legacy = signToken({ sub: USER });
      expect(decode(legacy).jti).toBeUndefined();

      const { tokenId } = inspectAccessToken(legacy);

      expect(tokenId).toMatch(/^sig:[0-9a-f]{64}$/);
      expect(inspectAccessToken(legacy).tokenId).toBe(tokenId);
    });

    it("get a different identity for a different token, even with identical claims but a later iat", () => {
      const a = signToken({ sub: USER, iat: 1_800_000_000 }, { expiresIn: "1h" });
      const b = signToken({ sub: USER, iat: 1_800_000_001 }, { expiresIn: "1h" });

      expect(inspectAccessToken(a).tokenId).not.toBe(inspectAccessToken(b).tokenId);
    });

    it.each([
      ["an empty jti", ""],
      ["a numeric jti", 12345],
      ["a jti that is far too long", "x".repeat(101)],
    ])("fall back to the signature digest for %s, rather than store it", (_label, jti) => {
      const token = signToken({ sub: USER, jti });

      expect(inspectAccessToken(token).tokenId).toMatch(/^sig:[0-9a-f]{64}$/);
    });

    it("accept a jti at the length limit", () => {
      const jti = "x".repeat(100);

      expect(inspectAccessToken(signToken({ sub: USER, jti })).tokenId).toBe(`jti:${jti}`);
    });
  });

  describe("expiry", () => {
    it("reports the token's own exp, to the second", () => {
      const token = jwt.sign({ sub: USER, exp: 1_900_000_000 }, JWT_SECRET, { algorithm: "HS256" });

      expect(inspectAccessToken(token).expiresAt).toEqual(new Date(1_900_000_000_000));
    });

    it("rejects a token without exp", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
      const token = jwt.sign({ sub: USER }, JWT_SECRET, { algorithm: "HS256" }); // no expiresIn

      expect(() => inspectAccessToken(token)).toThrow(InvalidAccessTokenError);
      expect(() => verifyAccessToken(token)).toThrow(InvalidAccessTokenError);
    });
  });
});

describe("verification rules are unchanged", () => {
  const invalid: Array<[string, () => string]> = [
    ["an expired token", () => signToken({ sub: USER }, { expiresIn: -60 })],
    ["a token signed with another secret", () => signToken({ sub: USER }, {}, "y".repeat(40))],
    ["a token without a subject", () => signToken({})],
    ["a token whose subject is not a UUID", () => signToken({ sub: "admin" })],
    ["a signature-less (alg: none) token", () => {
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: USER })}.`;
    }],
    ["an HS512 token signed with the right secret", () => signToken({ sub: USER }, { algorithm: "HS512" })],
    ["a malformed token", () => "not.a.jwt"],
    ["an empty string", () => ""],
  ];

  it.each(invalid)("inspectAccessToken and verifyAccessToken both reject %s", (_label, make) => {
    const token = make();

    expect(() => inspectAccessToken(token)).toThrow(InvalidAccessTokenError);
    expect(() => verifyAccessToken(token)).toThrow(InvalidAccessTokenError);
  });

  it("rejects an expired token even when its jti would otherwise be fine", () => {
    const token = signToken({ sub: USER }, { expiresIn: -60, jwtid: randomUUID() });

    expect(() => inspectAccessToken(token)).toThrow(InvalidAccessTokenError);
  });

  it("verifyAccessToken still returns exactly { userId }", () => {
    expect(verifyAccessToken(signAccessToken(USER))).toEqual({ userId: USER });
    expect(verifyAccessToken(signToken({ sub: USER }))).toEqual({ userId: USER });
  });

  it("gives a generic message that reveals nothing about why a token failed", () => {
    for (const [, make] of invalid) {
      try {
        inspectAccessToken(make());
      } catch (error) {
        expect((error as Error).message).toBe("Invalid or expired access token.");
      }
    }
  });
});
