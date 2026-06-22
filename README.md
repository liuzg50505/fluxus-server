# fluxus-server

Fluxus 是一个轻量级的 Fastify 插件框架，用于构建高性能的 API 服务。

## 特性

- **轻量级框架**：基于 Fastify 构建，提供简单易用的 API 开发体验
- **类型安全**：完整的 TypeScript 类型定义
- **数据库集成**：内置 MongoDB/Mongoose 支持，`z.object(...)` 类型的数据库定义会自动转换为 Mongoose Model
- **文件存储**：支持 GridFS 文件存储和管理
- **JWT 认证**：内置 JWT 工具类
- **内置服务**：提供常用的内置服务和注入器

## 安装

```bash
bun add @fluxus/server
```

## 快速开始

```typescript
import fastify from 'fastify';
import { initFluxus } from '@fluxus/server';
import { z } from 'zod';

// 创建 Fastify 实例
const app = fastify();

// 定义数据库 Schema
const schemas = {
  UserSchema: z.object({
    name: z.string(),
    email: z.string().email(),
    age: z.number().optional(),
  })
};

// 初始化 Fluxus
const fluxus = initFluxus({
  schemas: schemas,
  mongodburl: 'mongodb://localhost:27017/myapp',
  jwtToken: 'your-secret-key'
});

// 访问数据库
const db = fluxus.getDb();
const user = await db.User.create({
  name: 'John Doe',
  email: 'john@example.com',
  age: 30
});

// 使用 JWT
const token = fluxus.getJwt()?.signToken({ userId: user._id });

// 绑定到 Fastify。registerServices/registerService 应在 useFastify 之前调用。
fluxus.useFastify(app);

// 启动服务器
await app.listen({ port: 3000 });
```

## API 文档

### initFluxus

初始化 Fluxus 框架。

```typescript
function initFluxus<T = any>(
  options?: FluxusInitOptions<T>
): FluxusBuilderContext<T>
```

#### 参数

- `options`: 配置选项
  - `schemas`: 数据库 Schema 定义（Zod Schema）
  - `mongodburl`: MongoDB 连接字符串
  - `jwtToken`: JWT 密钥
  - `server.multipartLimits`: Multipart 上传限制配置
  - `server.cors`: CORS 响应头配置

#### `server` 默认配置

```typescript
server: {
  multipartLimits: {
    fieldNameSize: 100,
    fieldSize: 100,
    fields: 10,
    fileSize: 15 * 1024 * 1024,
    files: 5,
    headerPairs: 2000,
  },
  cors: {
    allowOrigin: '*',
    allowMethods: 'GET,POST,PUT,DELETE,OPTIONS',
    allowHeaders: 'Content-Type,Authorization',
    exposeHeaders: 'Content-Disposition',
  }
}
```

#### Schema / Model 命名约定

- 只有会映射为真实集合的定义，才应该放进 `schemas`
- 这类定义通常是 `z.object(...)`，并且建议使用 `XXXSchema` 命名
- `z.enum(...)`、`z.literal(...)`、纯类型辅助定义不会生成 collection，不要写成 `XXXSchema`
- 如果只是表达类型枚举，推荐直接命名为 `TestPointExamType` 这类名字

示例：

```typescript
// ✅ 会生成 collection
export const UserSchema = z.object({
  name: z.string(),
  email: z.string().email()
})

// ✅ 纯类型，不会生成 collection
export const TestPointExamType = z.enum([
  'reading',
  'cloze',
  'grammar',
  'seven_select_five'
])

// ❌ 不推荐：名字像 schema，但实际不会生成 collection
export const TestPointExamTypeSchema = z.enum([
  'reading',
  'cloze',
  'grammar',
  'seven_select_five'
])
```

#### 返回值

返回 `FluxusBuilderContext` 对象，包含以下属性和方法：

- `getDb()`：返回数据库上下文。需要提供 `schemas` 和 `mongodburl`
- `getJwt()`：返回 JWT 工具。未提供 `jwtToken` 时返回 `undefined`
- `getGridFS()`：返回 GridFS 管理器。需要提供 `mongodburl`
- `registerServices(services)`：暂存一组服务，等待绑定 Fastify 时注册
- `registerService(service, visible?)`：暂存单个服务，`visible=false` 时不会暴露到开发期 API 元数据
- `useFastify(fastifyInstance)`：把已暂存服务绑定到 Fastify。每个 Fluxus 实例只能调用一次
- `config`：初始化配置

### 内置服务

#### fluxus_service

定义一个 Fluxus 服务。

```typescript
import { fluxus_service } from '@fluxus/server';

const userService = fluxus_service('/users')
  .methods(['GET', 'POST'])
  .args({
    name: z.string(),
    email: z.string().email()
  })
  .returns(z.object({
    success: z.boolean(),
    message: z.string()
  }))
  .func(async (req) => {
    // 处理请求
    return {
      success: true,
      message: 'User created successfully'
    };
  });
```

#### 内置注入器

- `JwtToolInjector`: JWT 工具注入器
- `ServerToolsInjector`: 服务器工具注入器（提供 sendJson、sendStream、uploadFile 等方法）
- `GridFSInjector`: GridFS 管理器注入器
- `PayloadInjector`: JWT Payload 注入器

#### 内置服务

- `buildFluxusDbFunc`: 通用数据库服务，提供 CRUD 操作

## fluxusExec / fluxusFunc 执行模型

