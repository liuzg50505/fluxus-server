export interface FluxusMultipartLimitsOptions {
  fieldNameSize?: number;
  fieldSize?: number;
  fields?: number;
  fileSize?: number;
  files?: number;
  headerPairs?: number;
}

export interface FluxusCorsOptions {
  allowOrigin?: string;
  allowMethods?: string;
  allowHeaders?: string;
  exposeHeaders?: string;
}

export interface FluxusServerOptions {
  multipartLimits?: FluxusMultipartLimitsOptions;
  cors?: FluxusCorsOptions;
}
