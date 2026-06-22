import * as mongodb from "mongodb";
import { Db, ObjectId } from "mongodb";
import { Readable } from "stream";
const sharp = require("sharp");

export type GridFsUploadInfo = {
  success: boolean;
  fid?: string;
  filename?: string;
  length?: number;
};

export type GridFsDownloadResult = {
  success: boolean;
  fid?: string;
  filename?: string;
  length?: number;
  stream?: mongodb.GridFSBucketReadStream;
};

export class GridFSManager {
  private bucketMap: Record<string, mongodb.GridFSBucket> = {};
  private mongodbUrl: string = "";
  private client: mongodb.MongoClient | null = null;
  private db: mongodb.Db | null = null;
  // 提升效率：允许有限并发下载（默认 4），并匹配连接池大小
  private connectionPoolSize: number = 20;
  private downloadConcurrentLimit: number = 18;
  private downloadInFlight: number = 0;
  private downloadWaiters: Array<() => void> = [];

  constructor() {}

  connectMongodb(url: string) {
    this.mongodbUrl = url;
    this.client = new mongodb.MongoClient(this.mongodbUrl,{
      // 使用小型连接池提升并发能力（可调整）
      maxPoolSize: this.connectionPoolSize,
      minPoolSize: 1,
      maxIdleTimeMS: 0,
      directConnection: true,
    });
    this.client.connect().then(()=>{
      if(this.client) {
        this.db = this.client.db();
      }
    })
  }

  // 可选：外部可根据需要调整并发和连接池
  setConcurrency(options: { poolSize?: number; downloadLimit?: number }) {
    if (options.poolSize && options.poolSize > 0) {
      this.connectionPoolSize = options.poolSize;
    }
    if (options.downloadLimit && options.downloadLimit > 0) {
      this.downloadConcurrentLimit = options.downloadLimit;
    }
  }

  disconnect() {
    if (this.client) {
      this.client.close();
    }
  }

  private getBucket(bucketName: string): mongodb.GridFSBucket {
    if (bucketName in this.bucketMap) {
      return this.bucketMap[bucketName];
    }
    const bucket = new mongodb.GridFSBucket(<Db>this.db, {
      bucketName: bucketName,
    });
    this.bucketMap[bucketName] = bucket;
    return bucket;
  }

  openUploadStream(
    filename: string,
    bucketName: string,
    metadata: any,
  ): mongodb.GridFSBucketWriteStream {
    const bucket = this.getBucket(bucketName);
    return bucket.openUploadStream(filename, {
      metadata: metadata,
    });
  }

  async downloadFromGridFs(
    fid: string,
    bucketName: string,
  ): Promise<GridFsDownloadResult> {
    // 获取并发下载槽位，提升吞吐，同时保证资源可控
    const release = await this.acquireDownloadSlot();

    const bucket = this.getBucket(bucketName);
    const flist = await bucket.find({ _id: new ObjectId(fid) }).toArray();
    if (flist.length > 0) {
      let objId = new ObjectId(fid);
      const bucketStream = bucket.openDownloadStream(objId);

      let released = false;
      const safeRelease = () => {
        if (!released) {
          released = true;
          release();
        }
      };

      bucketStream
        .on("close", () => {
          safeRelease();
        })
        .on("error", (err: unknown) => {
          try { bucketStream.destroy(); } catch {}
          safeRelease();
        });

      return {
        success: true,
        fid: fid,
        filename: flist[0].filename,
        length: flist[0].length,
        stream: bucketStream,
      };
    }
    // 未找到文件，立即释放槽位
    release();
    return {
      success: false,
    };
  }

  async uploadToGridFs(
    input: Readable,
    filename: string,
    bucketName: string,
    metadata: any = { refCount: 0 },
  ): Promise<GridFsUploadInfo> {
    let uploadStream = this.openUploadStream(filename, bucketName, metadata);
    return await new Promise((resolve) =>
      input
        .pipe(uploadStream)
        .on("finish", () =>
          resolve({
            success: true,
            fid: uploadStream.id.toString(),
            length: uploadStream.length,
          }),
        )
        .on("error", () => resolve({ success: false })),
    );
  }

