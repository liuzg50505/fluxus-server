import { z } from "zod";
import { fluxus_service } from "../../core/fluxus_services";
import { GridFSInjector } from "../injectors/GridFSInjector";
import { ServerToolsInjector } from "../injectors/ServerToolsInjector";

// 根据文件扩展名获取 Content-Type
function getContentTypeByExtension(filename: string): string {
  const ext = filename.toLowerCase().split('.').pop() || '';
  
  const mimeTypes: Record<string, string> = {
    // 图片格式
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'png': 'image/png',
    'gif': 'image/gif',
    'webp': 'image/webp',
    'bmp': 'image/bmp',
    'svg': 'image/svg+xml',
    'ico': 'image/x-icon',
    
    // 文档格式
    'pdf': 'application/pdf',
    'doc': 'application/msword',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'ppt': 'application/vnd.ms-powerpoint',
    'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    
    // 音频格式
    'mp3': 'audio/mpeg',
    'wav': 'audio/wav',
    'ogg': 'audio/ogg',
    'aac': 'audio/aac',
    
    // 视频格式
    'mp4': 'video/mp4',
    'avi': 'video/x-msvideo',
    'mov': 'video/quicktime',
    'wmv': 'video/x-ms-wmv',
    'flv': 'video/x-flv',
    'webm': 'video/webm',
    
    // 文本格式
    'txt': 'text/plain',
    'html': 'text/html',
    'css': 'text/css',
    'js': 'text/javascript',
    'json': 'application/json',
    'xml': 'text/xml',
    
    // 压缩格式
    'zip': 'application/zip',
    'rar': 'application/x-rar-compressed',
    '7z': 'application/x-7z-compressed',
    'tar': 'application/x-tar',
    'gz': 'application/gzip',
  };
  
  return mimeTypes[ext] || 'application/octet-stream';
}

// 生成唯一文件名
function createUniqueFilename(originalname: string): string {
  const timestamp = Date.now();
  const randomStr = Math.random().toString(36).substring(2, 12);
  const ext = originalname.includes(".")
    ? originalname.substring(originalname.lastIndexOf("."))
    : "";
  const nameWithoutExt = originalname.includes(".")
    ? originalname.substring(0, originalname.lastIndexOf("."))
    : originalname;
  return `${nameWithoutExt}_${timestamp}_${randomStr}${ext}`;
}

// 生成Windows风格的重命名
async function generateWindowsStyleName(
  originalname: string,
  folderId: string | null,
  db: any
): Promise<string> {
  let counter = 1;
  let newName = originalname;
  
  while (true) {
    const existingFile = await db.UploadFile.findOne({
      originalname: newName,
      folder: folderId,
    });
    
    if (!existingFile) {
      return newName;
    }
    
    const nameWithoutExt = originalname.includes(".")
      ? originalname.substring(0, originalname.lastIndexOf("."))
      : originalname;
    const ext = originalname.includes(".")
      ? originalname.substring(originalname.lastIndexOf("."))
      : "";
    
    newName = `${nameWithoutExt} (${counter})${ext}`;
    counter++;
  }
}

// GridFS服务配置接口
export interface GridFSServiceConfig {
  uploadBucket: string;
  appBucket: string;
  maxFileSize?: number;
  allowedFileTypes?: string[];
  enablePreview?: boolean;
  enableAppStorage?: boolean;
}

