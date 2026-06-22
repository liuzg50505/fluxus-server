import { ExecutionContext, FluxusError, Injector } from "../../core/fluxus_services";
import { Readable } from "stream";
import { pipeline } from "node:stream/promises";
import {JWTToolkit} from '../../utils/jwt'

export interface ServerToolContext {
  sendJson(obj: any, statusCode?: number, headers?: Record<string, any>): any;
  sendStream(
    readable: Readable,
    downloadFilename: string,
    streamType: string,
    length: number,
    headers?: Record<string, string>
  ): Promise<any>;
  uploadFile(): Promise<FileItem>;
  error(obj: any): never;
}

export interface FileItem {
  filename: string;
  fileStream: Readable;
}


export class ServerToolsInjector extends Injector<ServerToolContext> {
  constructor() {
    super()
  }

  evaluate(context: ExecutionContext): ServerToolContext {
    return {
      sendJson: (obj: any, statusCode: number = 200, headers: Record<string, any> = {}) => {
        let res = context.res;
        for (const key in headers) {
          res = res.header(key, headers[key]);
        }
        return res.code(statusCode).send(obj);
      },
      
      sendStream: async (
        readable: Readable,
        downloadFilename: string,
        streamType: string,
        length: number,
        headers: Record<string, string> = {}
      ) => {
        const res = context.res;
        const contentType = streamType || "application/octet-stream";

        res.hijack();
        for (const key in headers) {
          res.raw.setHeader(key, headers[key]);
        }
        if (!headers["Content-Disposition"]) {
          res.raw.setHeader(
            "Content-Disposition",
            "attachment; filename=" + encodeURI(downloadFilename)
          );
        }
        res.raw.setHeader("Content-Type", contentType);
        res.raw.setHeader("X-Content-Type-Options", "nosniff");
        if (length !== -1) {
          res.raw.setHeader("Content-Length", String(length));
        }
        res.code(200);
        await pipeline(readable, res.raw);
        return res;
      },
      
      uploadFile: async (): Promise<FileItem> => {
        const files = await (context.req as any).saveRequestFiles();
        if (files.length > 0) {
          const file = files[0];
          const fs = require('fs');
          return {
            filename: file.filename,
            fileStream: fs.createReadStream(file.filepath),
          };
        }
        throw new Error("No file found in request");
      },

      error: (obj: any) => {
        throw new FluxusError(403, obj);
      },
    };
  }
}