  async updateRefCount(
    bucketName: string,
    fid: string,
    increase: number = 1,
  ): Promise<boolean> {
    if (!this.db) {
      return false;
    }
    const r = await this.db.collection(`${bucketName}.files`).updateOne(
      {
        _id: new ObjectId(fid),
      },
      {
        $inc: { "metadata.refCount": increase },
      },
    );
    return r.matchedCount > 0;
  }

  async createThumbImage(
    bucketName: string,
    fid: string,
    width: number,
    height: number,
  ): Promise<string> {
    if (!this.db) {
      return "";
    }
    const ratio = width / height;
    const bucket = this.getBucket(bucketName);
    const origin = await this.db.collection(`${bucketName}.files`).findOne({
      _id: new ObjectId(fid),
    });
    if (origin) {
      const originRatio = origin.metadata.width / origin.metadata.height;
      const widthFirst = originRatio >= ratio;
      const value = widthFirst ? width : height;
      const originValue = widthFirst
        ? origin.metadata.width
        : origin.metadata.height;
      const scale = value / originValue;

      const targetWidth = Math.floor(origin.metadata.width * scale);
      const targetHeight = Math.floor(origin.metadata.height * scale);

      const originStream = bucket.openDownloadStream(new ObjectId(fid));
      const outputStream = this.openUploadStream(origin.filename, bucketName, {
        width: targetWidth,
        height: targetHeight,
        format: origin.metadata.format,
        type: "thumb",
        originFid: origin._id.toString(),
      });

      return await new Promise((resolve) =>
        originStream
          .pipe(sharp().resize({ width: targetWidth, height: targetHeight }))
          .pipe(outputStream)
          .on("finish", () => resolve(outputStream.id.toString()))
          .on("error", () => resolve("")),
      );
    }
    return "";
  }

  async queryThumbImage(
    bucketName: string,
    fid: string,
    width: number,
    height: number,
  ): Promise<string> {
    if (!this.db) {
      return "";
    }
    const thumbRatioThresh = 1.5;
    if (height <= 0 || width <= 0) return "";
    const ratio = width / height;
    const origin = await this.db.collection(`${bucketName}.files`).findOne({
      _id: new ObjectId(fid),
    });
    if (origin) {
      const originRatio = origin.metadata.width / origin.metadata.height;
      const widthFirst = originRatio >= ratio;
      const value = widthFirst ? width : height;
      const originValue = widthFirst
        ? origin.metadata.width
        : origin.metadata.height;
      if (originValue / thumbRatioThresh <= value) {
        return fid;
      }
      const thumbList = await this.db
        .collection(`${bucketName}.files`)
        .find({
          "metadata.type": "thumb",
          "metadata.originFid": fid,
        })
        .toArray();
      const thumbValues = thumbList.map((d: any) =>
        widthFirst ? d.metadata.width : d.metadata.height,
      );
      let targetIdx = -1;
      for (let i = 0; i < thumbValues.length; i++) {
        if (
          thumbValues[i] <= value * thumbRatioThresh &&
          thumbValues[i] >= value
        ) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx != -1) {
        return thumbList[targetIdx]._id.toString();
      }
      return await this.createThumbImage(bucketName, fid, width, height);
    }
    return "";
  }

  async deleteFromGridFs(
    fid: string,
    bucketName: string,
  ): Promise<boolean> {
    try {
      const bucket = this.getBucket(bucketName);
      
      // 删除文件
      await bucket.delete(new ObjectId(fid));
      
      // 删除相关的chunks（GridFS会自动处理，但显式调用确保清理）
      await this.db?.collection(`${bucketName}.chunks`).deleteMany({ 
        files_id: new ObjectId(fid) 
      });
      
      return true;
    } catch (error) {
      console.error(`删除GridFS文件失败 (fid: ${fid}, bucket: ${bucketName}):`, error);
      return false;
    }
  }

  // 获取下载槽位：限制并发到 downloadConcurrentLimit
  private async acquireDownloadSlot(): Promise<() => void> {
    if (this.downloadInFlight < this.downloadConcurrentLimit) {
      this.downloadInFlight++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.downloadInFlight--;
        const next = this.downloadWaiters.shift();
        if (next) next();
      };
    }
    await new Promise<void>((resolve) => this.downloadWaiters.push(resolve));
    this.downloadInFlight++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.downloadInFlight--;
      const next = this.downloadWaiters.shift();
      if (next) next();
    };
  }
}
