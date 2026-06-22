import * as jwt from "jsonwebtoken";

export class JWTToolkit {
  constructor(private readonly jwtSecret: string) {}

  signToken(payload: any, expiresInSeconds: number = 24 * 3600): string {
    return jwt.sign(payload, this.jwtSecret, {
      expiresIn: expiresInSeconds,
    });
  }

  verifyPayload(token: string): boolean {
    try {
      jwt.verify(token, this.jwtSecret);
      return true;
    } catch (e) {
      return false;
    }
  }

  decodeToken(token: string): any {
    try {
      return jwt.verify(token, this.jwtSecret);
    } catch (e) {}
    return null;
  }
}