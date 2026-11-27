go-like 插座与插头

[总图](#panel)[规则](#rules)[core 入口](#map)[插头矩阵](#matrix)[生命周期](#lifecycle)[观测基座](#telemetry)[用法](#usage)[API](#api)[目录树](#tree)[迁移](#migration)[待决定](#decide)

go-like · 架构设计 · 2026-11 · 探索性设计，仓库源码未改动

# 一个 _core_ 做插座，**插头**接入一切第三方

参照 go-micro、kratos、go-zero 的做法：`@go-like/core` 自研生命周期、传输、RPC、Web、注册发现、配置、缓存、存储、消息、任务、健康、韧性和观测这些概念，不带任何第三方运行时依赖。consul、etcd、OpenTelemetry、pino、NATS、Redis、BullMQ 等全部做成插头包，插头只实现插座，不改动调用点。

**45 → 20**个包：1 个 core、18 个运行时插头、1 个代码生成器

**41**个 core 入口，零第三方运行时依赖

**787**个 public 导出，其中 51 个是插座接口

**689**个现有符号全部有去处

图 1 插座面板。蓝色插孔是 core 的插座，橙色是插头包。中间一列没有插头：上下文、元数据、结构校验、生命周期机制、传输与 RPC 运行时等都由 core 自己实现。

边界规则

## 什么进 core，什么做插头

- **core 只放四类代码**

  插座（接口）、只依赖插座的机制、不需要外部系统的参考实现（memory、interval、W3C、Fetch 拨号），以及 `./node`、`./web/bun` 这类运行时绑定。

- **插头按生态命名，一个插座一个子路径**

  `@go-like/etcd/registry`、`/config`、`/store` 共用一个协议客户端。插头 peer 依赖 core，插头之间不互相依赖。

- **埋点由 core 负责**

  每个工作单元在 core 里统一产生 span、指标和完成日志；插头只实现 `LogHandler`、`TracerProvider`、`MeterProvider`、`Propagator`，消息与任务插头调用 core 的 kit。

- **生命周期分三层**

  telemetry 最外层，最先接纳最后排空；resources 中间层，逐个启动并等到可用；server 最内层并发启停。

- **显式 Context 优先**

  所有入口 ctx 在前，没有全局注册。OTel 的隐式上下文只被桥接，入站与后台单元一律作为新 trace 的根。

- **没有当前消费者就不进公共面**

  每个新入口都要有仓库里的现成消费者。之后新增子路径不算破坏性变更，删除才算，所以首发前尽量少。

@go-like/core · 41 个入口 · 569 个导出

## core 入口地图

按概念分组。点击任一入口跳到 API 浏览器。角色标签说明它在架构里的位置；lane 说明能在哪些运行时加载。

插座插头或应用实现的接口 机制只依赖插座的 core 逻辑 参考实现零依赖实现 运行时绑定Node 或 Bun 专用 插头 SDK写插头用的辅助 测试套件一致性测试

### 应用2

- [`.`](#api)应用入口可移植26 个导出

  应用 API：用 \`newApp\` 加一组选项构建一个一次性运行的 App，由它按 telemetry、resources、server 三个有序层级管理启动与停止。

- [`./node`](#api)运行时绑定Node · Bun2 个导出

  App 的 Node 兼容运行时绑定：用进程信号停止 App，在 Bun 下经 \`node:process\` 同样可用。

### 生命周期1

- [`./lifecycle`](#api)插座+机制可移植5 个导出

  生命周期参与者 socket：\`Server\`（App 在准入后拥有的常驻参与者）与可选的 \`Endpointer\`（可发布地址的能力），外加一个适配器 \`newResourceServer\`。

  `Server``Endpointer`

### 上下文1

- [`./context`](#api)插座+机制可移植21 个导出

  跨 API 边界传递截止时间、取消、错误与请求范围值的 \`Context\` socket，以及它的派生函数、根 Context 与 \`waitForContext\`。

  `Context`

### 元数据1

- [`./metadata`](#api)机制可移植20 个导出

  请求元数据模型与 Context 辅助函数：大小写折叠的多值映射、不可变操作，以及客户端（出站）与服务端（入站）两个 Context 载体。

### 结构与校验1

- [`./struct`](#api)机制可移植19 个导出

  core 自带的结构化 schema 语言：\`struct\` 构建器、按 wire 别名编解码的 \`encodeJson\`/\`decodeJson\`，以及参考 \`Codec\` 实现 \`jsonCodec\`。

### 健康1

- [`./health`](#api)插座+机制可移植7 个导出

  与协议无关的探针注册表：应用、插件和 App 自己（\`readyProbe\`）把存活/就绪检查注册进来，由消费者（如 web 的 \`createHealthHandler\`）汇总。

  `Probe``ProbeRegistry`

### 韧性1

- [`./resilience`](#api)插座+机制可移植22 个导出

  韧性原语：显式授权的 \`retry\` 与退避、内存熔断器，以及可由本地或远端存储回答的异步 \`RateLimiter\` socket 及令牌桶参考实现。

  `RateLimiter`

### 传输5

- [`./transport`](#api)插座+机制可移植40 个导出

  内部同步通信的 Transport 套接字及其用户 API：Transport/Client/Listener 套接字、通用选项与错误分类、 ServiceError 模型、TransportInfo 读取器与类型化的服

  `Transport``TransportHandler``Client``Listener``TransportInfo`

- [`./transport/provider`](#api)插头 SDK可移植9 个导出

  面向 Transport 实现者的插件 SDK：四个错误工厂、发布服务端 TransportInfo 的 newServerContext， 以及让 Listener 在响应体终止前保持请求 Context 的 obse

- [`./transport/memory`](#api)参考实现可移植2 个导出

  进程内的参考 Transport：每个实例拥有私有的地址命名空间（memory://host/path），用于测试与同进程服务装配。

- [`./transport/http`](#api)参考实现可移植7 个导出

  基于 Web 标准 Fetch 的 HTTP Transport 参考实现，只能 dial；

- [`./transport/http/node`](#api)运行时绑定Node6 个导出

  HTTP Transport 的 Node 运行时绑定（node:http、node:http2、node:tls、node:net、node:crypto），在 Bun 下同样是受支持的监听器；

### RPC 服务端1

- [`./server`](#api)机制可移植20 个导出

  内部 RPC 服务端：由任意 Transport 驱动的分发器、JSON/SSE 线上格式与调用管线。

  `Handler``Middleware`

### RPC 客户端1

- [`./client`](#api)机制可移植23 个导出

  内部 RPC 客户端：调用管线、连接池、服务发现与选择、重试与 SSE 流，通过 withTransport 接入任意 Transport。

  `Call``ClientMiddleware`

### Web3

- [`./web`](#api)插座+机制可移植7 个导出

  对外 HTTP 的 Fetch 处理器套接字及其 Context 桥：单参数 Handler 与 hono/elysia/h3 的 \`app.fetch\` 同形，由 /web/node、/web/bun 与插件宿主承载；

  `Handler`

- [`./web/node`](#api)运行时绑定Node10 个导出

  本入口是 web Handler 的 Node 运行时宿主（node:http、node:stream），公开声明不引用 Node 类型。

- [`./web/bun`](#api)运行时绑定Bun9 个导出

  本入口是 web Handler 的 Bun 运行时宿主：以结构方式使用 globalThis.Bun.serve，不依赖 Bun 类型。

### 注册与发现3

- [`./registry`](#api)插座+机制可移植33 个导出

  服务注册与发现的 socket 与机制：Registrar、Discovery、Watcher、Registry、Selector 及参考选择器、过滤器、快照校验、发现解析器与 selectEndpoint。

  `Discovery``Filter``Registrar``Registry``Selector``Watcher`

- [`./registry/provider`](#api)插头 SDK可移植18 个导出

  面向 Registry plug 作者的 SDK：错误工厂、共享选项校验、共享替换快照 Watcher、按身份的 FIFO 锁、常驻心跳循环与摘要工具。

- [`./registry/memory`](#api)参考实现可移植3 个导出

  进程内的参考 Registry 实现，同时也是静态服务发现：用于测试与单进程应用，没有第三方依赖。

### 配置3

- [`./config`](#api)插座+机制可移植41 个导出

  配置的 socket 与机制：ConfigSource、ConfigDecoder、ConfigResolver、文件能力，以及 newConfig（合并、占位符、校验、重载）、对象/环境变量/文件源与 jsonDeco

  `StandardSchemaV1``ConfigDecoder``ConfigResolver``ConfigSource``ConfigSourceWatcher``FileCapability``FileWatcher`

- [`./config/provider`](#api)插头 SDK可移植5 个导出

  面向 ConfigSource 与 ConfigDecoder plug 作者的 SDK：共享的源 watcher、缺失文档错误工厂与 JSON 值准入校验。

- [`./config/node`](#api)运行时绑定Node1 个导出

  Node 运行时绑定：基于 node:fs、node:fs/promises、node:path 与 node:crypto 的 FileCapability。

### HTTP 客户端1

- [`./fetch`](#api)插座+机制可移植14 个导出

  标准 Fetch 能力 socket，以及基于它的后端协议客户端机制（JSON、文本、换行分隔帧、源与请求头校验、可重试状态码）。

  `Fetch`

### 缓存2

- [`./cache`](#api)插座可移植5 个导出

  字节缓存的 socket 与用户 API：\`Cache\` 接口、\`put\` 选项与 \`putOptions\` 解析器。

  `Cache`

- [`./cache/memory`](#api)参考实现可移植6 个导出

  \`Cache\` 的进程内参考实现：每实例一个 Map、惰性过期、无定时器、无生命周期。

### 持久 KV3

- [`./store`](#api)插座可移植17 个导出

  键值记录存储的 socket 与用户 API：\`Store\` CRUD 接口、写/删/列选项函数与 \`StoreConflictError\`。

  `Store`

- [`./store/provider`](#api)插头 SDK可移植8 个导出

  \`Store\` 插件作者 SDK：选项解析器、冲突错误工厂、键排序与记录快照。

- [`./store/memory`](#api)参考实现可移植6 个导出

  \`Store\` 的进程内参考实现：每实例一个 Map、惰性过期、无定时器、无生命周期。

### 消息3

- [`./broker`](#api)插座+机制可移植11 个导出

  消息代理的 socket 与机制：字节层 \`Broker\`/\`Subscriber\`、类型化 \`Codec\`，以及把一个订阅当作一次性 \`Server\` 的 \`newBrokerServer\` 和给 \`Broker\` 套

  `Subscriber``Broker``Codec`

- [`./broker/provider`](#api)插头 SDK可移植7 个导出

  \`Broker\` 插件作者 SDK：终止信号旁路、遥测 kit（\`deliver\`、\`publish\`）与共享的校验/快照/事件构造助手。

- [`./broker/memory`](#api)参考实现可移植2 个导出

  \`Broker\` 的进程内参考实现：精确主题匹配、每订阅 FIFO、\`native\` 恒为 null，publish 在所有已接纳投递 settle 后才 resolve。

### 后台任务2

- [`./job`](#api)插座+机制可移植21 个导出

  后台作业概念：时间触发的 \`Schedule\` socket、持久队列的 \`JobQueue\` socket，以及拥有定时器、运行、不重叠与诚实排空的 \`newScheduleServer\` 机制， 另含参考时刻表 \`n

  `Schedule``JobQueue`

- [`./job/provider`](#api)插头 SDK可移植12 个导出

  作业插件作者 SDK：遥测 kit（\`runJob\`、\`enqueue\`、\`dispatchJob\`）、入队/worker 选项与处理函数表的校验解析器、作业错误工厂。

### 观测5

- [`./telemetry`](#api)插座+机制可移植17 个导出

  遥测基座入口：共享值类型、TelemetryLifecycle socket、provider 打包器 \`Telemetry\` 以及语义约定常量。

  `TelemetryLifecycle`

- [`./telemetry/provider`](#api)插头 SDK可移植16 个导出

  面向 plug 作者的遥测 SDK，应用代码不导入。

- [`./log`](#api)插座+机制可移植12 个导出

  日志入口：声明 LogHandler socket，并提供以 Context 为首参的 \`log.\*\` 前端。

  `LogHandler`

- [`./trace`](#api)插座+机制可移植14 个导出

  追踪入口：声明 Span、TracerProvider 与 Propagator 三个 socket，提供唯一的用户 span API \`inSpan\`，并内置零依赖的 W3C Trace Context 默认传播器。

  `Span``TracerProvider``Propagator`

- [`./metric`](#api)插座+机制可移植15 个导出

  指标入口：声明 MeterProvider 与 Instrument 两个 socket，并提供不持有 provider 引用的类型化惰性指标句柄。

  `Instrument``MeterProvider`

### 一致性测试1

- [`./testing`](#api)测试套件可移植30 个导出

  唯一的公开测试入口：内存遥测记录器 \`newTelemetryRecorder\`、共享的 \`ConformanceCase\` 类型，以及每个概念的 \`\<concept>Conformance(subject)\` 一致性套

34 个插头入口 × 14 个插座

## 插头填充了哪些插座

每一行是一个插头入口，每一列是 core 的一个插座。橙点表示该入口导出了实现这个插座的构造函数（来自声明里的 `@fills` 标注）。

| 插头入口                           | 生命周期`Server` | Web`Handler` | 注册与发现`Registry` | 配置`ConfigSource` | 配置`ConfigDecoder` | 持久 KV`Store` | 缓存`Cache` | 消息`Broker` | 后台任务`Schedule` | 后台任务`JobQueue` | log`LogHandler` | trace`TracerProvider` | metric`MeterProvider` | trace`Propagator` | 备注                   |
| ---------------------------------- | ---------------- | ------------ | -------------------- | ------------------ | ------------------- | -------------- | ----------- | ------------ | ------------------ | ------------------ | --------------- | --------------------- | --------------------- | ----------------- | ---------------------- |
| `@go-like/otel`                    |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/pino/log`                |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/winston/log`             |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/prometheus/metric`       |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/consul`                  |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   | 共享协议客户端与错误族 |
| `@go-like/consul/registry`         |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/consul/config`           |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/consul/store`            |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/etcd`                    |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   | 共享协议客户端与错误族 |
| `@go-like/etcd/registry`           |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/etcd/config`             |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/etcd/store`              |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/vault`                   |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   | 共享协议客户端与错误族 |
| `@go-like/vault/config`            |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/vault/store`             |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/kubernetes`              |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   | 共享协议客户端与错误族 |
| `@go-like/kubernetes/registry`     |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/kubernetes/config`       |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/zookeeper/registry`      |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/zookeeper/registry/node` |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/mdns/registry`           |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/mdns/registry/node`      |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/yaml/config`             |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/nats/broker`             |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/nats/jetstream`          |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/rabbitmq/broker`         |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/redis/cache`             |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/bullmq/job`              |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/croner/job`              |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/file/store`              |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/file/store/node`         |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/connectrpc`              |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/connectrpc/node`         |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   |                        |
| `@go-like/protoc-gen-like`         |                  |              |                      |                    |                     |                |             |              |                    |                    |                 |                       |                       |                   | 构建期代码生成，无插座 |

App.run() / App.stop()

## 生命周期三层

连接、队列、缓存这类资源放进 `resources(...)`：按声明顺序逐个启动，每个都等到可用（awaited admission）再启动下一个；服务器全部停止后再倒序关闭。遥测在最外层，所以启动和停止过程本身也有日志、指标和链路。

图 2 启动与停止顺序。任一资源接纳失败，会回滚已启动的资源和遥测，服务器一个都不会启动。遥测排空有自己的预算，避免服务器停止耗尽预算后日志来不及写出。

trace · metric · log

## 观测基座

OTel 是插头，不在 core 里。core 提供四个很小的插座和一个 Context 槽，并在所有工作单元上统一埋点，网络和非网络单元一视同仁。没装任何插头时，每个单元只多一次 Context 查找。

图 3 数据流：工作单元 → Context 槽 → 四个插座 → 插头。

图 4 示意 trace（时间为示意）。traceparent 经 HTTP 头、消息 headers、任务元数据传播；定时任务、配置重载、应用停止是根单元，用 link 关联而不是父子关系。

图 5 显式 Context 与 OTel 隐式上下文（AsyncLocalStorage）的桥接规则。

### core 负责埋点的工作单元

| 单元                | 在哪里埋点                                     | span 名                      | 指标                                  | 类型       |
| ------------------- | ---------------------------------------------- | ---------------------------- | ------------------------------------- | ---------- |
| `rpc.server`        | RPC 服务端（一元与流式）                       | `{rpc.method} SERVER`        | `rpc.server.call.duration`            | 网络       |
| `rpc.client`        | RPC 客户端：整个调用含中间件、重试、每次 fetch | `{rpc.method} CLIENT`        | `rpc.client.call.duration`            | 网络       |
| `http.server`       | Web 请求（Node、Bun 宿主）                     | `{METHOD} SERVER`            | `http.server.request.duration`        | 网络       |
| `messaging.publish` | 消息发布（broker kit publish）                 | `publish PRODUCER`           | `messaging.client.operation.duration` | 消息与任务 |
| `messaging.process` | 每条消息的消费（broker kit deliver）           | `process {订阅} CONSUMER`    | `messaging.process.duration`          | 消息与任务 |
| `job.enqueue`       | 任务入队（job kit enqueue）                    | `enqueue {任务名} PRODUCER`  | `—`                                   | 消息与任务 |
| `job.run（队列）`   | 队列任务执行（bullmq、memory）                 | `run {任务名} CONSUMER`      | `go_like.job.run.duration`            | 消息与任务 |
| `job.run（定时）`   | 定时 tick（croner、interval），根单元          | `run {任务名} INTERNAL`      | `go_like.job.run.duration`            | 非网络     |
| `app start / ready` | App 启动阶段，根单元                           | `app start INTERNAL`         | `go_like.app.ready`                   | 非网络     |
| `app stop`          | App 停止阶段，根单元，link 到 app start        | `app stop INTERNAL`          | `go_like.app.ready`                   | 非网络     |
| `config load`       | newConfig(...).load(ctx)                       | `config load INTERNAL`       | `—`                                   | 非网络     |
| `config reload`     | 配置后台重载轮，根单元，link 到 load           | `config reload INTERNAL`     | `go_like.config.reloads`              | 非网络     |
| `registry register` | App 注册与注销实例                             | `registry register INTERNAL` | `—`                                   | 非网络     |
| `registry watch`    | 服务发现的 watch 循环（事件，无 span）         | `—`                          | `go_like.registry.watch.updates`      | 非网络     |
| `resilience`        | 重试、熔断状态变化、限流拒绝（span 事件）      | `go_like.retry 等事件`       | `go_like.retry.attempts`              | 非网络     |
| `业务代码`          | inSpan、log.\*、指标句柄，ctx 在前             | `用户命名`                   | `用户声明，标签有类型`                | 非网络     |

usage/\*.ts · 全部通过 TS 5.9.3 与 7.1.0-beta 类型检查

## 怎么用

十个示例覆盖应用作者和插头作者两种视角。代码只使用最终的 public 入口。

```typescript

```

787 个导出 · 从类型检查通过的声明树自动生成

## Public API 浏览器

左侧选择入口或直接搜索名字。蓝边卡片是插座；标签说明与现有 API 的关系：新增、迁移、改名或语义变化，并列出它替代的旧符号。

搜索

目标布局

## 新架构目录树

所有包平铺在 `packages/*`，workspace 从 23 个 glob 收敛为 2 个，每个源文件只属于一个 workspace。

仓库根目录

```
likego/
  package.json                    private 根清单；version 为锁步版本；workspaces ["packages/*", "examples/*"]（今天 23 个 glob）
  bun.lock                        20 个包 + 44 个示例的 workspace 条目（今天 89 个）
  bunfig.toml                     不变：只跑根测试（忽略 packages/**、examples/**、e2e/**）
  tsconfig.base.json              paths 75 条，每个公开入口一条，指向清单 exports 的目标；由 test/package-graph.test.ts 校验
  tsconfig.json                   不变（根测试、scripts、tsdown.config.ts）
  tsdown.config.ts                packageEntries：根入口可选（只有插座子路径的插头），子路径名校验
  .github/workflows/verify.yml    不变：bun run verify
  scripts/
    verify-coverage.ts            不变（从根清单推导 workspace；平铺布局后每个源文件只属于一个 workspace）
    test-unit-variants.ts         不变
    stage-protobuf-rpc.ts         :4 的目标改为 packages/connectrpc/.artifacts/gen/
  test/                           仓库级单元测试
    package-graph.test.ts         新增：依赖与命名规则、锁步版本、tsconfig paths 与清单 exports 一致
    portable-lane.test.ts         新增：可移植通道源码图检查、core 无第三方说明符、导入方向与层级、无值级环
    tsdown-config.test.ts         增加可选根入口用例
    protoc-gen-like-names.test.ts 改为导入 ../packages/core/src/context/index
    e2e-published-resolution.test.ts  按公开入口（75 个）而不是按包名检查类型解析
    fixtures/protobuf-rpc/        重新生成：胶水代码导入 @go-like/core/context 与 @go-like/connectrpc
  packages/                       全部平铺，不再嵌套
    core/                         @go-like/core（见 == core）
    otel/  pino/  winston/  prometheus/
    consul/  etcd/  vault/  kubernetes/  zookeeper/  mdns/  yaml/
    nats/  rabbitmq/  redis/  bullmq/  croner/  file/
    connectrpc/  protoc-gen-like/
  examples/                       44 个示例目录布局不变；清单只列 @go-like/core 加所需插头
    README.md
  e2e/
    definitions.ts                包路径：core 侧改为 packages/core，插头改为 packages/<ecosystem>
    published.ts                  按入口检查类型追踪；无根入口时不要求 types；新增单实例负例；浏览器通道正则改为 connectrpc/node
    fixtures/published-consumer/  portable.ts、node.ts、bun.ts、browser.ts、package.json 按新入口重写
    scripts/  load/  harness/     说明符与路径更新
  doc/
    guide/                        health-observability.md、architecture.md、config-registry-store.md、broker-events.md 等按插座/插头重写
    reference/                    packages.md 改为 20 个包、75 个入口；providers.md 移到各生态插头；errors.md 合并错误族
    <7 个语言目录>/               根语言重写后再更新 98 个译文
  research/
    adr/                          新增 ADR 0009（单 core 包）；ADR 0003/0006 等加修订说明
    designs/  comparisons/        package-topology.md 决策表与演变列表加修订说明
  README.md                       仓库树与包列表改为 20 个包
```

packages/core（文件级）

```
packages/core/
  package.json                    exports：41 个入口（由决策记录第 2 节生成）；dependencies {}；devDependencies 仅 @types/node
  README.md                       41 个入口的索引、链接到指南；“刻意不在 core”表（D52）
  LICENSE
  THIRD_PARTY_NOTICES.md          SSE 解析器（Azure/fetch-event-source，MIT）、Node Fetch 桥接（@hono/node-server 2.0.12，MIT）、Standard Schema（MIT）
  bunfig.toml                     覆盖率阈值 lines/functions 1.0；忽略 ["../**", "test/**"]
  tsconfig.json                   lib ES2023、ES2024.String、ES2024.Promise、DOM、DOM.Iterable（D45）；types []
  tsconfig.test.json              types ["bun"]；src/** + test/**
  tsconfig.portable.json          全部可移植入口，types []，noEmit
  src/
    index.ts                      @go-like/core：只再导出 app/ 的 App API（无根桶文件）
    app/                          内核内部（层级 4）
      app.ts                      newApp：阶段、层编排、停止原因、失败聚合
      options.ts                  AppOption 品牌（模块 WeakMap）、全部选项构造函数、NotTelemetry 守卫、构造期校验
      tiers.ts                    观测层（发起+即时失败检查）、资源层（等待准入，D3）、服务器层；各层 Context
      readiness.ts                readyProbe、阶段窗口、AppNotReadyError
      identity.ts                 AppInfo 快照、newContext/fromContext
      registration.ts             端点解析与 Registrar 调用
      runtime.ts                  供 node/index.ts 使用的内部运行时选项接缝
    node/
      index.ts                    @go-like/core/node：signal、ProcessSignal（此处唯一导入 node:process、node:os）
    lifecycle/
      index.ts                    @go-like/core/lifecycle：Server、Endpointer、newResourceServer、ResourceServerOptions、ResourceServerError
      resource-server.ts          newResourceServer 状态机；终态登记到 core 私有 WeakMap（D3c）
    context/
      index.ts                    @go-like/core/context
      after-func.ts  cancel.ts  deadline.ts  empty.ts  errors.ts  value.ts  internal.ts   原样迁移
      wait.ts                     waitForContext（从 core/src/lifecycle.ts 移来）
    metadata/
      index.ts                    @go-like/core/metadata（原样迁移）
    struct/
      index.ts                    @go-like/core/struct（含 encodeJson、decodeJson、jsonCodec）
      public_api.ts  facade.ts  constructors.ts  types.ts  errors.ts  fields.ts  guards.ts  match.ts  parse.ts
      shape.ts  symbols.ts  utils.ts  value-graph.ts  encode.ts  compile-decode.ts  compile-encode.ts   迁移
      standard.ts                 StructMethods 与 ObjectStruct 上的 "~standard"（validate = decodeJson，D15）
      codec.ts                    encodeJson、decodeJson、jsonCodec/JsonCodec（D16、D17；原 codec/json.ts、codec/common.ts）
      runtime.ts                  内部：原 ./struct/runtime（introspection.ts）
      wire.ts                     内部：decodeJsonTree、encodeValidatedJson、encodeParsedJson（transport 按相对路径导入）
      internal/                   迁移
    health/
      index.ts  registry.ts       @go-like/core/health（原样迁移）
    resilience/
      index.ts  types.ts  errors.ts  retry.ts  circuit.ts  limiter.ts   原 internal.ts 并入 ../internal/context.ts
    telemetry/
      index.ts                    @go-like/core/telemetry：类型、TelemetryLifecycle、newTelemetry、withTelemetry
      semconv.ts                  SemconvVersion、AttributeKey、SemconvValue、MetricName、LogEvent、SpanEvent、LogField
      bundle.ts                   准入顺序与回滚、两阶段所有者排空、启动前停止（D10）
      provider.ts                 @go-like/core/telemetry/provider
      testing.ts                  记录器与四个观测插座的一致性用例（由 testing/index.ts 再导出）
      internal/
        instrument.ts             其他领域唯一的导入点，再导出下列文件
        state.ts                  私有槽、stateFrom、installTelemetry、detachSpan、withOperation、enterRoot、enterScope
        units.ts                  单元目录、beginCoreUnit、三个属性构建器（D2）
        outcome.ts                结果判定表、errorType（C3）、rpcFailure
        body.ts                   endAtBodyEnd、pullInScope
        events.ts                 recordEvent、logEvent、无处理器时的 console.error 回退（D38）
        carriers.ts               Headers 与记录载体、injectHeaders、injectRecord
        fanout.ts                 多处理器扇出、为无 withAttrs 的处理器合并绑定属性
        instruments.ts            core 自有指标句柄（scope "go-like"）
        resource.ts               resourceFromAppInfo、isTelemetry、markHealthResponse、ignoredRequest
    log/
      index.ts                    @go-like/core/log
    trace/
      index.ts                    @go-like/core/trace（含 newTraceContextPropagator）
      w3c.ts                      W3C Trace Context 传播器实现（原 ./trace/w3c，D48）
    metric/
      index.ts                    @go-like/core/metric
    testing/
      index.ts                    @go-like/core/testing：再导出各领域 <concept>/testing.ts 中的用例集
    transport/
      index.ts                    @go-like/core/transport
      types.ts  options.ts  errors.ts  transport-info.ts  endpoint.ts  service.ts
      provider.ts                 @go-like/core/transport/provider
      internal/
        body.ts                   唯一的响应体观察器（observeResponseBody 与 endAtBodyEnd 共用）
        wire.ts                   Go-Like-* 头名称、Go-Like-Metadata 编解码、ServiceError 响应编解码
        json.ts                   JSON 体编解码
        sse/index.ts  sse/parser.ts   SSE 编码与内置解析器
        testing.ts                transportConformanceCases（不发布）
      memory/
        index.ts                  @go-like/core/transport/memory
        transport.ts  transport-info.ts  options.ts  types.ts
        testing.ts                failMemoryListener（内部）
      http/
        index.ts                  @go-like/core/transport/http
        address.ts  bounded-body.ts  client.ts  errors.ts  listener.ts  options.ts  socket.ts  transport-info.ts  transport.ts  types.ts
        node.ts                   @go-like/core/transport/http/node
        node-client.ts  node-host.ts
    server/
      index.ts                    @go-like/core/server：选项、newServer、rateLimitMiddleware
      dispatch.ts                 分派器、类型化适配、callEndpoint、未路由记录
      stream.ts                   SSE 流适配（pullInScope；unrefTimer 来自 internal/timer.ts）
    client/
      index.ts                    @go-like/core/client：选项、newClient、circuitBreakerMiddleware
      pipeline.ts                 rawCall、组合、dispatch、baseCall、attempt
      pool.ts                     常驻传输客户端池
      stream.ts                   openServerStream
      cleanup.ts
    web/
      index.ts                    @go-like/core/web
      context.ts                  Handler、ContextHandler、contextHandler（requestContext ?? background，D19）
      request-context.ts          requestContext 及其 WeakMap<Request, Context>
      serve.ts                    宿主共享的每请求入口（http.server 单元）
      health.ts                   createHealthHandler、HealthHandlerOptions（原 ./web/health，D48）
      node.ts                     @go-like/core/web/node
      node-server.ts  node-errors.ts  node-fetch-bridge.ts  node-fetch-bridge-logic.ts
      bun.ts                      @go-like/core/web/bun
      bun-server.ts  native-server.ts  native-options.ts  native-errors.ts
    registry/
      index.ts                    @go-like/core/registry（只做再导出）
      types.ts  errors.ts  snapshot.ts  selector.ts
      resolver.ts                 newDiscoveryResolver（从 client/src/resolver.ts 移来；按服务的所有者根与 watch 事件；runResident）
      selection.ts                selectEndpoint、EndpointSelection（D20）
      memory.ts                   @go-like/core/registry/memory
      provider.ts                 @go-like/core/registry/provider（只做再导出）
      options.ts                  providerOptions、notifyRegistrationError
      digest.ts                   sha256Base32
      watcher.ts                  newSnapshotWatcher
      locks.ts                    newIdentityLocks
      heartbeat.ts                startHeartbeat
      testing.ts                  registryConformance（由 testing/index.ts 再导出）
    config/
      index.ts                    @go-like/core/config（只做再导出，含 StandardSchemaV1 类型再导出）
      types.ts                    插座与错误，含 ConfigSourceMissingError
      config.ts                   newConfig 与选项；观测调用点
      placeholder.ts              placeholderResolver
      merge.ts  value.ts  validation.ts  errors.ts  source.ts   迁移
      json.ts                     jsonDecoder、admitConfigObject
      env.ts                      envSource（原 ./config/env，D48）
      file.ts                     fileSource、FileCapability、FileWatcher（原 ./config/file，D48）
      provider.ts                 @go-like/core/config/provider
      watcher.ts                  newSourceWatcher
      node.ts                     @go-like/core/config/node
      node-host.ts                node:fs、node:fs/promises、node:path、node:crypto 绑定
    fetch/
      index.ts                    @go-like/core/fetch：Fetch 与客户端（无 /provider，D41）
      client.ts                   newFetchClient（原 ./fetch/provider，D48）
      frames.ts                   FrameReader
      origin.ts                   parseOrigin、headerValue、isRetryableStatus
    cache/
      index.ts                    @go-like/core/cache：Cache、PutOption、expiresIn、putOptions
      options.ts                  expiresIn、putOptions（原 ./cache/provider）
      memory.ts                   @go-like/core/cache/memory
      testing.ts                  cacheConformance
    store/
      index.ts                    @go-like/core/store
      options.ts  errors.ts  snapshot.ts
      provider.ts                 @go-like/core/store/provider
      memory.ts                   @go-like/core/store/memory
      testing.ts                  storeConformance
    broker/
      index.ts                    @go-like/core/broker：类型、BrokerHandler、newBrokerServer、eventBroker、Codec
      server.ts                   newBrokerServer
      terminal.ts                 订阅者终态 WeakMap
      message.ts                  brokerTopic、snapshotBrokerMessage、newBrokerEvent
      kit.ts                      deliver、publish
      event.ts                    eventBroker、Codec、EventMessage（原 @go-like/event，D48）
      provider.ts                 @go-like/core/broker/provider
      memory.ts                   @go-like/core/broker/memory
      testing.ts                  brokerConformance、brokerTelemetryConformance
    job/
      index.ts                    @go-like/core/job：类型、错误、newScheduleServer、newIntervalSchedule
      schedule-server.ts          计时器链、不重叠、trigger、所有者排空
      errors.ts                   JobStateError、JobDrainTimeoutError、JobUnknownNameError
      options.ts                  enqueueOptions、jobWorkerOptions、jobHandlers
      kit.ts                      runJob、enqueue、dispatchJob
      interval.ts                 newIntervalSchedule（原 ./job/interval，D48）
      memory.ts                   内部：newMemoryJobQueue（D34，不导出）
      provider.ts                 @go-like/core/job/provider
      testing.ts                  jobQueueConformance、scheduleConformance、jobTelemetryConformance
    resident/
      index.ts                    内部（层级 2，D12）：Wakeup、runResident、residentOwner、spawnResident；延迟使用 internal/context.ts 的 waitForDelay
    internal/                     内部（层级 0），不在 exports 中
      errors.ts                   isError（严格变体）、toError、addFailure、aggregateFailure
      timer.ts                    MaximumTimerDelayMs、timerMs、unrefTimer（D12）
      context.ts                  inspectContext、readContextFailure、contextFailure、waitForDelay（唯一可中断延迟）
      version.ts                  coreVersion（单元测试与 package.json 比对）
      instance.ts                 单实例检测（D6）
      standard-schema.ts          内置 StandardSchemaV1、StandardTypedV1（类型，含 MIT 声明，D14）
  test/
    app/                          tiers、resource-tier（D3 的五个模型用例）、readiness、options（NotTelemetry、AppOption 品牌）、telemetry、registration
    lifecycle/                    resource-server（一次排空、调用方截止时间、未请求的终态、准入失败、准入期间停止）
    node/                         signal、ProcessSignal 漂移（类型级）
    internal/                     instance、version、timer、context
    context/  metadata/  health/  resilience/  struct/      迁移的测试集；struct 增加 Standard Schema 与 jsonCodec 用例
    telemetry/  log/  trace/  metric/  testing/              每个埋点行一个记录器测试；四个插座用例集针对参考实现自测
    transport/  transport-memory/  transport-http/  server/  client/  web/
    registry/  config/  fetch/  cache/  store/  broker/  job/
    support/                      私有辅助（不进入生产清单）
      public-api.ts               41 个入口的精确导出表，供单元与 e2e 共用
      transport-conformance.ts    传输一致性用例（原 packages/transport/src/testing.ts）
      memory-listener-faults.ts   内存监听器故障钩子
      implicit-tracer.ts          基于 node:async_hooks 的测试用 TracerProvider，覆盖 enter 分支
    public-api.test.ts            每个子路径的运行时导出名排序后与表一致；exports 键与表键一致
    public-types.ts               类型级钉住（取代 21 个 public-types.ts）
    e2e/
      package-runtime.ts          在 Bun 与 Node 上从 dist 加载全部 41 个入口并与 support/public-api.ts 比对
      *.test.ts                   今天 11 个 core 侧包运行时脚本合并
      transport-http-node-security.ts
```

插头包

```
每个插头包都有 package.json、README.md、LICENSE、bunfig.toml（忽略 ["../**", "test/**"]）、tsconfig.json（references [{ "path": "../core" }]）、tsconfig.test.json、src/、test/，有运行时或 Docker 测试时另有 test/e2e/。
清单：peerDependencies["@go-like/core"] 为精确锁步版本，devDependencies["@go-like/core"] 为 "workspace:*"；第三方依赖种类见第 3.3 节。

packages/otel/                    exports "."
  src/
    index.ts                      newOtelTracerProvider、newOtelMeterProvider、newOtelLogHandler、newOtelPropagator、选项与错误类型
    bridge.ts                     WeakMap<Span, OtelContext>、提取基上下文按远端 Span 为 key（D39）、投射、上下文管理器与全局传播器探测
    trace.ts  metric.ts  log.ts  propagation.ts
    lifecycle.ts                  每个提供者一次 shutdown()（来自 runtime.ts 的状态机）
    errors.ts  events.ts          插头事件名为模块私有常量
  test/
    public-api.test.ts  public-types.ts  conformance.test.ts  bridge.test.ts  lifecycle.test.ts
    parity-checks.ts              编译期漂移守卫
    e2e/  runtime.ts  docker-e2e.ts  instrumentation-docker.ts（含重复 traceparent 发布关卡，D37）  collector.yaml
packages/pino/                    exports "./log"
  src/log/  index.ts  handler.ts  runtime.ts（状态机原样迁移）  errors.ts  types.ts（去掉 Server 导入，D1）
  src/thread-stream-node26-compat.ts   类型垫片
  test/  public-api.test.ts  public-types.ts  conformance.test.ts  lifecycle.test.ts  provenance.test.ts  published-runtime.test.ts
  test/e2e/  runtime.ts  native-e2e.ts
packages/winston/                 exports "./log"
  src/log/  index.ts  handler.ts  lifecycle.ts（来自 server.ts）  errors.ts  types.ts（去掉 Server 导入）
  test/  public-api.test.ts  public-types.ts  conformance.test.ts  lifecycle.test.ts
  test/e2e/  runtime.ts
packages/prometheus/              exports "./metric"
  src/metric/  index.ts  meter.ts  naming.ts  handler.ts（createPrometheusHandler，不变）
  test/  public-api.test.ts  public-types.ts  conformance.test.ts  naming.test.ts  handler.test.ts
  test/e2e/  runtime.ts
packages/consul/                  exports ".", "./registry", "./config", "./store"
  src/index.ts                    newConsulClient、ConsulClient(Options)、ConsulOperation、错误族
  src/client/                     内部：client.ts（品牌 + WeakMap）、http.ts、errors.ts、blocking.ts、kv.ts、agent.ts、health.ts、options.ts
  src/registry/                   index.ts、codec.ts、registration.ts、discovery.ts、options.ts
  src/config/                     index.ts、options.ts
  src/store/                      index.ts、store.ts、codec.ts、errors.ts、options.ts
  test/  client/  registry/（经 @go-like/core/testing 运行 registryConformance）  config/  store/  e2e/consul-docker.ts
packages/etcd/                    exports ".", "./registry", "./config", "./store"
  src/index.ts                    newEtcdClient、EtcdClient(Options)、EtcdOperation、错误族
  src/client/                     内部：client.ts、http.ts（原始 Authorization 令牌）、errors.ts、base64.ts、kv.ts、lease.ts、watch.ts
  src/registry/                   index.ts、codec.ts、records.ts、registration.ts、discovery.ts、options.ts
  src/config/                     index.ts、options.ts
  src/store/                      index.ts、store.ts、codec.ts、errors.ts、options.ts
  test/  ...  e2e/etcd-docker.ts（启用认证，D29 的认证形式关卡）
packages/vault/                   exports ".", "./config", "./store"
  src/index.ts                    newVaultClient、VaultClient(Options)、VaultOperation、错误族
  src/client/                     内部：client.ts、http.ts、errors.ts、kv2.ts
  src/config/                     index.ts、options.ts
  src/store/                      index.ts、store.ts、codec.ts、errors.ts、options.ts
  test/  ...  e2e/
packages/kubernetes/              exports ".", "./registry", "./config"
  src/index.ts                    newKubernetesClient、KubernetesClient(Options)、KubernetesOperation、错误族
  src/client/                     内部：client.ts、http.ts（Bearer）、errors.ts、watch.ts（410 / ERROR 帧）、names.ts
  src/registry/                   index.ts、codec.ts、records.ts、registration.ts、discovery.ts、protocol.ts、options.ts
  src/config/                     index.ts、options.ts
  test/  ...  e2e/
packages/zookeeper/               exports "./registry", "./registry/node"；dependencies node-zookeeper-client（只被 /registry/node 导入）
  src/registry/                   index.ts、types.ts、options.ts、registration.ts、discovery.ts、codec.ts、records.ts、tree.ts、changes.ts、errors.ts
  src/registry/node/              index.ts（newNodeZookeeperClientFactory）、native.ts
  test/  test/e2e/
packages/mdns/                    exports "./registry", "./registry/node"
  src/registry/                   index.ts、types.ts、options.ts、registry.ts、registration.ts、dns.ts、codec.ts、canonical.ts、cache.ts、token-stack.ts
  src/registry/node/              index.ts（newNodeMDNSHost）、node-host.ts（node:dgram、node:os）
  test/                           含内存 MDNSHost 网络（原 registry/mdns/src/testing.ts）；test/e2e/
packages/yaml/                    exports "./config"；dependencies js-yaml
  src/config.ts                   decodeYaml(text, origin)（D28）
  test/
packages/nats/                    exports "./broker", "./jetstream"
  src/broker/index.ts             newNatsCoreBroker、natsCoreDrainTimeout、NatsCore* 类型
  src/jetstream/index.ts          newNatsJetStreamBroker、natsJetStreamCloseTimeout、NatsJetStream* 类型
  src/shared/runtime.ts           托管订阅者与原生 broker 运行时（超时改为参数）
  src/shared/message.ts           NATS 头映射
  test/  test/e2e/{core,jetstream}-docker-e2e.ts
  删除：src/index.ts、src/server.ts、src/jetstream.ts（只管生命周期的 Server，D31）
packages/rabbitmq/                exports "./broker"
  src/broker/  index.ts  broker.ts  recovering.ts  message.ts
  test/  test/e2e/rabbitmq-docker-e2e.ts
packages/redis/                   exports "./cache"
  src/cache/  index.ts  cache.ts  connection.ts  codec.ts  errors.ts  options.ts  types.ts
  test/  test/e2e/redis-docker.ts
packages/bullmq/                  exports "./job"
  src/job/  index.ts  queue.ts（资源 + enqueue）  worker.ts（生命周期状态机）  processor.ts  errors.ts
  test/  test/e2e/docker-e2e.ts
packages/croner/                  exports "./job"
  src/job/index.ts                newCronerSchedule
  test/
  删除：src/server.ts、src/errors.ts、src/types.ts
packages/file/                    exports "./store", "./store/node"
  src/store/  index.ts  store.ts  types.ts（FileStoreHost）
  src/store/node/  index.ts（newNodeFileStoreHost）  node-host.ts
  test/
packages/connectrpc/              exports ".", "./node"
  src/
    index.ts                      newHandler、fromHandlerContext、callOptions、telemetryInterceptor、ServiceRegistrar、Routes
    handler.ts                    newHandler（universalServerRequestFromFetch，附加 contextValues）
    context.ts                    fromHandlerContext、callOptions、内部 contextFromValues 与 context key
    units.ts                      服务端拦截器、流包装、失败映射、telemetryInterceptor
    node.ts                       ./node：newServer、newClient 及其选项
    client.ts                     托管 gRPC 客户端（newDiscoveryResolver、selectEndpoint）
    server.ts                     托管 gRPC 服务器（Server + Endpointer，协议 "grpc"）
    options.ts
  test/  单元测试  e2e/portable-runtime.ts  e2e/soak-runtime.ts  e2e/native-*.ts
packages/protoc-gen-like/         exports "."（+ bin）；不依赖 core
  src/index.ts                    protocGenLike(...)，函数 API 不变；只改生成的导入说明符为 @go-like/core/context 与 @go-like/connectrpc
  bin/protoc-gen-like.ts
  test/
```

689 个现有符号

## 迁移去向

包尚未发布，所以不保留兼容层。蓝线进入 core，橙线进入插头包。

图 6 现有包到新包。左侧数字是该包导出的符号数；实线指向大部分符号的去处，虚线是其余符号的去处（例如 @go-like/otel 的度量类型并入 core 的 /telemetry）。

### 符号去向统计

原样迁移`moved`529

改名`renamed`12

合并`merged`35

被替代`replaced`39

转为内部`internal`38

删除`removed`36

查一个旧符号去了哪里

| 现有符号 | 去向 | 新位置 | 说明 |
| -------- | ---- | ------ | ---- |

需要主人拍板

## 待决定的问题

按撤回成本从高到低排列。文档和声明树都按推荐默认值写成。

OQ1

### 最终公共面

批准 core 41 个入口与插头 34 个入口。包括只保留一个 ./testing；/fetch、/cache 不设 /provider；移除 ./schema、./job/memory、./struct/runtime、./client/discovery、./store/file\*。

**推荐默认**批准。

**影响**首发后每个入口都是 semver 承诺；之后新增不算破坏，删除才算。

OQ2

### 资源层等待可用

resources(...) 中每个资源的 start 在资源可用时才 resolve，kernel 逐个等待，修订 ADR 0006 的 :76-77。

**推荐默认**批准。

**影响**影响 5 个示例的启动顺序；不采纳的话，每个连接型插头都要自带就绪探针，并失去启动竞态修复。

OQ3

### npm 包名与位置

@go-like/connectrpc + ./node、@go-like/file、@go-like/yaml、@go-like/nats/jetstream；插头的运行时绑定统一为 \<socket>/node；consul、etcd、vault、kubernetes 保留根入口放共享客户端；web、transport、transport/http 成为 core 子路径。

**推荐默认**按裁决记录第 3 节批准。

**影响**npm 包名事后改名代价高，protoc-gen-like 的生成代码和测试夹具也随之变化。

OQ4

### 插头依赖种类

应用自己构造再交给插头的库（pino、@opentelemetry/api、prom-client、bullmq、Connect）做 peer 依赖；插头内部构造并封装的库（@redis/client、js-yaml、croner）做普通依赖。这偏离 charter 第 3 节。

**推荐默认**批准。

**影响**决定每个插头的安装行为；pino 或 OTel 若做普通依赖，会破坏接纳检查或上下文桥接。

OQ5

### 第三方插头的 core 版本策略

一方插头与 core 精确锁步；第三方插头推荐 ^ 范围，并承诺 1.0 后插座与 /provider 声明在大版本内只做增量变更。bun 静默安装错版本 peer 的问题接受并写入文档。

**推荐默认**同上。

**影响**外部插头会照文档最先写的方式锁版本。

OQ6

### 重复 traceparent

应用注册了全局 OTel 传播器、HTTP 客户端自动埋点又追加一个头时，服务端会收到 "a, b"。是严格解析并告警，还是取最后一个有效值？

**推荐默认**先跑发布门槛 E2E（instrumentation-undici/http）。默认严格 W3C 解析、配置规则“不注册全局传播器”，再加 OTel 告警。

**影响**混合版本集群依赖的线上传播行为。

OQ7

### 语义约定版本

锁定 OpenTelemetry semconv 1.45.0；semconv 改名只在大版本采纳；rpc.system.name 取值 go_like。

**推荐默认**同上。

**影响**仪表盘和告警都依赖这些名字。

OQ8

### 遥测默认值

completionLogs 默认只记失败；遥测停止有独立预算；一次逻辑调用一个 CLIENT span；RPC 调用方错误写 error.type；未路由 RPC 的 span 名为 go_like；NATS 的 messaging.system.name 为 nats；cache 和 store 不埋点。

**推荐默认**全部批准。

**影响**日志量和告警形态；每项都只差一个选项或一个版本。

OQ9

### 无日志处理器时的兜底

没有安装 LogHandler 时，core 的诊断事件（服务器、配置、心跳、任务失败）去哪里？

**推荐默认**在 logEvent/recordEvent 集中兜底：只输出 error 级别，一行 JSON 写到 console.error，不带错误正文。

**影响**不装遥测的应用否则看不到这些失败。

OQ10

### 公开一致性测试

把 ./testing 的一致性套件作为 public API 发布，标注“测试 API：小版本可以新增用例”，修订 ADR 0006 的 :81-82。

**推荐默认**批准。

**影响**第三方插头作者会依赖它，它会成为行为契约。

OQ11

### gRPC/Connect 的范围

(b) Connect 插头在 core 中间件与 ServiceError 模型之外集成并写明限制；或 (a) 新增协议无关的策略中间件类型和 ServiceError 与 Connect 错误的映射。

**推荐默认**现在做 (b)；等有服务需要在 gRPC 上复用 core 策略时再做 (a)，目前没有消费者。

**影响**同时暴露两种协议的服务在 (b) 下需要两套策略栈。

OQ12

### RPC 契约只接受 Struct

Endpoint\<Request extends Struct>；Standard Schema 只在 config 中接受，不用于 RPC 契约。

**推荐默认**批准。

**影响**首发后最难撤回的 schema 决定。

OQ13

### 永久失败错误

在 /job 增加 newPermanentJobError(cause)：BullMQ 映射为 UnrecoverableError，memory 队列不再重试。

**推荐默认**新增。现有消费者 examples/batch-reporting/src/processor.ts:27-29 遇到不可重试错误仍白白重试三次。

**影响**增量变更；JobQueue 契约多一条规则。

OQ14

### 重复实例检测键

重复 core 实例检测使用 globalThis\[Symbol.for("go-like.core.instances")\]，不提供关闭开关。

**推荐默认**批准：检测键不是身份 brand，不违反 charter 的 brand 规则。

**影响**charter 一条必做项的措辞。

### 被修订的既有决定

| 原决定                                                                 | 新决定                                                                                | 出处                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 不发布 Logger 门面，也不做全局自动埋点；可观测性只做适配器包装         | core 定义 log、trace、metric 插座并拥有每个工作单元的埋点；“无全局”保留为“无全局注册” | `research/comparisons/capability-comparison.md:41,137-139；doc/guide/health-observability.md:3,105,125` |
| 按能力域划分契约包，加独立的 provider workspace                        | 一个 @go-like/core，按子路径进入概念；没有根桶文件                                    | `research/designs/package-topology.md:13`                                                               |
| 同一供应商不等于同一契约，不做同时提供 Config 与 Registry 的 Consul 包 | 每个生态一个包，每个插座一个子路径，只共享协议客户端与错误族                          | `research/designs/package-topology.md:16`                                                               |
| 一致性测试不是用户 API，不导出                                         | 所有用例集从 @go-like/core/testing 公开导出（待 OQ10）                                | `research/adr/0006-store-contract-and-providers.md:81-82`                                               |
| 资源型 provider 的 start() 可以一直挂起到终止                          | 资源层等待准入：start 在资源可用时 resolve，逐个启动、倒序停止（待 OQ2）              | `research/adr/0006-store-contract-and-providers.md:76-77`                                               |
| stopTimeout 是跨清理阶段共享的一个预算                                 | 钩子、服务器层、资源层共享；遥测层有自己的同长预算                                    | `doc/guide/architecture.md:160`                                                                         |
| 发现解析器放在 @go-like/client/discovery 以避免依赖环                  | 移到 @go-like/core/registry；同一个包内不存在这个环                                   | `research/designs/http-grpc-transport.md:32`                                                            |
| croner、BullMQ 只做生命周期适配，看不到任务体                          | 新增 job 插座：core 负责计时、不重叠、触发与排空，并为每次运行埋点                    | `research/adr/0003-resident-adapter-ownership.md:47,144-157`                                            |
| broker 处理器收到订阅时的 Context                                      | 每条消息一个新 Context，父 span 来自消息头                                            | `packages/broker/memory/src/index.ts:147 等`                                                            |
| trace context 放在 Go-Like-Metadata 里                                 | 使用真正的 traceparent / tracestate 头                                                | `packages/otel/src/instrumentation.ts:228-233`                                                          |
| 任何终态 ctx 都记为“取消”                                              | 截止时间超时算失败，error.type = deadline_exceeded                                    | `packages/otel/src/instrumentation.ts:177-183`                                                          |
| pino、winston、prometheus 只有根入口                                   | 改为 ./log、./metric 子路径，无根入口                                                 | `各包 package.json exports`                                                                             |

本页由设计产物自动生成：`.artifacts/socket-plug/06-final-design.md`（中文设计文档）、`05-resolutions.md`（裁决记录）、`scratch/final/`（类型检查通过的声明树）、`06-api.json`、`06-migration-map.json`。这是探索性设计，仓库源码未改动，也没有提交。
