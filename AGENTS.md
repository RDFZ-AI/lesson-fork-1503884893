<!-- RDFZ lesson integration -->
# 模拟食堂平台接入说明

## 发布与教师入口

本项目已有完整静态入口 index.html，直接发布所需 CSS、浏览器脚本和数据包即可，无需安装依赖、构建或启动 Node 服务。入口在加载资源前设置当前挂载目录的 base，兼容无尾斜杠的学生入口、教师班级入口及共享入口，并保留本地文件浏览能力。

当前为 shared 模式的 Tier 1：支持宿主学生登录，无平台结果记录或自定义教师后台。游戏内“提交作答”仅在本机执行判定。普通入口 /lesson/<id> 不注入 context.teacher；未来如增加教师结果业务，教师必须通过 /lesson/<id>/results 进入，服务端每次请求单独校验 context.teacher。

部署配方、capabilities 与 learningDefinition 仅由平台 Opus 目录保存，不写入本仓库。

## 学生登录与数据边界

平台负责学生登录入口。本页面没有需要身份的提交业务，不主动弹出登录框，也不在启动、取消登录或身份消息到达时派发登录事件。未来增加身份业务时，必须提供明确的“学生登录”按钮，仅由用户点击或需登录的提交操作在当前 frameElement 派发 rdfz:lesson-identity 事件。

现有进度仅保存在浏览器 localStorage 的 sim_canteen_save_v1 中，与平台学生身份无关联；同一浏览器的使用者可能共用此进度。它不是服务端学习记录，登录不上传、不认领本机存档。当前没有服务端记录，亦不调用托管学习接口。

未来若接入身份同步，消息监听必须同时校验 event.source === window.parent 和 event.origin === location.origin，按身份字段值去重；身份变化时取消或丢弃旧请求、清理旧身份状态并重新确认服务端会话，不刷新或重新导航 iframe。每次请求按 context.student 授权，保留 guest 类型，禁止使用前端 userId、旧 JWT 或白名单替代平台身份。

## 平台模型与并发锁

现有 T-06 是浏览器中的本地模拟和推断引擎，不是远程模型业务，不需要模型授权或供应商密钥。

已提供 server/platform-model.cjs 中的 completeInRequest(runtimeServices, { messages, maxTokens, timeoutMs, signal })，仅供未来服务端在当前请求处理器中调用，返回平台 chatCompletion 结果的 content。该文件不在静态发布清单中，也不被浏览器加载。未来采用服务配方时再接入官方运行时，逐请求传入 runtimeServices；不指定供应商、模型名或 temperature，不配置 API Key，不在定时任务或请求结束后借用身份调用模型。图像内容使用 {type:'image',image:{data,mimeType}}。

未来业务数据必须使用当前请求 context.dataScope.dataRoot 隔离，缺少作用域时不得初始化或写入业务数据。健康检查须在登录与数据初始化前处理，不写盘。withStoreWriteLock 只能包裹短暂本地文件读写；模型调用、lookupStudent 和其他网络请求必须在锁外完成，再短暂加锁读取最新记录并合并结果。异步任务创建时固定作用域和所有者，读取结果时重新鉴权。

## 校验

原仓库测试运行结果为 21 项通过、0 项失败；原始数据目录缺失时测试会跳过原始哈希校验。发布只包含入口引用的七个附属文件，不发布文档、评估截图、测试工具或服务端模型封装。