export function buildGridFsFunc(
  db: any, 
  gridFSInjector: GridFSInjector,
  serverToolsInjector: ServerToolsInjector,
  config: GridFSServiceConfig
) {
  return [
    // 文件上传
    fluxus_service("/admin/resource/uploadFile")
      .injector({
        _gridFS: gridFSInjector,
        _serverTools: serverToolsInjector
      })
      .args({
        folderId: z.string().nullable(),
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req) => {
        try {
          const { folderId } = req;
          const gridFSManager = req._gridFS;
          const serverTools = req._serverTools;
          const { uploadBucket, maxFileSize, allowedFileTypes } = config;
          
          // 获取上传的文件
          const fileItem = await serverTools.uploadFile();
          
          if (!fileItem || !fileItem.filename) {
            return {
              success: false,
              message: "没有上传文件",
            };
          }

          // 文件大小检查
          if (maxFileSize && fileItem.fileStream.readableLength > maxFileSize) {
            return {
              success: false,
              message: `文件大小超过限制 (${maxFileSize} bytes)`,
            };
          }

          // 文件类型检查
          if (allowedFileTypes && allowedFileTypes.length > 0) {
            const fileExt = fileItem.filename.includes(".") 
              ? fileItem.filename.substring(fileItem.filename.lastIndexOf(".")).toLowerCase()
              : "";
            if (!allowedFileTypes.includes(fileExt)) {
              return {
                success: false,
                message: `不支持的文件类型，允许的类型: ${allowedFileTypes.join(", ")}`,
              };
            }
          }

          // 获取目标文件夹
          let folder = null;
          if (folderId && folderId.trim() !== "") {
            folder = await db.UploadFolder.findById(folderId);
            if (!folder) {
              return {
                success: false,
                message: "目标文件夹不存在",
              };
            }
          }

          // 检查并处理同名文件
          const originalname = await generateWindowsStyleName(
            fileItem.filename,
            folder ? folder._id.toString() : null,
            db
          );

          // 创建唯一的存储文件名
          const filename = createUniqueFilename(originalname);

          // 上传到GridFS
          const uploadResult = await gridFSManager.uploadToGridFs(
            fileItem.fileStream,
            filename,
            uploadBucket,
            {
              originalname,
              folderId: folder ? folder._id : null,
            },
          );

          if (!uploadResult.success) {
            return {
              success: false,
              message: "文件上传失败",
            };
          }

          // 创建文件记录
          const fileData = {
            originalname,
            filename,
            gridFsId: uploadResult.fid,
            size: uploadResult.length || 0,
            folder: folder ? folder._id : null,
            path: folder ? folder.path : "/",
            createdBy: null, // TODO: 从JWT token获取用户ID
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          
          const file = new db.UploadFile(fileData);
          await file.save();

          return {
            success: true,
            message: "文件上传成功",
            data: {
              _id: file._id,
              originalname: file.originalname,
              filename: file.filename,
              gridFsId: file.gridFsId,
              size: file.size,
              folder: file.folder,
              path: file.path,
              createdBy: file.createdBy,
              createdAt: file.createdAt,
              updatedAt: file.updatedAt,
            },
          };
        } catch (error) {
          console.error("文件上传失败:", error);
          return {
            success: false,
            message: "文件上传失败",
          };
        }
      }),

    // 文件下载
    fluxus_service("/admin/resource/downloadFile")
      .methods(['GET'])
      .injector({_gridFS: gridFSInjector, _serverTools: serverToolsInjector})
      .args({
        fileId: z.string()
      })
      .func(async (req: any) => {
        try {
          const { fileId } = req;
          const gridFSManager = req._gridFS;
          const serverTools = req._serverTools;
          const { uploadBucket } = config;

          // 获取文件记录
          const file = await db.UploadFile.findById(fileId);

          if (!file) {
            return {
              success: false,
              message: "文件不存在",
            };
          }

          // 从GridFS获取文件流
          const downloadResult = await gridFSManager.downloadFromGridFs(
            file.gridFsId,
            uploadBucket,
          );

          if (!downloadResult.success || !downloadResult.stream) {
            return {
              success: false,
              message: "文件内容获取失败",
            };
          }

          // 根据文件扩展名获取正确的 Content-Type
          const contentType = getContentTypeByExtension(file.originalname);
          return serverTools.sendStream(
            downloadResult.stream,
            file.originalname,
            contentType,
            downloadResult.length || file.size || -1,
          );
        } catch (error) {
          console.error("文件下载失败:", error);
          return {
            success: false,
            message: "文件下载失败",
          };
        }
      }),

    // 获取文件列表
    fluxus_service("/admin/resource/getFiles")
      .injector({_gridFS: gridFSInjector})
      .args({
        folderId: z.string().nullable(),
        page: z.number().optional().default(1),
        pageSize: z.number().optional().default(20),
        keyword: z.string().nullable(),
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          const { folderId, page = 1, pageSize = 20, keyword } = req;
          
          const pageNum = page as number;
          const pageSizeNum = pageSize as number;
          const skip = (pageNum - 1) * pageSizeNum;
          
          // 构建查询条件
          let query: any = {};

          if (folderId) {
            query.folder = folderId;
          } else {
            // 如果没有指定文件夹，查找根文件夹
            const rootFolder = await db.UploadFolder.findOne({
              path: "/",
              parent: null,
            });
            query.folder = rootFolder ? rootFolder._id : null;
          }

          if (keyword && keyword.trim() !== "") {
            query.originalname = { $regex: keyword, $options: "i" };
          }
          
          // 查询文件
          const files = await db.UploadFile.find(query)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(pageSizeNum);
            
          const total = await db.UploadFile.countDocuments(query);
          
          return {
            success: true,
            message: "获取文件列表成功",
            data: {
              list: files.map((file: any) => ({
                _id: file._id,
                originalname: file.originalname,
                filename: file.filename,
                gridFsId: file.gridFsId,
                size: file.size,
                folder: file.folder,
                path: file.path,
                createdBy: file.createdBy,
                createdAt: file.createdAt,
                updatedAt: file.updatedAt,
              })),
              pagination: {
                total,
                page: pageNum,
                pageSize: pageSizeNum,
                totalPages: Math.ceil(total / pageSizeNum)
              }
            }
          };
        } catch (error) {
          console.error("获取文件列表失败:", error);
          return {
            success: false,
            message: "获取文件列表失败",
          };
        }
      }),

    // 删除文件
    fluxus_service("/admin/resource/deleteFile")
      .injector({_gridFS: gridFSInjector})
      .args({
        fileId: z.string()
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string()
      }))
      .func(async (req: any) => {
        try {
          const { fileId } = req;
          const gridFSManager = req._gridFS;
          const { uploadBucket } = config;

          // 获取文件记录
          const file = await db.UploadFile.findById(fileId);

          if (!file) {
            return {
              success: false,
              message: "文件不存在",
            };
          }

          // 从GridFS删除文件
          // 注意：GridFSManager 需要支持删除功能
          // 这里假设有 deleteFromGridFs 方法
          try {
            await gridFSManager.deleteFromGridFs(file.gridFsId, uploadBucket);
          } catch (error) {
            console.error("删除GridFS文件失败:", error);
            // 即使GridFS删除失败，也继续删除数据库记录
          }

          // 删除数据库记录
          await db.UploadFile.findByIdAndDelete(fileId);

          return {
            success: true,
            message: "文件删除成功",
          };
        } catch (error) {
          console.error("文件删除失败:", error);
          return {
            success: false,
            message: "文件删除失败",
          };
        }
      }),

    // 获取文件夹列表
    fluxus_service("/admin/resource/getFolders")
      .injector({_gridFS: gridFSInjector})
      .args({
        parentId: z.string().nullable(),
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          const { parentId } = req;
          
          // 构建查询条件
          let query: any = {};
          
          if (parentId && parentId.trim() !== "") {
            query.parent = parentId;
          } else {
            // 如果没有指定父文件夹，查找根文件夹
            query.parent = null;
          }
          
          // 查询文件夹
          const folders = await db.UploadFolder.find(query)
            .sort({ createdAt: -1 });
          
          return {
            success: true,
            message: "获取文件夹列表成功",
            data: folders.map((folder: any) => ({
              _id: folder._id,
              name: folder.name,
              path: folder.path,
              parent: folder.parent,
              createdAt: folder.createdAt,
              updatedAt: folder.updatedAt,
            }))
          };
        } catch (error) {
          console.error("获取文件夹列表失败:", error);
          return {
            success: false,
            message: "获取文件夹列表失败",
          };
        }
      }),

    // 创建文件夹
    fluxus_service("/admin/resource/createFolder")
      .injector({_gridFS: gridFSInjector})
      .args({
        name: z.string(),
        parentId: z.string().nullable(),
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          const { name, parentId } = req;
          
          // 获取父文件夹
          let parentFolder = null;
          let path = "/";
          
          if (parentId && parentId.trim() !== "") {
            parentFolder = await db.UploadFolder.findById(parentId);
            if (!parentFolder) {
              return {
                success: false,
                message: "父文件夹不存在",
              };
            }
            path = parentFolder.path + name + "/";
          } else {
            path = "/" + name + "/";
          }
          
          // 检查同名文件夹
          const existingFolder = await db.UploadFolder.findOne({
            name,
            parent: parentId || null
          });
          
          if (existingFolder) {
            return {
              success: false,
              message: "同名文件夹已存在",
            };
          }
          
          // 创建文件夹
          const folderData = {
            name,
            path,
            parent: parentId || null,
            createdBy: null, // TODO: 从JWT token获取用户ID
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          
          const folder = new db.UploadFolder(folderData);
          await folder.save();
          
          return {
            success: true,
            message: "文件夹创建成功",
            data: {
              _id: folder._id,
              name: folder.name,
              path: folder.path,
              parent: folder.parent,
              createdAt: folder.createdAt,
              updatedAt: folder.updatedAt,
            }
          };
        } catch (error) {
          console.error("创建文件夹失败:", error);
          return {
            success: false,
            message: "创建文件夹失败",
          };
        }
      }),

    // 删除文件夹
    fluxus_service("/admin/resource/deleteFolder")
      .injector({_gridFS: gridFSInjector})
      .args({
        folderId: z.string()
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string()
      }))
      .func(async (req: any) => {
        try {
          const { folderId } = req;
          const gridFSManager = req._gridFS;
          
          // 获取文件夹
          const folder = await db.UploadFolder.findById(folderId);
          
          if (!folder) {
            return {
              success: false,
              message: "文件夹不存在",
            };
          }
          
          // 检查是否有子文件夹
          const subFolders = await db.UploadFolder.find({ parent: folderId });
          if (subFolders.length > 0) {
            return {
              success: false,
              message: "请先删除子文件夹",
            };
          }
          
          // 检查文件夹中是否有文件
          const files = await db.UploadFile.find({ folder: folderId });
          if (files.length > 0) {
            return {
              success: false,
              message: "请先删除文件夹中的文件",
            };
          }
          
          // 删除文件夹
          await db.UploadFolder.findByIdAndDelete(folderId);
          
          return {
            success: true,
            message: "文件夹删除成功",
          };
        } catch (error) {
          console.error("删除文件夹失败:", error);
          return {
            success: false,
            message: "删除文件夹失败",
          };
        }
      }),

    // 重命名文件夹
    fluxus_service("/admin/resource/renameFolder")
      .injector({_gridFS: gridFSInjector})
      .args({
        folderId: z.string(),
        newName: z.string(),
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          const { folderId, newName } = req;
          
          // 获取文件夹
          const folder = await db.UploadFolder.findById(folderId);
          
          if (!folder) {
            return {
              success: false,
              message: "文件夹不存在",
            };
          }
          
          // 检查同名文件夹
          const existingFolder = await db.UploadFolder.findOne({
            name: newName,
            parent: folder.parent,
            _id: { $ne: folderId }
          });
          
          if (existingFolder) {
            return {
              success: false,
              message: "同名文件夹已存在",
            };
          }
          
          // 更新文件夹名称和路径
          const oldName = folder.name;
          folder.name = newName;
          
          // 更新路径
          const oldPath = folder.path;
          const newPath = oldPath.replace(oldName, newName);
          folder.path = newPath;
          
          // 更新子文件夹路径
          await db.UploadFolder.updateMany(
            { path: { $regex: `^${oldPath}` } },
            { $set: { path: { $replaceOne: { input: "$path", find: oldPath, replacement: newPath } } } }
          );
          
          // 更新文件路径
          await db.UploadFile.updateMany(
            { path: { $regex: `^${oldPath}` } },
            { $set: { path: { $replaceOne: { input: "$path", find: oldPath, replacement: newPath } } } }
          );
          
          folder.updatedAt = new Date();
          await folder.save();
          
          return {
            success: true,
            message: "文件夹重命名成功",
            data: {
              _id: folder._id,
              name: folder.name,
              path: folder.path,
              parent: folder.parent,
              updatedAt: folder.updatedAt,
            }
          };
        } catch (error) {
          console.error("重命名文件夹失败:", error);
          return {
            success: false,
            message: "重命名文件夹失败",
          };
        }
      }),

    // 重命名文件
    fluxus_service("/admin/resource/renameFile")
      .injector({_gridFS: gridFSInjector})
      .args({
        fileId: z.string(),
        newName: z.string(),
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          const { fileId, newName } = req;
          
          // 获取文件
          const file = await db.UploadFile.findById(fileId);
          
          if (!file) {
            return {
              success: false,
              message: "文件不存在",
            };
          }
          
          // 检查同名文件
          const existingFile = await db.UploadFile.findOne({
            originalname: newName,
            folder: file.folder,
            _id: { $ne: fileId }
          });
          
          if (existingFile) {
            return {
              success: false,
              message: "同名文件已存在",
            };
          }
          
          // 更新文件名
          file.originalname = newName;
          file.updatedAt = new Date();
          await file.save();
          
          return {
            success: true,
            message: "文件重命名成功",
            data: {
              _id: file._id,
              originalname: file.originalname,
              filename: file.filename,
              updatedAt: file.updatedAt,
            }
          };
        } catch (error) {
          console.error("重命名文件失败:", error);
          return {
            success: false,
            message: "重命名文件失败",
          };
        }
      }),

    // 移动文件
    fluxus_service("/admin/resource/moveFile")
      .injector({_gridFS: gridFSInjector})
      .args({
        fileId: z.string(),
        targetFolderId: z.string().nullable(),
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          const { fileId, targetFolderId } = req;
          
          // 获取文件
          const file = await db.UploadFile.findById(fileId);
          
          if (!file) {
            return {
              success: false,
              message: "文件不存在",
            };
          }
          
          // 获取目标文件夹
          let targetFolder = null;
          let targetPath = "/";
          
          if (targetFolderId && targetFolderId.trim() !== "") {
            targetFolder = await db.UploadFolder.findById(targetFolderId);
            if (!targetFolder) {
              return {
                success: false,
                message: "目标文件夹不存在",
              };
            }
            targetPath = targetFolder.path;
          }
          
          // 检查目标文件夹中是否有同名文件
          const existingFile = await db.UploadFile.findOne({
            originalname: file.originalname,
            folder: targetFolderId || null,
            _id: { $ne: fileId }
          });
          
          if (existingFile) {
            return {
              success: false,
              message: "目标文件夹中已存在同名文件",
            };
          }
          
          // 更新文件文件夹和路径
          file.folder = targetFolderId || null;
          file.path = targetPath;
          file.updatedAt = new Date();
          await file.save();
          
          return {
            success: true,
            message: "文件移动成功",
            data: {
              _id: file._id,
              originalname: file.originalname,
              folder: file.folder,
              path: file.path,
              updatedAt: file.updatedAt,
            }
          };
        } catch (error) {
          console.error("移动文件失败:", error);
          return {
            success: false,
            message: "移动文件失败",
          };
        }
      }),

    // 复制文件到应用存储
    fluxus_service("/admin/resource/copyFiles")
      .injector({_gridFS: gridFSInjector})
      .args({
        sourceFileIds: z.array(z.string())
      })
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          const { sourceFileIds } = req;
          const gridFSManager = req._gridFS;
          const { uploadBucket, appBucket, enableAppStorage } = config;
          
          if (!enableAppStorage) {
            return {
              success: false,
              message: "应用存储功能未启用",
            };
          }
          
          const fileIds = Array.isArray(sourceFileIds) ? sourceFileIds : [sourceFileIds];
          const results = [];

          for (const sourceFileId of fileIds) {
            try {
              // 检查源文件是否存在
              const sourceFile = await db.UploadFile.findById(sourceFileId);
              if (!sourceFile) {
                results.push({
                  sourceFileId,
                  success: false,
                  error: "源文件不存在",
                });
                continue;
              }

              // 检查是否已经复制过该文件
              const existingAppFile = await db.AppFile.findOne({
                sourceFileId: sourceFileId,
              });
              if (existingAppFile) {
                results.push({
                  sourceFileId,
                  success: true,
                  data: {
                    _id: existingAppFile._id.toString(),
                    originalname: existingAppFile.originalname,
                    filename: existingAppFile.filename,
                    size: existingAppFile.size,
                    sourceFileId: existingAppFile.sourceFileId,
                    createdAt: existingAppFile.createdAt.toISOString(),
                    existed: true,
                  },
                });
                continue;
              }

              // 从 upload_bucket 下载文件
              const downloadResult = await gridFSManager.downloadFromGridFs(
                sourceFile.gridFsId,
                uploadBucket
              );

              if (!downloadResult.success || !downloadResult.stream) {
                results.push({
                  sourceFileId,
                  success: false,
                  error: "无法下载源文件",
                });
                continue;
              }

              // 创建唯一文件名
              const timestamp = Date.now();
              const randomStr = Math.random().toString(36).substring(2, 12);
              const ext = sourceFile.originalname.includes(".")
                ? sourceFile.originalname.substring(
                    sourceFile.originalname.lastIndexOf(".")
                  )
                : "";
              const newFilename = `app_${timestamp}_${randomStr}${ext}`;

              // 上传到 app_bucket
              const uploadResult = await gridFSManager.uploadToGridFs(
                downloadResult.stream,
                newFilename,
                appBucket,
                {
                  originalname: sourceFile.originalname,
                  sourceFileId: sourceFileId,
                }
              );

              if (!uploadResult.success) {
                results.push({
                  sourceFileId,
                  success: false,
                  error: "上传到应用存储失败",
                });
                continue;
              }

              // 创建应用文件记录
              const appFile = await db.AppFile.create({
                originalname: sourceFile.originalname,
                filename: newFilename,
                gridFsId: uploadResult.fid,
                size: uploadResult.length || sourceFile.size,
                sourceFileId: sourceFileId,
                createdAt: new Date(),
                updatedAt: new Date(),
              });

              results.push({
                sourceFileId,
                success: true,
                data: {
                  _id: appFile._id.toString(),
                  originalname: appFile.originalname,
                  filename: appFile.filename,
                  size: appFile.size,
                  sourceFileId: appFile.sourceFileId,
                  createdAt: appFile.createdAt.toISOString(),
                  existed: false,
                },
              });
            } catch (err) {
              console.error(`复制文件 ${sourceFileId} 失败`, err);
              results.push({
                sourceFileId,
                success: false,
                error: "复制失败",
              });
            }
          }

          return {
            success: true,
            message: "文件复制完成",
            data: results,
          };
        } catch (error) {
          console.error("批量复制文件失败", error);
          return {
            success: false,
            message: "批量复制文件失败",
          };
        }
      }),

    // 获取文件夹树结构
    fluxus_service("/admin/resource/getFolderTree")
      .injector({_gridFS: gridFSInjector})
      .args({})
      .returns(z.object({
        success: z.boolean(),
        message: z.string(),
        data: z.any().nullable(),
      }))
      .func(async (req: any) => {
        try {
          // 递归获取文件夹树结构
          const getFolderTree = async (parentId: string | null = null): Promise<any[]> => {
            const folders = await db.UploadFolder.find({ parent: parentId })
              .sort({ createdAt: 1 });
            
            const result = [];
            for (const folder of folders) {
              const children = await getFolderTree(folder._id.toString());
              result.push({
                _id: folder._id,
                name: folder.name,
                path: folder.path,
                parent: folder.parent,
                children,
                createdAt: folder.createdAt,
                updatedAt: folder.updatedAt,
              });
            }
            return result;
          };
          
          const tree = await getFolderTree();
          
          return {
            success: true,
            message: "获取文件夹树结构成功",
            data: tree
          };
        } catch (error) {
          console.error("获取文件夹树结构失败:", error);
          return {
            success: false,
            message: "获取文件夹树结构失败",
          };
        }
      }),

    // 文件预览
    fluxus_service("/admin/resource/previewFile")
      .methods(['GET'])
      .injector({_gridFS: gridFSInjector, _serverTools: serverToolsInjector})
      .args({
        fileId: z.string()
      })
      .func(async (req: any) => {
        try {
          const { fileId } = req;
          const gridFSManager = req._gridFS;
          const serverTools = req._serverTools;
          const { uploadBucket, enablePreview } = config;

          if (!enablePreview) {
            return {
              success: false,
              message: "文件预览功能未启用",
            };
          }

          // 获取文件记录
          const file = await db.UploadFile.findById(fileId);

          if (!file) {
            return {
              success: false,
              message: "文件不存在",
            };
          }

          // 从GridFS获取文件流
          const downloadResult = await gridFSManager.downloadFromGridFs(
            file.gridFsId,
            uploadBucket,
          );

          if (!downloadResult.success || !downloadResult.stream) {
            return {
              success: false,
              message: "文件内容获取失败",
            };
          }

          // 根据文件扩展名获取正确的 Content-Type
          const contentType = getContentTypeByExtension(file.originalname);
          return serverTools.sendStream(
            downloadResult.stream,
            file.originalname,
            contentType,
            downloadResult.length || file.size || -1,
            { "Content-Disposition": `inline; filename="${encodeURI(file.originalname)}"` }
          );
        } catch (error) {
          console.error("文件预览失败:", error);
          return {
            success: false,
            message: "文件预览失败",
          };
        }
      }),

    // 获取应用文件内容
    fluxus_service("/admin/resource/getAppFileContent")
      .methods(['GET'])
      .injector({_gridFS: gridFSInjector, _serverTools: serverToolsInjector})
      .args({
        fileId: z.string()
      })
      .func(async (req: any) => {
        try {
          const { fileId } = req;
          const gridFSManager = req._gridFS;
          const serverTools = req._serverTools;
          const { appBucket, enableAppStorage } = config;

          if (!enableAppStorage) {
            return {
              success: false,
              message: "应用存储功能未启用",
            };
          }

          // 获取应用文件记录
          const appFile = await db.AppFile.findById(fileId);

          if (!appFile) {
            return {
              success: false,
              message: "应用文件不存在",
            };
          }

          // 从 app_bucket 获取文件流
          const downloadResult = await gridFSManager.downloadFromGridFs(
            appFile.gridFsId,
            appBucket
          );

          if (!downloadResult.success || !downloadResult.stream) {
            return {
              success: false,
              message: "应用文件内容获取失败",
            };
          }

          return serverTools.sendStream(
            downloadResult.stream,
            appFile.originalname,
            "application/octet-stream",
            downloadResult.length || appFile.size || -1,
            { "Content-Disposition": `inline; filename="${encodeURI(appFile.originalname)}"` }
          );
        } catch (error) {
          console.error("应用文件内容获取失败:", error);
          return {
            success: false,
            message: "应用文件内容获取失败",
          };
        }
      }),
  ];
}