Fluxus 服务端内置了 `fluxus_exec_registry` 执行模型，供 `@fluxus/client` 的 `fluxusExec` / `fluxusFunc` 使用。

可以把两者理解为：

- `fluxusExec`：立即执行一段注册后的服务端逻辑
- `fluxusFunc`：声明一个可复用的服务端函数，再由客户端或其他服务端函数调用

### Registry 条目

客户端构建后会把服务端函数写入 `fluxus_exec_registry`。服务端读取的注册项包含：

```json
{
  "fluxusExec": {},
  "fluxusTask": {},
  "fluxusFunc": {
    "fn_xxx": {
      "code": "return await ctx.db.User.find({}).limit(limit).exec()",
      "capturedVars": [],
      "capturedFunctionRefs": {
        "createUser": "fn_xxx"
      },
      "params": ["limit"],
      "kind": "func",
      "sourceFile": "src/example.ts"
    }
  }
}
```

字段含义：

- `code`：服务端执行的函数体
- `capturedVars`：`fluxusExec` 的闭包变量；`fluxusFunc` 必须为空数组
- `capturedFunctionRefs`：编译期解析出的服务端函数引用
- `capturedConstantRefs`：编译期解析出的服务端常量引用，值为 `fluxusConstants` 的 key
- `params`：`fluxusFunc` 的参数名列表
- `kind`：`exec`、`task`、`func`
- `sourceFile`：源文件路径

### `fluxusConstants`

`fluxusConstant` 用于声明服务端常量。客户端构建时，插件会把这类常量从客户端源码中移除，并把常量值写入 registry 的 `fluxusConstants` 分组。

示例：

```json
{
  "fluxusConstants": {
    "const:src/example.ts:SERVER_COUNT": {
      "constantKey": "const:src/example.ts:SERVER_COUNT",
      "constantVersion": "cver_xxx",
      "value": 7,
      "sourceFile": "src/example.ts",
      "declaredName": "SERVER_COUNT",
      "kind": "const"
    }
  }
}
```

字段含义：

- `constantKey`：稳定的常量 key，默认格式为 `const:<relativeSourceFile>:<declaredName>`
- `constantVersion`：常量值的稳定哈希版本
- `value`：常量的静态求值结果
- `sourceFile`：源文件路径，使用相对路径
- `declaredName`：源码中声明的变量名
- `kind`：固定为 `const`

兼容说明：

- 新版 registry 文件采用顶层分组格式：`fluxusExec`、`fluxusTask`、`fluxusFunc`
- 服务端会自动兼容旧版扁平格式，旧 JSON 不需要手工迁移

### 服务端执行行为

服务端执行注册函数时会：

1. 根据 `functionId` 读取 registry 条目
2. 为 `fluxusFunc` 还原 `params`
3. 注入 `ctx`
4. 注入 `capturedVars`
5. 注入 `__fluxusCallFunc__`，用于在服务端内部调用另一个注册函数
6. 注入 `__fluxusConstants`，用于按 key 读取服务端常量值

示意：

```typescript
async function __fluxusRegisteredFunction__(ctx, __args) {
  const [limit] = __args
  return await ctx.db.User.find({}).limit(limit).exec()
}
```

### 限制

- `fluxusFunc` 不允许捕获普通外部变量
- `fluxusFunc` 只能依赖参数、`ctx`、局部变量和已声明的其他 `fluxusFunc`
- `fluxusExec` / `fluxusFunc` 可以引用 `fluxusConstant` 声明的常量
- `fluxusConstant` 声明不会保留在客户端最终 bundle 中
- 服务端函数引用必须能在编译期被静态解析
- 动态函数引用、对象包装、条件选择、namespace import 等写法不受支持

## 数据库操作

Fluxus 自动将 Zod Schema 转换为 Mongoose Model，并提供完整的 CRUD 操作。

```typescript
// 创建文档
const user = await db.User.create({ name: 'John', email: 'john@example.com' });

// 查询文档
const users = await db.User.find({ name: 'John' });

// 更新文档
await db.User.updateOne({ _id: userId }, { name: 'Jane' });

// 删除文档
await db.User.deleteOne({ _id: userId });
```

## 文件存储

使用 GridFS 进行文件存储和管理。

```typescript
// 上传文件
const gridfs = fluxus.getGridFS();

const uploadResult = await gridfs.uploadToGridFs(
  fileStream,
  'filename.jpg',
  'uploads',
  { metadata: 'value' }
);

// 下载文件
const downloadResult = await gridfs.downloadFromGridFs(
  uploadResult.fid,
  'uploads'
);

// 删除文件
await gridfs.deleteFromGridFs(uploadResult.fid, 'uploads');
```

## JWT 认证

```typescript
const jwt = fluxus.getJwt();

// 生成 Token
const token = jwt?.signToken({ userId: user._id }, 3600);

// 验证 Token
const isValid = token ? jwt?.verifyPayload(token) : false;

// 解析 Token
const payload = token ? jwt?.decodeToken(token) : null;
```

## 项目结构

```
fluxus-server/
├── src/
│   ├── core/           # 核心功能
│   ├── fastify/        # Fastify 集成
│   ├── database/       # 数据库集成
│   ├── utils/          # 工具类
│   ├── builtins/       # 内置服务
│   └── index.ts        # 入口文件
├── dist/               # 编译输出
├── package.json
├── tsconfig.json
└── README.md
```

## 许可证

MIT
