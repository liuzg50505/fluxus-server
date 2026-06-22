import { ExecutionContext, FluxusError, Injector } from "../../core/fluxus_services";
import { JWTToolkit } from "../../utils/jwt";


export interface Payload {
  authId: string;
  role: string;
  [key: string]: any;
}

export class PayloadInjector extends Injector<Payload> {
  constructor(private jwtSecret: string) {
    super();
  }
  
  evaluate(context: ExecutionContext): Payload {
    const authorization = context.req.headers.authorization;
    if (!authorization) {
      throw new FluxusError(401, {
        success: false,
        error: 'Auth error',
      });
    }
    
    const token = authorization.startsWith("Bearer ") 
      ? authorization.substring(7) 
      : authorization;
    
    const jwtToolkit = new JWTToolkit(this.jwtSecret);
    return jwtToolkit.decodeToken(token);
  }
}
