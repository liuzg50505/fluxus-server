import { JWTToolkit } from "../../utils/jwt";
import { ValueInjector } from "./ValueInjector";

export class JwtToolInjector extends ValueInjector<JWTToolkit> {
  constructor(jwtSecret: string) {
    super(new JWTToolkit(jwtSecret));
  }
}